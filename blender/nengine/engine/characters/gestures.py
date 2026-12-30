# SPDX-License-Identifier: MIT
# Translated from src/characters/gestures.js. Do not edit.
"""NEngine Expressive Emotional Gestures & Anti-Clipping Interpersonal Interactions

Pure, side-effect-free, deterministic, seek-safe pose controllers built on NEngine's
verified biomechanics conventions:
- Right-handed Y-up, +Z forward, hand 0 = Right (side = -1, -X), hand 1 = Left (side = +1, +X)
- Euler 'YXZ': +pitch forward/bow, -pitch lean back/chin up, +yaw left, +roll tilt top right
- Forearm roll: 0 = palm down, -1.4 = neutral thumb-up, -2.35..-3.05 = anatomical supination
- Skull ellipsoid: (rx = 0.10, ry = 0.136, rz = 0.11) * s (mean headR = 0.112 * s)
- Upper torso ellipse: (a_x = 0.206 * build * s, a_z = 0.144 * s)
- White & Panjabi 3-bone spine with strict +/- 8 deg lumbar facet yaw cap
- Zero Math.random() / Date.now(): all asymmetry & micro-variation via hash01(seed, k)
- Exact boundary identity (< 1e-9) at u <= 0 and u >= 1; zero basePose mutation
"""
import math
from ..js import (Error, Float64Array, Int32Array, Map, Obj, RangeError, assign, at, default, div, fields, fixed,
    freeze_data, get, includes, irange, is_finite, is_object, join, length as js_length, merge, nil, number,
    push as js_push, put, sign, slice_of, take, text, truthy, undefined, whole)
from ..core import three as T
from ..core.math import (clamp, lerp, lerpAngle, wrapAngle, glide, hash01, pi, tau)
from ..kinematics.index import solve2BoneSoftIK, distributeSpine, LUMBAR_FACET_YAW_CAP
from .figures import (RIG, HAND_PRESETS, resolveHandShape, blendHandShape, clonePose)
from .body_outline import bodyOutlineOf, armDepth
from .clothing import handSpheresOf, restClothes
from .arm_posture import ARM_POSTURE_LIMITS, readArmPosture
from ..validation.solid_depth import createSolid, depthAtXYZ
from ..validation.body_map import bodyPartsOf
from .motions import (rootPoint, stagePointOf, setStageTransform, alignAnchorTo, setPoseGrip, carryPoint)
from .vessel_grips import resolveDrinkHoldFit

# ── Public Constants & Catalog Metadata ──────────────────────────────────────
EMOTIONAL_GESTURES = freeze_data(["surprise", "anger", "explain", "laugh", "grief_sigh", "shrug", "beckon", "dismiss"])

INTERACTION_GESTURES = freeze_data(["hug", "kiss", "rest_head_on_instrument", "glass_toast", "comfort_pat"])

def mkShape(curl, cup, thumbAbduct, thumbOppose, grasp, wristPitch=0, wristYaw=0):
    return freeze_data(Obj(curl=curl, cup=cup, thumbAbduct=thumbAbduct, thumbOppose=thumbOppose, wristPitch=wristPitch,
        wristYaw=wristYaw, grasp=freeze_data(grasp)))

# Watertight sculptural hand presets for emotional and interpersonal gestures.
# Every shape lies inside the verified closed-manifold curl/cup envelope of `buildHand`.
GESTURE_HAND_SHAPES = freeze_data(Obj(palm_open=mkShape(0.10, 0.08, 0.56, 0.06, [0, -0.014, 0.060], -0.18, 0.0),
    palm_supine=mkShape(0.20, 0.18, 0.48, 0.14, [0, -0.016, 0.060], -0.08, 0.04), fist=mkShape(1.52, 0.44, 0.18, 1.12,
    [0, -0.025, 0.056], 0.04, 0.0), point=mkShape(1.05, 0.34, 0.24, 0.85, [0, -0.022, 0.072], -0.04, 0.0),
    beckon_open=mkShape(0.18, 0.14, 0.42, 0.15, [0, -0.016, 0.062], -0.22, 0.0), beckon_curl=mkShape(1.18, 0.42, 0.28,
    0.52, [0, -0.024, 0.060], 0.22, 0.0), dismiss_flat=mkShape(0.12, 0.06, 0.46, 0.08, [0, -0.014, 0.060], -0.24,
    -0.08), brow_touch=mkShape(0.42, 0.26, 0.24, 0.34, [0, -0.018, 0.064], 0.06, 0.0), cheek_cup=mkShape(0.32, 0.30,
    0.32, 0.28, [0, -0.018, 0.060], 0.02, 0.0), back_rest=mkShape(0.24, 0.18, 0.34, 0.20, [0, -0.016, 0.060], 0.0, 0.0),
    pat_palm=mkShape(0.26, 0.22, 0.32, 0.22, [0, -0.016, 0.060], -0.04, 0.0), guitar_drape=mkShape(0.46, 0.28, 0.26,
    0.30, [0, -0.018, 0.062], 0.08, 0.0), glass_hold=mkShape(0.92, 0.54, 0.28, 0.64, [0, -0.024, 0.062], 0.0, 0.0)))

# Anatomical constants matching `figures.js`
SKULL_RX = 0.10
SKULL_RY = 0.136
SKULL_RZ = 0.11
HEAD_MEAN_R = 0.112
TORSO_AX = 0.206
TORSO_AZ = 0.144
# Anterior lip contact point in body-scaled head-local coordinates (just on the front lip ovoid)
LIP_LOCAL_Y = -0.042
LIP_LOCAL_Z = 0.106

# Pre-allocated zero-GC scratch math buffers (strictly ephemeral per synchronous call)
_v0 = T.Vector3()
_v1 = T.Vector3()
_v2 = T.Vector3()
_v3 = T.Vector3()
_v4 = T.Vector3()
_v5 = T.Vector3()
_v6 = T.Vector3()
_vZero = T.Vector3(0, 0, 0)
_vOne = T.Vector3(1, 1, 1)
_vUp = T.Vector3(0, 1, 0)
_vFwd = T.Vector3(0, 0, 1)
_q0 = T.Quaternion()
_q1 = T.Quaternion()
_q2 = T.Quaternion()
_q3 = T.Quaternion()
_q4 = T.Quaternion()
_q5 = T.Quaternion()
_e0 = T.Euler(0, 0, 0, "YXZ")
_e1 = T.Euler(0, 0, 0, "XYZ")
_m0 = T.Matrix4()
_m1 = T.Matrix4()
_m2 = T.Matrix4()
_m3 = T.Matrix4()
_m4 = T.Matrix4()
_m5 = T.Matrix4()
_m6 = T.Matrix4()
_m7 = T.Matrix4()
_m8 = T.Matrix4()
_mBasis = T.Matrix4()

_ikOrig = [0, 0, 0]
_ikTgt = [0, 0, 0]
_ikOut = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0], rawDist=0,
    effDist=0, upperAngle=0, hingeAngle=0, softClamped=False)

_swOrigV = T.Vector3()
_swGoalV = T.Vector3()
_swWristV = T.Vector3()
_swEffV = T.Vector3()
_swMidV = T.Vector3()
_swDirV = T.Vector3()
_swLowV = T.Vector3()
_swPoleV = T.Vector3()
_swAcrossV = T.Vector3()
_swTmpV = T.Vector3()
_swEndQ = T.Quaternion()
_swAuxQ = T.Quaternion()
_swTransQ = T.Quaternion()
_swLocalDirV = T.Vector3()
_swRestDir = T.Vector3(0, -0.6, 0.8)
_swRestPoleR = T.Vector3(-0.28, -0.8, -0.6).normalize()
_swRestPoleL = T.Vector3(0.28, -0.8, -0.6).normalize()
_postureTmp = Obj()
_handSpots = Float64Array(64 * 4)
_soloClearCache = Map()
_headSolidsCache = Map()

def isRelaxedArm(figure):
    return not nil(get(figure, "standingSwivel")) and figure.standingSwivel > -0.4

_spineLegacyOpts = Obj(gazeStabilize=0, pitchWeights=[0.42, 0.58, 0.0], yawWeights=[0.14, 0.86, 0.0], rollWeights=[0.35,
    0.65, 0.0], cervicalCoupling=0)

_spineTmpOut = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), thoracic=Obj(pitch=0, yaw=0, roll=0,
    phaseOffset=0), cervical=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), lumbarYawClamped=False)

# ── General Math & Envelope Helpers ──────────────────────────────────────────
def c2CosRamp(u, r=0.34):
    if not u > 0:
        return 0
    if u >= 1:
        return 1
    rr = clamp(r, 0.08, 0.5)
    def ramp(s):
        return 0.5 * s - div(rr, tau) * math.sin(div(pi * s, rr))
    area = ramp(u) if u < rr else 0.5 * rr + (u - rr) if u <= 1 - rr else 1 - rr - ramp(1 - u)
    return div(area, 1 - rr)

def phasedWindow(u, delayMs, durationSec, rise=0.28, fall=0.28):
    """Smooth C2 plateau window with configurable onset delay (in ms) normalized by `duration`.
    Strictly 0 for u <= delayU and u >= 1, peaking at 1 across [delayU + rise, 1 - fall].
    """
    uc = clamp(u, 0, 1)
    if uc <= 0 or uc >= 1:
        return 0
    dur = max(0.6, durationSec)
    maxDelay = max(0, 1 - rise - fall - 0.06)
    dU = clamp(delayMs / 1000 / dur, 0, min(0.14, maxDelay))
    if uc <= dU:
        return 0
    rEnd = dU + rise
    fStart = 1 - fall
    if uc < rEnd:
        return glide(dU, rEnd, uc)
    if uc <= fStart:
        return 1
    return 1 - glide(fStart, 1, uc)

def smoothBell(u, a=undefined, b=undefined):
    """Smooth C2 bell curve over [a, b] with peak 1 at midpoint and 0 outside [a, b]."""
    if u <= a or u >= b:
        return 0
    s = div(u - a, b - a)
    return math.sin(pi * s) ** 2 * glide(0, 0.18, s) * (1 - glide(0.82, 1, s)) + math.sin(pi * s) ** 2 * (1 - glide(0,
        0.18, s) * (1 - glide(0.82, 1, s))) * math.sin(pi * s) ** 2

def smoothTrap(u, a, b, c, d):
    """Smooth C2 cosine-ramped plateau window rising on [a, b], holding on [b, c], falling on [c, d].
    Uses `c2CosRamp` (peak slope ~1.35 vs quintic's 1.875) for strictly lower peak angular velocity
    while maintaining exact C2 continuity (zero velocity & acceleration) at all endpoints.
    """
    if u <= a or u >= d:
        return 0
    if u < b:
        return c2CosRamp(div(u - a, b - a), 0.26)
    if u <= c:
        return 1
    return 1 - c2CosRamp(div(u - c, d - c), 0.26)

def resolveDominantHand(figure, opts=undefined):
    if opts is undefined:
        opts = Obj()
    dom = opts.hand if nil(opts.dominantHand) else opts.dominantHand
    if dom == 0 or dom == "right" or dom == "R":
        return 0
    if dom == 1 or dom == "left" or dom == "L":
        return 1
    return 0

def resolveAsymmetry(figure, opts=undefined):
    if opts is undefined:
        opts = Obj()
    seed = default(get(figure, "name") if nil(opts.seed) else opts.seed, "gesture")
    return Obj(seed=seed, lagPhase=0.08 + 0.07 * hash01(seed, 1), ampScale=0.60 + 0.20 * hash01(seed, 2),
        offsetY=(0.02 + 0.02 * hash01(seed, 3)) * (1 if hash01(seed, 5) >= 0.5 else -1),
        offsetX=(0.02 + 0.02 * hash01(seed, 4)) * (1 if hash01(seed, 6) >= 0.5 else -1), microPhase=hash01(seed,
        7) * tau)

def materializeBaseSpine(basePose):
    if get(basePose, "spineDistribution"):
        b = basePose.spineDistribution
        return Obj(lumbar=Obj(pitch=get(b.lumbar, "pitch") or 0, yaw=get(b.lumbar, "yaw") or 0, roll=get(b.lumbar,
            "roll") or 0), thoracic=Obj(pitch=get(b.thoracic, "pitch") or 0, yaw=get(b.thoracic, "yaw") or 0,
            roll=get(b.thoracic, "roll") or 0), cervical=Obj(pitch=get(b.cervical, "pitch") or 0, yaw=get(b.cervical,
            "yaw") or 0, roll=get(b.cervical, "roll") or 0))
    sp = get(basePose, "spine") or Obj()
    d = distributeSpine(sp.pitch or 0, sp.yaw or 0, sp.roll or 0, Obj(gazeStabilize=0, pitchWeights=[0.42, 0.58, 0.0],
        yawWeights=[0.14, 0.86, 0.0], rollWeights=[0.35, 0.65, 0.0], lumbarYawCap=LUMBAR_FACET_YAW_CAP,
        cervicalCoupling=0))
    return Obj(lumbar=Obj(pitch=d.lumbar.pitch, yaw=d.lumbar.yaw, roll=d.lumbar.roll),
        thoracic=Obj(pitch=d.thoracic.pitch, yaw=d.thoracic.yaw, roll=d.thoracic.roll),
        cervical=Obj(pitch=d.cervical.pitch, yaw=d.cervical.yaw, roll=d.cervical.roll))

def buildSpineDist(spine, basePoseOrDist=undefined, opts=None):
    if basePoseOrDist is undefined:
        basePoseOrDist = None
    hasBasePose = bool(basePoseOrDist and basePoseOrDist.spine and not basePoseOrDist.lumbar)
    startDist = materializeBaseSpine(basePoseOrDist) if hasBasePose else basePoseOrDist
    d = undefined
    if hasBasePose and nil(get(opts, "blendBase")) and not get(opts, "pitchWeights"):
        # Delta-additive mode: guarantees C0/C1 continuity at u=0+ and u=1- for any basePose.spineDistribution
        bs = basePoseOrDist.spine or Obj()
        delta = distributeSpine((spine.pitch or 0) - (bs.pitch or 0), (spine.yaw or 0) - (bs.yaw or 0),
            (spine.roll or 0) - (bs.roll or 0), Obj(gazeStabilize=0, pitchWeights=[0.40, 0.60, 0.0], yawWeights=[0.12,
            0.88, 0.0], rollWeights=[0.34, 0.66, 0.0], lumbarYawCap=LUMBAR_FACET_YAW_CAP, cervicalCoupling=0))
        d = Obj(lumbar=Obj(pitch=startDist.lumbar.pitch + delta.lumbar.pitch, yaw=startDist.lumbar.yaw
            + delta.lumbar.yaw, roll=startDist.lumbar.roll + delta.lumbar.roll),
            thoracic=Obj(pitch=startDist.thoracic.pitch + delta.thoracic.pitch, yaw=startDist.thoracic.yaw
            + delta.thoracic.yaw, roll=startDist.thoracic.roll + delta.thoracic.roll),
            cervical=Obj(pitch=startDist.cervical.pitch + delta.cervical.pitch, yaw=startDist.cervical.yaw
            + delta.cervical.yaw, roll=startDist.cervical.roll + delta.cervical.roll))
    else:
        d = distributeSpine(spine.pitch or 0, spine.yaw or 0, spine.roll or 0, Obj(gazeStabilize=0,
            pitchWeights=get(opts, "pitchWeights") or [0.40, 0.60, 0.0], yawWeights=get(opts, "yawWeights") or [0.12,
            0.88, 0.0], rollWeights=get(opts, "rollWeights") or [0.34, 0.66, 0.0], lumbarYawCap=LUMBAR_FACET_YAW_CAP,
            cervicalCoupling=0))
        if startDist and not nil(get(opts, "blendBase")):
            w = clamp(opts.blendBase, 0, 1)
            for seg in ["lumbar", "thoracic", "cervical"]:
                d[seg].pitch = lerp(startDist[seg].pitch or 0, d[seg].pitch, w)
                d[seg].yaw = lerp(startDist[seg].yaw or 0, d[seg].yaw, w)
                d[seg].roll = lerp(startDist[seg].roll or 0, d[seg].roll, w)
    if get(opts, "cervicalAdd"):
        d.cervical.pitch += opts.cervicalAdd.pitch or 0
        d.cervical.yaw += opts.cervicalAdd.yaw or 0
        d.cervical.roll += opts.cervicalAdd.roll or 0
    # Enforce strict +/- 8 deg lumbar facet yaw cap unconditionally
    if abs(d.lumbar.yaw) > LUMBAR_FACET_YAW_CAP:
        excess = d.lumbar.yaw - clamp(d.lumbar.yaw, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP)
        d.lumbar.yaw = clamp(d.lumbar.yaw, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP)
        d.thoracic.yaw += excess * 0.65
        d.cervical.yaw += excess * 0.35
    return Obj(lumbar=Obj(pitch=d.lumbar.pitch, yaw=d.lumbar.yaw, roll=d.lumbar.roll),
        thoracic=Obj(pitch=d.thoracic.pitch, yaw=d.thoracic.yaw, roll=d.thoracic.roll),
        cervical=Obj(pitch=d.cervical.pitch, yaw=d.cervical.yaw, roll=d.cervical.roll))

def evalPoseFK(figure, pose, out=None):
    """Pure forward kinematics matching `figures.js:applyPose` exactly (zero scene mutation).
    Returns reusable or fresh transforms for shoulders, thoracic frame, and head frame.
    """
    s = figure.dims.scale
    r = pose.root
    h = pose.hips
    sp = pose.spine
    hd = pose.head

    _q0.setFromAxisAngle(_vUp, r.yaw or 0)
    _m0.compose(_v0.set(r.x if truthy(r.x) else 0, r.y if truthy(r.y) else 0, r.z if truthy(r.z) else 0), _q0, _vOne)
    _m1.compose(_vZero, _q1.identity(), _v1.set(s, s, s))
    _m2.multiplyMatrices(_m0, _m1)  # mLocal: body -> stage
    _m3.copy(_m2).invert()  # mInv: stage -> body

    _e0.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ")
    _q0.setFromEuler(_e0)
    _m4.compose(_v0.set(div(h.dx or 0, s), div(h.dy or 0, s), div(h.dz or 0, s)), _q0, _vOne)  # hips

    dist = pose.spineDistribution or distributeSpine(sp.pitch or 0, sp.yaw or 0, sp.roll or 0, _spineLegacyOpts,
        _spineTmpOut)

    _e0.set(dist.lumbar.pitch or 0, dist.lumbar.yaw or 0, dist.lumbar.roll or 0, "YXZ")
    _q1.setFromEuler(_e0)
    _m5.compose(_vZero, _q1, _vOne)  # lumbar

    _e0.set(dist.thoracic.pitch or 0, dist.thoracic.yaw or 0, dist.thoracic.roll or 0, "YXZ")
    _q2.setFromEuler(_e0)
    _m6.compose(_v0.set(0, RIG.lumbarY + div(pose.chestLift or 0, s), 0), _q2, _vOne)  # thoracic

    _e0.set((dist.cervical.pitch or 0) + (hd.pitch or 0) * 0.35, (dist.cervical.yaw or 0) + (hd.yaw or 0) * 0.35,
        (dist.cervical.roll or 0) + (hd.roll or 0) * 0.35, "YXZ")
    _q3.setFromEuler(_e0)
    _m7.compose(_v0.set(0, RIG.cervicalY, 0.004), _q3, _vOne)  # cervical

    _e0.set((hd.pitch or 0) * 0.65, (hd.yaw or 0) * 0.65, (hd.roll or 0) * 0.65, "YXZ")
    _q4.setFromEuler(_e0)
    _m8.compose(_v0.set(0, RIG.headFromCervicalY, 0.004), _q4, _vOne)  # head

    # Chain body-local transforms: hips -> lumbar -> thoracic -> cervical -> head
    _m5.premultiply(_m4)  # lumbar in body
    _m6.premultiply(_m5)  # thoracic in body
    _m7.premultiply(_m6)  # cervical in body
    _m8.premultiply(_m7)  # head in body

    # Torso body-local quaternion (hips * lumbar * thoracic)
    _q5.copy(_q0).multiply(_q1).multiply(_q2)

    res = out or Obj(mLocal=T.Matrix4(), mInv=T.Matrix4(), torsoQuat=T.Quaternion(), thoraxStageMat=T.Matrix4(),
        thoraxStageInv=T.Matrix4(), chestStagePos=T.Vector3(), headStageMat=T.Matrix4(), headStageInv=T.Matrix4(),
        headStagePos=T.Vector3(), lipStagePos=T.Vector3(), shoulderBody=[T.Vector3(), T.Vector3()],
        shoulderStage=[T.Vector3(), T.Vector3()])

    res.mLocal.copy(_m2)
    res.mInv.copy(_m3)
    res.torsoQuat.copy(_q5)
    res.thoraxStageMat.multiplyMatrices(_m2, _m6)
    res.thoraxStageInv.copy(res.thoraxStageMat).invert()
    res.chestStagePos.set(0, 0.16, 0).applyMatrix4(res.thoraxStageMat)
    res.headStageMat.multiplyMatrices(_m2, _m8)
    res.headStageInv.copy(res.headStageMat).invert()
    res.headStagePos.set(0, 0, 0).applyMatrix4(res.headStageMat)
    res.lipStagePos.set(0, LIP_LOCAL_Y, LIP_LOCAL_Z).applyMatrix4(res.headStageMat)

    shX = RIG.shoulderX * figure.build
    shY = RIG.shoulderY - RIG.lumbarY
    res.shoulderBody[0].set(-shX, shY, 0).applyMatrix4(_m6)
    res.shoulderBody[1].set(shX, shY, 0).applyMatrix4(_m6)
    res.shoulderStage[0].copy(res.shoulderBody[0]).applyMatrix4(_m2)
    res.shoulderStage[1].copy(res.shoulderBody[1]).applyMatrix4(_m2)
    return res

def clampHipHeightForFeet(figure, pose):
    """Ensures standing `hips.dy` never exceeds the leg-reach ceiling for planted feet,
    preventing any floating sole or IK residual whenever hips shift horizontally.
    """
    d = figure.dims
    s = d.scale
    r = pose.root
    sn = math.sin(r.yaw or 0)
    cs = math.cos(r.yaw or 0)
    safeReach = d.legStand
    hipStageX = r.x + (pose.hips.dx or 0) * cs + (pose.hips.dz or 0) * sn
    hipStageZ = r.z - (pose.hips.dx or 0) * sn + (pose.hips.dz or 0) * cs

    maxDy = math.inf
    for i in range(2):
        f = at(pose.feet, i)
        if not f:
            continue
        side = 1 if i else -1
        p = f.pitch or 0
        pivot = RIG.ball * s if p > 0 else -RIG.heel * s if p < 0 else 0
        fwd = pivot - pivot * math.cos(p) + d.ankle * math.sin(p)
        up = d.ankle * math.cos(p) + pivot * math.sin(p)
        ax = f.pos[0] + math.sin(f.yaw) * fwd
        az = f.pos[2] + math.cos(f.yaw) * fwd
        jx = hipStageX + side * RIG.hipX * s * cs
        jz = hipStageZ - side * RIG.hipX * s * sn
        horiz = math.hypot(ax - jx, az - jz)
        legMax = f.pos[1] - (r.y if truthy(r.y) else 0) + up + math.sqrt(max(0.01 * s * s,
            safeReach * safeReach - horiz * horiz))
        if legMax < maxDy:
            maxDy = legMax
    if pose.hips.dy > maxDy:
        pose.hips.dy = maxDy
    return maxDy

def evalArmSolvedBody(originBody, goalBody, torsoQuat, side, swivelParam, roll, shape, floorBody, outMid, outEnd=None,
        relaxed=False, *_):
    """Exact body-local arm solver matching `figures.js:chain().solve()` (zero GC).
    Writes solved elbow (`outMid`) and wrist (`outEnd`) in body-local space.
    """
    l1 = RIG.upperArm
    l2 = RIG.forearm
    softZone = 0.004 * (l1 + l2)
    shp = resolveHandShape(shape)

    _e1.set(shp.wristPitch or 0, -side * (shp.wristYaw or 0), 0, "XYZ")
    _swTmpV.set(shp.grasp[0], shp.grasp[1], shp.grasp[2]).applyEuler(_e1)
    gx = _swTmpV.x
    gy = _swTmpV.y
    gz = _swTmpV.z

    _swOrigV.copy(originBody)
    _swGoalV.copy(goalBody)
    _swWristV.copy(goalBody)
    put(_ikOrig, 0, originBody.x)
    put(_ikOrig, 1, originBody.y)
    put(_ikOrig, 2, originBody.z)

    swivelRad = -side * (0.28 + (swivelParam or 0))

    def solveOne(tgt):
        put(_ikTgt, 0, tgt.x)
        put(_ikTgt, 1, tgt.y)
        put(_ikTgt, 2, tgt.z)
        solve2BoneSoftIK(_ikOrig, _ikTgt, l1, l2, swivelRad, Obj(limbType="arm", torsoQuat=torsoQuat,
            softZone=softZone), _ikOut)
        _swEffV.set(_ikOut.end[0], _ikOut.end[1], _ikOut.end[2])
        _swMidV.set(_ikOut.mid[0], _ikOut.mid[1], _ikOut.mid[2])
        if relaxed or not nil(floorBody):
            _swDirV.subVectors(_swEffV, _swOrigV)
            length = max(1e-5, _swDirV.length())
            _swDirV.divideScalar(length)
            along = (l1 * l1 - l2 * l2 + length * length) / (2 * length)
            radius = math.sqrt(max(0, l1 * l1 - along * along))
            if relaxed:
                _swTransQ.copy(torsoQuat).invert()
                _swLocalDirV.copy(_swDirV).applyQuaternion(_swTransQ)
                _swTransQ.setFromUnitVectors(_swRestDir, _swLocalDirV)
                _swPoleV.copy(_swRestPoleL if side > 0 else _swRestPoleR).applyQuaternion(_swTransQ)
                if swivelParam:
                    _swPoleV.applyAxisAngle(_swLocalDirV, side * swivelParam)
                _swPoleV.applyQuaternion(torsoQuat).normalize()
                _swMidV.copy(_swOrigV).addScaledVector(_swDirV, along).addScaledVector(_swPoleV, radius)
            else:
                _swPoleV.set(_ikOut.bendDir[0], _ikOut.bendDir[1], _ikOut.bendDir[2]).normalize()
            if not nil(floorBody) and radius > 1e-4:
                _swLowV.set(0, 1, 0).addScaledVector(_swDirV, -_swDirV.y)
                spanU = _swLowV.length()
                if spanU > 0.05:
                    _swLowV.divideScalar(spanU)
                    fY = min(floorBody, _swOrigV.y - 0.03)
                    _swAcrossV.crossVectors(_swDirV, _swLowV)
                    c = _swPoleV.dot(_swLowV)
                    lim = min(0.94, (fY - _swOrigV.y - along * _swDirV.y) / (radius * spanU))
                    lifted = min(0.94, 0.5 * (c + lim + math.hypot(c - lim, 0.14)))
                    if lifted > c:
                        turn = got if truthy(got := sign(_swAcrossV.x * side)) else 1
                        _swPoleV.copy(_swLowV).multiplyScalar(lifted).addScaledVector(_swAcrossV,
                            turn * math.sqrt(max(0, 1 - lifted * lifted)))
                        _swMidV.copy(_swOrigV).addScaledVector(_swDirV, along).addScaledVector(_swPoleV, radius)

    for pass_ in range(3):
        solveOne(_swWristV)
        _swTmpV.subVectors(_swEffV, _swMidV).normalize()
        _swEndQ.setFromUnitVectors(_vFwd, _swTmpV)
        if roll:
            _swEndQ.multiply(_swAuxQ.setFromAxisAngle(_vFwd, side * roll))
        _swWristV.copy(_swGoalV).sub(_swTmpV.set(gx, gy, gz).applyQuaternion(_swEndQ))
    solveOne(_swWristV)
    outMid.copy(_swMidV)
    if outEnd:
        outEnd.copy(_swEffV)
    return outMid

def clampHandTargetToReach(pos, sh, armReach, maxRatio=0.88, minRatio=0.20):
    """Clamps a stage-space hand target cleanly inside `[minR, maxR]` from shoulder `sh`
    so IK never approaches the near-full-extension Law-of-Cosines velocity spike or residual > 0.
    """
    dx = pos[0] - sh.x
    dy = pos[1] - sh.y
    dz = pos[2] - sh.z
    dist = math.hypot(dx, dy, dz)
    maxR = armReach * maxRatio
    minR = armReach * minRatio
    if dist > maxR and dist > 1e-6:
        k = maxR / dist
        return [sh.x + dx * k, sh.y + dy * k, sh.z + dz * k]
    if dist < minR and dist > 1e-6:
        k = minR / dist
        return [sh.x + dx * k, sh.y + dy * k, sh.z + dz * k]
    return [pos[0], pos[1], pos[2]]

def blendHandArc(fromPos, toPos, sh, w, scale, opts=undefined):
    """Geodesic spherical-shoulder hand blend with Law-of-Cosines sensitivity ease near
    standing rest extension so arm angular velocity stays smoothly <= 3 deg/f.
    """
    bow, lift, rootYaw, side, nearExtended, maxReach = fields(opts, bow=0, lift=0, rootYaw=0, side=-1,
        nearExtended=False, maxReach=None)
    if w <= 0:
        return slice_of(fromPos)
    if w >= 1:
        return slice_of(toPos)

    r0x = fromPos[0] - sh.x
    r0y = fromPos[1] - sh.y
    r0z = fromPos[2] - sh.z
    r1x = toPos[0] - sh.x
    r1y = toPos[1] - sh.y
    r1z = toPos[2] - sh.z
    len0 = got if truthy(got := math.hypot(r0x, r0y, r0z)) else 1e-5
    len1 = got_2 if truthy(got_2 := math.hypot(r1x, r1y, r1z)) else 1e-5

    v0x = r0x / len0
    v0y = r0y / len0
    v0z = r0z / len0
    v1x = r1x / len1
    v1y = r1y / len1
    v1z = r1z / len1
    dot = clamp(v0x * v1x + v0y * v1y + v0z * v1z, -1, 1)
    om = math.acos(dot)

    dx = dy = dz = undefined
    if om > 1e-4 and om < pi - 1e-4:
        invSin = div(1, math.sin(om))
        a0 = math.sin((1 - w) * om) * invSin
        a1 = math.sin(w * om) * invSin
        dx = a0 * v0x + a1 * v1x
        dy = a0 * v0y + a1 * v1y
        dz = a0 * v0z + a1 * v1z
    else:
        dx = lerp(v0x, v1x, w)
        dy = lerp(v0y, v1y, w)
        dz = lerp(v0z, v1z, w)
        dl = got_3 if truthy(got_3 := math.hypot(dx, dy, dz)) else 1
        dx /= dl
        dy /= dl
        dz /= dl

    rad = lerp(len0, len1, w)
    arc = math.sin(pi * w)
    lx = math.cos(rootYaw)
    lz = -math.sin(rootYaw)
    ox = dx * rad + side * lx * bow * scale * arc
    oy = dy * rad + lift * scale * arc
    oz = dz * rad + side * lz * bow * scale * arc
    if not nil(maxReach):
        # Keep arc strictly inside the larger of rest reach and maxReach so w=0/1 never snap while mid-arc residual === 0
        cap = max(rad + 1e-6, maxReach)
        cur = math.hypot(ox, oy, oz)
        if cur > cap and cur > 1e-6:
            k = cap / cur
            ox *= k
            oy *= k
            oz *= k
    return [sh.x + ox, sh.y + oy, sh.z + oz]

def buildPalmQuat(outwardNormal, fingerHint):
    """Builds a right-handed stage quaternion [x, y, z, w] for a hand whose palm (-Y) faces
    `palmInwardDir` (i.e. +Y_hand = -palmInwardDir = outward normal) and fingers (+Z) align
    with `fingerHint`.
    """
    yx = outwardNormal.x
    yy = outwardNormal.y
    yz = outwardNormal.z
    yLen = got if truthy(got := math.hypot(yx, yy, yz)) else 1
    uyx = yx / yLen
    uyy = yy / yLen
    uyz = yz / yLen

    # Project fingerHint orthogonal to +Y_hand
    dot = fingerHint.x * uyx + fingerHint.y * uyy + fingerHint.z * uyz
    zx = fingerHint.x - dot * uyx
    zy = fingerHint.y - dot * uyy
    zz = fingerHint.z - dot * uyz
    zLen = math.hypot(zx, zy, zz)
    if zLen < 1e-5:
        # Fallback perpendicular axis
        if abs(uyy) < 0.9:
            zx = 0
            zy = 1
            zz = 0
        else:
            zx = 1
            zy = 0
            zz = 0
        d2 = zx * uyx + zy * uyy + zz * uyz
        zx -= d2 * uyx
        zy -= d2 * uyy
        zz -= d2 * uyz
        zLen = got_2 if truthy(got_2 := math.hypot(zx, zy, zz)) else 1
    uzx = div(zx, zLen)
    uzy = div(zy, zLen)
    uzz = div(zz, zLen)

    # +X = +Y x +Z
    uxx = uyy * uzz - uyz * uzy
    uxy = uyz * uzx - uyx * uzz
    uxz = uyx * uzy - uyy * uzx

    _mBasis.set(uxx, uyx, uzx, 0, uxy, uyy, uzy, 0, uxz, uyz, uzz, 0, 0, 0, 0, 1)
    _q0.setFromRotationMatrix(_mBasis).normalize()
    return [_q0.x, _q0.y, _q0.z, _q0.w]

def torsoEllipseRatio(ptStage, partnerFig, partnerFK, padMeters=0):
    """Evaluates exact normalized ellipse clearance of a stage point against a partner's
    upper-torso ellipse `(a_x = 0.206 * build * s, a_z = 0.144 * s)` inflated by `padMeters`.
    Returns `q = hypot(lx / (a_x + pad), lz / (a_z + pad))` (>= 1 means strictly outside).
    """
    sP = partnerFig.dims.scale
    aX = TORSO_AX * partnerFig.build + div(padMeters, sP)
    aZ = TORSO_AZ + div(padMeters, sP)
    _v5.copy(ptStage).applyMatrix4(partnerFK.thoraxStageInv)
    # Only enforce strict ellipse clearance over the vertical ribcage/waist band [-0.30, 0.42]
    if _v5.y < -0.34 or _v5.y > 0.44:
        return 2.5
    return math.hypot(div(_v5.x, aX), div(_v5.z, aZ))

def bisectElbowSwivelOutsideTorso(fig, fk, handIdx, goalStage, nominalSwivel, roll, shape, floorStage, partnerFig,
        partnerFK, opts=undefined):
    """10-step bisection elbow swivel keeping elbow and mid-forearm/upper-arm strictly outside
    partner's torso ellipse (zero arm-through-ribcage slicing).
    """
    armPad, targetQ, maxOutwardDelta = fields(opts, armPad=0.048, targetQ=1.04, maxOutwardDelta=1.55)
    s = fig.dims.scale
    side = 1 if handIdx else -1
    originBody = fk.shoulderBody[handIdx]
    _v3.set(goalStage[0], goalStage[1], goalStage[2]).applyMatrix4(fk.mInv)
    floorBody = div(floorStage - (get(get(fig.pose, "root"), "y") or 0), s) if not nil(floorStage) else None
    pad = armPad * s

    relaxed = isRelaxedArm(fig)
    outSign = 1 if relaxed else -1

    def evalMinQ(swivelVal):
        evalArmSolvedBody(originBody, _v3, fk.torsoQuat, side, swivelVal, roll, shape, floorBody, _v4, _v6, relaxed)
        # Transform elbow (`_v4`) and wrist (`_v6`) into stage space
        _v4.applyMatrix4(fk.mLocal)
        _v6.applyMatrix4(fk.mLocal)
        qElbow = torsoEllipseRatio(_v4, partnerFig, partnerFK, pad)
        # Mid-forearm check
        _v2.lerpVectors(_v4, _v6, 0.45)
        qFore = torsoEllipseRatio(_v2, partnerFig, partnerFK, pad * 0.82)
        # Mid-upper-arm check
        _v2.lerpVectors(fk.shoulderStage[handIdx], _v4, 0.55)
        qUpper = torsoEllipseRatio(_v2, partnerFig, partnerFK, pad * 0.82)
        return min(qElbow, qFore, qUpper)

    q0 = evalMinQ(nominalSwivel)
    if q0 >= targetQ:
        return Obj(swivel=nominalSwivel, minQ=q0)

    # Monotonic single-branch outward search: walk outward from nominalSwivel to find the FIRST
    # crossing where q >= targetQ (preventing wrap-around jumps past the lateral peak), then
    # run exact 10-step bisection on that first bracket!
    nSteps = 8
    maxSweep = min(maxOutwardDelta, 1.25)
    prevSw = nominalSwivel
    prevQ = q0
    bestSw = nominalSwivel
    bestQ = q0
    bracketLo = None
    bracketHi = None

    for k in range(1, nSteps + 1):
        sw = nominalSwivel + outSign * (maxSweep * k) / nSteps
        q = evalMinQ(sw)
        if q > bestQ:
            bestQ = q
            bestSw = sw
        if q >= targetQ:
            bracketLo = prevSw
            bracketHi = sw
            bestQ = q
            break
        prevSw = sw
        prevQ = q

    if nil(bracketLo):
        return Obj(swivel=bestSw, minQ=bestQ)

    # Exact 10-step bisection on the first outward crossing [bracketLo, bracketHi]
    lo = bracketLo
    hi = bracketHi
    for step in range(10):
        mid = 0.5 * (lo + hi)
        q = evalMinQ(mid)
        if q >= targetQ:
            hi = mid
            bestQ = q
        else:
            lo = mid
    return Obj(swivel=hi, minQ=bestQ)

def skullSignedDistance(ptStage, fig, fk):
    """Signed distance from a stage point to a figure's skull ellipsoid (in metres, > 0 outside)."""
    s = fig.dims.scale
    _v5.copy(ptStage).applyMatrix4(fk.headStageInv)
    q = math.hypot(_v5.x / SKULL_RX, _v5.y / SKULL_RY, _v5.z / SKULL_RZ)
    if q < 1e-8:
        return -min(SKULL_RX, SKULL_RY, SKULL_RZ) * s
    dBody = math.hypot(_v5.x, _v5.y, _v5.z) * (1 - div(1, q))
    return dBody * s

def ensureOutsideSkull(ptArr, fig, fk, clearanceM):
    """Projects a stage point strictly outside a figure's skull ellipsoid by at least `clearanceM`."""
    s = fig.dims.scale
    _v5.set(ptArr[0], ptArr[1], ptArr[2]).applyMatrix4(fk.headStageInv)
    rx = SKULL_RX + div(clearanceM, s)
    ry = SKULL_RY + div(clearanceM, s)
    rz = SKULL_RZ + div(clearanceM, s)
    q = math.hypot(div(_v5.x, rx), div(_v5.y, ry), div(_v5.z, rz))
    if q >= 1:
        return ptArr
    inv = 1 / q if q > 1e-6 else 1
    _v5.multiplyScalar(inv).applyMatrix4(fk.headStageMat)
    return [_v5.x, _v5.y, _v5.z]

# ── 1. Eight Solo Emotional Gestures ─────────────────────────────────────────
SOLO_DEFAULT_DURATION = freeze_data(Obj(surprise=2.2, anger=2.6, explain=3.2, laugh=2.8, grief_sigh=3.4, shrug=2.4,
    beckon=2.4, dismiss=2.4))

SOLO_PROBE_U = freeze_data(Obj(surprise=freeze_data([0.14, 0.17, 0.22, 0.25, 0.36, 0.48, 0.66, 0.84]),
    anger=freeze_data([0.14, 0.24, 0.38, 0.48, 0.64, 0.78]), explain=freeze_data([0.14, 0.24, 0.38, 0.50, 0.66, 0.78]),
    laugh=freeze_data([0.14, 0.24, 0.40, 0.52, 0.68, 0.82]), grief_sigh=freeze_data([0.14, 0.24, 0.42, 0.56, 0.66,
    0.80]), shrug=freeze_data([0.14, 0.26, 0.44, 0.56, 0.72]), beckon=freeze_data([0.14, 0.26, 0.44, 0.56, 0.72]),
    dismiss=freeze_data([0.14, 0.22, 0.30, 0.45, 0.62, 0.76])))

def headSolidsOf(figure):
    cached = _headSolidsCache.get(figure)
    if cached:
        return cached
    solids = []
    if get(figure, "head"):
        def fn(o, *_):
            if get(o, "isMesh") and o.visible and get(get(o.geometry, "attributes"), "position"):
                solids.append(createSolid(o, Obj(space=10, tag=o.name if truthy(o.name) else "head")))
        figure.head.traverse(fn)
    _headSolidsCache.set(figure, solids)
    return solids

def handHeadDepth(figure, hand):
    solids = headSolidsOf(figure)
    if not len(solids):
        return -1
    figure.root.updateMatrixWorld(True)
    for i in range(len(solids)):
        solids[i].load()
        solids[i].refit()
    n = handSpheresOf(figure, hand, None, _handSpots, 0, figure.dims.scale, 0.004)
    worst = -1
    for i in irange(n):
        o = i * 4
        x = _handSpots[o]
        y = _handSpots[o + 1]
        z = _handSpots[o + 2]
        r = _handSpots[o + 3]
        for si in range(len(solids)):
            s = solids[si]
            b = s.box
            if x + r < b[0] or x - r > b[3] or y + r < b[1] or y - r > b[4] or z + r < b[2] or z - r > b[5]:
                continue
            d = depthAtXYZ(s, x, y, z)
            if d > 0 and d + r > worst:
                worst = d + r
            elif d <= 0:
                # Approximate exterior clearance via 6-axis sphere probe when within r of bbox
                dx = max(b[0] - x, 0, x - b[3])
                dy = max(b[1] - y, 0, y - b[4])
                dz = max(b[2] - z, 0, z - b[5])
                if dx * dx + dy * dy + dz * dz < r * r:
                    for k in range(6):
                        px = x + (r if k == 0 else -r if k == 1 else 0)
                        py = y + (r if k == 2 else -r if k == 3 else 0)
                        pz = z + (r if k == 4 else -r if k == 5 else 0)
                        dp = depthAtXYZ(s, px, py, pz)
                        if dp > worst:
                            worst = dp
    return worst

def evalArmPosturePenalty(figure, hand):
    readArmPosture(figure, hand, _postureTmp)
    pen = 0
    if _postureTmp.inside > -0.002:
        pen += (_postureTmp.inside + 0.002) * 500
    if _postureTmp.drawnIn > 0.41 and _postureTmp.goesOut > 0.21:
        pen += (_postureTmp.drawnIn - 0.41 + (_postureTmp.goesOut - 0.21)) * 220
    if _postureTmp.abduction > 45:
        pen += (_postureTmp.abduction - 45) * 4
    if _postureTmp.flexion > 73:
        pen += (_postureTmp.flexion - 73) * 4
    if _postureTmp.extension > 50:
        pen += (_postureTmp.extension - 50) * 4
    if _postureTmp.level > -0.058 and _postureTmp.raised < 0.03:
        pen += (_postureTmp.level + 0.058) * 180
    if _postureTmp.behind > 0.22:
        pen += (_postureTmp.behind - 0.22) * 180
    res = get(at(figure.state.hands, hand), "residual") or 0
    if res > 0.0005:
        pen += (res - 0.0005) * 600
    return pen

def evalSoloGestureCore(figure, basePose, kind, uc, opts, clearPlan):
    out = clonePose(basePose)
    d = figure.dims
    s = d.scale
    r = basePose.root
    intensity = clamp(default(opts.intensity, 1), 0, 1.25)
    dur = max(1.0, at(SOLO_DEFAULT_DURATION, kind) if nil(opts.duration) else opts.duration)
    dom = resolveDominantHand(figure, opts)
    nonDom = 1 - dom
    domSide = 1 if dom else -1
    nonSide = -domSide
    asym = resolveAsymmetry(figure, opts)
    isSeated = basePose.hips.dy < d.hipStand * 0.82
    deskY = opts.deskY if not nil(opts.deskY) and is_finite(opts.deskY) else None
    nearExt = not isSeated

    def baseFloor(idx):
        if not nil(deskY):
            return deskY + 0.032 * s
        return default(basePose.hands[idx].floor, None)

    # Helper to apply non-dominant lagged phase cleanly while preserving u=0 and u=1 identity
    def nonDomPhase(rawU):
        lag = asym.lagPhase
        if rawU <= lag or rawU >= 1:
            return 0
        return clamp(div(rawU - lag, 1 - lag), 0, 1)

    dSpinePitch = 0
    dSpineYaw = 0
    dSpineRoll = 0
    dHeadPitch = 0
    dHeadYaw = 0
    dHeadRoll = 0
    dCervPitch = 0
    dCervYaw = 0
    dCervRoll = 0
    dChestLift = 0
    dHipDx = 0
    dHipDz = 0
    shElev = [0, 0]
    contactsMeta = Obj(active=True, kind=kind, allow=[])

    # Target hand specifications (populated per gesture)
    handGoal = [None, None]

    if kind == "surprise":
        # Orienting gesture: distal-first lead (head 0ms -> cervical 40ms -> thorax 90ms -> hands 120ms)
        wHead = phasedWindow(uc, 0, dur, 0.24, 0.34) * intensity
        wNeck = phasedWindow(uc, 40, dur, 0.24, 0.34) * intensity
        wThorax = phasedWindow(uc, 90, dur, 0.26, 0.34) * intensity
        wHandDom = phasedWindow(uc, 120, dur, 0.28, 0.34) * intensity
        wHandNon = phasedWindow(nonDomPhase(uc), 120, dur, 0.26, 0.32) * intensity * asym.ampScale

        stimYaw = clamp(opts.targetYaw, -0.35, 0.35) if not nil(opts.targetYaw) else (hash01(asym.seed,
            19) - 0.5) * 0.18
        dHipDz = -0.032 * max(0.95, s) * wThorax
        dHipDx = -domSide * 0.010 * s * wThorax
        dChestLift = 0.024 * max(0.95, s) * wThorax
        dSpinePitch = -0.075 * wThorax
        dSpineYaw = stimYaw * 0.25 * wThorax
        dSpineRoll = -domSide * 0.025 * wThorax
        dCervPitch = -0.045 * wNeck
        dCervYaw = stimYaw * 0.25 * wNeck
        dHeadPitch = -0.135 * wHead
        dHeadYaw = stimYaw * 0.50 * wHead
        dHeadRoll = domSide * 0.04 * wHead
        put(shElev, dom, 0.020 * s * wThorax)
        put(shElev, nonDom, 0.015 * s * wThorax)

        put(handGoal, dom, Obj(w=wHandDom, pos=rootPoint(r, domSide * 0.215 * figure.build * s,
            basePose.hips.dy + 0.355 * s, (basePose.hips.dz or 0) + 0.265 * s), swivel=-0.52, roll=-1.45,
            shape=GESTURE_HAND_SHAPES.palm_open, bow=0.035, lift=0.02))
        put(handGoal, nonDom, Obj(w=wHandNon, pos=rootPoint(r, nonSide * (0.205 * figure.build * s) + asym.offsetX * s,
            basePose.hips.dy + 0.305 * s + asym.offsetY * s, (basePose.hips.dz or 0) + 0.235 * s), swivel=-0.56,
            roll=-1.35, shape=GESTURE_HAND_SHAPES.palm_open, bow=0.028, lift=0.015))
    elif kind == "anger":
        # Effort gesture: proximal-first lead (pelvis 0ms -> thorax 40ms -> shoulder 70ms -> hand 100ms)
        wPelvis = phasedWindow(uc, 0, dur, 0.26, 0.30) * intensity
        wThorax = phasedWindow(uc, 40, dur, 0.26, 0.30) * intensity
        wShoulder = phasedWindow(uc, 70, dur, 0.26, 0.30) * intensity
        wHandDom = phasedWindow(uc, 100, dur, 0.26, 0.30) * intensity
        wHandNon = phasedWindow(nonDomPhase(uc), 100, dur, 0.24, 0.28) * intensity * asym.ampScale

        dHipDz = (0.016 if isSeated else 0.026) * s * wPelvis
        dHipDx = domSide * 0.012 * s * wPelvis
        dSpinePitch = 0.165 * wThorax
        dSpineYaw = -domSide * 0.08 * wThorax
        dSpineRoll = domSide * 0.03 * wThorax
        dChestLift = -0.008 * s * wShoulder
        # Chin thrust & focused forward gaze counter-pitching trunk lean
        dHeadPitch = -0.065 * wThorax
        dHeadYaw = domSide * 0.06 * wThorax
        dHeadRoll = -domSide * 0.035 * wThorax
        put(shElev, dom, -0.014 * s * wShoulder)
        put(shElev, nonDom, -0.011 * s * wShoulder)

        # Emphatic downward chop curve inside the active strike window (smooth C2)
        strikeLift = smoothTrap(uc, 0.10, 0.34, 0.42, 0.56)
        strikeDrop = smoothTrap(uc, 0.40, 0.58, 0.72, 0.90)
        chopY = basePose.hips.dy + (0.24 + 0.11 * strikeLift - 0.08 * strikeDrop) * s
        chopZ = (basePose.hips.dz or 0) + (0.28 + 0.07 * strikeDrop) * s
        isPoint = opts.variant == "point"

        put(handGoal, dom, Obj(w=wHandDom, pos=rootPoint(r, domSide * 0.195 * figure.build * s, chopY, chopZ),
            swivel=-0.54, roll=-0.95 if isPoint else -1.48, shape=GESTURE_HAND_SHAPES.point if isPoint
            else GESTURE_HAND_SHAPES.fist, bow=0.026, lift=0.018))
        put(handGoal, nonDom, Obj(w=wHandNon, pos=rootPoint(r, nonSide * (0.215 * figure.build * s) + asym.offsetX * s,
            basePose.hips.dy + (0.12 if isSeated else 0.06) * s + asym.offsetY * s, (basePose.hips.dz or 0) + 0.19 * s),
            swivel=-0.64, roll=-1.42, shape=GESTURE_HAND_SHAPES.fist, bow=0.018, lift=0.010))
    elif kind == "explain":
        # McNeill multi-beat co-speech rhetoric: proximal-first lead (pelvis 0 -> thorax 40 -> shoulder 70 -> hand 100 ms)
        wPelvis = phasedWindow(uc, 0, dur, 0.24, 0.26) * intensity
        wThorax = phasedWindow(uc, 40, dur, 0.24, 0.26) * intensity
        wShoulder = phasedWindow(uc, 70, dur, 0.24, 0.26) * intensity
        wHandDom = phasedWindow(uc, 100, dur, 0.25, 0.26) * intensity
        wHandNon = phasedWindow(nonDomPhase(uc), 100, dur, 0.24, 0.26) * intensity * asym.ampScale

        # Two conversational beats during stroke/hold phase [0.24, 0.76]
        strokeEnv = smoothTrap(uc, 0.20, 0.30, 0.72, 0.84) * intensity
        beat1 = math.sin(tau * 1.5 * clamp((uc - 0.20) / 0.64, 0, 1)) * strokeEnv
        beat2 = math.sin(tau * 1.5 * clamp((nonDomPhase(uc) - 0.16) / 0.68, 0, 1) + 0.6) * strokeEnv * asym.ampScale

        dHipDx = 0.008 * s * math.sin(pi * uc) * wPelvis * domSide
        dSpinePitch = (0.055 + 0.018 * max(0, beat1)) * wThorax
        dSpineYaw = 0.07 * domSide * math.sin(tau * 0.75 * uc) * wThorax
        dSpineRoll = 0.018 * beat1 * domSide
        dChestLift = 0.006 * s * wShoulder
        # Conversational nod & gaze sweep
        dHeadPitch = (0.035 * math.sin(tau * 1.8 * uc) - 0.015) * wThorax
        dHeadYaw = 0.11 * math.sin(tau * 0.85 * uc + 0.35) * wThorax
        dHeadRoll = -0.04 * math.sin(tau * 0.85 * uc) * wThorax

        # True anatomical supination (-2.35..-3.05)
        put(handGoal, dom, Obj(w=wHandDom, wRoll=wHandDom, pos=rootPoint(r, domSide * (0.21 + 0.045 * beat1)
            * figure.build * s, basePose.hips.dy + (0.245 + 0.028 * beat1) * s, (basePose.hips.dz or 0) + (0.315 + 0.025
            * abs(beat1)) * s), swivel=-0.58, roll=-2.68,
shape=GESTURE_HAND_SHAPES.palm_supine, bow=0.030, lift=0.022))
        put(handGoal, nonDom, Obj(w=wHandNon, wRoll=phasedWindow(nonDomPhase(uc), 100, dur, 0.24, 0.26) * intensity,
            pos=rootPoint(r, nonSide * (0.195 + 0.032 * beat2) * figure.build * s + asym.offsetX * s,
            basePose.hips.dy + (0.205 + 0.022 * beat2) * s + asym.offsetY * s, (basePose.hips.dz or 0) + (0.275 + 0.018
            * abs(beat2)) * s), swivel=-0.60, roll=-2.56, shape=GESTURE_HAND_SHAPES.palm_supine, bow=0.024, lift=0.018))
    elif kind == "laugh":
        env = smoothTrap(uc, 0.0, 0.22, 0.76, 1.0) * intensity
        holdEnv = smoothTrap(uc, 0.14, 0.24, 0.74, 0.88) * intensity
        # Rhythmic 5.0 Hz chuckle bursts (>= 3 sign reversals during hold)
        chuckleHz = 5.0
        burst = math.sin(tau * chuckleHz * (uc * dur)) * holdEnv
        backTilt = smoothTrap(uc, 0.06, 0.24, 0.46, 0.66) * intensity
        slightBow = smoothTrap(uc, 0.56, 0.72, 0.82, 0.96) * intensity

        dHipDz = -0.012 * s * backTilt
        dSpinePitch = -0.055 * backTilt + 0.055 * slightBow + 0.024 * burst
        dSpineRoll = 0.022 * domSide * math.sin(pi * uc) * env
        dChestLift = (0.010 * env + 0.008 * burst) * s
        dHeadPitch = -0.155 * backTilt + 0.095 * slightBow + 0.025 * burst
        dHeadYaw = 0.06 * domSide * env
        dHeadRoll = -0.065 * domSide * backTilt + 0.03 * domSide * slightBow
        put(shElev, dom, (0.008 * env + 0.004 * burst) * s)
        put(shElev, nonDom, (0.006 * env + 0.003 * burst) * s)

        wHandDom = smoothTrap(uc, 0.0, 0.28, 0.74, 1.0) * intensity
        wHandNon = smoothTrap(nonDomPhase(uc), 0.0, 0.28, 0.74, 1.0) * intensity * asym.ampScale

        put(handGoal, dom, Obj(w=wHandDom, pos=rootPoint(r, domSide * 0.135 * figure.build * s,
            basePose.hips.dy + (0.285 + 0.004 * burst) * s, (basePose.hips.dz or 0) + 0.235 * s), swivel=-0.56,
            roll=-1.65, shape=GESTURE_HAND_SHAPES.palm_open, bow=0.035, lift=0.016))
        put(handGoal, nonDom, Obj(w=wHandNon, pos=rootPoint(r, nonSide * 0.185 * figure.build * s + asym.offsetX * s,
            basePose.hips.dy + (0.13 if isSeated else 0.10) * s + asym.offsetY * s, (basePose.hips.dz or 0) + 0.21 * s),
            swivel=-0.62, roll=-1.40, shape=HAND_PRESETS.relaxed, bow=0.022, lift=0.012))
    elif kind == "grief_sigh":
        # Stage 1: deep inhale peaking around u ~ 0.24 (u_inhale < u_slump)
        # Stage 2: weary slumped thoracic flexion + bowed head peaking around u ~ 0.62
        wInhale = smoothTrap(uc, 0.0, 0.20, 0.26, 0.48) * intensity
        wSlump = smoothTrap(uc, 0.26, 0.54, 0.70, 1.0) * intensity

        dChestLift = (0.024 * wInhale - 0.009 * wSlump) * s
        dSpinePitch = -0.045 * wInhale + 0.175 * wSlump
        dSpineRoll = -domSide * 0.028 * wSlump
        dHeadPitch = -0.055 * wInhale + 0.220 * wSlump
        dHeadRoll = domSide * 0.055 * wSlump
        put(shElev, dom, (0.014 * wInhale - 0.015 * wSlump) * s)
        put(shElev, nonDom, (0.012 * wInhale - 0.013 * wSlump) * s)

        if opts.variant == "brow":
            # Hand rises smoothly to meet the bowing brow during the exhale/slump (strictly >= 2 mm outside skull)
            wBrow = smoothTrap(uc, 0.04, 0.50, 0.62, 1.0) * intensity
            put(handGoal, dom, Obj(w=wBrow, isBrowTarget=True, swivel=-0.72, roll=-1.65,
                shape=GESTURE_HAND_SHAPES.brow_touch, bow=0.075, lift=-0.025))
        else:
            # Subtle heavy drop of arms during slump
            wDrop = wSlump * 0.65
            put(handGoal, dom, Obj(w=wDrop, pos=rootPoint(r, domSide * 0.195 * figure.build * s,
                basePose.hips.dy + (0.075 if isSeated else -0.255) * s, (basePose.hips.dz or 0) + (0.29 if isSeated
                else 0.095) * s), swivel=default(basePose.hands[dom].swivel, -0.68),
                roll=default(basePose.hands[dom].roll, -1.32), shape=HAND_PRESETS.relaxed, bow=0.01, lift=0.0))
    elif kind == "shrug":
        env = smoothTrap(uc, 0.0, 0.28, 0.68, 1.0) * intensity
        wHandDom = smoothTrap(uc, 0.0, 0.30, 0.68, 1.0) * intensity
        wHandNon = smoothTrap(nonDomPhase(uc), 0.0, 0.28, 0.68, 1.0) * intensity * asym.ampScale

        dChestLift = 0.024 * max(0.95, s) * env
        dSpinePitch = -0.025 * env
        dSpineRoll = domSide * 0.032 * env
        dHeadRoll = -domSide * 0.145 * env
        dHeadYaw = domSide * 0.085 * env
        dHeadPitch = -0.045 * env
        # Asymmetric shoulder elevation
        put(shElev, dom, 0.028 * s * env)
        put(shElev, nonDom, 0.020 * s * env * (0.78 + 0.12 * hash01(asym.seed, 29)))

        # True anatomical supination (< -2.4)
        put(handGoal, dom, Obj(w=wHandDom, wRoll=wHandDom, pos=rootPoint(r, domSide * 0.305 * figure.build * s,
            basePose.hips.dy + (0.19 if isSeated else 0.13) * s, (basePose.hips.dz or 0) + 0.22 * s), swivel=-0.68,
            roll=-2.72,
shape=GESTURE_HAND_SHAPES.palm_supine, bow=0.032, lift=0.018))
        # True anatomical supination (< -2.4)
        put(handGoal, nonDom, Obj(w=wHandNon, wRoll=smoothTrap(nonDomPhase(uc), 0.0, 0.28, 0.68, 1.0) * intensity,
            pos=rootPoint(r, nonSide * 0.275 * figure.build * s + asym.offsetX * s, basePose.hips.dy + (0.165
            if isSeated else 0.105) * s + asym.offsetY * s, (basePose.hips.dz or 0) + 0.20 * s), swivel=-0.66,
            roll=-2.58,
shape=GESTURE_HAND_SHAPES.palm_supine, bow=0.024, lift=0.014))
    elif kind == "beckon":
        # Orienting gesture: distal-first lead (head 0ms -> cervical 40ms -> thorax 90ms -> hands 120ms)
        wHead = phasedWindow(uc, 0, dur, 0.24, 0.30) * intensity
        wNeck = phasedWindow(uc, 40, dur, 0.24, 0.30) * intensity
        wThorax = phasedWindow(uc, 90, dur, 0.24, 0.30) * intensity
        wHandDom = phasedWindow(uc, 120, dur, 0.28, 0.30) * intensity

        targetYaw = clamp(opts.targetYaw, -0.45, 0.45) if not nil(opts.targetYaw) else domSide * 0.12
        curlWave = smoothTrap(uc, 0.24, 0.34, 0.70, 0.82) * (0.5 - 0.5 * math.cos(tau * 2.0 * clamp((uc - 0.24) / 0.58,
            0, 1)))

        dSpinePitch = 0.045 * wThorax
        dSpineYaw = targetYaw * 0.28 * wThorax
        dCervYaw = targetYaw * 0.24 * wNeck
        dHeadYaw = targetYaw * 0.48 * wHead
        dHeadPitch = (-0.045 + 0.035 * curlWave) * wHead
        dHeadRoll = -domSide * 0.05 * wHead

        # Supinated palm inviting inward
        put(handGoal, dom, Obj(w=wHandDom, pos=rootPoint(r, domSide * 0.195 * figure.build * s,
            basePose.hips.dy + (0.295 + 0.015 * curlWave) * s, (basePose.hips.dz or 0) + (0.355 - 0.045 * curlWave)
            * s), swivel=-0.56, roll=-2.62,
shape=blendHandShape(GESTURE_HAND_SHAPES.beckon_open, GESTURE_HAND_SHAPES.beckon_curl,
    curlWave), bow=0.032, lift=0.020))
    elif kind == "dismiss":
        wHead = phasedWindow(uc, 0, dur, 0.24, 0.30) * intensity
        wThorax = phasedWindow(uc, 50, dur, 0.26, 0.30) * intensity
        wHandDom = phasedWindow(uc, 90, dur, 0.28, 0.30) * intensity

        # Sweep outward from near midline across to lateral dismiss point
        sweep = glide(0.24, 0.72, uc)
        waveX = domSide * lerp(0.11, 0.365, sweep) * figure.build * s
        waveY = basePose.hips.dy + lerp(0.275, 0.215, sweep) * s + 0.022 * s * math.sin(pi * sweep)
        waveZ = (basePose.hips.dz or 0) + lerp(0.29, 0.25, sweep) * s

        dSpineYaw = -domSide * 0.075 * wThorax
        dSpineRoll = -domSide * 0.025 * wThorax
        dHeadYaw = -domSide * 0.16 * wHead
        dHeadPitch = -0.055 * wHead
        dHeadRoll = domSide * 0.05 * wHead
        put(shElev, nonDom, -0.008 * s * wThorax)

        # Backhand/palm angled outward & down
        put(handGoal, dom, Obj(w=wHandDom, pos=rootPoint(r, waveX, waveY, waveZ), swivel=-0.54, roll=-0.35,
shape=GESTURE_HAND_SHAPES.dismiss_flat, bow=0.024, lift=0.016))

    # Apply pelvis, chest, spine, head updates
    out.hips.dx = (basePose.hips.dx or 0) + dHipDx
    out.hips.dz = (basePose.hips.dz or 0) + dHipDz
    clampHipHeightForFeet(figure, out)

    out.chestLift = (basePose.chestLift or 0) + dChestLift
    out.spine.pitch = (basePose.spine.pitch or 0) + dSpinePitch
    out.spine.yaw = (basePose.spine.yaw or 0) + dSpineYaw
    out.spine.roll = (basePose.spine.roll or 0) + dSpineRoll
    out.head.pitch = (basePose.head.pitch or 0) + dHeadPitch
    out.head.yaw = (basePose.head.yaw or 0) + dHeadYaw
    out.head.roll = (basePose.head.roll or 0) + dHeadRoll

    out.spineDistribution = buildSpineDist(out.spine, basePose, Obj(cervicalAdd=Obj(pitch=dCervPitch, yaw=dCervYaw,
        roll=dCervRoll)))
    out.shoulders = [Obj(elev=(get(get(basePose.shoulders, 0), "elev") or 0) + shElev[0]),
        Obj(elev=(get(get(basePose.shoulders, 1), "elev") or 0) + shElev[1])]

    # Evaluate exact FK before and after torso/head updates so resting standing hands track shoulder displacement
    fkBase = evalPoseFK(figure, basePose)
    fk = evalPoseFK(figure, out)
    yaw = r.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    wRestBody = smoothTrap(uc, 0.0, 0.22, 0.78, 1.0) * intensity

    for i in range(2):
        g = at(handGoal, i)
        fromH = basePose.hands[i]
        side = 1 if i else -1
        sh = fk.shoulderStage[i]
        sh0 = fkBase.shoulderStage[i]
        effFloor = baseFloor(i)

        # Standing ungrounded hands carry naturally with their moving shoulder (zero recoil stretch residual!)
        trackShoulder = not isSeated and nil(deskY) and not fromH.grip
        fromPos = [fromH.pos[0] + (sh.x - sh0.x), fromH.pos[1] + (sh.y - sh0.y),
            fromH.pos[2] + (sh.z - sh0.z)] if trackShoulder else fromH.pos

        if not g:
            restAdj = get(get(clearPlan, "rest"), i)
            if trackShoulder:
                pos = slice_of(fromPos)
                sw = fromH.swivel
                if restAdj and wRestBody > 1e-9:
                    outM = side * restAdj.out * wRestBody
                    fwdM = restAdj.fwd * wRestBody
                    pos[0] += outM * cs + fwdM * sn
                    pos[2] += -outM * sn + fwdM * cs
                    if restAdj.swivelDelta:
                        sw = (default(figure.standingSwivel, -0.72) if nil(sw)
                            else sw) + restAdj.swivelDelta * wRestBody
                out.hands[i] = merge(fromH, pos=pos, swivel=sw, floor=effFloor)
            continue

        adj = get(get(clearPlan, "hands"), i) or None
        wLag = smoothTrap(uc, 0.06, 0.16, 0.84, 0.94) * (1 - g.w) if adj and (adj.lagOut or adj.lagSw) else 0

        if g.w <= 1e-9:
            if trackShoulder:
                pos = slice_of(fromPos)
                sw = fromH.swivel
                if wLag > 1e-9:
                    outM = side * (adj.lagOut or 0) * wLag
                    pos[0] += outM * cs
                    pos[2] += -outM * sn
                    if adj.lagSw:
                        sw = (default(figure.standingSwivel, -0.72) if nil(sw) else sw) + adj.lagSw * wLag
                out.hands[i] = merge(fromH, pos=pos, swivel=sw, floor=effFloor)
            continue

        tgtPos = undefined
        handQuat = None
        handHold = 0

        if get(g, "isBrowTarget"):
            bOut = get(adj, "browOut") or 0
            bDrop = get(adj, "browDrop") or 0
            bFwd = get(adj, "browFwd") or 0
            # Lateral temple/brow point strictly outside skull & hair ellipsoid
            browLocal = _v0.set(side * (0.106 + bOut), 0.022 - bDrop, 0.088 + bFwd)
            browStage = browLocal.clone().applyMatrix4(fk.headStageMat)
            tgtPos = ensureOutsideSkull([browStage.x, browStage.y, browStage.z], figure, fk, (0.016 + bOut * 0.5) * s)
            # Outward normal from skull center to temple point; tilt finger hint slightly outward when clearing hair
            _v1.set(tgtPos[0] - fk.headStagePos.x, tgtPos[1] - fk.headStagePos.y,
                tgtPos[2] - fk.headStagePos.z).normalize()
            _v2.set(0, 1, 0).applyMatrix4(_mBasis.extractRotation(fk.headStageMat)).normalize()
            if get(adj, "browTilt"):
                _v2.addScaledVector(_v1, adj.browTilt).normalize()
            handQuat = buildPalmQuat(_v1, _v2)
            handHold = g.w * 0.55

            # Record exact skull clearance metadata
            clr = skullSignedDistance(_v3.set(tgtPos[0], tgtPos[1], tgtPos[2]), figure, fk)
            contactsMeta = Obj(active=True, kind="grief_sigh_brow", skullClearance=clr, allow=[[figure.name,
                figure.name, "handL" if i else "handR", "head"]])
        else:
            tgtPos = g.pos

        if adj and not get(g, "isBrowTarget") and (adj.out or adj.up or adj.fwd):
            lx = side * adj.out
            tgtPos = [tgtPos[0] + lx * cs + adj.fwd * sn, tgtPos[1] + adj.up, tgtPos[2] - lx * sn + adj.fwd * cs]

        # Keep hand strictly above desk surface when seated at a desk
        if not nil(deskY) and tgtPos[1] < deskY + 0.006 * s:
            tgtPos = [tgtPos[0], deskY + 0.006 * s, tgtPos[2]]

        lagFromPos = [fromPos[0] + side * (adj.lagOut or 0) * wLag * cs, fromPos[1],
            fromPos[2] - side * (adj.lagOut or 0) * wLag * sn] if wLag > 1e-9 else fromPos
        tgtPos = clampHandTargetToReach(tgtPos, sh, d.armReach, 0.88, 0.20)
        blended = blendHandArc(lagFromPos, tgtPos, sh, g.w, s, Obj(bow=default(g.bow if nil(got := get(adj,
            "bow")) else got, 0.025), lift=g.lift or 0.015, rootYaw=yaw, side=side, nearExtended=nearExt))
        if get(g, "isBrowTarget"):
            blended = ensureOutsideSkull(blended, figure, fk, (0.014 + (get(adj, "browOut") or 0) * 0.5) * s)
        if not nil(deskY) and blended[1] < deskY + 0.002 * s:
            blended[1] = deskY + 0.002 * s

        wRoll = clamp(g.wRoll, 0, 1) if not nil(g.wRoll) else g.w
        goalSwivel = adj.swivel if not nil(get(adj, "swivel")) else g.swivel
        baseSw = ((-0.58 if isSeated else default(figure.standingSwivel, -0.72)) if nil(fromH.swivel)
            else fromH.swivel) + (get(adj, "lagSw") or 0) * wLag
        out.hands[i] = merge(fromH, pos=blended, quat=handQuat or fromH.quat, hold=handHold if handQuat else fromH.hold
            or 0, floor=effFloor, swivel=lerp(baseSw, goalSwivel, g.w), roll=lerp((0 if isSeated else -1.32)
            if nil(fromH.roll) else fromH.roll, g.roll, wRoll), shape=blendHandShape(fromH.shape, g.shape, g.w))

    out.contacts = contactsMeta
    return out

def planSoloClearance(figure, basePose, kind, opts):
    """Plans one constant arm swivel (and minimal outward/forward clearance offset if needed) per solo
    gesture act against the figure's measured dressed body outline (`bodyOutlineOf` / `armDepth`)
    and `ARM_POSTURE_LIMITS`. Cached per figure and immutable act parameters so repeated frames
    stay O(1), deterministic, and bit-identical across forward/reverse/shuffled seeks.
    Standard-arm figures that already pass cleanly return `null` (bit-identical to baseline).
    """
    relaxed = isRelaxedArm(figure)
    if not relaxed and not figure.garments:
        return None

    dom = resolveDominantHand(figure, opts)
    intensity = clamp(default(opts.intensity, 1), 0, 1.25)
    isSeated = basePose.hips.dy < figure.dims.hipStand * 0.82
    deskY = opts.deskY if not nil(opts.deskY) and is_finite(opts.deskY) else None
    variant = opts.variant if truthy(opts.variant) else ""
    seed = default(get(figure, "name") if nil(opts.seed) else opts.seed, "gesture")
    targetYaw = fixed(number(opts.targetYaw), 3) if not nil(opts.targetYaw) else ""
    key = join([kind, variant, dom, fixed(intensity, 3), 1 if isSeated else 0, fixed(deskY,
        3) if not nil(deskY) else "", fixed(basePose.hips.dy, 4), fixed(basePose.root.yaw or 0, 3),
        fixed(default(figure.standingSwivel, -0.72), 3), 1 if figure.garments else 0, fixed(figure.build, 3),
        fixed(figure.dims.height, 4), seed, targetYaw], "|")

    cache = _soloClearCache.get(figure)
    if not cache:
        cache = Map()
        _soloClearCache.set(figure, cache)
    if cache.has(key):
        return cache.get(key)

    s = figure.dims.scale
    outline = bodyOutlineOf(figure)
    uSamples = at(SOLO_PROBE_U, kind) or [0.25, 0.45, 0.65]
    savedPose = figure.pose
    isBrow = kind == "grief_sigh" and variant == "brow"
    hasGoal = [dom == 0 if kind == "beckon" or kind == "dismiss" or kind == "grief_sigh" else True,
        dom == 1 if kind == "beckon" or kind == "dismiss" or kind == "grief_sigh" else True]

    result = None

    checkHand = relaxed or figure.upperBody == "articulated"
    def probePose(u, plan):
        p = evalSoloGestureCore(figure, basePose, kind, u, opts, plan)
        if not checkHand:
            p.hands[0].shape = HAND_PRESETS.relaxed
            p.hands[1].shape = HAND_PRESETS.relaxed
        return p

    def fn(*_):
        nonlocal result
        # Evaluate raw baseline across all sample phases first (preserves clean standard-arm figures bit-exact).
        def measurePlan(plan, handsToCheck):
            worstBody = [-math.inf, -math.inf]
            worstHead = [-math.inf, -math.inf]
            worstPost = [0, 0]
            for ui in range(len(uSamples)):
                p = probePose(uSamples[ui], plan)
                figure.applyPose(p)
                outline.update(None, Obj(unpressed=True))
                for h in handsToCheck:
                    dB = armDepth(figure, h, Obj(outline=outline, includeHand=checkHand, from06=False, signed=True,
                        skipUpdate=True))
                    if dB > worstBody[h]:
                        put(worstBody, h, dB)
                    if isBrow and h == dom:
                        dH = handHeadDepth(figure, h)
                        if dH > worstHead[h]:
                            put(worstHead, h, dH)
                    pp = evalArmPosturePenalty(figure, h)
                    if pp > worstPost[h]:
                        put(worstPost, h, pp)
            return Obj(worstBody=worstBody, worstHead=worstHead, worstPost=worstPost)

        rawM = measurePlan(None, [0, 1])
        rawOk = all(rawM.worstBody[h] <= 0.001 and rawM.worstHead[h] <= 0.001 and rawM.worstPost[h] <= 1e-6 for h in [0,
            1])
        if not relaxed and rawOk:
            result = None
            return

        plan = Obj(hands=[None, None], rest=[None, None])
        swivelGrid = [0.06, 0.14, 0.22, 0.30, 0.38, 0.48, 0.58, 0.68, -0.02] if relaxed else [-0.56, -0.66, -0.76,
            -0.86, -0.96, -0.46, -0.36]

        # Pre-build a peak outline at the most demanding sample phase to screen candidates quickly,
        # then verify top candidates across all uSamples.
        peakU = uSamples[math.floor(len(uSamples) / 2)]
        peakBase = probePose(peakU, None)
        figure.applyPose(peakBase)
        outline.update(None, Obj(unpressed=True))

        def scoreCandidateAll(h, cand):
            plan.hands[h] = cand
            maxB = -math.inf
            maxH = -math.inf
            maxP = 0
            for ui in range(len(uSamples)):
                p = probePose(uSamples[ui], plan)
                figure.applyPose(p)
                outline.update(None, Obj(unpressed=True))
                dB = armDepth(figure, h, Obj(outline=outline, includeHand=checkHand, from06=False, signed=True,
                    skipUpdate=True))
                if dB > maxB:
                    maxB = dB
                if isBrow and h == dom:
                    dH = handHeadDepth(figure, h)
                    if dH > maxH:
                        maxH = dH
                pp = evalArmPosturePenalty(figure, h)
                if pp > maxP:
                    maxP = pp
            penB = max(0, maxB + 0.0085) * 1400
            penH = max(0, maxH + 0.004) * 1400 if isBrow and h == dom else 0
            disp = (cand.out or 0) * 10 + (cand.fwd or 0) * 8 + abs(cand.up or 0) * 12 + (cand.browOut
                or 0) * 14 + (cand.browDrop or 0) * 10 + (cand.browFwd or 0) * 8 + abs(cand.swivel - (0.14 if relaxed
                else -0.60)) * 0.4
            return Obj(cost=penB + penH + maxP + disp, clean=maxB <= -0.008 and maxH <= -0.003 and maxP <= 1e-5,
                maxB=maxB, maxH=maxH, maxP=maxP)

        for h in range(2):
            if not relaxed and rawM.worstBody[h] <= 0.001 and rawM.worstHead[h] <= 0.001 and rawM.worstPost[h] <= 1e-6:
                continue

            if not at(hasGoal, h):
                # Inactive hanging hand: tiny outward nudge so torso twist/slump never clips the hanging arm.
                bestRest = Obj(out=0, fwd=0, swivelDelta=0)
                bestCost = math.inf
                for outM in [0, 0.012, 0.024, 0.036, 0.050]:
                    for swD in [0, 0.08, 0.18] if relaxed else [0, -0.08]:
                        plan.rest[h] = Obj(out=outM * s, fwd=0, swivelDelta=swD)
                        m = measurePlan(plan, [h])
                        pen = max(0, m.worstBody[h] + 0.0045) * 1400 + m.worstPost[h] + outM * 12 + abs(swD) * 0.6
                        if pen < bestCost:
                            bestCost = pen
                            bestRest = plan.rest[h]
                        if m.worstBody[h] <= -0.0045 and m.worstPost[h] <= 1e-5:
                            break
                plan.rest[h] = bestRest
                continue

            bestCand = Obj(swivel=swivelGrid[0], out=0, up=0, fwd=0)
            bestEval = Obj(cost=math.inf, clean=False)

            if isBrow and h == dom:
                # Brow touch: clear skull + hair AND keep upper-arm flexion <= 73 deg.
                browPresets = [Obj(browOut=0.022, browDrop=0.045, browFwd=0.015, browTilt=0.32, bow=0.075),
                    Obj(browOut=0.032, browDrop=0.055, browFwd=0.024, browTilt=0.36, bow=0.080), Obj(browOut=0.044,
                    browDrop=0.068, browFwd=0.032, browTilt=0.42, bow=0.085), Obj(browOut=0.056, browDrop=0.078,
                    browFwd=0.040, browTilt=0.46, bow=0.090)]
                for bp in browPresets:
                    for sw in swivelGrid:
                        cand = merge(bp, swivel=sw, out=0, up=0, fwd=0)
                        ev = scoreCandidateAll(h, cand)
                        if ev.cost < bestEval.cost:
                            bestEval = ev
                            bestCand = cand
                    if bestEval.clean:
                        break
            else:
                # Stage 1: pure swivel sweep at peakU first, then verify top 3 across all uSamples.
                swScored = []
                for sw in swivelGrid:
                    plan.hands[h] = Obj(swivel=sw, out=0, up=0, fwd=0)
                    p = probePose(peakU, plan)
                    figure.applyPose(p)
                    dB = armDepth(figure, h, Obj(outline=outline, includeHand=checkHand, from06=False, signed=True,
                        skipUpdate=True))
                    pp = evalArmPosturePenalty(figure, h)
                    swScored.append(Obj(sw=sw, score=max(0, dB + 0.005) * 1400 + pp + abs(sw - (0.14 if relaxed
                        else -0.60)) * 0.4))
                swScored.sort(key=lambda a: a.score)
                for k in range(min(3, len(swScored))):
                    cand = Obj(swivel=swScored[k].sw, out=0, up=0, fwd=0)
                    ev = scoreCandidateAll(h, cand)
                    if ev.cost < bestEval.cost:
                        bestEval = ev
                        bestCand = cand
                # Stage 2: if pure swivel still clips dressed trunk/overcoat, search minimal (out, fwd, up, bow) shift.
                if not bestEval.clean:
                    outGrid = [0, 0.025, 0.050, 0.075, 0.105]
                    fwdGrid = [0, 0.025, 0.055, 0.085]
                    topSw = [x.sw for x in swScored[0:3]]
                    if relaxed and not includes(topSw, 0.30):
                        js_push(topSw, 0.30)
                    if relaxed and not includes(topSw, 0.46):
                        js_push(topSw, 0.46)
                    for outM in outGrid:
                        for fwdM in fwdGrid:
                            if outM == 0 and fwdM == 0:
                                continue
                            bow = max(0.035, 0.035 + outM * 0.4)
                            for sw in topSw:
                                cand = Obj(swivel=sw, out=outM * s, up=0, fwd=fwdM * s, bow=bow)
                                ev = scoreCandidateAll(h, cand)
                                if ev.cost < bestEval.cost:
                                    bestEval = ev
                                    bestCand = cand
                        if bestEval.clean:
                            break
                # Stage 3: if lagged arm (g.w ~= 0 during early torso recoil) still clips dressed jacket, add smooth lag clearance
                if not bestEval.clean and relaxed:
                    for lagOut in [0.020, 0.036, 0.052]:
                        for lagSw in [0.14, 0.28, 0.42]:
                            cand = merge(bestCand, lagOut=lagOut * s, lagSw=lagSw)
                            ev = scoreCandidateAll(h, cand)
                            if ev.cost < bestEval.cost:
                                bestEval = ev
                                bestCand = cand
                        if bestEval.clean:
                            break
            plan.hands[h] = bestCand

        result = plan
    restClothes(figure, fn)

    if savedPose:
        figure.applyPose(savedPose)
        figure.root.updateMatrixWorld(True)
    if cache.size > 64:
        cache.clear()
    cache.set(key, result)
    return result

def poseEmotionalGesture(figure, basePose, kind, u, opts=undefined, *_):
    """Evaluates one of the 8 expressive solo emotional gestures without mutating `basePose`.

    @param {object} figure - Figure from `createFigure`
    @param {object} basePose - Source pose (strictly read-only)
    @param {string} kind - One of `EMOTIONAL_GESTURES`
    @param {number} u - Normalized phase in [0, 1] (boundary identity at u <= 0 and u >= 1)
    @param {object} [opts] - `{ intensity, dominantHand, duration, seed, variant, deskY, targetYaw }`
    """
    if opts is undefined:
        opts = Obj()
    if not includes(EMOTIONAL_GESTURES, kind):
        raise RangeError(f"poseEmotionalGesture: unknown gesture kind \"{text(kind)}\"")
    uc = clamp(u if is_finite(u) else 0, 0, 1)
    if uc <= 0 or uc >= 1:
        out = clonePose(basePose)
        out.contacts = Obj(active=False, kind=kind, allow=[])
        return out
    clearPlan = planSoloClearance(figure, basePose, kind, opts)
    return evalSoloGestureCore(figure, basePose, kind, uc, opts, clearPlan)

# Convenience aliases for all 8 emotional gestures
def poseSurprise(figure=undefined, basePose=undefined, u=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return poseEmotionalGesture(figure, basePose, "surprise", u, opts)

def poseAnger(figure=undefined, basePose=undefined, u=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return poseEmotionalGesture(figure, basePose, "anger", u, opts)

def poseRhetoric(figure=undefined, basePose=undefined, u=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return poseEmotionalGesture(figure, basePose, "explain", u, opts)

def poseLaugh(figure=undefined, basePose=undefined, u=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return poseEmotionalGesture(figure, basePose, "laugh", u, opts)

def poseGriefSigh(figure=undefined, basePose=undefined, u=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return poseEmotionalGesture(figure, basePose, "grief_sigh", u, opts)

def poseShrug(figure=undefined, basePose=undefined, u=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return poseEmotionalGesture(figure, basePose, "shrug", u, opts)

def poseBeckon(figure=undefined, basePose=undefined, u=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return poseEmotionalGesture(figure, basePose, "beckon", u, opts)

def poseDismiss(figure=undefined, basePose=undefined, u=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return poseEmotionalGesture(figure, basePose, "dismiss", u, opts)

# ── 2. Interpersonal & Prop Interactions (Zero-Clipping) ─────────────────────
_pairClearCache = Map()
_armSpotsA = Float64Array(64 * 4)
_armSpotsB = Float64Array(64 * 4)
_pArmS = T.Vector3()
_pArmE = T.Vector3()
_pArmW = T.Vector3()

def getPairCacheMap(figA, figB):
    mA = _pairClearCache.get(figA)
    if not mA:
        mA = Map()
        _pairClearCache.set(figA, mA)
    mB = mA.get(figB)
    if not mB:
        mB = Map()
        mA.set(figB, mB)
    return mB

def sampleArmWorldSpots(figure, outline, hand, outBuf, includeShoulder=False):
    """Samples world-space spheres along upper arm (from shoulder/deltoid to elbow), forearm, and hand.
    Uses `outline.upperArmR` / `outline.forearmR` so clothed sleeves match `auditBodies`.
    """
    s = figure.dims.scale
    arm = figure.arms[hand]
    arm.start.getWorldPosition(_pArmS)
    arm.joint.getWorldPosition(_pArmE)
    arm.end.getWorldPosition(_pArmW)
    n = 0
    def push(x=undefined, y=undefined, z=undefined, r=undefined, *_):
        nonlocal n
        o = ((n := n + 1) - 1) * 4
        outBuf[o] = x
        outBuf[o + 1] = y
        outBuf[o + 2] = z
        outBuf[o + 3] = r
    upR = outline.upperArmR[hand]
    loR = outline.forearmR[hand]
    startT = 0.05 if includeShoulder else max(0.32, div(0.10, arm.l1))
    steps = 7 if includeShoulder else 4
    sleevePad = 0.004 if includeShoulder else 0
    for i in range(steps):
        t = lerp(startT, 1.0, div(i, steps - 1))
        ri = upR[0] if t < 0.65 else upR[1] if t < 0.88 else upR[2]
        push(lerp(_pArmS.x, _pArmE.x, t), lerp(_pArmS.y, _pArmE.y, t), lerp(_pArmS.z, _pArmE.z, t), ri * s + sleevePad)
    for i in range(4):
        t = (i + 1) * 0.25
        push(lerp(_pArmE.x, _pArmW.x, t), lerp(_pArmE.y, _pArmW.y, t), lerp(_pArmE.z, _pArmW.z, t),
            loR[i] * s + sleevePad)
    return handSpheresOf(figure, hand, None, outBuf, n, s, 0.004)

def measureArmVsArmDepth(figA, handA, outA, figB, handB, outB, includeShoulderB=False):
    """Exact signed overlap (> 0 inside, < 0 clear) between arm+hand A and arm+hand B in world metres."""
    nA = sampleArmWorldSpots(figA, outA, handA, _armSpotsA, includeShoulderB)
    nB = sampleArmWorldSpots(figB, outB, handB, _armSpotsB, includeShoulderB)
    worst = -math.inf
    for i in irange(nA):
        oa = i * 4
        ax = _armSpotsA[oa]
        ay = _armSpotsA[oa + 1]
        az = _armSpotsA[oa + 2]
        ra = _armSpotsA[oa + 3]
        for j in irange(nB):
            ob = j * 4
            d = ra + _armSpotsB[ob + 3] - math.hypot(ax - _armSpotsB[ob], ay - _armSpotsB[ob + 1],
                az - _armSpotsB[ob + 2])
            if d > worst:
                worst = d
    return worst

def measureArmVsOtherOutline(fig, hand, ownOut, otherOut, sleeveMargin=0):
    """Exact signed depth (> 0 inside, < 0 clear) of `fig`'s arm+hand against another figure's dressed body outline."""
    n = sampleArmWorldSpots(fig, ownOut, hand, _armSpotsA, False)
    worst = -math.inf
    for i in irange(n):
        o = i * 4
        d = otherOut.depthXYZ(_armSpotsA[o], _armSpotsA[o + 1], _armSpotsA[o + 2], _armSpotsA[o + 3] + sleeveMargin)
        if d > worst:
            worst = d
    return worst

def measureTrunkVsTrunkDepth(outA, outB):
    """Samples front/side trunk surface vertices of A against B's outline and B against A's outline."""
    worst = -math.inf
    def check(src, dst=undefined, *_):
        nonlocal worst
        for si in range(js_length(src.solids)):
            s = src.solids[si]
            if not s.nt or s.tag == "thigh" or s.tag == "bend" or s.tag == "shin":
                continue
            if not s.loaded:
                s.load()
            p = s.p
            step = max(1, math.floor(whole(len(p) / 3) / 140)) * 3
            for i in range(0, len(p), step):
                d = dst.depthXYZ(p[i], p[i + 1], p[i + 2], 0)
                if d > worst:
                    worst = d
    check(outA, outB)
    check(outB, outA)
    return worst

def measureHeadVsHeadDepth(figA, figB):
    """Samples head & hair meshes of A against B's head & hair solids (> 0 inside, <= 0 clear)."""
    sA = headSolidsOf(figA)
    sB = headSolidsOf(figB)
    if not len(sA) or not len(sB):
        return -1
    for i in range(len(sA)):
        sA[i].load()
        sA[i].refit()
    for i in range(len(sB)):
        sB[i].load()
        sB[i].refit()
    worst = -1
    def check(srcList, dstList=undefined, *_):
        nonlocal worst
        for a in range(len(srcList)):
            sa = srcList[a]
            p = sa.p
            step = max(1, math.floor(whole(len(p) / 3) / 90)) * 3
            for b in range(len(dstList)):
                sb = dstList[b]
                bx = sb.box
                if sa.box[0] > bx[3] or bx[0] > sa.box[3] or sa.box[1] > bx[4] or bx[1] > sa.box[4] or sa.box[2] > bx[5] or bx[2] > sa.box[5]:
                    continue
                for i in range(0, len(p), step):
                    d = depthAtXYZ(sb, p[i], p[i + 1], p[i + 2])
                    if d > worst:
                        worst = d
    check(sA, sB)
    check(sB, sA)
    return worst

def measureHeadVsOutlineDepth(fig, otherOut):
    """Samples head & hair meshes of `fig` against another figure's dressed body outline (> 0 inside)."""
    solids = headSolidsOf(fig)
    if not len(solids):
        return -1
    worst = -1
    for i in range(len(solids)):
        s = solids[i]
        s.load()
        s.refit()
        p = s.p
        step = max(1, math.floor(whole(len(p) / 3) / 80)) * 3
        for k in range(0, len(p), step):
            d = otherOut.depthXYZ(p[k], p[k + 1], p[k + 2], 0)
            if d > worst:
                worst = d
    return worst

_bvhStack = Int32Array(256)
_bvhPt = Float64Array(3)
_upperArmSolidsCache = Map()

def closestPtOnTriLocal(p, a, b, c, x, y, z):
    ax = p[a]
    ay = at(p, a + 1)
    az = at(p, a + 2)
    bx = p[b]
    by = at(p, b + 1)
    bz = at(p, b + 2)
    cx = p[c]
    cy = at(p, c + 1)
    cz = at(p, c + 2)
    abx = bx - ax
    aby = by - ay
    abz = bz - az
    acx = cx - ax
    acy = cy - ay
    acz = cz - az
    apx = x - ax
    apy = y - ay
    apz = z - az
    d1 = abx * apx + aby * apy + abz * apz
    d2 = acx * apx + acy * apy + acz * apz
    if d1 <= 0 and d2 <= 0:
        _bvhPt[0] = ax
        _bvhPt[1] = ay
        _bvhPt[2] = az
        return
    bpx = x - bx
    bpy = y - by
    bpz = z - bz
    d3 = abx * bpx + aby * bpy + abz * bpz
    d4 = acx * bpx + acy * bpy + acz * bpz
    if d3 >= 0 and d4 <= d3:
        _bvhPt[0] = bx
        _bvhPt[1] = by
        _bvhPt[2] = bz
        return
    vc = d1 * d4 - d3 * d2
    if vc <= 0 and d1 >= 0 and d3 <= 0:
        v_2 = d1 / (got if truthy(got := d1 - d3) else 1)
        _bvhPt[0] = ax + v_2 * abx
        _bvhPt[1] = ay + v_2 * aby
        _bvhPt[2] = az + v_2 * abz
        return
    cpx = x - cx
    cpy = y - cy
    cpz = z - cz
    d5 = abx * cpx + aby * cpy + abz * cpz
    d6 = acx * cpx + acy * cpy + acz * cpz
    if d6 >= 0 and d5 <= d6:
        _bvhPt[0] = cx
        _bvhPt[1] = cy
        _bvhPt[2] = cz
        return
    vb = d5 * d2 - d1 * d6
    if vb <= 0 and d2 >= 0 and d6 <= 0:
        w_2 = d2 / (got_2 if truthy(got_2 := d2 - d6) else 1)
        _bvhPt[0] = ax + w_2 * acx
        _bvhPt[1] = ay + w_2 * acy
        _bvhPt[2] = az + w_2 * acz
        return
    va = d3 * d6 - d5 * d4
    if va <= 0 and d4 - d3 >= 0 and d5 - d6 >= 0:
        w_2 = (d4 - d3) / (got_3 if truthy(got_3 := d4 - d3 + (d5 - d6)) else 1)
        _bvhPt[0] = bx + w_2 * (cx - bx)
        _bvhPt[1] = by + w_2 * (cy - by)
        _bvhPt[2] = bz + w_2 * (cz - bz)
        return
    den = 1 / (got_4 if truthy(got_4 := va + vb + vc) else 1)
    v = vb * den
    w = vc * den
    _bvhPt[0] = ax + abx * v + acx * w
    _bvhPt[1] = ay + aby * v + acy * w
    _bvhPt[2] = az + abz * v + acz * w

def bvhBoxDistSq(bb, node, x, y, z):
    o = 6 * node
    dx = bb[o] - x if x < bb[o] else x - bb[o + 3] if x > bb[o + 3] else 0
    dy = bb[o + 1] - y if y < bb[o + 1] else y - bb[o + 4] if y > bb[o + 4] else 0
    dz = bb[o + 2] - z if z < bb[o + 2] else z - bb[o + 5] if z > bb[o + 5] else 0
    return dx * dx + dy * dy + dz * dz

def nearestDistToSolid(solid, x, y, z):
    if not solid.nt:
        return math.inf
    if not solid.loaded:
        solid.load()
    if solid.fit < 0:
        solid.refit()
    bb, na, nb, nr, order, tri, p, cap = solid.bb, solid.na, solid.nb, solid.nr, solid.order, solid.tri, solid.p, solid.cap
    bestD2 = math.inf
    top = 0
    _bvhStack[(top := top + 1) - 1] = 0
    while top > 0:
        node = _bvhStack[(top := top - 1)]
        if bvhBoxDistSq(bb, node, x, y, z) >= bestD2:
            continue
        right = nr[node]
        if right < 0:
            i = na[node]
            end = nb[node]
            while i < end:
                t = order[i]
                if at(cap, t):
                    i += 1
                    continue
                closestPtOnTriLocal(p, 3 * tri[3 * t], 3 * tri[3 * t + 1], 3 * tri[3 * t + 2], x, y, z)
                dx = _bvhPt[0] - x
                dy = _bvhPt[1] - y
                dz = _bvhPt[2] - z
                d2 = dx * dx + dy * dy + dz * dz
                if d2 < bestD2:
                    bestD2 = d2
                i += 1
            continue
        left = node + 1
        dl = bvhBoxDistSq(bb, left, x, y, z)
        dr = bvhBoxDistSq(bb, right, x, y, z)
        if dl < dr:
            if dr < bestD2:
                _bvhStack[(top := top + 1) - 1] = right
            if dl < bestD2:
                _bvhStack[(top := top + 1) - 1] = left
        else:
            if dl < bestD2:
                _bvhStack[(top := top + 1) - 1] = left
            if dr < bestD2:
                _bvhStack[(top := top + 1) - 1] = right
    return math.sqrt(bestD2)

def shoulderSolidsOf(figure, hand):
    """Caches closed solids for a figure's upper-arm / shoulder sleeve meshes (`hand` 0=R, 1=L)."""
    pair = _upperArmSolidsCache.get(figure)
    if not pair:
        pair = [None, None]
        _upperArmSolidsCache.set(figure, pair)
    if at(pair, hand):
        return pair[hand]
    partName = "upperarmL" if hand else "upperarmR"
    solids = []
    try:
        parts = bodyPartsOf(figure, Obj(includeHidden=True))
        found = next((p for p in parts if p.name == partName), undefined)
        if not nil(got := get(found, "solids")) and js_length(got):
            solids = found.solids
    except Error:
        solids = []
    put(pair, hand, solids)
    return solids

def measureHandToOutlineStats(fig, hand, otherOut):
    """Exact signed surface depth (> 0 inside, < 0 outside air gap) of `fig`'s hand spheres against
    another figure's dressed trunk outline (returns `{ maxD, palmGap, tipGap }`).
    """
    n = handSpheresOf(fig, hand, None, _handSpots, 0, fig.dims.scale, 0.004)
    maxD = -math.inf
    tipMaxD = -math.inf
    tipStart = max(0, math.floor(n * 0.45))
    for i in irange(n):
        o = i * 4
        d = otherOut.depthXYZ(_handSpots[o], _handSpots[o + 1], _handSpots[o + 2], _handSpots[o + 3])
        if d > maxD:
            maxD = d
        if i >= tipStart and d > tipMaxD:
            tipMaxD = d
    return Obj(maxD=maxD, palmGap=max(0, -maxD), tipGap=max(0, -tipMaxD))

def measureHandToShoulderStats(giver, handG, receiver, targetShIdx, outR):
    """Exact signed depth (> 0 inside, < 0 outside air gap) of `giver`'s hand spheres against
    `receiver`'s dressed target shoulder (`upperarm`) AND trunk outline.
    """
    solids = shoulderSolidsOf(receiver, targetShIdx)
    receiver.root.updateMatrixWorld(True)
    for i in range(len(solids)):
        solids[i].load()
        solids[i].refit()
    n = handSpheresOf(giver, handG, None, _handSpots, 0, giver.dims.scale, 0.004)
    maxD = -math.inf
    tipMaxD = -math.inf
    tipStart = max(0, math.floor(n * 0.45))
    for i in irange(n):
        o = i * 4
        x = _handSpots[o]
        y = _handSpots[o + 1]
        z = _handSpots[o + 2]
        r = _handSpots[o + 3]
        dBest = outR.depthXYZ(x, y, z, r)
        for si in range(len(solids)):
            s = solids[si]
            dIn = depthAtXYZ(s, x, y, z)
            dS = dIn + r if dIn > 0 else r - nearestDistToSolid(s, x, y, z)
            if dS > dBest:
                dBest = dS
        if dBest > maxD:
            maxD = dBest
        if i >= tipStart and dBest > tipMaxD:
            tipMaxD = dBest
    return Obj(maxD=maxD, palmGap=max(0, -maxD), tipGap=max(0, -tipMaxD))

def findBackSurfaceLocal(partnerFK, partnerOut, localY, sideOnPartner, theta):
    """Bisects along the outward dorsal ray `(sideOnPartner * sin(theta), localY, -cos(theta))` in
    `partnerFK.thoraxStageMat` to locate the exact dressed back surface point & outward normal.
    """
    def rayAt(th):
        dx = sideOnPartner * math.sin(th)
        dz = -math.cos(th)
        lo = 0.04
        hi = 0.34
        for k in range(12):
            mid = 0.5 * (lo + hi)
            _v0.set(dx * mid, localY, dz * mid).applyMatrix4(partnerFK.thoraxStageMat)
            if partnerOut.depthXYZ(_v0.x, _v0.y, _v0.z, 0) > 0:
                lo = mid
            else:
                hi = mid
        r = 0.5 * (lo + hi)
        return [dx * r, localY, dz * r]
    pt = rayAt(theta)
    p0 = rayAt(max(0.15, theta - 0.10))
    p1 = rayAt(min(1.30, theta + 0.10))
    tx = p1[0] - p0[0]
    tz = p1[2] - p0[2]
    # Outward normal in XZ perpendicular to tangent (oriented toward -Z / dorsal back)
    nx = -tz
    nz = tx
    if nx * math.sin(theta) * sideOnPartner + nz * -math.cos(theta) < 0:
        nx = -nx
        nz = -nz
    nl = got if truthy(got := math.hypot(nx, nz)) else 1
    return Obj(backLocal=pt, backNormLocal=[nx / nl, 0, nz / nl])

def resolvePartnerBackPoint(myShoulder, partnerFig, partnerFK, localY, sideOnPartner, padMeters, maxReach):
    """Helper: point on partner's back torso ellipse at height `localY` and lateral `localX`
    pushed outward by `padMeters` along the back-side surface normal, automatically sliding
    along the outside ellipse contour if needed to remain cleanly inside `maxReach`.
    """
    sP = partnerFig.dims.scale
    aX = TORSO_AX * partnerFig.build + div(padMeters, sP)
    aZ = TORSO_AZ + div(padMeters, sP)
    minMidlineX = div(max(0.068, 0.074 * sP), sP)  # Strictly >= 6 cm from spine midline

    # Continuous search along the outside ellipse contour (strictly >= 6 cm from spine midline)
    # with 10-step bisection at the reachability boundary so backPt never teleports across frames!
    def evalAtTheta(th):
        lx = sideOnPartner * aX * math.sin(th)
        lz = -aZ * math.cos(th)
        _v0.set(lx, localY, lz).applyMatrix4(partnerFK.thoraxStageMat)
        return _v0.distanceTo(myShoulder)
    thetaStart = math.asin(clamp(div(minMidlineX, aX), 0.25, 0.85))
    thetaEnd = pi * 0.56  # Up to flank
    if evalAtTheta(thetaStart) <= maxReach:
        return [_v0.x, _v0.y, _v0.z]
    prevTh = thetaStart
    bestTh = thetaStart
    bestDist = math.inf
    hitLo = None
    hitHi = None
    for k in range(1, 12 + 1):
        th = lerp(thetaStart, thetaEnd, div(k, 12))
        d = evalAtTheta(th)
        if d < bestDist:
            bestDist = d
            bestTh = th
        if d <= maxReach:
            hitLo = prevTh
            hitHi = th
            break
        prevTh = th
    if not nil(hitLo):
        lo = hitLo
        hi = hitHi
        for s in range(10):
            mid = 0.5 * (lo + hi)
            if evalAtTheta(mid) <= maxReach:
                hi = mid
            else:
                lo = mid
        evalAtTheta(hi)
        return [_v0.x, _v0.y, _v0.z]
    evalAtTheta(bestTh)
    return clampHandTargetToReach([_v0.x, _v0.y, _v0.z], myShoulder, maxReach / 0.90, 0.90, 0.20)

def hugPhaseWeights(uc, opts=undefined):
    if opts is undefined:
        opts = Obj()
    # 5-beat natural flow: approach -> first contact -> press -> configurable hold (default 3.0 s) -> staged release (heads -> torsos -> hands outward)
    holdDur = max(0.6, default(opts.holdDuration, 3.0))
    appDur = 1.05
    pressDur = 0.65
    relDur = 1.85
    totalDur = max(2.6, default(opts.duration, appDur + pressDur + holdDur + relDur))

    # Keep u = 0.50 strictly inside the full hold plateau while giving arms generous C2 ramps
    uPressEnd = clamp((appDur + pressDur) / totalDur, 0.30, 0.36)
    uHoldEnd = clamp(1 - relDur / totalDur, 0.62, 0.66)

    # Staged release beats over [uHoldEnd, 1.0]:
    # 1. Heads lift back for eye contact first
    # 2. Torsos ease apart
    # 3. Hands linger slightly, then open outward and drop smoothly to rest
    relHeadEnd = lerp(uHoldEnd, 1.0, 0.65)
    relTorsoStart = lerp(uHoldEnd, 1.0, 0.04)
    relTorsoEnd = lerp(uHoldEnd, 1.0, 0.86)
    relArmsStart = lerp(uHoldEnd, 1.0, 0.08)

    wHead = smoothTrap(uc, 0.0, uPressEnd * 0.90, uHoldEnd, relHeadEnd)
    wBody = smoothTrap(uc, 0.02, uPressEnd, relTorsoStart, relTorsoEnd)
    # Real-life over-under transit separation: over-arm rises slightly earlier & wider, under-arm enters just underneath and leaves first!
    wArmsOver = smoothTrap(uc, 0.0, uPressEnd * 0.94, relArmsStart, 1.0)
    wArmsUnder = smoothTrap(uc, 0.07, min(0.42, uPressEnd + 0.04), max(uHoldEnd, relArmsStart - 0.04), 0.93)
    wHold = smoothTrap(uc, uPressEnd * 0.94, min(0.46, uPressEnd + 0.07), uHoldEnd - 0.03, min(1.0, uHoldEnd + 0.05))
    return Obj(wHead=wHead, wBody=wBody, wArms=wArmsOver, wArmsOver=wArmsOver, wArmsUnder=wArmsUnder, wHold=wHold,
        uPressEnd=uPressEnd, uHoldEnd=uHoldEnd, totalDur=totalDur, holdDur=holdDur)

def evalHugCore(figureA, figureB, baseA, baseB, uc, opts, hugPlan):
    poseA = clonePose(baseA)
    poseB = clonePose(baseB)
    sA = figureA.dims.scale
    sB = figureB.dims.scale
    torsoDepthA = TORSO_AZ * sA
    torsoDepthB = TORSO_AZ * sB
    minChestReq = torsoDepthA + torsoDepthB + 0.015
    headR_A = HEAD_MEAN_R * sA
    headR_B = HEAD_MEAN_R * sB
    minHeadReq = headR_A + headR_B + 0.010

    headSide = 1 if default(opts.headSide, 1) >= 0 else -1
    beats = hugPhaseWeights(uc, opts)
    wHead, wBody, wArmsOver, wArmsUnder, wHold = beats.wHead, beats.wBody, beats.wArmsOver, beats.wArmsUnder, beats.wHold

    dirX = baseB.root.x - baseA.root.x
    dirZ = baseB.root.z - baseA.root.z
    dist0 = math.hypot(dirX, dirZ)
    if dist0 > 1e-4:
        dirX /= dist0
        dirZ /= dist0
    else:
        dirX = math.sin(baseA.root.yaw or 0)
        dirZ = math.cos(baseA.root.yaw or 0)

    hA = figureA.dims.height
    hB = figureB.dims.height
    dh = hA - hB
    heightAsym = abs(dh) > 0.08
    breathSync = 0.008 * math.sin(tau * 1.4 * uc) * wHold

    # Over-under arm tiering decided once and kept!
    forceDiag = opts.wrap == "diagonal"
    wrapA = (["over", "over"] if dh > 0 else ["under", "under"]) if not forceDiag and heightAsym else ["over", "under"]
    wrapB = (["over", "over"] if dh < 0 else ["under", "under"]) if not forceDiag and heightAsym else ["over", "under"]

    targetChestClear = minChestReq + 0.006 + (get(hugPlan, "extraChestGap") or 0)
    desiredCloseTotal = max(0, dist0 - (targetChestClear + 0.035))
    perPartnerAdvance = clamp(desiredCloseTotal * 0.5, 0, 0.16)

    extraTallLeanA = clamp(dh * 0.45, 0, 0.18) if heightAsym and dh > 0 else 0
    extraTallLeanB = clamp(-dh * 0.45, 0, 0.18) if heightAsym and dh < 0 else 0
    isSeatedA = baseA.hips.dy < figureA.dims.hipStand * 0.82
    isSeatedB = baseB.hips.dy < figureB.dims.hipStand * 0.82

    def applyTorsoAndHead(wB, wH, leanScale, headRollBoost, extraRecoil=undefined):
        if extraRecoil is undefined:
            extraRecoil = 0
        ls = leanScale * wB
        advA = perPartnerAdvance * ls
        advB = perPartnerAdvance * ls

        hipDzA = (clamp(advA * 0.25, -0.02, 0.025 * sA) if isSeatedA else clamp(advA * 0.35, -0.035 * sA,
            0.048 * sA)) - extraRecoil * wB
        hipDzB = (clamp(advB * 0.25, -0.02, 0.025 * sB) if isSeatedB else clamp(advB * 0.35, -0.035 * sB,
            0.048 * sB)) - extraRecoil * wB

        poseA.hips.dx = baseA.hips.dx or 0
        poseA.hips.dz = (baseA.hips.dz or 0) + hipDzA
        poseA.hips.dy = baseA.hips.dy - (clamp(dh * 0.18, 0, 0.075) * wB if heightAsym and dh > 0 and not isSeatedA
            else 0)
        clampHipHeightForFeet(figureA, poseA)

        poseB.hips.dx = baseB.hips.dx or 0
        poseB.hips.dz = (baseB.hips.dz or 0) + hipDzB
        poseB.hips.dy = baseB.hips.dy - (clamp(-dh * 0.18, 0, 0.075) * wB if heightAsym and dh < 0 and not isSeatedB
            else 0)
        clampHipHeightForFeet(figureB, poseB)

        pitchA = clamp(0.10 + advA * 1.15 + extraTallLeanA, 0.04, 0.34) * ls
        pitchB = clamp(0.10 + advB * 1.15 + extraTallLeanB, 0.04, 0.34) * ls

        idealYawA = math.atan2(dirX, dirZ)
        idealYawB = math.atan2(-float(dirX), -float(dirZ))
        yawAlignA = clamp(wrapAngle(idealYawA - (baseA.root.yaw or 0)), -0.35, 0.35) * wB
        yawAlignB = clamp(wrapAngle(idealYawB - (baseB.root.yaw or 0)), -0.35, 0.35) * wB

        # Opposite-side head offset (heads slip cleanly past opposite shoulders, returning first during release)
        headYawMag = (0.42 + (get(hugPlan, "extraHeadYaw") or 0)) * headSide * wH
        headRollMag = (0.14 + headRollBoost) * headSide * wH
        spineRollMag = (0.045 + headRollBoost * 0.35) * headSide * wB

        poseA.chestLift = (baseA.chestLift or 0) + breathSync * sA
        poseB.chestLift = (baseB.chestLift or 0) + breathSync * sB

        poseA.spine.pitch = (baseA.spine.pitch or 0) + pitchA
        poseA.spine.yaw = (baseA.spine.yaw or 0) + yawAlignA
        poseA.spine.roll = (baseA.spine.roll or 0) + spineRollMag
        poseA.head.pitch = (baseA.head.pitch or 0) + (0.08 if heightAsym and dh > 0 else -0.02) * wH
        poseA.head.yaw = (baseA.head.yaw or 0) + headYawMag
        poseA.head.roll = (baseA.head.roll or 0) + headRollMag
        poseA.spineDistribution = buildSpineDist(poseA.spine, baseA)

        poseB.spine.pitch = (baseB.spine.pitch or 0) + pitchB
        poseB.spine.yaw = (baseB.spine.yaw or 0) + yawAlignB
        poseB.spine.roll = (baseB.spine.roll or 0) + spineRollMag
        poseB.head.pitch = (baseB.head.pitch or 0) + (0.08 if heightAsym and dh < 0 else -0.02) * wH
        poseB.head.yaw = (baseB.head.yaw or 0) + headYawMag
        poseB.head.roll = (baseB.head.roll or 0) + headRollMag
        poseB.spineDistribution = buildSpineDist(poseB.spine, baseB)

        if hugPlan:
            # Natural scapulothoracic rhythm: over-arm shoulder elevates slightly while under-arm shoulder drops
            poseA.shoulders = [Obj(elev=(get(get(baseA.shoulders, 0), "elev") or 0) + (0.034 if at(wrapA,
                0) == "over" else -0.014) * sA * wB), Obj(elev=(get(get(baseA.shoulders, 1),
                "elev") or 0) + (0.034 if at(wrapA, 1) == "over" else -0.014) * sA * wB)]
            poseB.shoulders = [Obj(elev=(get(get(baseB.shoulders, 0), "elev") or 0) + (0.034 if at(wrapB,
                0) == "over" else -0.014) * sB * wB), Obj(elev=(get(get(baseB.shoulders, 1),
                "elev") or 0) + (0.034 if at(wrapB, 1) == "over" else -0.014) * sB * wB)]

    leanScale = 1.0
    headRollBoost = get(hugPlan, "extraHeadRoll") or 0.0
    extraRecoil = get(hugPlan, "extraRecoil") or 0.0
    fkBaseA = evalPoseFK(figureA, baseA)
    fkBaseB = evalPoseFK(figureB, baseB)
    fkA = evalPoseFK(figureA, poseA)
    fkB = evalPoseFK(figureB, poseB)

    def checkPeak(ls, hrb, rec=undefined):
        if rec is undefined:
            rec = 0
        applyTorsoAndHead(1.0, 1.0, ls, hrb, rec)
        evalPoseFK(figureA, poseA, fkA)
        evalPoseFK(figureB, poseB, fkB)
        cXZ = math.hypot(fkB.chestStagePos.x - fkA.chestStagePos.x, fkB.chestStagePos.z - fkA.chestStagePos.z)
        hD = fkA.headStagePos.distanceTo(fkB.headStagePos)
        return Obj(cXZ=cXZ, hD=hD)

    pk = checkPeak(leanScale, headRollBoost, extraRecoil)
    if pk.cXZ < targetChestClear:
        lo = 0
        hi = 1
        for k in range(10):
            mid = 0.5 * (lo + hi)
            if checkPeak(mid, headRollBoost, extraRecoil).cXZ >= targetChestClear:
                lo = mid
            else:
                hi = mid
        leanScale = lo
        pk = checkPeak(leanScale, headRollBoost, extraRecoil)
        if pk.cXZ < targetChestClear:
            extraRecoil += (targetChestClear - pk.cXZ) * 0.55
            pk = checkPeak(leanScale, headRollBoost, extraRecoil)
    if pk.hD < minHeadReq + 0.005:
        lo = 0
        hi = 1
        for k in range(10):
            mid = 0.5 * (lo + hi)
            res = checkPeak(leanScale * (1 - 0.55 * mid), headRollBoost + 0.24 * mid, extraRecoil)
            if res.hD >= minHeadReq + 0.005 and res.cXZ >= targetChestClear:
                hi = mid
            else:
                lo = mid
        leanScale = leanScale * (1 - 0.55 * hi)
        headRollBoost += 0.24 * hi

    applyTorsoAndHead(1.0, 1.0, leanScale, headRollBoost, extraRecoil)
    peakFKA = evalPoseFK(figureA, poseA)
    peakFKB = evalPoseFK(figureB, poseB)

    applyTorsoAndHead(wBody, wHead, leanScale, headRollBoost, extraRecoil)
    evalPoseFK(figureA, poseA, fkA)
    evalPoseFK(figureB, poseB, fkB)
    chestXZ = math.hypot(fkB.chestStagePos.x - fkA.chestStagePos.x, fkB.chestStagePos.z - fkA.chestStagePos.z)
    headDist = fkA.headStagePos.distanceTo(fkB.headStagePos)

    patHoldU = clamp((uc - beats.uPressEnd) / max(0.1, beats.uHoldEnd - beats.uPressEnd), 0, 1)
    patLift = wHold * (0.003 if hugPlan else 0.012) * (0.5 - 0.5 * math.cos(tau * 2.0 * patHoldU))

    minElbowQ = math.inf

    def solvePartnerArms(meFig, myBase, myPose, myBaseFK, myPeakFK, myFK, myWrap, partnerFig, partnerPeakFK, partnerFK,
            isA):
        nonlocal minElbowQ
        sMe = meFig.dims.scale
        isSeatedMe = myBase.hips.dy < meFig.dims.hipStand * 0.82
        nearExtMe = not isSeatedMe
        relaxedMe = isRelaxedArm(meFig)
        armPlans = get(hugPlan, "armsA") if isA else get(hugPlan, "armsB")

        for i in range(2):
            side = 1 if i else -1
            fromH = myBase.hands[i]
            sh = myFK.shoulderStage[i]
            sh0 = myBaseFK.shoulderStage[i]
            isOver = at(myWrap, i) == "over"
            wArmI = (wArmsOver if isOver else wArmsUnder) if hugPlan else wArmsOver
            sideOnPartner = -side
            ap = get(armPlans, i) or None

            # Distinct vertical tiers: over-arm rides high over shoulder/scapula, under-arm sweeps low around waist
            localY = (0.24 if isOver else -0.02) if nil(got := get(ap, "localY")) else got
            extraPat = patLift if isA and i == 0 else 0
            basePad = default(get(ap, "padM"), 0.024 * sMe)
            padM = basePad + extraPat

            backPt = undefined
            palmQuat = undefined

            if get(ap, "backLocal") and get(ap, "backNormLocal"):
                # Exact dressed-back contact placement: palm center flush on partner's back, fingers wrapping medially!
                _v0.set(ap.backNormLocal[0], ap.backNormLocal[1],
                    ap.backNormLocal[2]).transformDirection(partnerFK.thoraxStageMat).normalize()
                _v2.crossVectors(_vUp, _v0).multiplyScalar(-side).addScaledVector(_vUp, -0.18 if isOver else 0.12)
                _v2.addScaledVector(_v0, -_v2.dot(_v0)).normalize()
                # Slight inward curve toward spine so fingertips hug the convex back flat rather than poking out
                _v0.addScaledVector(_v2, 0.14).normalize()
                _v2.addScaledVector(_v0, -_v2.dot(_v0)).normalize()
                palmQuat = buildPalmQuat(_v0, _v2)

                offN = default(ap.palmOff, 0.015) + extraPat
                palmShift = 0.040 * sMe
                _v1.set(ap.backLocal[0], ap.backLocal[1],
                    ap.backLocal[2]).applyMatrix4(partnerFK.thoraxStageMat).addScaledVector(_v0,
                    offN).addScaledVector(_v2, -palmShift)
                backPt = clampHandTargetToReach([_v1.x, _v1.y, _v1.z], sh, meFig.dims.armReach, 0.945, 0.20)
            else:
                backPt = resolvePartnerBackPoint(sh, partnerFig, partnerFK, localY, sideOnPartner, padM,
                    meFig.dims.armReach * 0.90)

            targetSwivel = undefined
            if not nil(get(ap, "swivel")):
                targetSwivel = ap.swivel
            else:
                peakBackPt = resolvePartnerBackPoint(myPeakFK.shoulderStage[i], partnerFig, partnerPeakFK, localY,
                    sideOnPartner, basePad, meFig.dims.armReach * 0.90)
                peakNomSwivel = (0.42 if isOver else 0.22) if relaxedMe else -0.95 if isOver else -0.78
                peakSwRes = bisectElbowSwivelOutsideTorso(meFig, myPeakFK, i, peakBackPt, peakNomSwivel, -1.55,
                    GESTURE_HAND_SHAPES.back_rest, fromH.floor, partnerFig, partnerPeakFK, Obj(armPad=0.044,
                    targetQ=1.04, maxOutwardDelta=1.25))
                targetSwivel = peakSwRes.swivel

            fromPos = [fromH.pos[0] + (sh.x - sh0.x), fromH.pos[1] + (sh.y - sh0.y),
                fromH.pos[2] + (sh.z - sh0.z)] if nearExtMe else fromH.pos

            # Open-arm anticipation & wide curved embrace arc separating over vs under tiers in transit!
            handPos = blendHandArc(fromPos, backPt, sh, wArmI, sMe, Obj(bow=(0.16 if isOver else 0.14)
                if nil(got_2 := get(ap, "bow")) else got_2, lift=(0.12 if isOver else -0.01) if nil(got_3 := get(ap,
                "lift")) else got_3, rootYaw=myBase.root.yaw or 0, side=side, nearExtended=nearExtMe,
                maxReach=meFig.dims.armReach * 0.95))

            effSwivel = lerp(default(meFig.standingSwivel, -0.72) if nil(fromH.swivel) else fromH.swivel, targetSwivel,
                wArmI)
            handRoll = lerp(default(fromH.roll, -1.32), -1.55, wArmI)
            handShape = blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.back_rest, wArmI)

            _v3.set(handPos[0], handPos[1], handPos[2]).applyMatrix4(myFK.mInv)
            evalArmSolvedBody(myFK.shoulderBody[i], _v3, myFK.torsoQuat, side, effSwivel, handRoll, handShape, None,
                _v4, None, relaxedMe)
            _v4.applyMatrix4(myFK.mLocal)
            curQ = torsoEllipseRatio(_v4, partnerFig, partnerFK, 0)
            if curQ < minElbowQ:
                minElbowQ = curQ

            if not truthy(palmQuat):
                # Flat palm resting flush on partner's back (+Y_hand outward from partner back)
                _v0.set(handPos[0], handPos[1], handPos[2]).applyMatrix4(partnerFK.thoraxStageInv)
                _v0.y = 0
                if _v0.lengthSq() < 1e-6:
                    _v0.set(0, 0, -1)
                _v0.normalize().transformDirection(partnerFK.thoraxStageMat)
                _v2.crossVectors(_vUp, _v0).multiplyScalar(-side).addScaledVector(_vUp,
                    -0.22 if isOver else 0.18).normalize()
                palmQuat = buildPalmQuat(_v0, _v2)

            myPose.hands[i] = merge(fromH, pos=handPos, quat=palmQuat, hold=glide(0.15, 0.90, wArmI) * 0.92,
                swivel=effSwivel, roll=handRoll, shape=handShape)

    solvePartnerArms(figureA, baseA, poseA, fkBaseA, peakFKA, fkA, wrapA, figureB, peakFKB, fkB, True)
    solvePartnerArms(figureB, baseB, poseB, fkBaseB, peakFKB, fkB, wrapB, figureA, peakFKA, fkA, False)

    allow = [[figureA.name, figureB.name, "handR", "torsoUpper"], [figureA.name, figureB.name, "handL", "torsoUpper"],
        [figureA.name, figureB.name, "handR", "torsoLower"], [figureA.name, figureB.name, "handL", "torsoLower"],
        [figureA.name, figureB.name, "forearmR", "torsoUpper"], [figureA.name, figureB.name, "forearmL", "torsoUpper"],
        [figureA.name, figureB.name, "forearmR", "torsoLower"], [figureA.name, figureB.name, "forearmL", "torsoLower"],
        [figureA.name, figureB.name, "torsoUpper", "handR"], [figureA.name, figureB.name, "torsoUpper", "handL"],
        [figureA.name, figureB.name, "torsoLower", "handR"], [figureA.name, figureB.name, "torsoLower", "handL"]]

    # Explicit <= 10 mm soft hug press accept list for `auditBodies()` (ZERO arm-through-arm allowed!).
    softPressAccept = get(hugPlan, "softPressAccept") or []

    contacts = Obj(active=True, kind="hug", interChestXZ=chestXZ, minChestReq=minChestReq, headDist=headDist,
        minHeadReq=minHeadReq, minElbowEllipseQ=minElbowQ, holdDuration=beats.holdDur, duration=beats.totalDur,
        wrapA=wrapA, wrapB=wrapB, softPressAccept=softPressAccept, allow=allow)
    poseA.contacts = contacts
    poseB.contacts = contacts
    return Obj(poseA=poseA, poseB=poseB, contacts=contacts)

def planHugClearance(figureA, figureB, baseA, baseB, opts):
    """Plans dressed-body, skull/hair, and zero arm-through-arm hug parameters once per figure pair
    and base placement, cached weakly for O(1) seek-safe frame evaluation.
    """
    needsSolve = bool(isRelaxedArm(figureA) or isRelaxedArm(figureB) or get(get(figureA.hands, 0),
        "articulated") or get(get(figureB.hands, 0), "articulated"))
    if not needsSolve:
        return None

    map = getPairCacheMap(figureA, figureB)
    key = join(["hug", fixed(baseA.root.x, 4), fixed(baseA.root.z, 4), fixed(baseA.root.yaw or 0, 3),
        fixed(baseA.hips.dy, 4), fixed(baseB.root.x, 4), fixed(baseB.root.z, 4), fixed(baseB.root.yaw or 0, 3),
        fixed(baseB.hips.dy, 4), 1 if default(opts.headSide, 1) >= 0 else -1, opts.wrap or "",
        fixed(default(opts.holdDuration, 3.0), 2), fixed(default(opts.duration, 0), 2)], "|")
    if map.has(key):
        return map.get(key)

    sA = figureA.dims.scale
    sB = figureB.dims.scale
    dh = figureA.dims.height - figureB.dims.height
    heightAsym = abs(dh) > 0.08
    forceDiag = opts.wrap == "diagonal"
    wrapA = (["over", "over"] if dh > 0 else ["under", "under"]) if not forceDiag and heightAsym else ["over", "under"]
    wrapB = (["over", "over"] if dh < 0 else ["under", "under"]) if not forceDiag and heightAsym else ["over", "under"]

    savedA = figureA.pose
    savedB = figureB.pose
    plan = Obj(extraChestGap=0, extraRecoil=0, extraHeadYaw=0, extraHeadRoll=0, armsA=[None, None], armsB=[None, None],
        softPressAccept=[])

    uProbe = [0.14, 0.23, 0.27, 0.34, 0.50, 0.59, 0.72, 0.838]
    uFast = [0.27, 0.59, 0.838]

    def fn(*_):
        outA = bodyOutlineOf(figureA)
        outB = bodyOutlineOf(figureB)

        # Step 1: Ensure dressed trunks press at most <= 6 mm (strictly inside <= 10 mm soft hug press)
        # and skulls/hair have ZERO penetration against partner head OR trunk at peak u = 0.50!
        for step in range(14):
            r = evalHugCore(figureA, figureB, baseA, baseB, 0.50, opts, plan)
            figureA.applyPose(r.poseA)
            figureB.applyPose(r.poseB)
            outA.update(None, Obj(unpressed=True))
            outB.update(None, Obj(unpressed=True))
            dTrunk = measureTrunkVsTrunkDepth(outA, outB)
            dHead = measureHeadVsHeadDepth(figureA, figureB)
            dHeadTrunk = max(measureHeadVsOutlineDepth(figureA, outB), measureHeadVsOutlineDepth(figureB, outA))
            changed = False
            if dTrunk > 0.005:
                plan.extraChestGap += max(0.008, dTrunk - 0.003)
                changed = True
            if dHead > -0.005 or dHeadTrunk > -0.006:
                if plan.extraHeadRoll < 0.18:
                    plan.extraHeadRoll += 0.035
                if plan.extraHeadYaw < 0.14:
                    plan.extraHeadYaw += 0.025
                plan.extraChestGap += 0.010
                changed = True
            if not changed:
                break

        # Step 2: Sample exact dressed-back surface patches at peak u = 0.50 and initialize over-under tiers
        rPeak0 = evalHugCore(figureA, figureB, baseA, baseB, 0.50, opts, plan)
        figureA.applyPose(rPeak0.poseA)
        figureB.applyPose(rPeak0.poseB)
        outA.update(None, Obj(unpressed=True))
        outB.update(None, Obj(unpressed=True))
        peakFKA = evalPoseFK(figureA, rPeak0.poseA)
        peakFKB = evalPoseFK(figureB, rPeak0.poseB)

        def makeBackPatch(isA, idx, localY, theta):
            side = 1 if idx else -1
            sideOnPartner = -side
            pFK = peakFKB if isA else peakFKA
            pOut = outB if isA else outA
            return findBackSurfaceLocal(pFK, pOut, localY, sideOnPartner, theta)

        def initArm(isA, idx, isOver):
            fig = figureA if isA else figureB
            rel = isRelaxedArm(fig)
            localY = 0.22 if isOver else -0.10
            theta = 0.54 if isOver else 0.60
            surf = makeBackPatch(isA, idx, localY, theta)
            return Obj(swivel=(0.44 if isOver else 0.10) if rel else -0.96 if isOver else -0.70, localY=localY,
                theta=theta, palmOff=0.015, backLocal=surf.backLocal, backNormLocal=surf.backNormLocal,
                bow=0.20 if isOver else 0.14, lift=0.20 if isOver else -0.07)
        for i in range(2):
            plan.armsA[i] = initArm(True, i, at(wrapA, i) == "over")
            plan.armsB[i] = initArm(False, i, at(wrapB, i) == "over")

        # Step 3: Coordinate search per arm against BOTH dressed body outlines + ALL partner arms +
        # exact flush palm-on-back contact (<= 5 mm gap, flat fingertips) + ARM_POSTURE_LIMITS!
        def evalArmSet(isA, idx, cand, phases=undefined):
            if phases is undefined:
                phases = uProbe
            prev = plan.armsA[idx] if isA else plan.armsB[idx]
            if isA:
                plan.armsA[idx] = cand
            else:
                plan.armsB[idx] = cand

            me = figureA if isA else figureB
            other = figureB if isA else figureA
            ownOut = outA if isA else outB
            otherOut = outB if isA else outA

            maxOwn = -math.inf
            maxOther = -math.inf
            maxArmArm = -math.inf
            peakPalmGap = math.inf
            peakTipGap = math.inf
            maxPost = 0
            minQ = math.inf

            for ui in range(len(phases)):
                up = phases[ui]
                r = evalHugCore(figureA, figureB, baseA, baseB, up, opts, plan)
                figureA.applyPose(r.poseA)
                figureB.applyPose(r.poseB)
                outA.update(None, Obj(unpressed=True))
                outB.update(None, Obj(unpressed=True))

                dOwn = armDepth(me, idx, Obj(outline=ownOut, includeHand=True, from06=False, signed=True,
                    skipUpdate=True))
                if dOwn > maxOwn:
                    maxOwn = dOwn

                dOther = measureArmVsOtherOutline(me, idx, ownOut, otherOut, 0.005)
                if dOther > maxOther:
                    maxOther = dOther

                if abs(up - 0.50) < 0.02 or abs(up - 0.59) < 0.02:
                    hs = measureHandToOutlineStats(me, idx, otherOut)
                    if hs.palmGap < peakPalmGap:
                        peakPalmGap = hs.palmGap
                    if hs.tipGap < peakTipGap:
                        peakTipGap = hs.tipGap

                # Check against BOTH partner arms (and own opposite arm!)
                dA0 = measureArmVsArmDepth(me, idx, ownOut, other, 0, otherOut, True)
                dA1 = measureArmVsArmDepth(me, idx, ownOut, other, 1, otherOut, True)
                dSelf = measureArmVsArmDepth(me, idx, ownOut, me, 1 - idx, ownOut, False)
                dAA = max(dA0, dA1, dSelf)
                if dAA > maxArmArm:
                    maxArmArm = dAA

                # Arm posture check: enforce ARM_POSTURE_LIMITS (abduction <= 55, flexion <= 85, zero ELBOW_INSIDE/OUT/BEHIND)
                readArmPosture(me, idx, _postureTmp)
                pp = 0
                if _postureTmp.inside > -0.002:
                    pp += (_postureTmp.inside + 0.002) * 500
                if _postureTmp.drawnIn > 0.42 and _postureTmp.goesOut > 0.22:
                    pp += (_postureTmp.drawnIn - 0.42 + (_postureTmp.goesOut - 0.22)) * 220
                if _postureTmp.abduction > 49.0:
                    pp += (_postureTmp.abduction - 49.0) * 100
                if _postureTmp.flexion > 81.5:
                    pp += (_postureTmp.flexion - 81.5) * 100
                if _postureTmp.behind > 0.22:
                    pp += (_postureTmp.behind - 0.22) * 300
                res = get(at(me.state.hands, idx), "residual") or 0
                if res > 0.0005:
                    pp += (res - 0.0005) * 2000
                if pp > maxPost:
                    maxPost = pp
                if r.contacts.minElbowEllipseQ < minQ:
                    minQ = r.contacts.minElbowEllipseQ

            if isA:
                plan.armsA[idx] = prev
            else:
                plan.armsB[idx] = prev

            if not is_finite(peakPalmGap):
                peakPalmGap = 0
            if not is_finite(peakTipGap):
                peakTipGap = 0

            # Hard requirements:
            # - ZERO arm-through-arm collision (target <= -0.007)
            # - ZERO self-trunk penetration (target <= -0.004)
            # - Soft trunk/arm-on-back press <= 0.008 (strictly inside 10 mm accept)
            # - Flush flat palm on partner's back: palmGap <= 5 mm, tipGap <= 16 mm!
            penAA = max(0, maxArmArm + 0.007) * 45000
            penOwn = max(0, maxOwn + 0.0045) * 25000
            penOther = max(0, maxOther - 0.0065) * 42000
            penPalm = max(0, peakPalmGap - 0.0045) * 38000
            penTip = max(0, peakTipGap - 0.016) * 9000
            penQ = max(0, 1.00 - minQ) * 1500
            styleCost = max(0, cand.theta - 0.65) * 6 + max(0, cand.bow - 0.20) * 8
            cost = penAA + penOwn + penOther + penPalm + penTip + penQ + maxPost + styleCost
            clean = maxArmArm <= -0.006 and maxOwn <= -0.004 and maxOther <= 0.007 and peakPalmGap <= 0.0048 and peakTipGap <= 0.018 and minQ >= 0.995 and maxPost <= 1e-4
            return Obj(cost=cost, clean=clean, maxOwn=maxOwn, maxOther=maxOther, maxArmArm=maxArmArm,
                peakPalmGap=peakPalmGap)

        # Up to 3 alternating rounds so A's arms and B's arms settle cleanly around each other's tiers
        for round in range(3):
            roundWorstAA = -math.inf
            surfCache = Map()
            def getSurf(isA, idx, ly, th):
                k = f"{1 if isA else 0}|{text(idx)}|{fixed(ly, 3)}|{fixed(th, 3)}"
                v = surfCache.get(k)
                if not v:
                    v = makeBackPatch(isA, idx, ly, th)
                    surfCache.set(k, v)
                return v

            for isA in [True, False]:
                me = figureA if isA else figureB
                rel = isRelaxedArm(me)
                wrap = wrapA if isA else wrapB
                swGrid = [-0.06, 0.12, 0.26, 0.38, 0.52, 0.68] if rel else [-0.52, -0.72, -0.92, -1.12, -1.28]

                for idx in range(2):
                    isOver = at(wrap, idx) == "over"
                    bestCand = plan.armsA[idx] if isA else plan.armsB[idx]
                    bestEv = evalArmSet(isA, idx, bestCand, uProbe)
                    if bestEv.clean:
                        roundWorstAA = max(roundWorstAA, bestEv.maxArmArm)
                        continue

                    yGrid = [0.16, 0.21, 0.26] if isOver else [-0.02, -0.07, -0.12]
                    thGrid = [0.34, 0.50, 0.66] if isOver else [0.42, 0.60, 0.78, 0.96]
                    bowGrid = [0.14, 0.20, 0.26] if isOver else [0.14, 0.20, 0.28]
                    liftGrid = [0.14, 0.20, 0.26] if isOver else [-0.06, -0.11]

                    for localY in yGrid:
                        for theta in thGrid:
                            surf = getSurf(isA, idx, localY, theta)
                            for sw in swGrid:
                                # Bisect `palmOff` directly at u = 0.50 so palm sits flush (0..3 mm gap, <= 4 mm press) on dressed back!
                                otherOut = outB if isA else outA
                                meFig = figureA if isA else figureB
                                prevArm = plan.armsA[idx] if isA else plan.armsB[idx]
                                lo = -0.032
                                hi = 0.072
                                baseC = Obj(swivel=sw, localY=localY, theta=theta, palmOff=0.015,
                                    backLocal=surf.backLocal, backNormLocal=surf.backNormLocal, bow=bestCand.bow,
                                    lift=bestCand.lift)
                                for k in range(8):
                                    mid = 0.5 * (lo + hi)
                                    baseC.palmOff = mid
                                    if isA:
                                        plan.armsA[idx] = baseC
                                    else:
                                        plan.armsB[idx] = baseC
                                    rp = evalHugCore(figureA, figureB, baseA, baseB, 0.50, opts, plan)
                                    figureA.applyPose(rp.poseA)
                                    figureB.applyPose(rp.poseB)
                                    otherOut.update(None, Obj(unpressed=True))
                                    hs = measureHandToOutlineStats(meFig, idx, otherOut)
                                    # Target maxD === -0.0010 (1.0 mm crisp flush contact, 0 mm press!)
                                    if hs.maxD > -0.0010:
                                        lo = mid
                                    else:
                                        hi = mid
                                if isA:
                                    plan.armsA[idx] = prevArm
                                else:
                                    plan.armsB[idx] = prevArm
                                cand = merge(baseC, palmOff=hi)
                                evFast = evalArmSet(isA, idx, cand, uFast)
                                if evFast.cost < bestEv.cost + 15:
                                    ev = evalArmSet(isA, idx, cand, uProbe)
                                    if ev.cost < bestEv.cost:
                                        bestEv = ev
                                        bestCand = cand
                            if bestEv.clean:
                                break
                        if bestEv.clean:
                            break
                    if not bestEv.clean:
                        for lift in liftGrid:
                            for bow in bowGrid:
                                cand = merge(bestCand, bow=bow, lift=lift)
                                evFast = evalArmSet(isA, idx, cand, uFast)
                                if evFast.cost < bestEv.cost + 12:
                                    ev = evalArmSet(isA, idx, cand, uProbe)
                                    if ev.cost < bestEv.cost:
                                        bestEv = ev
                                        bestCand = cand
                            if bestEv.clean:
                                break
                    if isA:
                        plan.armsA[idx] = bestCand
                    else:
                        plan.armsB[idx] = bestCand
                    roundWorstAA = max(roundWorstAA, bestEv.maxArmArm)
            if roundWorstAA <= -0.006:
                break
            if round < 2 and roundWorstAA > -0.005:
                plan.extraChestGap += min(0.022, max(0.010, roundWorstAA + 0.012))
                rUp = evalHugCore(figureA, figureB, baseA, baseB, 0.50, opts, plan)
                figureA.applyPose(rUp.poseA)
                figureB.applyPose(rUp.poseB)
                outA.update(None, Obj(unpressed=True))
                outB.update(None, Obj(unpressed=True))
                peakFKA = evalPoseFK(figureA, rUp.poseA)
                peakFKB = evalPoseFK(figureB, rUp.poseB)

        # Standard explicit soft-press accept specification (<= 10 mm trunk/arm-on-back ONLY; NEVER arm-through-arm!)
        nA = figureA.name
        nB = figureB.name
        plan.softPressAccept = freeze_data([freeze_data(Obj({"who": nA, "part": "trunk", "with": f"{text(nB)}.trunk",
            "depth": 0.010, "why": "soft chest-to-chest press during embrace"})), freeze_data(Obj({"who": nA,
            "part": "forearmR", "with": f"{text(nB)}.trunk", "depth": 0.010,
            "why": "soft forearm wrap against partner back during embrace"})), freeze_data(Obj({"who": nA,
            "part": "forearmL", "with": f"{text(nB)}.trunk", "depth": 0.010,
            "why": "soft forearm wrap against partner back during embrace"})), freeze_data(Obj({"who": nA,
            "part": "handR", "with": f"{text(nB)}.trunk", "depth": 0.010,
            "why": "flat palm resting flush on partner back during embrace"})), freeze_data(Obj({"who": nA,
            "part": "handL", "with": f"{text(nB)}.trunk", "depth": 0.010,
            "why": "flat palm resting flush on partner back during embrace"})), freeze_data(Obj({"who": nB,
            "part": "forearmR", "with": f"{text(nA)}.trunk", "depth": 0.010,
            "why": "soft forearm wrap against partner back during embrace"})), freeze_data(Obj({"who": nB,
            "part": "forearmL", "with": f"{text(nA)}.trunk", "depth": 0.010,
            "why": "soft forearm wrap against partner back during embrace"})), freeze_data(Obj({"who": nB,
            "part": "handR", "with": f"{text(nA)}.trunk", "depth": 0.010,
            "why": "flat palm resting flush on partner back during embrace"})), freeze_data(Obj({"who": nB,
            "part": "handL", "with": f"{text(nA)}.trunk", "depth": 0.010,
            "why": "flat palm resting flush on partner back during embrace"}))])
    restClothes([figureA, figureB], fn)

    if savedA:
        figureA.applyPose(savedA)

        figureA.root.updateMatrixWorld(True)
    if savedB:
        figureB.applyPose(savedB)
        figureB.root.updateMatrixWorld(True)

    if map.size > 32:
        map.clear()
    map.set(key, plan)
    return plan

def poseHug(figureA=undefined, figureB=undefined, baseA=undefined, baseB=undefined, u=undefined, opts=undefined, *_):
    """Interpersonal Hug (`poseHug`):
    - Real-life over-under arm tiering (decided once and kept; diagonal for matched height,
      taller over-shoulder / shorter under-arm for asymmetric heights > 8 cm).
    - 5-beat flow: open-arm approach -> first contact -> press -> configurable hold (default 3.0 s)
      -> staged release (heads pull back first, then trunks, then hands outward).
    - Solved against BOTH dressed body outlines and all 4 arms: zero arm-through-arm collision,
      zero skull/hair collision, flat palms flush on partner's back (<= 10 mm soft trunk/back press).
    """
    if opts is undefined:
        opts = Obj()
    uc = clamp(u if is_finite(u) else 0, 0, 1)
    if uc <= 0 or uc >= 1:
        poseA = clonePose(baseA)
        poseB = clonePose(baseB)
        sA = figureA.dims.scale
        sB = figureB.dims.scale
        minChestReq = TORSO_AZ * (sA + sB) + 0.015
        minHeadReq = HEAD_MEAN_R * (sA + sB) + 0.010
        fkA0 = evalPoseFK(figureA, poseA)
        fkB0 = evalPoseFK(figureB, poseB)
        chestXZ = math.hypot(fkB0.chestStagePos.x - fkA0.chestStagePos.x, fkB0.chestStagePos.z - fkA0.chestStagePos.z)
        headDist = fkA0.headStagePos.distanceTo(fkB0.headStagePos)
        beats = hugPhaseWeights(0, opts)
        contacts = Obj(active=False, kind="hug", interChestXZ=chestXZ, minChestReq=minChestReq, headDist=headDist,
            minHeadReq=minHeadReq, holdDuration=beats.holdDur, duration=beats.totalDur, allow=[])
        poseA.contacts = contacts
        poseB.contacts = contacts
        return Obj(poseA=poseA, poseB=poseB, contacts=contacts)
    hugPlan = planHugClearance(figureA, figureB, baseA, baseB, opts)
    return evalHugCore(figureA, figureB, baseA, baseB, uc, opts, hugPlan)

def evalKissCore(figureA, figureB, baseA, baseB, uc, opts, kissPlan):
    poseA = clonePose(baseA)
    poseB = clonePose(baseB)

    sA = figureA.dims.scale
    sB = figureB.dims.scale
    torsoDepthA = TORSO_AZ * sA
    torsoDepthB = TORSO_AZ * sB
    minChestReq = torsoDepthA + torsoDepthB + 0.025
    minSkullReq = 0.100 * (sA + sB)

    # Smooth C2 envelope peaking cleanly at u = 0.60 (hold plateau [0.46, 0.62], generous release [0.62, 1.0])
    wKiss = smoothTrap(uc, 0.0, 0.46, 0.62, 1.0)
    wHands = smoothTrap(uc, 0.0, 0.44, 0.61, 1.0)
    tiltSign = 1 if default(opts.tiltSign, 1) >= 0 else -1

    # Same-sign local yaw (0.25 rad in [0.22, 0.35]) & roll (~14 deg = 0.244 rad) -> opposite world tilts!
    localYaw = clamp(default(opts.headYaw, 0.25) + (get(kissPlan, "extraHeadYaw") or 0), 0.22, 0.35) * tiltSign
    localRoll = (default(opts.headRoll, 14 * pi / 180) + (get(kissPlan, "extraHeadRoll") or 0)) * tiltSign

    dirX = baseB.root.x - baseA.root.x
    dirZ = baseB.root.z - baseA.root.z
    dist0 = math.hypot(dirX, dirZ)
    if dist0 > 1e-4:
        dirX /= dist0
        dirZ /= dist0
    else:
        dirX = math.sin(baseA.root.yaw or 0)
        dirZ = math.cos(baseA.root.yaw or 0)
    rightX = dirZ
    rightZ = -dirX

    idealYawA = math.atan2(dirX, dirZ)
    idealYawB = math.atan2(-float(dirX), -float(dirZ))
    baseAlignA = clamp(wrapAngle(idealYawA - (baseA.root.yaw or 0)), -0.35, 0.35)
    baseAlignB = clamp(wrapAngle(idealYawB - (baseB.root.yaw or 0)), -0.35, 0.35)

    isSeatedA = baseA.hips.dy < figureA.dims.hipStand * 0.82
    isSeatedB = baseB.hips.dy < figureB.dims.hipStand * 0.82

    peakA = clonePose(baseA)
    peakB = clonePose(baseB)
    fkBaseA = evalPoseFK(figureA, baseA)
    fkBaseB = evalPoseFK(figureB, baseB)
    fkA = evalPoseFK(figureA, peakA)
    fkB = evalPoseFK(figureB, peakB)

    hA = figureA.dims.height
    hB = figureB.dims.height
    dh = hA - hB

    spPitchA = clamp(0.14 + max(0, dh) * 0.90, 0.02, 0.56)
    spPitchB = clamp(0.14 + max(0, -dh) * 0.90, 0.02, 0.56)
    hdPitchA = -0.05 if dh > 0.06 else -0.28 if dh < -0.06 else -0.16
    hdPitchB = -0.05 if dh < -0.06 else -0.28 if dh > 0.06 else -0.16
    hipDropA = clamp(dh * 0.42, 0, 0.22 * sA) if not isSeatedA and dh > 0.06 else 0
    hipDropB = clamp(-dh * 0.42, 0, 0.22 * sB) if not isSeatedB and dh < -0.06 else 0
    hipLiftA = 0.008 * sA if not isSeatedA and dh < -0.06 else 0
    hipLiftB = 0.008 * sB if not isSeatedB and dh > 0.06 else 0
    hipDzA = 0.015 * sA if isSeatedA else clamp((dist0 - 0.38) * 0.22, -0.03 * sA, 0.055 * sA)
    hipDzB = 0.015 * sB if isSeatedB else clamp((dist0 - 0.38) * 0.22, -0.03 * sB, 0.055 * sB)
    spYawA = baseAlignA
    spYawB = baseAlignB
    hipDxA = 0
    hipDxB = 0

    def evalPeak():
        peakA.hips.dx = (baseA.hips.dx or 0) + hipDxA
        peakA.hips.dz = (baseA.hips.dz or 0) + hipDzA
        peakA.hips.dy = baseA.hips.dy - hipDropA + hipLiftA
        clampHipHeightForFeet(figureA, peakA)

        peakB.hips.dx = (baseB.hips.dx or 0) + hipDxB
        peakB.hips.dz = (baseB.hips.dz or 0) + hipDzB
        peakB.hips.dy = baseB.hips.dy - hipDropB + hipLiftB
        clampHipHeightForFeet(figureB, peakB)

        peakA.chestLift = (baseA.chestLift or 0) + (0.018 * sA if dh < -0.06 else 0.006 * sA)
        peakB.chestLift = (baseB.chestLift or 0) + (0.018 * sB if dh > 0.06 else 0.006 * sB)

        peakA.spine.pitch = (baseA.spine.pitch or 0) + spPitchA
        peakA.spine.yaw = (baseA.spine.yaw or 0) + spYawA
        peakA.spine.roll = (baseA.spine.roll or 0) + 0.03 * tiltSign
        peakA.head.pitch = (baseA.head.pitch or 0) + hdPitchA
        peakA.head.yaw = (baseA.head.yaw or 0) + localYaw
        peakA.head.roll = (baseA.head.roll or 0) + localRoll
        peakA.spineDistribution = buildSpineDist(peakA.spine, baseA)

        peakB.spine.pitch = (baseB.spine.pitch or 0) + spPitchB
        peakB.spine.yaw = (baseB.spine.yaw or 0) + spYawB
        peakB.spine.roll = (baseB.spine.roll or 0) + 0.03 * tiltSign
        peakB.head.pitch = (baseB.head.pitch or 0) + hdPitchB
        peakB.head.yaw = (baseB.head.yaw or 0) + localYaw
        peakB.head.roll = (baseB.head.roll or 0) + localRoll
        peakB.spineDistribution = buildSpineDist(peakB.spine, baseB)

        evalPoseFK(figureA, peakA, fkA)
        evalPoseFK(figureB, peakB, fkB)

    chestTarget = minChestReq + 0.005 + (get(kissPlan, "extraChestGap") or 0)
    for it in range(16):
        evalPeak()
        diffX = fkB.lipStagePos.x - fkA.lipStagePos.x
        diffY = fkB.lipStagePos.y - fkA.lipStagePos.y
        diffZ = fkB.lipStagePos.z - fkA.lipStagePos.z
        errAlong = diffX * dirX + diffZ * dirZ
        errLat = diffX * rightX + diffZ * rightZ

        if abs(diffY) > 0.0004:
            if diffY > 0:
                if not isSeatedB and hipDropB < 0.25 * sB:
                    hipDropB = clamp(hipDropB + diffY * 0.72, 0, 0.25 * sB)
                hdPitchA = clamp(hdPitchA - diffY * 1.1, -0.38, 0.12)
                hdPitchB = clamp(hdPitchB + diffY * 0.75, -0.32, 0.18)
                if abs(diffY) > 0.015:
                    spPitchB = clamp(spPitchB + diffY * 0.55, -0.06, 0.62)
            else:
                ady = -diffY
                if not isSeatedA and hipDropA < 0.25 * sA:
                    hipDropA = clamp(hipDropA + ady * 0.72, 0, 0.25 * sA)
                hdPitchB = clamp(hdPitchB - ady * 1.1, -0.38, 0.12)
                hdPitchA = clamp(hdPitchA + ady * 0.75, -0.32, 0.18)
                if ady > 0.015:
                    spPitchA = clamp(spPitchA + ady * 0.55, -0.06, 0.62)

        curChestXZ = math.hypot(fkB.chestStagePos.x - fkA.chestStagePos.x, fkB.chestStagePos.z - fkA.chestStagePos.z)
        if curChestXZ < chestTarget:
            pushBack = (chestTarget - curChestXZ) * 0.55
            hipDzA = clamp(hipDzA - pushBack, -0.06 * sA, 0.06 * sA)
            hipDzB = clamp(hipDzB - pushBack, -0.06 * sB, 0.06 * sB)
        if abs(errAlong) > 0.0004:
            dPitch = clamp(errAlong * 0.62, -0.08, 0.08)
            spPitchA = clamp(spPitchA + dPitch, -0.08, 0.62)
            spPitchB = clamp(spPitchB + dPitch, -0.08, 0.62)
            hdPitchA = clamp(hdPitchA - dPitch * 0.55, -0.38, 0.16)
            hdPitchB = clamp(hdPitchB - dPitch * 0.55, -0.38, 0.16)
            if errAlong > 0.015 and curChestXZ > chestTarget + 0.025:
                dHip = clamp(errAlong * 0.18, 0, 0.02)
                if not isSeatedA:
                    hipDzA = clamp(hipDzA + dHip, -0.06 * sA, 0.065 * sA)
                if not isSeatedB:
                    hipDzB = clamp(hipDzB + dHip, -0.06 * sB, 0.065 * sB)
            elif errAlong < -0.005:
                dHip = clamp(-errAlong * 0.20, 0, 0.02)
                if not isSeatedA:
                    hipDzA = clamp(hipDzA - dHip, -0.06 * sA, 0.065 * sA)
                if not isSeatedB:
                    hipDzB = clamp(hipDzB - dHip, -0.06 * sB, 0.065 * sB)

        if abs(errLat) > 0.0004:
            latStep = clamp(errLat * 0.35, -0.015, 0.015)
            lxA = math.cos(baseA.root.yaw or 0)
            lzA = -math.sin(baseA.root.yaw or 0)
            signA = 1 if lxA * rightX + lzA * rightZ >= 0 else -1
            lxB = math.cos(baseB.root.yaw or 0)
            lzB = -math.sin(baseB.root.yaw or 0)
            signB = 1 if lxB * rightX + lzB * rightZ >= 0 else -1
            hipDxA = clamp(hipDxA + signA * latStep * 0.5, -0.045 * sA, 0.045 * sA)
            hipDxB = clamp(hipDxB - signB * latStep * 0.5, -0.045 * sB, 0.045 * sB)
            spYawA = clamp(spYawA - signA * latStep * 1.1, baseAlignA - 0.25, baseAlignA + 0.25)
            spYawB = clamp(spYawB + signB * latStep * 1.1, baseAlignB - 0.25, baseAlignB + 0.25)

        curSkull = fkA.headStagePos.distanceTo(fkB.headStagePos)
        if curSkull < minSkullReq + 0.005:
            hdPitchA = clamp(hdPitchA - 0.04, -0.40, 0.12)
            hdPitchB = clamp(hdPitchB - 0.04, -0.40, 0.12)
    evalPeak()

    k = 0
    while k < 6 and fkA.headStagePos.distanceTo(fkB.headStagePos) < minSkullReq + 0.003:
        hdPitchA = clamp(hdPitchA - 0.03, -0.42, 0.10)
        hdPitchB = clamp(hdPitchB - 0.03, -0.42, 0.10)
        spPitchA -= 0.005
        spPitchB -= 0.005
        evalPeak()
        k += 1

    poseA.hips.dx = lerp(baseA.hips.dx or 0, peakA.hips.dx, wKiss)
    poseA.hips.dy = lerp(baseA.hips.dy, peakA.hips.dy, wKiss)
    poseA.hips.dz = lerp(baseA.hips.dz or 0, peakA.hips.dz, wKiss)
    clampHipHeightForFeet(figureA, poseA)

    poseB.hips.dx = lerp(baseB.hips.dx or 0, peakB.hips.dx, wKiss)
    poseB.hips.dy = lerp(baseB.hips.dy, peakB.hips.dy, wKiss)
    poseB.hips.dz = lerp(baseB.hips.dz or 0, peakB.hips.dz, wKiss)
    clampHipHeightForFeet(figureB, poseB)

    poseA.chestLift = lerp(baseA.chestLift or 0, peakA.chestLift, wKiss)
    poseB.chestLift = lerp(baseB.chestLift or 0, peakB.chestLift, wKiss)

    for key in ["pitch", "yaw", "roll"]:
        poseA.spine[key] = lerp(at(baseA.spine, key) or 0, peakA.spine[key], wKiss)
        poseA.head[key] = lerp(at(baseA.head, key) or 0, peakA.head[key], wKiss)
        poseB.spine[key] = lerp(at(baseB.spine, key) or 0, peakB.spine[key], wKiss)
        poseB.head[key] = lerp(at(baseB.head, key) or 0, peakB.head[key], wKiss)
    poseA.spineDistribution = buildSpineDist(poseA.spine, baseA)
    poseB.spineDistribution = buildSpineDist(poseB.spine, baseB)

    curFKA = evalPoseFK(figureA, poseA)
    curFKB = evalPoseFK(figureB, poseB)

    # Cheek hand (A's cheekHand, default 0 = right): cups B's cheek, separated above B's opposing waist arm!
    cheekHand = default(opts.cheekHand, 0)
    cheekSideOnB = 1 if cheekHand == 0 else -1
    cp = get(get(kissPlan, "armsA"), cheekHand) or None
    cheekPad = default(get(cp, "padM"), 0.012)
    cheekLocal = _v0.set(cheekSideOnB * (SKULL_RX + cheekPad), -0.022 + (get(cp, "yOff") or 0), 0.036 + (get(cp,
        "zOff") or 0))
    cheekStage = cheekLocal.clone().applyMatrix4(curFKB.headStageMat)
    cheekTarget = ensureOutsideSkull([cheekStage.x, cheekStage.y, cheekStage.z], figureB, curFKB, cheekPad * sB)
    cheekClamped = clampHandTargetToReach(cheekTarget, curFKA.shoulderStage[cheekHand], figureA.dims.armReach, 0.90,
        0.20)
    cheekFromPos = [baseA.hands[cheekHand].pos[0] + (curFKA.shoulderStage[cheekHand].x
        - fkBaseA.shoulderStage[cheekHand].x), baseA.hands[cheekHand].pos[1] + (curFKA.shoulderStage[cheekHand].y
        - fkBaseA.shoulderStage[cheekHand].y), baseA.hands[cheekHand].pos[2] + (curFKA.shoulderStage[cheekHand].z
        - fkBaseA.shoulderStage[cheekHand].z)] if not isSeatedA else baseA.hands[cheekHand].pos
    cheekArc = blendHandArc(cheekFromPos, cheekClamped, curFKA.shoulderStage[cheekHand], wHands, sA,
        Obj(bow=default(get(cp, "bow"), 0.09), lift=default(get(cp, "lift"), 0.015), rootYaw=baseA.root.yaw or 0,
        side=1 if cheekHand else -1, nearExtended=not isSeatedA, maxReach=figureA.dims.armReach * 0.94))
    cheekSafe = ensureOutsideSkull(cheekArc, figureB, curFKB, cheekPad * sB)
    _v1.set(cheekSafe[0] - curFKB.headStagePos.x, cheekSafe[1] - curFKB.headStagePos.y,
        cheekSafe[2] - curFKB.headStagePos.z).normalize()
    _v2.set(0, 1, -0.25).transformDirection(curFKB.headStageMat).normalize()
    if get(cp, "tilt"):
        _v2.addScaledVector(_v1, cp.tilt).normalize()
    cheekQuat = buildPalmQuat(_v1, _v2)
    relaxedA = isRelaxedArm(figureA)
    nomCheekSw = lerp(default(figureA.standingSwivel, -0.72) if nil(baseA.hands[cheekHand].swivel)
        else baseA.hands[cheekHand].swivel, (0.34 if relaxedA else -0.82) if nil(got := get(cp, "swivel")) else got,
        wHands)
    cheekSwivel = nomCheekSw
    if not cp:
        cheekSwivelRes = bisectElbowSwivelOutsideTorso(figureA, curFKA, cheekHand, cheekSafe, nomCheekSw,
            lerp(default(baseA.hands[cheekHand].roll, -1.32), -1.65, wHands),
            blendHandShape(baseA.hands[cheekHand].shape, GESTURE_HAND_SHAPES.cheek_cup, wHands),
            baseA.hands[cheekHand].floor, figureB, curFKB, Obj(armPad=0.044, targetQ=1.03))
        cheekSwivel = lerp(nomCheekSw, cheekSwivelRes.swivel, glide(0, 0.14, wHands))
    poseA.hands[cheekHand] = merge(baseA.hands[cheekHand], pos=cheekSafe, quat=cheekQuat, hold=0.90 * glide(0.2, 1,
        wHands), swivel=cheekSwivel, roll=lerp(default(baseA.hands[cheekHand].roll, -1.32), -1.65, wHands),
        shape=blendHandShape(baseA.hands[cheekHand].shape, GESTURE_HAND_SHAPES.cheek_cup, wHands))

    def placeWaistHand(meFig, myBase, myPose, myBaseFK, myFK, handIdx, partnerFig, partnerFK, wp):
        sMe = meFig.dims.scale
        sP = partnerFig.dims.scale
        side = 1 if handIdx else -1
        sideOnP = -side
        padM = default(get(wp, "padM"), 0.026)
        localY = default(get(wp, "localY"), -0.02)
        th = default(get(wp, "th"), 1.25)
        aX = TORSO_AX * partnerFig.build + div(padM, sP)
        aZ = TORSO_AZ + div(padM, sP)
        _v0.set(sideOnP * aX * math.sin(th), localY, aZ * math.cos(th)).applyMatrix4(partnerFK.thoraxStageMat)
        waistPt = clampHandTargetToReach([_v0.x, _v0.y, _v0.z], myFK.shoulderStage[handIdx], meFig.dims.armReach, 0.90,
            0.20)
        fromH = myBase.hands[handIdx]
        nearExtMe = myBase.hips.dy >= meFig.dims.hipStand * 0.82
        sh = myFK.shoulderStage[handIdx]
        sh0 = myBaseFK.shoulderStage[handIdx]
        fromPos = [fromH.pos[0] + (sh.x - sh0.x), fromH.pos[1] + (sh.y - sh0.y),
            fromH.pos[2] + (sh.z - sh0.z)] if nearExtMe else fromH.pos
        handPos = blendHandArc(fromPos, waistPt, sh, wHands, sMe, Obj(bow=default(get(wp, "bow"), 0.075),
            lift=default(get(wp, "lift"), 0.02), rootYaw=myBase.root.yaw or 0, side=side, nearExtended=nearExtMe,
            maxReach=meFig.dims.armReach * 0.94))
        rel = isRelaxedArm(meFig)
        nomSw = lerp(default(meFig.standingSwivel, -0.72) if nil(fromH.swivel) else fromH.swivel,
            (0.22 if rel else -0.76) if nil(got := get(wp, "swivel")) else got, wHands)
        roll = lerp(default(fromH.roll, -1.32), -1.42, wHands)
        shp = blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.back_rest, wHands)
        effSw = nomSw
        if not wp:
            swRes = bisectElbowSwivelOutsideTorso(meFig, myFK, handIdx, handPos, nomSw, roll, shp, fromH.floor,
                partnerFig, partnerFK, Obj(armPad=0.044, targetQ=1.03))
            effSw = lerp(nomSw, swRes.swivel, glide(0, 0.14, wHands))
        myPose.hands[handIdx] = merge(fromH, pos=handPos, swivel=effSw, roll=roll, shape=shp)

    placeWaistHand(figureA, baseA, poseA, fkBaseA, curFKA, 1 - cheekHand, figureB, curFKB,
        undefined if nil(got_2 := get(kissPlan, "armsA")) else at(got_2, 1 - cheekHand))
    placeWaistHand(figureB, baseB, poseB, fkBaseB, curFKB, 0, figureA, curFKA, get(get(kissPlan, "armsB"), 0))
    placeWaistHand(figureB, baseB, poseB, fkBaseB, curFKB, 1, figureA, curFKA, get(get(kissPlan, "armsB"), 1))

    lipDist = curFKA.lipStagePos.distanceTo(curFKB.lipStagePos)
    skullDist = curFKA.headStagePos.distanceTo(curFKB.headStagePos)
    interChestXZ = math.hypot(curFKB.chestStagePos.x - curFKA.chestStagePos.x, curFKB.chestStagePos.z
        - curFKA.chestStagePos.z)
    cheekClearance = skullSignedDistance(_v0.set(cheekSafe[0], cheekSafe[1], cheekSafe[2]), figureB, curFKB)

    allow = [[figureA.name, figureB.name, "head", "head"], [figureA.name, figureB.name,
        "handL" if cheekHand else "handR", "head"], [figureA.name, figureB.name, "handR" if cheekHand else "handL",
        "torsoLower"], [figureA.name, figureB.name, "torsoLower", "handR"], [figureA.name, figureB.name, "torsoLower",
        "handL"]]

    contacts = Obj(active=True, kind="kiss", lipDist=lipDist, skullDist=skullDist, minSkullReq=minSkullReq,
        interChestXZ=interChestXZ, minChestReq=minChestReq, cheekClearance=cheekClearance,
        lipPosA=[curFKA.lipStagePos.x, curFKA.lipStagePos.y, curFKA.lipStagePos.z], lipPosB=[curFKB.lipStagePos.x,
        curFKB.lipStagePos.y, curFKB.lipStagePos.z], allow=allow)
    poseA.contacts = contacts
    poseB.contacts = contacts
    return Obj(poseA=poseA, poseB=poseB, contacts=contacts)

def planKissClearance(figureA, figureB, baseA, baseB, opts):
    needsSolve = bool(isRelaxedArm(figureA) or isRelaxedArm(figureB) or get(get(figureA.hands, 0),
        "articulated") or get(get(figureB.hands, 0), "articulated"))
    if not needsSolve:
        return None

    map = getPairCacheMap(figureA, figureB)
    cheekHand = default(opts.cheekHand, 0)
    key = join(["kiss", fixed(baseA.root.x, 4), fixed(baseA.root.z, 4), fixed(baseA.root.yaw or 0, 3),
        fixed(baseA.hips.dy, 4), fixed(baseB.root.x, 4), fixed(baseB.root.z, 4), fixed(baseB.root.yaw or 0, 3),
        fixed(baseB.hips.dy, 4), cheekHand, 1 if default(opts.tiltSign, 1) >= 0 else -1], "|")
    if map.has(key):
        return map.get(key)

    savedA = figureA.pose
    savedB = figureB.pose
    relA = isRelaxedArm(figureA)
    relB = isRelaxedArm(figureB)
    padB = (0.068 if figureB.coat == "overcoat" else 0.052 if figureB.coat == "jacket" else 0.040) * figureB.dims.scale
    padA = (0.068 if figureA.coat == "overcoat" else 0.052 if figureA.coat == "jacket" else 0.040) * figureA.dims.scale

    # Separate cheek arm (HIGH & WIDE) from opposing waist arm (LOW & TUCKED), and diagonal over-under on the other side!
    plan = Obj(extraChestGap=0, extraHeadYaw=0, extraHeadRoll=0, armsA=[None, None], armsB=[None, None])
    plan.armsA[cheekHand] = Obj(swivel=0.42 if relA else -0.82, padM=0.036, yOff=-0.030, zOff=0.016, tilt=0.36,
        bow=0.24, lift=0.12)
    plan.armsA[1 - cheekHand] = Obj(swivel=0.28 if relA else -0.78, padM=padB, localY=0.06, th=1.48, bow=0.22,
        lift=0.09)
    # Both of B's waist hands stay LOW on A's outer hips so they pass strictly underneath A's higher arms!
    plan.armsB[1 - cheekHand] = Obj(swivel=0.14 if relB else -0.72, padM=padA, localY=-0.22, th=1.56, bow=0.08,
        lift=-0.07)
    plan.armsB[cheekHand] = Obj(swivel=0.14 if relB else -0.72, padM=padA, localY=-0.22, th=1.56, bow=0.08, lift=-0.07)

    uProbe = [0.14, 0.24, 0.38, 0.56, 0.78, 0.88]

    def fn(*_):
        outA = bodyOutlineOf(figureA)
        outB = bodyOutlineOf(figureB)

        # Ensure tilted heads/hair never clip into each other while keeping lips meeting cleanly (<= 6 mm)
        for step in range(6):
            r = evalKissCore(figureA, figureB, baseA, baseB, 0.56, opts, plan)
            figureA.applyPose(r.poseA)
            figureB.applyPose(r.poseB)
            dHH = measureHeadVsHeadDepth(figureA, figureB)
            if dHH <= -0.002:
                break
            plan.extraHeadYaw = min(0.09, plan.extraHeadYaw + 0.025)
            plan.extraHeadRoll = min(0.10, plan.extraHeadRoll + 0.025)

        def evalOne(isA, idx, cand=undefined):
            prev = plan.armsA[idx] if isA else plan.armsB[idx]
            if isA:
                plan.armsA[idx] = cand
            else:
                plan.armsB[idx] = cand
            me = figureA if isA else figureB
            other = figureB if isA else figureA
            ownOut = outA if isA else outB
            otherOut = outB if isA else outA

            maxOwn = -math.inf
            maxOther = -math.inf
            maxAA = -math.inf
            maxHead = -math.inf
            maxPost = 0
            for ui in range(len(uProbe)):
                r = evalKissCore(figureA, figureB, baseA, baseB, uProbe[ui], opts, plan)
                figureA.applyPose(r.poseA)
                figureB.applyPose(r.poseB)
                outA.update(None, Obj(unpressed=True))
                outB.update(None, Obj(unpressed=True))
                maxOwn = max(maxOwn, armDepth(me, idx, Obj(outline=ownOut, includeHand=True, from06=False, signed=True,
                    skipUpdate=True)))
                maxOther = max(maxOther, measureArmVsOtherOutline(me, idx, ownOut, otherOut))
                maxAA = max(maxAA, measureArmVsArmDepth(me, idx, ownOut, other, 0, otherOut, True),
                    measureArmVsArmDepth(me, idx, ownOut, other, 1, otherOut, True))
                if isA and idx == cheekHand:
                    # Check cheek hand against B's head + hair solids
                    solidsB = headSolidsOf(figureB)
                    for s in range(len(solidsB)):
                        solidsB[s].load()
                        solidsB[s].refit()
                    nH = handSpheresOf(figureA, cheekHand, None, _handSpots, 0, figureA.dims.scale, 0.004)
                    for k in irange(nH):
                        o = k * 4
                        hx = _handSpots[o]
                        hy = _handSpots[o + 1]
                        hz = _handSpots[o + 2]
                        hr = _handSpots[o + 3]
                        for s in range(len(solidsB)):
                            sb = solidsB[s]
                            b = sb.box
                            if hx + hr < b[0] or hx - hr > b[3] or hy + hr < b[1] or hy - hr > b[4] or hz + hr < b[2] or hz - hr > b[5]:
                                continue
                            d = depthAtXYZ(sb, hx, hy, hz)
                            if d > 0:
                                maxHead = max(maxHead, d + hr)
                maxPost = max(maxPost, evalArmPosturePenalty(me, idx))
            if isA:
                plan.armsA[idx] = prev
            else:
                plan.armsB[idx] = prev

            cost = max(0, maxAA + 0.006) * 2600 + max(0, maxOwn + 0.005) * 2000 + max(0,
                maxOther + 0.005) * 2000 + max(0, maxHead + 0.003) * 1800 + maxPost + (cand.padM or 0) * 8
            clean = maxAA <= -0.005 and maxOwn <= -0.004 and maxOther <= -0.004 and maxHead <= -0.002 and maxPost <= 1e-4
            return Obj(cost=cost, clean=clean)

        for round in range(2):
            for isA in [True, False]:
                me = figureA if isA else figureB
                other = figureB if isA else figureA
                rel = isRelaxedArm(me)
                swGrid = [0.10, 0.24, 0.38, 0.52, 0.66] if rel else [-0.66, -0.78, -0.90, -1.04]

                for idx in range(2):
                    bestCand = plan.armsA[idx] if isA else plan.armsB[idx]
                    bestEv = evalOne(isA, idx, bestCand)
                    if bestEv.clean:
                        continue

                    if isA and idx == cheekHand:
                        for padM in [0.038, 0.050, 0.064, 0.078]:
                            for bow in [0.22, 0.28, 0.34, 0.40]:
                                for sw in swGrid:
                                    cand = merge(bestCand, swivel=sw, padM=padM, bow=bow, lift=0.16)
                                    ev = evalOne(isA, idx, cand)
                                    if ev.cost < bestEv.cost:
                                        bestEv = ev
                                        bestCand = cand
                                if bestEv.clean:
                                    break
                            if bestEv.clean:
                                break
                    else:
                        pads = [v * other.dims.scale for v in [0.048, 0.064, 0.080, 0.098]]
                        ys = [0.06, 0.12, 0.18] if isA else [-0.22, -0.28, -0.34]
                        bows = [0.22, 0.28, 0.34] if isA else [0.06, 0.12, 0.18]
                        liftV = 0.14 if isA else -0.10
                        for padM in pads:
                            for localY in ys:
                                for bow in bows:
                                    for sw in swGrid:
                                        cand = merge(bestCand, swivel=sw, padM=padM, localY=localY, th=1.56, bow=bow,
                                            lift=liftV)
                                        ev = evalOne(isA, idx, cand)
                                        if ev.cost < bestEv.cost:
                                            bestEv = ev
                                            bestCand = cand
                                    if bestEv.clean:
                                        break
                                if bestEv.clean:
                                    break
                            if bestEv.clean:
                                break
                    if isA:
                        plan.armsA[idx] = bestCand
                    else:
                        plan.armsB[idx] = bestCand
    restClothes([figureA, figureB], fn)

    if savedA:
        figureA.applyPose(savedA)

        figureA.root.updateMatrixWorld(True)
    if savedB:
        figureB.applyPose(savedB)
        figureB.root.updateMatrixWorld(True)

    if map.size > 32:
        map.clear()
    map.set(key, plan)
    return plan

def poseKiss(figureA=undefined, figureB=undefined, baseA=undefined, baseB=undefined, u=undefined, opts=undefined, *_):
    """Interpersonal Kiss (`poseKiss`):
    - Works across symmetric AND asymmetric height pairs (`1.56 + 1.88 m`, `1.52 + 1.95 m`).
    - Both partners apply same-sign local yaw (0.22–0.35 rad) & roll (~14 deg) so world-space
      head tilts are strictly opposite.
    - Automatic spine pitch & knee-height compensation for height differences.
    - At peak contact (u = 0.60): lip-anchor distance <= 6 mm, skull center distance >= 0.100 * (sA + sB),
      chest distance >= torsoDepthA + torsoDepthB + 0.025, zero arm-through-arm or trunk penetration.
    """
    if opts is undefined:
        opts = Obj()
    uc = clamp(u if is_finite(u) else 0, 0, 1)
    if uc <= 0 or uc >= 1:
        poseA = clonePose(baseA)
        poseB = clonePose(baseB)
        sA = figureA.dims.scale
        sB = figureB.dims.scale
        minChestReq = TORSO_AZ * (sA + sB) + 0.025
        minSkullReq = 0.100 * (sA + sB)
        fkA0 = evalPoseFK(figureA, poseA)
        fkB0 = evalPoseFK(figureB, poseB)
        contacts = Obj(active=False, kind="kiss", lipDist=fkA0.lipStagePos.distanceTo(fkB0.lipStagePos),
            skullDist=fkA0.headStagePos.distanceTo(fkB0.headStagePos), minSkullReq=minSkullReq,
            interChestXZ=math.hypot(fkB0.chestStagePos.x - fkA0.chestStagePos.x, fkB0.chestStagePos.z
            - fkA0.chestStagePos.z), minChestReq=minChestReq, allow=[])
        poseA.contacts = contacts
        poseB.contacts = contacts
        return Obj(poseA=poseA, poseB=poseB, contacts=contacts)
    kissPlan = planKissClearance(figureA, figureB, baseA, baseB, opts)
    return evalKissCore(figureA, figureB, baseA, baseB, uc, opts, kissPlan)

def evalSkullToPlane(fk, s, planePt, planeNormal):
    """Computes exact skull-ellipsoid surface point & signed distance against a plane (P_c, N_c)."""
    # Transform inward direction -N_c into head-local orthonormal directions
    _m0.extractRotation(fk.headStageMat)
    _m1.copy(_m0).invert()
    _v0.set(-planeNormal.x, -planeNormal.y, -planeNormal.z).applyMatrix4(_m1).normalize()
    rx = SKULL_RX * s
    ry = SKULL_RY * s
    rz = SKULL_RZ * s
    support = got if truthy(got := math.hypot(rx * _v0.x, ry * _v0.y, rz * _v0.z)) else 1e-6
    # Exact contact point on skull surface in head-local (body-scaled) coordinates
    _v1.set(SKULL_RX * SKULL_RX * _v0.x * s / support, SKULL_RY * SKULL_RY * _v0.y * s / support,
        SKULL_RZ * SKULL_RZ * _v0.z * s / support)
    contactStage = _v1.clone().applyMatrix4(fk.headStageMat)
    signedDist = (fk.headStagePos.x - planePt.x) * planeNormal.x + (fk.headStagePos.y
        - planePt.y) * planeNormal.y + (fk.headStagePos.z - planePt.z) * planeNormal.z - support
    distToPoint = contactStage.distanceTo(planePt)
    return Obj(contactStage=contactStage, signedDist=signedDist, distToPoint=distToPoint, support=support)

def resolveInstrumentContact(figure, basePose, instrument, opts=undefined):
    """Resolves instrument contact point, outward surface normal, and hand drape points
    in the figure's stage space for `createParlorGuitar` ('upper_bout' or 'headstock'),
    `createUprightBass`, or any generic Object3D / anchor descriptor.
    """
    if opts is undefined:
        opts = Obj()
    stage = figure.root.parent
    fk0 = evalPoseFK(figure, basePose)
    headPos = fk0.headStagePos
    mode = ("upper_bout" if basePose.hips.dy < figure.dims.hipStand * 0.82 else "headstock") if nil(got := opts.anchor
        if nil(opts.mode) else opts.mode) else got

    # Explicit point + normal override
    if truthy(opts.contactPoint):
        pt = T.Vector3(opts.contactPoint[0], opts.contactPoint[1],
            opts.contactPoint[2]) if isinstance(opts.contactPoint, list) else opts.contactPoint.clone()
        nrm = T.Vector3(opts.contactNormal[0], opts.contactNormal[1],
            opts.contactNormal[2]).normalize() if opts.contactNormal else T.Vector3().subVectors(headPos,
            pt).normalize()
        return Obj(mode=mode if isinstance(mode, str) else "custom", point=pt, normal=nrm, handRTarget=None,
            handLTarget=None)

    if not instrument or not get(instrument, "isObject3D"):
        # Fallback generic point in front of figure
        s = figure.dims.scale
        fallback = rootPoint(basePose.root, 0.08 * s, basePose.hips.dy + 0.44 * s, 0.24 * s)
        pt = T.Vector3(fallback[0], fallback[1], fallback[2])
        return Obj(mode=mode if isinstance(mode, str) else "generic", point=pt, normal=T.Vector3(0, 1, 0),
            handRTarget=None, handLTarget=None)

    instrument.updateWorldMatrix(True, True)
    def toStage(localVec):
        w = localVec.clone().applyMatrix4(instrument.matrixWorld)
        return stage.worldToLocal(w) if stage else w
    def dirToStage(localDir):
        w0 = T.Vector3(0, 0, 0).applyMatrix4(instrument.matrixWorld)
        w1 = localDir.clone().applyMatrix4(instrument.matrixWorld)
        if stage:
            stage.worldToLocal(w0)
            stage.worldToLocal(w1)
        return w1.sub(w0).normalize()

    info = get(instrument.userData, "info") or Obj()
    originY = info.originY or 0
    isGuitar = info.stringCount == 6
    isBass = info.stringCount == 4

    if mode and is_object(mode) and get(mode, "isObject3D"):
        pt = stagePointOf(stage, mode, T.Vector3())
        nrm = T.Vector3().subVectors(headPos, pt)
        if nrm.lengthSq() < 1e-6:
            nrm.set(0, 1, 0)
        else:
            nrm.normalize()
        return Obj(mode="anchor", point=pt, normal=nrm, handRTarget=None, handLTarget=None)

    if isGuitar:
        halfW = 0.335 * 0.43  # Upper bout rim X = 0.144
        faceTopZ = 0.0385 + 0.0155  # +0.054 front soundboard
        backZ = -0.0385 - 0.005  # -0.0435 back shell
        boardZ = default(info.boardZ, 0.0645)

        if mode == "headstock":
            headY = originY + 0.315 + 0.235 + 0.051  # 0.601 + originY
            topLocal = T.Vector3(0, headY + 0.054, boardZ - 0.012)
            backLocal = T.Vector3(0, headY + 0.015, boardZ - 0.030)
            frontLocal = T.Vector3(0, headY + 0.015, boardZ + 0.008)
            candidates = [Obj(pt=toStage(topLocal), nrm=dirToStage(T.Vector3(0, 1, 0))), Obj(pt=toStage(backLocal),
                nrm=dirToStage(T.Vector3(0, 0, -1))), Obj(pt=toStage(frontLocal), nrm=dirToStage(T.Vector3(0, 0, 1)))]
            # Pick the face whose outward normal aligns best toward the head
            best_2 = candidates[0]
            bestScore_3 = -math.inf
            for c in candidates:
                toHead = T.Vector3().subVectors(headPos, c.pt).normalize()
                score = toHead.dot(c.nrm) - 0.5 * c.pt.distanceTo(headPos)
                if score > bestScore_3:
                    bestScore_3 = score
                    best_2 = c
            # Hands drape around neck/upper bout cleanly outside body
            hR_2 = toStage(T.Vector3(-0.048, originY + 0.42, boardZ + 0.018))
            hL_2 = toStage(T.Vector3(0.048, originY + 0.32, boardZ + 0.018))
            return Obj(mode="headstock", point=best_2.pt, normal=best_2.nrm, handRTarget=hR_2, handLTarget=hL_2)

        # Default: 'upper_bout' — sample upper-bout rim points on both sides (+X and -X) and front/back
        # and pick the rim point closest & most facing the figure's head.
        rimCandidates = [Obj(pt=toStage(T.Vector3(halfW, originY + 0.135, 0.005)), nrm=dirToStage(T.Vector3(1, 0.15,
            0).normalize())), Obj(pt=toStage(T.Vector3(-halfW, originY + 0.135, 0.005)), nrm=dirToStage(T.Vector3(-1,
            0.15, 0).normalize())), Obj(pt=toStage(T.Vector3(0.09, originY + 0.195, 0.005)),
            nrm=dirToStage(T.Vector3(0.45, 0.89, 0).normalize())), Obj(pt=toStage(T.Vector3(-0.09, originY + 0.195,
            0.005)), nrm=dirToStage(T.Vector3(-0.45, 0.89, 0).normalize())), Obj(pt=toStage(T.Vector3(0, originY + 0.14,
            faceTopZ)), nrm=dirToStage(T.Vector3(0, 0, 1))), Obj(pt=toStage(T.Vector3(0, originY + 0.14, backZ)),
            nrm=dirToStage(T.Vector3(0, 0, -1)))]
        best = rimCandidates[0]
        bestScore_2 = -math.inf
        for c in rimCandidates:
            toHead = T.Vector3().subVectors(headPos, c.pt).normalize()
            align = toHead.dot(c.nrm)
            score = align * 0.65 - c.pt.distanceTo(headPos)
            if score > bestScore_2:
                bestScore_2 = score
                best = c
        hR = toStage(T.Vector3(-0.06, originY - 0.08, faceTopZ + 0.022))
        hL = toStage(T.Vector3(0.03, originY + 0.36, boardZ + 0.022))
        return Obj(mode="upper_bout", point=best.pt, normal=best.nrm, handRTarget=hR, handLTarget=hL)

    if isBass:
        loc = T.Vector3(0, originY + (info.nutY or 0.976) + 0.18, 0.12) if mode == "headstock" else T.Vector3(0.247,
            originY + 0.32, 0.01)
        nLoc = T.Vector3(0, 0.5, 0.86).normalize() if mode == "headstock" else T.Vector3(1, 0.15, 0).normalize()
        return Obj(mode=mode, point=toStage(loc), normal=dirToStage(nLoc), handRTarget=None, handLTarget=None)

    # Generic Object3D prop: pick the face center on the prop's bounding box facing the figure's head
    box = T.Box3().setFromObject(instrument, True)
    cx = 0.5 * (box.min.x + box.max.x)
    cy = 0.5 * (box.min.y + box.max.y)
    cz = 0.5 * (box.min.z + box.max.z)
    def toStageW(wx, wy, wz):
        v = T.Vector3(wx, wy, wz)
        return stage.worldToLocal(v) if stage else v
    faces = [Obj(pt=toStageW(cx, box.max.y, cz), nrm=T.Vector3(0, 1, 0)), Obj(pt=toStageW(cx, cy, box.max.z),
        nrm=T.Vector3(0, 0, 1)), Obj(pt=toStageW(cx, cy, box.min.z), nrm=T.Vector3(0, 0, -1)),
        Obj(pt=toStageW(box.max.x, cy, cz), nrm=T.Vector3(1, 0, 0)), Obj(pt=toStageW(box.min.x, cy, cz),
        nrm=T.Vector3(-1, 0, 0))]
    bestFace = faces[0]
    bestScore = -math.inf
    for f in faces:
        toH = T.Vector3().subVectors(headPos, f.pt)
        dist = toH.length() or 1e-6
        align = toH.dot(f.nrm) / dist
        score = align * 0.75 - dist
        if score > bestScore:
            bestScore = score
            bestFace = f
    return Obj(mode=mode if isinstance(mode, str) else "generic", point=bestFace.pt, normal=bestFace.nrm,
        handRTarget=None, handLTarget=None)

def poseRestHeadOnInstrument(figure=undefined, basePose=undefined, instrument=undefined, u=undefined, opts=undefined,
        *_):
    """Rest Head on Instrument (`poseRestHeadOnInstrument`):
    - Supports `createParlorGuitar` ('upper_bout' seated AND 'headstock' upright) or generic prop anchor.
    - Cervical-heavy flexion (`spineDistribution` cervical weight >= 0.50).
    - Places cheek/temple within `[0.000, 0.0035] m` of instrument contact point with strictly zero
      skull-into-soundbox clipping (`signedDist >= 0`).
    - Breathing contact-lock: modulates `Δpitch = -chestLift / (0.30 * s)` so breathing never
      slides the head across the guitar!
    - Hands drape gently over instrument body/neck without clipping.
    """
    if opts is undefined:
        opts = Obj()
    uc = clamp(u if is_finite(u) else 0, 0, 1)
    out = clonePose(basePose)
    if uc <= 0 or uc >= 1:
        out.contacts = Obj(active=False, kind="rest_head_on_instrument", allow=[])
        return out

    d = figure.dims
    s = d.scale
    isSeated = basePose.hips.dy < d.hipStand * 0.82
    spec = resolveInstrumentContact(figure, basePose, instrument, opts)
    P_c = spec.point
    N_c = spec.normal

    wRest = smoothTrap(uc, 0.0, 0.34, 0.72, 1.0)
    wHold = smoothTrap(uc, 0.32, 0.42, 0.66, 0.76)
    wHands = smoothTrap(uc, 0.04, 0.36, 0.70, 0.98)

    # Cervical-heavy White & Panjabi spine distribution (cervical >= 0.50)
    cervHeavyOpts = Obj(pitchWeights=[0.20, 0.24, 0.56], yawWeights=[0.10, 0.34, 0.56], rollWeights=[0.16, 0.28, 0.56])

    # Determine natural lateral head roll direction so cheek/temple rests smoothly against N_c
    r = basePose.root
    lx = math.cos(r.yaw or 0)
    lz = -math.sin(r.yaw or 0)
    fx = math.sin(r.yaw or 0)
    fz = math.cos(r.yaw or 0)

    fkBase = evalPoseFK(figure, basePose)
    relHeadToContact = _v0.subVectors(P_c, fkBase.headStagePos)
    latToInst = relHeadToContact.x * lx + relHeadToContact.z * lz
    rollDir = -1 if latToInst >= 0 else 1  # +roll tilts top right (-X), so roll toward +X is negative

    # Solve peak head-to-instrument contact using 3x3 weighted damped Gauss-Newton (Levenberg-Marquardt)
    # placing skull surface at P_c + targetGap * N_c to < 0.2 mm accuracy with signedDist >= 0!
    targetGap = 0.0016
    peak = clonePose(basePose)
    fkPeak = evalPoseFK(figure, peak)
    desiredContact = T.Vector3().copy(P_c).addScaledVector(N_c, targetGap)

    # State vector x = [spPitch, spRoll, hdPitch, hdRoll, hipDz, hipDx, hipDrop]
    x = [0.26, rollDir * 0.14, 0.14, rollDir * 0.24, 0, 0, 0]
    spYaw = clamp(latToInst * 0.55, -0.32, 0.32)
    hdYaw = clamp(latToInst * 0.35, -0.25, 0.25)
    loB = [-0.15, -0.52, -0.40, -0.58, -(0.045 if isSeated else 0.075) * s, -(0.045 if isSeated else 0.065) * s, 0]
    hiB = [0.88, 0.52, 0.62, 0.58, (0.055 if isSeated else 0.085) * s, (0.045 if isSeated else 0.065) * s,
        0.015 * s if isSeated else 0.28 * s]
    wVar = [1.0, 1.0, 0.55, 0.65, 0.025, 0.025, 0.002 if isSeated else 0.055]
    epsFD = [1e-3, 1e-3, 1e-3, 1e-3, 5e-4, 5e-4, 5e-4]

    def evalState(vec, extraChest=0, extraHeadPitch=0):
        peak.hips.dx = (basePose.hips.dx or 0) + vec[5]
        peak.hips.dz = (basePose.hips.dz or 0) + vec[4]
        peak.hips.dy = basePose.hips.dy - vec[6]
        clampHipHeightForFeet(figure, peak)

        peak.chestLift = (basePose.chestLift or 0) + extraChest
        peak.spine.pitch = (basePose.spine.pitch or 0) + vec[0]
        peak.spine.yaw = (basePose.spine.yaw or 0) + spYaw
        peak.spine.roll = (basePose.spine.roll or 0) + vec[1]
        peak.head.pitch = (basePose.head.pitch or 0) + vec[2] + extraHeadPitch
        peak.head.yaw = (basePose.head.yaw or 0) + hdYaw
        peak.head.roll = (basePose.head.roll or 0) + vec[3]
        peak.spineDistribution = buildSpineDist(peak.spine, basePose, cervHeavyOpts)
        evalPoseFK(figure, peak, fkPeak)
        return evalSkullToPlane(fkPeak, s, P_c, N_c)

    def solve3x3(a00, a01, a02, a11, a12, a22, b0, b1, b2):
        c00 = a11 * a22 - a12 * a12
        c01 = -(a01 * a22 - a12 * a02)
        c02 = a01 * a12 - a11 * a02
        c11 = a00 * a22 - a02 * a02
        c12 = -(a00 * a12 - a01 * a02)
        c22 = a00 * a11 - a01 * a01
        det = a00 * c00 + a01 * c01 + a02 * c02
        if abs(det) < 1e-14:
            return [0, 0, 0]
        inv = div(1, det)
        return [(c00 * b0 + c01 * b1 + c02 * b2) * inv, (c01 * b0 + c11 * b1 + c12 * b2) * inv,
            (c02 * b0 + c12 * b1 + c22 * b2) * inv]

    Jx = Float64Array(7)
    Jy = Float64Array(7)
    Jz = Float64Array(7)
    xTmp = [0, 0, 0, 0, 0, 0, 0]

    for it in range(10):
        ev = evalState(x, 0, 0)
        ex = desiredContact.x - ev.contactStage.x
        ey = desiredContact.y - ev.contactStage.y
        ez = desiredContact.z - ev.contactStage.z
        if ex * ex + ey * ey + ez * ez < 1e-8:
            break

        for j in range(7):
            for k in range(7):
                put(xTmp, k, x[k])
            xTmp[j] += epsFD[j]
            evJ = evalState(xTmp, 0, 0)
            invE = div(1, epsFD[j])
            Jx[j] = (evJ.contactStage.x - ev.contactStage.x) * invE
            Jy[j] = (evJ.contactStage.y - ev.contactStage.y) * invE
            Jz[j] = (evJ.contactStage.z - ev.contactStage.z) * invE

        # Normal equations A = J * W * J^T + lambda * I
        a00 = 1e-4
        a01 = 0
        a02 = 0
        a11 = 1e-4
        a12 = 0
        a22 = 1e-4
        for j in range(7):
            wj = wVar[j]
            a00 += wj * Jx[j] * Jx[j]
            a01 += wj * Jx[j] * Jy[j]
            a02 += wj * Jx[j] * Jz[j]
            a11 += wj * Jy[j] * Jy[j]
            a12 += wj * Jy[j] * Jz[j]
            a22 += wj * Jz[j] * Jz[j]
        y0, y1, y2 = take(solve3x3(a00, a01, a02, a11, a12, a22, ex, ey, ez), 3)
        for j in range(7):
            step = wVar[j] * (Jx[j] * y0 + Jy[j] * y1 + Jz[j] * y2)
            put(x, j, clamp(x[j] + step * 0.85, loB[j], hiB[j]))
    evalState(x, 0, 0)

    # Breathing Contact-Lock:
    # Modulates Δpitch = -chestLift / (0.30 * s) and compensates spine pitch slightly so
    # breathing expands the ribcage without sliding or lifting the head across the guitar!
    breathCycleVal = 0.5 - 0.5 * math.cos(tau * 1.5 * uc)
    breathChestLift = 0.006 * s * breathCycleVal * wHold
    breathPitchLock = div(-breathChestLift, 0.30 * s)

    if wHold > 1e-5:
        # 3 micro-steps locking cheek contact on P_c + targetGap * N_c under active chestLift + breathPitchLock
        xB = x[:]
        for it in range(3):
            ev = evalState(xB, breathChestLift, breathPitchLock)
            ex = desiredContact.x - ev.contactStage.x
            ey = desiredContact.y - ev.contactStage.y
            ez = desiredContact.z - ev.contactStage.z
            if ex * ex + ey * ey + ez * ez < 1e-8:
                break
            # Only adjust spine pitch/roll & hipDz/Dx (preserving head.pitch breathPitchLock verbatim!)
            for j in [0, 1, 4, 5]:
                for k in range(7):
                    put(xTmp, k, xB[k])
                xTmp[j] += epsFD[j]
                evJ = evalState(xTmp, breathChestLift, breathPitchLock)
                invE = div(1, epsFD[j])
                Jx[j] = (evJ.contactStage.x - ev.contactStage.x) * invE
                Jy[j] = (evJ.contactStage.y - ev.contactStage.y) * invE
                Jz[j] = (evJ.contactStage.z - ev.contactStage.z) * invE
            a00 = 1e-4
            a01 = 0
            a02 = 0
            a11 = 1e-4
            a12 = 0
            a22 = 1e-4
            for j in [0, 1, 4, 5]:
                wj = wVar[j]
                a00 += wj * Jx[j] * Jx[j]
                a01 += wj * Jx[j] * Jy[j]
                a02 += wj * Jx[j] * Jz[j]
                a11 += wj * Jy[j] * Jy[j]
                a12 += wj * Jy[j] * Jz[j]
                a22 += wj * Jz[j] * Jz[j]
            y0, y1, y2 = take(solve3x3(a00, a01, a02, a11, a12, a22, ex, ey, ez), 3)
            for j in [0, 1, 4, 5]:
                xB[j] = clamp(xB[j] + wVar[j] * (Jx[j] * y0 + Jy[j] * y1 + Jz[j] * y2), loB[j], hiB[j])
        evalState(xB, breathChestLift, breathPitchLock)

    # Blend smoothly from basePose -> peak rest pose
    out.hips.dx = lerp(basePose.hips.dx or 0, peak.hips.dx, wRest)
    out.hips.dy = lerp(basePose.hips.dy, peak.hips.dy, wRest)
    out.hips.dz = lerp(basePose.hips.dz or 0, peak.hips.dz, wRest)
    clampHipHeightForFeet(figure, out)

    out.chestLift = (basePose.chestLift or 0) + breathChestLift
    out.spine.pitch = lerp(basePose.spine.pitch or 0, peak.spine.pitch, wRest)
    out.spine.yaw = lerp(basePose.spine.yaw or 0, peak.spine.yaw, wRest)
    out.spine.roll = lerp(basePose.spine.roll or 0, peak.spine.roll, wRest)
    out.head.pitch = lerp(basePose.head.pitch or 0, (basePose.head.pitch or 0) + x[2], wRest) + breathPitchLock
    out.head.yaw = lerp(basePose.head.yaw or 0, peak.head.yaw, wRest)
    out.head.roll = lerp(basePose.head.roll or 0, peak.head.roll, wRest)
    out.spineDistribution = buildSpineDist(out.spine, basePose, merge(cervHeavyOpts, blendBase=wRest))

    # Verify strict zero-clipping (signedDist >= 0) even during transition / breathing!
    fkOut = evalPoseFK(figure, out)
    evNow = evalSkullToPlane(fkOut, s, P_c, N_c)
    if evNow.signedDist < 0.0002:
        k = 0
        while k < 6 and evNow.signedDist < 0.0004:
            need = 0.0010 - evNow.signedDist
            cFwd = N_c.x * need * fx + N_c.z * need * fz
            cY = N_c.y * need
            out.spine.pitch += cFwd * 0.7 - cY * 1.1
            out.spineDistribution = buildSpineDist(out.spine, basePose, merge(cervHeavyOpts, blendBase=wRest))
            evalPoseFK(figure, out, fkOut)
            evNow = evalSkullToPlane(fkOut, s, P_c, N_c)
            k += 1

    # Drape both hands gently over instrument body / neck without clipping
    handTargets = [spec.handRTarget, spec.handLTarget]
    for i in range(2):
        fromH = basePose.hands[i]
        side = 1 if i else -1
        sh = fkOut.shoulderStage[i]
        sh0 = fkBase.shoulderStage[i]
        fromPos = [fromH.pos[0] + (sh.x - sh0.x), fromH.pos[1] + (sh.y - sh0.y),
            fromH.pos[2] + (sh.z - sh0.z)] if not isSeated else fromH.pos
        targetArr = undefined
        if at(handTargets, i):
            targetArr = [handTargets[i].x, handTargets[i].y, handTargets[i].z]
        else:
            targetArr = rootPoint(r, side * 0.16 * figure.build * s, basePose.hips.dy + (0.14 if isSeated else 0.04)
                * s, (basePose.hips.dz or 0) + 0.28 * s)
        targetArr = clampHandTargetToReach(targetArr, sh, d.armReach, 0.88, 0.22)
        pos = blendHandArc(fromPos, targetArr, sh, wHands, s, Obj(bow=0.045, lift=0.024, rootYaw=r.yaw or 0, side=side,
            nearExtended=not isSeated))
        out.hands[i] = merge(fromH, pos=pos, swivel=lerp((-0.58 if isSeated else -0.72) if nil(fromH.swivel)
            else fromH.swivel, -0.68, wHands), roll=lerp((0 if isSeated else -1.32) if nil(fromH.roll) else fromH.roll,
            -0.65, wHands), shape=blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.guitar_drape, wHands))

    instId = get(get(get(get(instrument, "userData"), "nx"), "prop"), "id") or get(instrument, "name") or "instrument"
    out.contacts = Obj(active=True, kind="rest_head_on_instrument", mode=spec.mode, signedDist=evNow.signedDist,
        contactDist=evNow.distToPoint, breathChestLift=breathChestLift, breathPitchLock=breathPitchLock,
        allow=[[figure.name, instId, "head", instId], [figure.name, instId, "handR", instId], [figure.name, instId,
        "handL", instId]])
    return out

def inspectTumbler(glass):
    """Resolves tumbler rim radius and grip/rim local offsets without mutating the tumbler."""
    s = max(glass.scale.x, glass.scale.z) if get(glass, "scale") else 1
    r = 0.044 * s
    gripY = default(get(get(get(get(get(glass, "userData"), "anchors"), "grip"), "position"), "y"),
        0.042) * default(get(get(glass, "scale"), "y"), 1)
    rimY = default(get(get(get(get(get(glass, "userData"), "anchors"), "rim"), "position"), "y"),
        0.084) * default(get(get(glass, "scale"), "y"), 1)
    return Obj(r=r, gripLocal=[0, gripY, 0], rimLocal=[0, rimY, 0])

# An upright wrap places the wrist below the grip. A dangling rest target
# would lock the elbow at full extension until the glass was partway up.
def prepareToastHand(figure, pose, hand):
    h = pose.hands[hand]
    if not figure.arms[hand].rig.articulated or h.grip or h.hold or pose.hips.dy < figure.dims.hipStand * 0.82:
        return
    home = carryPoint(figure, pose, hand, Obj(drop=0))
    if h.pos[1] < home[1]:
        h.pos = home

# The toast starts and ends with a glass in each hand. Keep the palm on
# the shoulder side of the glass as the two rims lean toward each other.
def holdToastGlass(figure, pose, glass, state, hand):
    fit = resolveDrinkHoldFit(figure, "tumbler", None, "wrap_body", hand, glass, "toast")
    if not fit:
        return
    h = pose.hands[hand]
    heading = T.Quaternion().setFromAxisAngle(_vUp, pose.root.yaw or 0)
    h.quat = T.Quaternion().fromArray(state.quat).multiply(heading).multiply(fit.qHandInVessel).toArray()
    h.hold = 1
    h.shape = fit.shape
    anchor = get(get(get(glass, "userData"), "anchors"), "grip")
    if anchor:
        setPoseGrip(pose, hand, Obj(obj=glass, hand=hand, anchor=anchor))

def poseGlassToast(figureA, figureB, baseA, baseB, glassA, glassB, u, opts=undefined, *_):
    """Pure Glass Toast (`poseGlassToast`, zero side effects on `baseA`, `baseB`, `glassA`, `glassB`):
    - Curves both tumblers to shared clink midpoint at `u = 0.45`.
    - At clink (`u = 0.45`): rim gap <= 5 mm, horizontal rim center distance strictly >= rA + rB + 0.001
      across ALL u in [0, 1], grip slip <= 1.5 mm (0.000 mm when applied via `applyGlassToast`).
    - Brief hold, smooth return to the starting position with both glasses still in hand.
    """
    if opts is undefined:
        opts = Obj()
    uc = clamp(u if is_finite(u) else 0, 0, 1)
    poseA = clonePose(baseA)
    poseB = clonePose(baseB)

    handA = default(opts.handA, 0)
    handB = default(opts.handB, 0)
    infoA = inspectTumbler(glassA)
    infoB = inspectTumbler(glassB)
    minHorizReq = infoA.r + infoB.r + 0.001
    prepareToastHand(figureA, poseA, handA)
    prepareToastHand(figureB, poseB, handB)

    # Identity upright glass orientation helper
    def makeGlassState(gripPos, tiltAxis, tiltRad, info):
        q = T.Quaternion().setFromAxisAngle(tiltAxis, tiltRad)
        gripOff = T.Vector3(info.gripLocal[0], info.gripLocal[1], info.gripLocal[2]).applyQuaternion(q)
        rimOff = T.Vector3(info.rimLocal[0], info.rimLocal[1], info.rimLocal[2]).applyQuaternion(q)
        rootPos = [gripPos[0] - gripOff.x, gripPos[1] - gripOff.y, gripPos[2] - gripOff.z]
        rimPos = [rootPos[0] + rimOff.x, rootPos[1] + rimOff.y, rootPos[2] + rimOff.z]
        return Obj(pos=rootPos, quat=[q.x, q.y, q.z, q.w], gripPos=slice_of(gripPos), rimPos=rimPos, held=True)

    if uc <= 0 or uc >= 1:
        gA0 = makeGlassState(poseA.hands[handA].pos, _vUp, 0, infoA)
        gB0 = makeGlassState(poseB.hands[handB].pos, _vUp, 0, infoB)
        holdToastGlass(figureA, poseA, glassA, gA0, handA)
        holdToastGlass(figureB, poseB, glassB, gB0, handB)
        horizDist0 = math.hypot(gB0.rimPos[0] - gA0.rimPos[0], gB0.rimPos[2] - gA0.rimPos[2])
        rimGap0 = math.hypot(gB0.rimPos[0] - gA0.rimPos[0], gB0.rimPos[1] - gA0.rimPos[1],
            gB0.rimPos[2] - gA0.rimPos[2]) - (infoA.r + infoB.r)
        contacts_2 = Obj(active=False, kind="glass_toast", rimGap=rimGap0, rimCenterHorizDist=horizDist0,
            minHorizReq=minHorizReq, allow=[])
        poseA.contacts = contacts_2
        poseB.contacts = contacts_2
        return Obj(poseA=poseA, poseB=poseB, glassA=gA0, glassB=gB0, contacts=contacts_2)

    sA = figureA.dims.scale
    sB = figureB.dims.scale
    isSeatedA = baseA.hips.dy < figureA.dims.hipStand * 0.82
    isSeatedB = baseB.hips.dy < figureB.dims.hipStand * 0.82

    # Smooth C2 trajectory peaking at u = 0.45 (hold [0.40, 0.56], return [0.56, 1.0])
    wToast = smoothTrap(uc, 0.0, 0.40, 0.56, 1.0)
    wTilt = smoothTrap(uc, 0.12, 0.36, 0.58, 0.82)
    wNod = smoothTrap(uc, 0.36, 0.46, 0.56, 0.74)

    # Direction A -> B in XZ
    dirX = baseB.root.x - baseA.root.x
    dirZ = baseB.root.z - baseA.root.z
    dist0 = math.hypot(dirX, dirZ)
    if dist0 > 1e-4:
        dirX /= dist0
        dirZ /= dist0
    else:
        dirX = math.sin(baseA.root.yaw or 0)
        dirZ = math.cos(baseA.root.yaw or 0)

    # Slight celebratory forward lean if partners are spaced comfortably apart (e.g., 0.85..1.25 m)
    reachSlack = max(0, dist0 - 0.65 * min(sA, sB))
    leanPitch = clamp(0.06 + reachSlack * 0.35, 0.05, 0.26) * wToast
    hipFwdA = clamp(reachSlack * 0.06, 0, 0.04 * sA) * wToast if not isSeatedA else 0.012 * sA * wToast
    hipFwdB = clamp(reachSlack * 0.06, 0, 0.04 * sB) * wToast if not isSeatedB else 0.012 * sB * wToast

    poseA.hips.dz = (baseA.hips.dz or 0) + hipFwdA
    poseB.hips.dz = (baseB.hips.dz or 0) + hipFwdB
    clampHipHeightForFeet(figureA, poseA)
    clampHipHeightForFeet(figureB, poseB)

    idealYawA = math.atan2(dirX, dirZ)
    idealYawB = math.atan2(-float(dirX), -float(dirZ))
    alignA = clamp(wrapAngle(idealYawA - (baseA.root.yaw or 0)), -0.35, 0.35) * wToast
    alignB = clamp(wrapAngle(idealYawB - (baseB.root.yaw or 0)), -0.35, 0.35) * wToast

    poseA.spine.pitch = (baseA.spine.pitch or 0) + leanPitch
    poseA.spine.yaw = (baseA.spine.yaw or 0) + alignA * 0.45
    poseA.head.pitch = (baseA.head.pitch or 0) - 0.03 * wToast + 0.065 * wNod
    poseA.head.yaw = (baseA.head.yaw or 0) + alignA * 0.55
    poseA.chestLift = (baseA.chestLift or 0) + 0.008 * sA * wToast
    poseA.spineDistribution = buildSpineDist(poseA.spine, baseA)

    poseB.spine.pitch = (baseB.spine.pitch or 0) + leanPitch
    poseB.spine.yaw = (baseB.spine.yaw or 0) + alignB * 0.45
    poseB.head.pitch = (baseB.head.pitch or 0) - 0.03 * wToast + 0.065 * wNod
    poseB.head.yaw = (baseB.head.yaw or 0) + alignB * 0.55
    poseB.chestLift = (baseB.chestLift or 0) + 0.008 * sB * wToast
    poseB.spineDistribution = buildSpineDist(poseB.spine, baseB)

    fkBaseA = evalPoseFK(figureA, baseA)
    fkBaseB = evalPoseFK(figureB, baseB)
    fkA = evalPoseFK(figureA, poseA)
    fkB = evalPoseFK(figureB, poseB)
    shA = fkA.shoulderStage[handA]
    shB = fkB.shoulderStage[handB]

    # Shared clink midpoint reachable comfortably by BOTH partners (weighted by arm reach)
    reachA = figureA.dims.armReach * 0.88
    reachB = figureB.dims.armReach * 0.88
    shDist = shA.distanceTo(shB)
    wMid = clamp(reachA / max(1e-4, reachA + reachB), 0.35, 0.65)

    clinkMid = T.Vector3(lerp(shA.x, shB.x, wMid), min(shA.y, shB.y) - 0.06 * min(sA, sB), lerp(shA.z, shB.z, wMid))
    # Both height rules ramp in: the shoulders move with the lean, and a switch would jump the hands.
    # If shoulders are far vertically (e.g. seated + standing), bias clink height comfortably between both shoulders
    betweenY = lerp(shA.y, shB.y, wMid)
    clinkMid.y = lerp(clinkMid.y, betweenY - 0.04 * min(sA, sB), glide(0.12, 0.22, abs(shA.y - shB.y)))
    # Ensure midpoint is well inside both reaches
    clinkMid.y = lerp(clinkMid.y, betweenY, glide(reachA + reachB - 0.22, reachA + reachB - 0.10, shDist))

    # Exact horizontal clink separation: rims kiss at ~4.4 mm (<= 5 mm) while tilted glasses keep hands cleanly apart!
    targetRimSep = infoA.r + infoB.r + 0.0044
    clinkDirX = shB.x - shA.x
    clinkDirZ = shB.z - shA.z
    clinkHorizLen = math.hypot(clinkDirX, clinkDirZ)
    if clinkHorizLen > 1e-4:
        clinkDirX /= clinkHorizLen
        clinkDirZ /= clinkHorizLen
    else:
        clinkDirX = dirX
        clinkDirZ = dirZ

    # Axis = up x clinkDir (+clinkDirZ, 0, -clinkDirX) tilts A's rim INWARD toward B and keeps A's grip/hand AWAY from B!
    tiltAxisA = T.Vector3(clinkDirZ, 0, -clinkDirX).normalize()
    tiltAxisB = T.Vector3(-clinkDirZ, 0, clinkDirX).normalize()
    peakTilt = 0.20
    tiltRad = peakTilt * wTilt

    # Target rim positions at clink
    clinkRimA = [clinkMid.x - clinkDirX * (0.5 * targetRimSep), clinkMid.y + 0.042,
        clinkMid.z - clinkDirZ * (0.5 * targetRimSep)]
    clinkRimB = [clinkMid.x + clinkDirX * (0.5 * targetRimSep), clinkMid.y + 0.042,
        clinkMid.z + clinkDirZ * (0.5 * targetRimSep)]

    # Derive corresponding clink grip positions accounting for glass tilt (clamped to reach at peak only)
    qPeakA = T.Quaternion().setFromAxisAngle(tiltAxisA, peakTilt)
    qPeakB = T.Quaternion().setFromAxisAngle(tiltAxisB, peakTilt)
    deltaRimGripA = T.Vector3(0, infoA.rimLocal[1] - infoA.gripLocal[1], 0).applyQuaternion(qPeakA)
    deltaRimGripB = T.Vector3(0, infoB.rimLocal[1] - infoB.gripLocal[1], 0).applyQuaternion(qPeakB)

    clinkGripA = clampHandTargetToReach([clinkRimA[0] - deltaRimGripA.x, clinkRimA[1] - deltaRimGripA.y,
        clinkRimA[2] - deltaRimGripA.z], shA, figureA.dims.armReach, 0.90, 0.20)
    clinkGripB = clampHandTargetToReach([clinkRimB[0] - deltaRimGripB.x, clinkRimB[1] - deltaRimGripB.y,
        clinkRimB[2] - deltaRimGripB.z], shB, figureB.dims.armReach, 0.90, 0.20)

    # Smooth shoulder-tracked curved trajectories from home grip -> clink grip -> home grip (zero boundary snap!)
    startGripA = [poseA.hands[handA].pos[0] + (shA.x - fkBaseA.shoulderStage[handA].x),
        poseA.hands[handA].pos[1] + (shA.y - fkBaseA.shoulderStage[handA].y), poseA.hands[handA].pos[2] + (shA.z
        - fkBaseA.shoulderStage[handA].z)] if not isSeatedA else baseA.hands[handA].pos
    startGripB = [poseB.hands[handB].pos[0] + (shB.x - fkBaseB.shoulderStage[handB].x),
        poseB.hands[handB].pos[1] + (shB.y - fkBaseB.shoulderStage[handB].y), poseB.hands[handB].pos[2] + (shB.z
        - fkBaseB.shoulderStage[handB].z)] if not isSeatedB else baseB.hands[handB].pos

    curGripA = blendHandArc(startGripA, clinkGripA, shA, wToast, sA, Obj(bow=0.056, lift=0.024,
        rootYaw=baseA.root.yaw or 0, side=1 if handA else -1, nearExtended=not isSeatedA))
    curGripB = blendHandArc(startGripB, clinkGripB, shB, wToast, sB, Obj(bow=0.056, lift=0.024,
        rootYaw=baseB.root.yaw or 0, side=1 if handB else -1, nearExtended=not isSeatedB))

    # Track non-toasting standing hands with their own shoulders so residual === 0
    if not isSeatedA and not at(baseA.hands, 1 - handA).grip:
        oh = 1 - handA
        poseA.hands[oh] = merge(baseA.hands[oh], pos=[baseA.hands[oh].pos[0] + (fkA.shoulderStage[oh].x
            - fkBaseA.shoulderStage[oh].x), baseA.hands[oh].pos[1] + (fkA.shoulderStage[oh].y
            - fkBaseA.shoulderStage[oh].y), baseA.hands[oh].pos[2] + (fkA.shoulderStage[oh].z
            - fkBaseA.shoulderStage[oh].z)])
    if not isSeatedB and not at(baseB.hands, 1 - handB).grip:
        oh = 1 - handB
        poseB.hands[oh] = merge(baseB.hands[oh], pos=[baseB.hands[oh].pos[0] + (fkB.shoulderStage[oh].x
            - fkBaseB.shoulderStage[oh].x), baseB.hands[oh].pos[1] + (fkB.shoulderStage[oh].y
            - fkBaseB.shoulderStage[oh].y), baseB.hands[oh].pos[2] + (fkB.shoulderStage[oh].z
            - fkBaseB.shoulderStage[oh].z)])

    gStateA = makeGlassState(curGripA, tiltAxisA, tiltRad, infoA)
    gStateB = makeGlassState(curGripB, tiltAxisB, tiltRad, infoB)

    # Enforce strict invariant across ALL u: horizontal rim center distance >= rA + rB + 0.0044
    hdx = gStateB.rimPos[0] - gStateA.rimPos[0]
    hdz = gStateB.rimPos[2] - gStateA.rimPos[2]
    horizDist = math.hypot(hdx, hdz)
    safeHoriz = infoA.r + infoB.r + 0.0042
    if horizDist < safeHoriz:
        nx = hdx / horizDist if horizDist > 1e-5 else clinkDirX
        nz = hdz / horizDist if horizDist > 1e-5 else clinkDirZ
        push = 0.5 * (safeHoriz - horizDist)
        curGripA[0] -= nx * push
        curGripA[2] -= nz * push
        curGripB[0] += nx * push
        curGripB[2] += nz * push
        gStateA = makeGlassState(curGripA, tiltAxisA, tiltRad, infoA)
        gStateB = makeGlassState(curGripB, tiltAxisB, tiltRad, infoB)
        hdx = gStateB.rimPos[0] - gStateA.rimPos[0]
        hdz = gStateB.rimPos[2] - gStateA.rimPos[2]
        horizDist = math.hypot(hdx, hdz)

    rimDist3D = math.hypot(gStateB.rimPos[0] - gStateA.rimPos[0], gStateB.rimPos[1] - gStateA.rimPos[1],
        gStateB.rimPos[2] - gStateA.rimPos[2])
    rimGap = rimDist3D - (infoA.r + infoB.r)

    gripAnchorA = get(get(get(glassA, "userData"), "anchors"), "grip") or None
    gripAnchorB = get(get(get(glassB, "userData"), "anchors"), "grip") or None
    toastPlan = planToastClearance(figureA, figureB, baseA, baseB, glassA, glassB,
        opts) if opts._toastPlan is undefined else opts._toastPlan

    targetSwA = (0.16 if isRelaxedArm(figureA) else -0.62) if nil(got := get(toastPlan, "swivelA")) else got
    targetSwB = (0.16 if isRelaxedArm(figureB) else -0.62) if nil(got_2 := get(toastPlan, "swivelB")) else got_2
    if get(toastPlan, "restOutA") and not isSeatedA and not at(baseA.hands, 1 - handA).grip:
        oh = 1 - handA
        sideO = 1 if oh else -1
        csA = math.cos(baseA.root.yaw or 0)
        snA = math.sin(baseA.root.yaw or 0)
        poseA.hands[oh].pos[0] += sideO * toastPlan.restOutA * wToast * csA
        poseA.hands[oh].pos[2] -= sideO * toastPlan.restOutA * wToast * snA
    if get(toastPlan, "restOutB") and not isSeatedB and not at(baseB.hands, 1 - handB).grip:
        oh = 1 - handB
        sideO = 1 if oh else -1
        csB = math.cos(baseB.root.yaw or 0)
        snB = math.sin(baseB.root.yaw or 0)
        poseB.hands[oh].pos[0] += sideO * toastPlan.restOutB * wToast * csB
        poseB.hands[oh].pos[2] -= sideO * toastPlan.restOutB * wToast * snB

    poseA.hands[handA] = merge(baseA.hands[handA], pos=curGripA, swivel=lerp((-0.58 if isSeatedA
        else default(figureA.standingSwivel, -0.72)) if nil(baseA.hands[handA].swivel) else baseA.hands[handA].swivel,
        targetSwA, wToast), roll=lerp((0 if isSeatedA else -1.32) if nil(baseA.hands[handA].roll)
        else baseA.hands[handA].roll, -1.12, wToast), shape=blendHandShape(baseA.hands[handA].shape,
        GESTURE_HAND_SHAPES.glass_hold, wToast), grip=Obj(obj=glassA, hand=handA, anchor=gripAnchorA) if gripAnchorA
        else baseA.hands[handA].grip)
    poseB.hands[handB] = merge(baseB.hands[handB], pos=curGripB, swivel=lerp((-0.58 if isSeatedB
        else default(figureB.standingSwivel, -0.72)) if nil(baseB.hands[handB].swivel) else baseB.hands[handB].swivel,
        targetSwB, wToast), roll=lerp((0 if isSeatedB else -1.32) if nil(baseB.hands[handB].roll)
        else baseB.hands[handB].roll, -1.12, wToast), shape=blendHandShape(baseB.hands[handB].shape,
        GESTURE_HAND_SHAPES.glass_hold, wToast), grip=Obj(obj=glassB, hand=handB, anchor=gripAnchorB) if gripAnchorB
        else baseB.hands[handB].grip)

    holdToastGlass(figureA, poseA, glassA, gStateA, handA)
    holdToastGlass(figureB, poseB, glassB, gStateB, handB)
    if gripAnchorA:
        poseA.gripTargets = [Obj(obj=glassA, hand=handA, anchor=gripAnchorA)]
    if gripAnchorB:
        poseB.gripTargets = [Obj(obj=glassB, hand=handB, anchor=gripAnchorB)]

    gAId = get(get(get(get(glassA, "userData"), "nx"), "prop"), "id") or get(glassA, "name") or "glassA"
    gBId = get(get(get(get(glassB, "userData"), "nx"), "prop"), "id") or get(glassB, "name") or "glassB"
    allow = [[gAId, gBId], [figureA.name, gAId, "handL" if handA else "handR", gAId], [figureB.name, gBId,
        "handL" if handB else "handR", gBId]]

    contacts = Obj(active=True, kind="glass_toast", clinkPoint=[clinkMid.x, clinkMid.y + 0.042, clinkMid.z],
        rimGap=rimGap, rimCenterHorizDist=horizDist, minHorizReq=minHorizReq, allow=allow)
    poseA.contacts = contacts
    poseB.contacts = contacts
    return Obj(poseA=poseA, poseB=poseB, glassA=gStateA, glassB=gStateB, clinkPoint=contacts.clinkPoint,
        contacts=contacts)

def planToastClearance(figureA, figureB, baseA, baseB, glassA, glassB, opts):
    needsSolve = bool(figureA.garments or figureB.garments or isRelaxedArm(figureA) or isRelaxedArm(figureB))
    if not needsSolve:
        return None

    map = getPairCacheMap(figureA, figureB)
    handA = default(opts.handA, 0)
    handB = default(opts.handB, 0)
    key = join(["toast", handA, handB, fixed(baseA.root.x, 4), fixed(baseA.root.z, 4), fixed(baseA.root.yaw or 0, 3),
        fixed(baseA.hips.dy, 4), fixed(baseB.root.x, 4), fixed(baseB.root.z, 4), fixed(baseB.root.yaw or 0, 3),
        fixed(baseB.hips.dy, 4)], "|")
    if map.has(key):
        return map.get(key)

    savedA = figureA.pose
    savedB = figureB.pose
    plan = Obj(swivelA=0.16 if isRelaxedArm(figureA) else -0.62, swivelB=0.16 if isRelaxedArm(figureB) else -0.62,
        restOutA=0, restOutB=0)
    uProbe = [0.22, 0.45, 0.72]

    def fn(*_):
        outA = bodyOutlineOf(figureA)
        outB = bodyOutlineOf(figureB)

        def pickOne(isA):
            fig = figureA if isA else figureB
            ownOut = outA if isA else outB
            hand = handA if isA else handB
            rel = isRelaxedArm(fig)
            grid = [0.06, 0.16, 0.26, 0.36, 0.48, 0.60] if rel else [-0.56, -0.64, -0.74, -0.84]
            bestSw = grid[0]
            bestCost = math.inf
            for sw in grid:
                if isA:
                    plan.swivelA = sw
                else:
                    plan.swivelB = sw
                maxD = -math.inf
                maxP = 0
                for up in uProbe:
                    r = poseGlassToast(figureA, figureB, baseA, baseB, glassA, glassB, up, merge(opts, _toastPlan=plan))
                    fig.applyPose(r.poseA if isA else r.poseB)
                    ownOut.update(None, Obj(unpressed=True))
                    maxD = max(maxD, armDepth(fig, hand, Obj(outline=ownOut, includeHand=True, from06=False,
                        signed=True, skipUpdate=True)))
                    maxP = max(maxP, evalArmPosturePenalty(fig, hand))
                cost = max(0, maxD + 0.0055) * 1800 + maxP + abs(sw - (0.16 if rel else -0.62)) * 0.4
                if cost < bestCost:
                    bestCost = cost
                    bestSw = sw
            if isA:
                plan.swivelA = bestSw
            else:
                plan.swivelB = bestSw

            # Also keep resting opposite hand clear during forward toast lean
            oh = 1 - hand
            for om in [0, 0.015, 0.030, 0.045, 0.060]:
                if isA:
                    plan.restOutA = om * fig.dims.scale
                else:
                    plan.restOutB = om * fig.dims.scale
                maxD = -math.inf
                for up in [0.45]:
                    r = poseGlassToast(figureA, figureB, baseA, baseB, glassA, glassB, up, merge(opts, _toastPlan=plan))
                    fig.applyPose(r.poseA if isA else r.poseB)
                    ownOut.update(None, Obj(unpressed=True))
                    maxD = max(maxD, armDepth(fig, oh, Obj(outline=ownOut, includeHand=True, from06=False, signed=True,
                        skipUpdate=True)))
                if maxD <= -0.004:
                    break

        pickOne(True)
        pickOne(False)
    restClothes([figureA, figureB], fn)

    if savedA:
        figureA.applyPose(savedA)

        figureA.root.updateMatrixWorld(True)
    if savedB:
        figureB.applyPose(savedB)
        figureB.root.updateMatrixWorld(True)

    if map.size > 32:
        map.clear()
    map.set(key, plan)
    return plan

def applyGlassToast(figureA=undefined, figureB=undefined, baseA=undefined, baseB=undefined, glassA=undefined,
        glassB=undefined, u=undefined, opts=undefined, *_):
    """Applies `poseGlassToast` to both figures AND aligns both tumblers cleanly to each
    figure's solved grasp point (guaranteeing 0.000 mm grip slip).
    """
    if opts is undefined:
        opts = Obj()
    res = poseGlassToast(figureA, figureB, baseA, baseB, glassA, glassB, u, opts)
    handA = default(opts.handA, 0)
    handB = default(opts.handB, 0)
    stage = figureA.root.parent

    figureA.applyPose(res.poseA)
    figureB.applyPose(res.poseB)

    def alignGlass(fig, handIdx, glass, gState):
        if not glass or not get(glass, "isObject3D"):
            return
        q = T.Quaternion(gState.quat[0], gState.quat[1], gState.quat[2], gState.quat[3])
        grip = get(get(glass.userData, "anchors"), "grip")
        solvedGrasp = fig.state.hands[handIdx].grasp
        if get(grip, "isObject3D"):
            alignAnchorTo(glass, grip, stage, [solvedGrasp.x, solvedGrasp.y, solvedGrasp.z], q)
        else:
            setStageTransform(glass, stage, T.Vector3(gState.pos[0], gState.pos[1], gState.pos[2]), q)
        if get(get(glass.userData, "nx"), "prop"):
            glass.userData.nx.prop.held = True

    alignGlass(figureA, handA, glassA, res.glassA)
    alignGlass(figureB, handB, glassB, res.glassB)
    return res

def evalComfortPatCore(giver, receiver, baseG, baseR, uc, opts, patPlan):
    poseG = clonePose(baseG)
    poseR = clonePose(baseR)

    sG = giver.dims.scale
    sR = receiver.dims.scale
    handG = resolveDominantHand(giver, opts) if nil(opts.hand) else opts.hand
    sideG = 1 if handG else -1
    isSeatedG = baseG.hips.dy < giver.dims.hipStand * 0.82

    wReach = smoothTrap(uc, 0.0, 0.34, 0.66, 1.0)
    wGaze = smoothTrap(uc, 0.06, 0.34, 0.72, 1.0)
    wHold = smoothTrap(uc, 0.32, 0.38, 0.64, 0.70)

    fkG0 = evalPoseFK(giver, baseG)
    fkR0 = evalPoseFK(receiver, baseR)
    targetShIdx = undefined
    if opts.targetShoulder == 0 or opts.targetShoulder == "right":
        targetShIdx = 0
    elif opts.targetShoulder == 1 or opts.targetShoulder == "left":
        targetShIdx = 1
    else:
        d0 = fkG0.shoulderStage[handG].distanceTo(fkR0.shoulderStage[0])
        d1 = fkG0.shoulderStage[handG].distanceTo(fkR0.shoulderStage[1])
        targetShIdx = 0 if d0 <= d1 else 1

    toGiverX = fkG0.headStagePos.x - fkR0.headStagePos.x
    toGiverY = fkG0.headStagePos.y - fkR0.headStagePos.y
    toGiverZ = fkG0.headStagePos.z - fkR0.headStagePos.z
    horizR = math.hypot(toGiverX, toGiverZ)
    rawYawR = wrapAngle(math.atan2(toGiverX, toGiverZ) - ((baseR.root.yaw or 0) + (baseR.hips.yaw or 0)))
    rawPitchR = math.atan2(-float(toGiverY), max(0.12, horizR))

    clampedYawR = clamp(rawYawR, -0.78, 0.78)
    clampedPitchR = clamp(rawPitchR, -0.34, 0.28)
    targetShSide = 1 if targetShIdx else -1
    effYawR = clampedYawR + targetShSide * 0.08 if abs(clampedYawR) < 0.06 else clampedYawR
    rSpineYaw = clamp(effYawR * 0.30, -0.28, 0.28) * wGaze
    rHeadYaw = (effYawR - clamp(effYawR * 0.30, -0.28, 0.28)) * wGaze
    rHeadPitch = (clampedPitchR + 0.055) * wGaze
    rHeadRoll = clamp(effYawR * 0.08 + targetShSide * 0.04, -0.09, 0.09) * wGaze

    poseR.spine.yaw = (baseR.spine.yaw or 0) + rSpineYaw
    poseR.head.yaw = (baseR.head.yaw or 0) + rHeadYaw
    poseR.head.pitch = (baseR.head.pitch or 0) + rHeadPitch
    poseR.head.roll = (baseR.head.roll or 0) + rHeadRoll
    poseR.spineDistribution = buildSpineDist(poseR.spine, baseR)

    fkR = evalPoseFK(receiver, poseR)
    shR = fkR.shoulderStage[targetShIdx]

    if baseR.hips.dy >= receiver.dims.hipStand * 0.82:
        csR = math.cos(baseR.root.yaw or 0)
        snR = math.sin(baseR.root.yaw or 0)
        for i in range(2):
            if not baseR.hands[i].grip:
                pushR = (get(get(patPlan, "restOutR"), i) or 0) * wGaze * (1 if i else -1)
                poseR.hands[i] = merge(baseR.hands[i], pos=[baseR.hands[i].pos[0] + (fkR.shoulderStage[i].x
                    - fkR0.shoulderStage[i].x) + pushR * csR, baseR.hands[i].pos[1] + (fkR.shoulderStage[i].y
                    - fkR0.shoulderStage[i].y), baseR.hands[i].pos[2] + (fkR.shoulderStage[i].z
                    - fkR0.shoulderStage[i].z) - pushR * snR])

    toShX = shR.x - fkG0.shoulderStage[handG].x
    toShY = shR.y - fkG0.shoulderStage[handG].y
    toShZ = shR.z - fkG0.shoulderStage[handG].z
    distToSh = math.hypot(toShX, toShY, toShZ)
    giverLeanNeeded = max(0, distToSh - giver.dims.armReach * 0.70)
    downNeed = max(0, -toShY - 0.14 * sG)

    rawYawG = wrapAngle(math.atan2(shR.x - baseG.root.x, shR.z - baseG.root.z) - (baseG.root.yaw or 0))
    gSpinePitch = clamp(0.08 + giverLeanNeeded * 0.75 + downNeed * 0.55, 0.06, 0.38) * wReach
    gSpineYaw = clamp(rawYawG * 0.38, -0.32, 0.32) * wReach
    gHeadYaw = clamp(rawYawG * 0.45, -0.45, 0.45) * wReach
    gHeadPitch = clamp(math.atan2(-float(fkR.headStagePos.y - fkG0.headStagePos.y), max(0.20,
        horizR)) - gSpinePitch * 0.5, -0.22, 0.32) * wReach
    gHipDrop = clamp((downNeed - 0.12) * 0.45, 0, 0.12 * sG) * wReach if not isSeatedG and downNeed > 0.12 else 0

    poseG.hips.dy = baseG.hips.dy - gHipDrop
    poseG.hips.dz = (baseG.hips.dz or 0) + (clamp(giverLeanNeeded * 0.12, 0, 0.04 * sG) * wReach if not isSeatedG
        else 0)
    clampHipHeightForFeet(giver, poseG)

    poseG.spine.pitch = (baseG.spine.pitch or 0) + gSpinePitch
    poseG.spine.yaw = (baseG.spine.yaw or 0) + gSpineYaw
    poseG.head.pitch = (baseG.head.pitch or 0) + gHeadPitch
    poseG.head.yaw = (baseG.head.yaw or 0) + gHeadYaw
    poseG.head.roll = (baseG.head.roll or 0) - sideG * 0.05 * wReach
    poseG.spineDistribution = buildSpineDist(poseG.spine, baseG)

    fkG = evalPoseFK(giver, poseG)
    shG = fkG.shoulderStage[handG]

    legFillR = 0.94 + 0.06 * receiver.build
    deltoidR = 0.062 * legFillR * sR

    # Outward normal on outer-upper deltoid / shoulder cap (laterally away from receiver's neck!)
    nDeltoid = T.Vector3(shG.x - shR.x, 0, shG.z - shR.z)
    if nDeltoid.lengthSq() > 1e-6:
        nDeltoid.normalize().multiplyScalar(0.35 if patPlan else 0.55)
    else:
        nDeltoid.set(0, 0, 0)
    outLatX = targetShSide * math.cos(baseR.root.yaw or 0)
    outLatZ = -targetShSide * math.sin(baseR.root.yaw or 0)
    if get(patPlan, "outBias"):
        # Bias squarely onto outer shoulder deltoid / upper shoulder blade, away from receiver's neck
        nDeltoid.x += outLatX * patPlan.outBias
        nDeltoid.z += outLatZ * patPlan.outBias
    upDiff = shR.y - shG.y
    nY = (clamp(0.72 - upDiff * 1.4, 0.36, 0.68) if upDiff > 0.06 else 0.68) if patPlan else 0.84
    nDeltoid.y += nY
    nDeltoid.normalize()

    # Palm-down tangent onto outer deltoid / upper shoulder blade: fingers drape backward & outward
    # across the shoulder crest rather than pointing upward beside the neck!
    fingerDir = T.Vector3(shR.x - shG.x, -0.22 if patPlan else -0.2, shR.z - shG.z)
    if patPlan:
        fingerDir.x += outLatX * 0.28
        fingerDir.z += outLatZ * 0.28
        fingerDir.addScaledVector(nDeltoid, -fingerDir.dot(nDeltoid))
    if fingerDir.lengthSq() < 1e-6:
        fingerDir.set(0, 0, 1)
    else:
        fingerDir.normalize()
    palmQuat = buildPalmQuat(nDeltoid, fingerDir)

    # Rhythmic gentle pats (>= 2 complete pats during hold [0.34, 0.66]; patCount=2.0 puts peak touch right at u=0.50!)
    patPhase = clamp((uc - 0.34) / 0.32, 0, 1)
    patCount = 2.0 if patPlan else 2.5
    patOsc = 0.5 - 0.5 * math.cos(tau * patCount * patPhase)
    baseTouchGap = default(get(patPlan, "touchGap"), 0.012)
    gapAtHold = baseTouchGap + (0.014 if patPlan else 0.012) * patOsc * wHold

    # Center the palm pad (not the wrist bone!) directly on the outer deltoid cap when patPlan is active
    wristBack = 0.042 * sG if patPlan else 0
    patContact = [shR.x + nDeltoid.x * (deltoidR + gapAtHold) - fingerDir.x * wristBack,
        shR.y + nDeltoid.y * (deltoidR + gapAtHold) - fingerDir.y * wristBack, shR.z + nDeltoid.z * (deltoidR
        + gapAtHold) - fingerDir.z * wristBack]

    clampedTarget = clampHandTargetToReach(patContact, shG, giver.dims.armReach, 0.92, 0.20)
    minClear = 0 if patPlan else deltoidR + 0.008
    def enforceOutsideDeltoid(pt):
        if minClear <= 0:
            return pt
        dx = pt[0] - shR.x
        dy = pt[1] - shR.y
        dz = pt[2] - shR.z
        dist = math.hypot(dx, dy, dz)
        if dist < minClear:
            if dist > 1e-6:
                k = minClear / dist
                return [shR.x + dx * k, shR.y + dy * k, shR.z + dz * k]
            return [shR.x + nDeltoid.x * minClear, shR.y + nDeltoid.y * minClear, shR.z + nDeltoid.z * minClear]
        return pt

    safeTarget = enforceOutsideDeltoid(clampedTarget)
    fromH = baseG.hands[handG]
    fromPosG = [fromH.pos[0] + (shG.x - fkG0.shoulderStage[handG].x), fromH.pos[1] + (shG.y
        - fkG0.shoulderStage[handG].y), fromH.pos[2] + (shG.z
        - fkG0.shoulderStage[handG].z)] if not isSeatedG else fromH.pos
    transitArc = math.sin(pi * wReach)
    handPos = blendHandArc(fromPosG, safeTarget, shG, wReach, sG, Obj(bow=default(get(patPlan, "bow"), 0.09),
        lift=default(get(patPlan, "lift"), 0.025), rootYaw=baseG.root.yaw or 0, side=sideG, nearExtended=not isSeatedG))
    transitLift = 0.105 if patPlan else 0.055
    handPos[0] += nDeltoid.x * transitLift * sG * transitArc
    handPos[1] += nDeltoid.y * transitLift * sG * transitArc
    handPos[2] += nDeltoid.z * transitLift * sG * transitArc

    gx = shG.x - shR.x
    gz = shG.z - shR.z
    gl = got if truthy(got := math.hypot(gx, gz)) else 1
    away = ((handPos[0] - shR.x) * gx + (handPos[2] - shR.z) * gz) / gl
    level = clamp(div(handPos[1] - shR.y + 0.02 * sG, 0.24 * sG), -1, 1)
    lack = (deltoidR + 0.045) * math.cos(0.5 * pi * level) ** 2 - away
    berth = (0 if lack <= -0.05 else lack if lack >= 0.05 else (lack + 0.05) ** 2 / 0.2) * (1 - glide(0.87 if patPlan
        else 0.9, 1, wReach))
    handPos[0] += gx / gl * berth
    handPos[2] += gz / gl * berth
    if not patPlan:
        near = T.Vector3(handPos[0] - shR.x, handPos[1] - shR.y, handPos[2] - shR.z)
        slack = minClear - near.length()
        if slack > -0.03 and slack < 0.03:
            near.setLength(near.length() + (slack + 0.03) ** 2 / 0.12 * (1 - wHold))
            handPos = [shR.x + near.x, shR.y + near.y, shR.z + near.z]
        handPos = enforceOutsideDeltoid(handPos)

    if not isSeatedG and not at(baseG.hands, 1 - handG).grip:
        oh = 1 - handG
        pushG = (get(patPlan, "restOutG") or 0) * wReach * (1 if oh else -1)
        csG = math.cos(baseG.root.yaw or 0)
        snG = math.sin(baseG.root.yaw or 0)
        poseG.hands[oh] = merge(baseG.hands[oh], pos=[baseG.hands[oh].pos[0] + (fkG.shoulderStage[oh].x
            - fkG0.shoulderStage[oh].x) + pushG * csG, baseG.hands[oh].pos[1] + (fkG.shoulderStage[oh].y
            - fkG0.shoulderStage[oh].y), baseG.hands[oh].pos[2] + (fkG.shoulderStage[oh].z - fkG0.shoulderStage[oh].z)
            - pushG * snG])

    relG = isRelaxedArm(giver)
    nomSwivel = lerp((-0.58 if isSeatedG else default(giver.standingSwivel, -0.72)) if nil(fromH.swivel)
        else fromH.swivel, (0.24 if relG else -0.68) if nil(got_2 := get(patPlan, "swivel")) else got_2, wReach)
    handRoll = lerp((0 if isSeatedG else -1.32) if nil(fromH.roll) else fromH.roll, -0.35, wReach)
    handShape = blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.pat_palm, wReach)

    effSwivel = nomSwivel
    if not patPlan:
        swRes = bisectElbowSwivelOutsideTorso(giver, fkG, handG, handPos, nomSwivel, handRoll, handShape, fromH.floor,
            receiver, fkR, Obj(armPad=0.042, targetQ=1.03))
        effSwivel = lerp(nomSwivel, swRes.swivel, glide(0, 0.14, wReach))

    poseG.hands[handG] = merge(fromH, pos=handPos, quat=palmQuat, hold=glide(0.14, 0.88, wReach) * 0.85,
        swivel=effSwivel, roll=handRoll, shape=handShape)

    deltoidGap = math.hypot(handPos[0] - shR.x, handPos[1] - shR.y, handPos[2] - shR.z) - deltoidR
    allow = [[giver.name, receiver.name, "handL" if handG else "handR", "upperArmL" if targetShIdx else "upperArmR"],
        [giver.name, receiver.name, "handL" if handG else "handR", "torsoUpper"], [giver.name, receiver.name,
        "forearmL" if handG else "forearmR", "upperArmL" if targetShIdx else "upperArmR"]]

    contacts = Obj(active=True, kind="comfort_pat", deltoidGap=deltoidGap, deltoidRadius=deltoidR,
        targetShoulder=targetShIdx, patCount=2, receiverGazeYaw=poseR.head.yaw + poseR.spine.yaw, allow=allow)
    poseG.contacts = contacts
    poseR.contacts = contacts
    return Obj(poseG=poseG, poseR=poseR, contacts=contacts)

def planPatClearance(giver, receiver, baseG, baseR, opts):
    needsSolve = bool(isRelaxedArm(giver) or isRelaxedArm(receiver) or get(get(giver.hands, 0),
        "articulated") or get(get(receiver.hands, 0), "articulated"))
    if not needsSolve:
        return None

    map = getPairCacheMap(giver, receiver)
    handG = resolveDominantHand(giver, opts) if nil(opts.hand) else opts.hand
    key = join(["pat", handG, default(opts.targetShoulder, "auto"), fixed(baseG.root.x, 4), fixed(baseG.root.z, 4),
        fixed(baseG.root.yaw or 0, 3), fixed(baseG.hips.dy, 4), fixed(baseR.root.x, 4), fixed(baseR.root.z, 4),
        fixed(baseR.root.yaw or 0, 3), fixed(baseR.hips.dy, 4)], "|")
    if map.has(key):
        return map.get(key)

    savedG = giver.pose
    savedR = receiver.pose
    relG = isRelaxedArm(giver)
    plan = Obj(swivel=0.24 if relG else -0.68, touchGap=0.044, outBias=0.42, bow=0.12, lift=0.05, restOutG=0,
        restOutR=[0, 0])
    uProbe = [0.16, 0.295, 0.38, 0.50, 0.62, 0.705, 0.78]

    def fn(*_):
        outG = bodyOutlineOf(giver)
        outR = bodyOutlineOf(receiver)

        swGrid = [0.08, 0.22, 0.36, 0.50, 0.64] if relG else [-0.58, -0.70, -0.82, -0.94]
        biasGrid = [0.58, 0.76, 0.94]

        best = merge(plan)
        bestCost = math.inf

        for outBias in biasGrid:
            cleanFound = False
            for sw in swGrid:
                # Bisect `touchGap` directly at peak contact (u = 0.50) against exact dressed shoulder + trunk solids
                # so the palm pad sits 1.5..3.0 mm off the outer deltoid surface (<= 4 mm contact, 0 mm clip!).
                probe0 = evalComfortPatCore(giver, receiver, baseG, baseR, 0.50, opts, merge(plan, swivel=sw,
                    outBias=outBias, touchGap=0.02, bow=0.13, lift=0.055))
                targetShIdx = probe0.contacts.targetShoulder
                lo = -0.015
                hi = 0.065
                for k in range(10):
                    mid = 0.5 * (lo + hi)
                    rc = evalComfortPatCore(giver, receiver, baseG, baseR, 0.50, opts, merge(plan, swivel=sw,
                        outBias=outBias, touchGap=mid, bow=0.13, lift=0.055))
                    giver.applyPose(rc.poseG)
                    receiver.applyPose(rc.poseR)
                    outR.update(None, Obj(unpressed=True))
                    st = measureHandToShoulderStats(giver, handG, receiver, targetShIdx, outR)
                    # Target maxD === -0.0004 (~1.5..2.5 mm crisp surface contact, strictly <= 4 mm & 0 mm clip!)
                    if st.maxD > -0.0004:
                        lo = mid
                    else:
                        hi = mid
                cand = merge(plan, swivel=sw, outBias=outBias, touchGap=0.5 * (lo + hi), bow=0.13, lift=0.055)

                maxOwn = -math.inf
                maxOther = -math.inf
                maxAA = -math.inf
                maxSurfD = -math.inf
                peakGap = math.inf
                peakTipGap = math.inf
                maxPost = 0
                for up in uProbe:
                    r = evalComfortPatCore(giver, receiver, baseG, baseR, up, opts, cand)
                    giver.applyPose(r.poseG)
                    receiver.applyPose(r.poseR)
                    outG.update(None, Obj(unpressed=True))
                    outR.update(None, Obj(unpressed=True))
                    maxOwn = max(maxOwn, armDepth(giver, handG, Obj(outline=outG, includeHand=True, from06=False,
                        signed=True, skipUpdate=True)))
                    # Check forearm/upperarm (without hand) against receiver trunk & non-target arm, and exact hand against target shoulder!
                    st = measureHandToShoulderStats(giver, handG, receiver, targetShIdx, outR)
                    maxSurfD = max(maxSurfD, st.maxD)
                    if abs(up - 0.50) < 0.02:
                        peakGap = st.palmGap
                        peakTipGap = st.tipGap
                    maxOther = max(maxOther, measureArmVsOtherOutline(giver, handG, outG, outR))
                    maxAA = max(maxAA, measureArmVsArmDepth(giver, handG, outG, receiver, 1 - targetShIdx, outR, True))
                    maxPost = max(maxPost, evalArmPosturePenalty(giver, handG))

                cost = max(0, maxSurfD + 0.0002) * 45000 + max(0, peakGap - 0.0032) * 42000 + max(0,
                    peakTipGap - 0.018) * 6000 + max(0, maxAA + 0.006) * 35000 + max(0,
                    maxOther + 0.0006) * 30000 + max(0, maxOwn + 0.005) * 25000 + maxPost + abs(outBias - 0.74) * 0.5
                if cost < bestCost:
                    bestCost = cost
                    best = cand
                if maxSurfD <= -0.0001 and peakGap <= 0.0032 and maxAA <= -0.005 and maxOther <= -0.0004 and maxOwn <= -0.004 and maxPost <= 1e-4:
                    cleanFound = True
                    break
            if cleanFound:
                break

        assign(plan, best)

        # Clear resting hands of giver and receiver during sympathetic lean/turn
        for om in [0, 0.015, 0.030, 0.045]:
            plan.restOutG = om * giver.dims.scale
            r = evalComfortPatCore(giver, receiver, baseG, baseR, 0.50, opts, plan)
            giver.applyPose(r.poseG)
            outG.update(None, Obj(unpressed=True))
            if armDepth(giver, 1 - handG, Obj(outline=outG, includeHand=True, from06=False, signed=True,
                    skipUpdate=True)) <= -0.004:
                break
        for h in range(2):
            for om in [0, 0.015, 0.030, 0.045]:
                plan.restOutR[h] = om * receiver.dims.scale
                r = evalComfortPatCore(giver, receiver, baseG, baseR, 0.50, opts, plan)
                receiver.applyPose(r.poseR)
                outR.update(None, Obj(unpressed=True))
                if armDepth(receiver, h, Obj(outline=outR, includeHand=True, from06=False, signed=True,
                        skipUpdate=True)) <= -0.004:
                    break
    restClothes([giver, receiver], fn)

    if savedG:
        giver.applyPose(savedG)

        giver.root.updateMatrixWorld(True)
    if savedR:
        receiver.applyPose(savedR)
        receiver.root.updateMatrixWorld(True)

    if map.size > 32:
        map.clear()
    map.set(key, plan)
    return plan

def poseComfortPat(giver=undefined, receiver=undefined, baseG=undefined, baseR=undefined, u=undefined, opts=undefined,
        *_):
    """Comfort Pat (`poseComfortPat`):
    - Giver palm lands cleanly outside receiver's dressed deltoid with >= 2 rhythmic gentle pats
      (strictly zero shoulder/arm/trunk penetration).
    - Receiver turns gaze smoothly toward giver.
    - Supports standing+standing, asymmetric height pairs, AND seated+standing pairs!
    - Exact boundary identity at u <= 0 and u >= 1.
    """
    if opts is undefined:
        opts = Obj()
    uc = clamp(u if is_finite(u) else 0, 0, 1)
    if uc <= 0 or uc >= 1:
        poseG = clonePose(baseG)
        poseR = clonePose(baseR)
        contacts = Obj(active=False, kind="comfort_pat", deltoidGap=math.inf, patCount=0, allow=[])
        poseG.contacts = contacts
        poseR.contacts = contacts
        return Obj(poseG=poseG, poseR=poseR, contacts=contacts)
    patPlan = planPatClearance(giver, receiver, baseG, baseR, opts)
    return evalComfortPatCore(giver, receiver, baseG, baseR, uc, opts, patPlan)

# ── 3. Frozen Gesture Catalog ────────────────────────────────────────────────
GESTURE_CATALOG = freeze_data(Obj(EMOTIONAL_GESTURES=EMOTIONAL_GESTURES, INTERACTION_GESTURES=INTERACTION_GESTURES,
    GESTURE_HAND_SHAPES=GESTURE_HAND_SHAPES, poseEmotionalGesture=poseEmotionalGesture, poseSurprise=poseSurprise,
    poseAnger=poseAnger, poseRhetoric=poseRhetoric, poseLaugh=poseLaugh, poseGriefSigh=poseGriefSigh,
    poseShrug=poseShrug, poseBeckon=poseBeckon, poseDismiss=poseDismiss, poseHug=poseHug, poseKiss=poseKiss,
    poseRestHeadOnInstrument=poseRestHeadOnInstrument, poseGlassToast=poseGlassToast, applyGlassToast=applyGlassToast,
    poseComfortPat=poseComfortPat))
