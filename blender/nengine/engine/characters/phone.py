# SPDX-License-Identifier: MIT
# Translated from src/characters/phone.js. Do not edit.
"""NEngine Phone, Texting & Tablet Choreography Controller

Drives handheld phones (`slab_phone_2024`, `touch_phone_2007`, `keypad_phone_2000`),
desk telephones (`dial_telephone_1937`, `push_button_telephone_1975`), and tablets
(`tablet_2010`, `tablet_2025`) from the media catalog across both seated and standing
postures, with articulated hands and clean mitt degradation.

Supported modes:
- `planPhoneUse` / `posePhone` / `applyPhone`:
  - `mode: 'scroll'`    — one-handed cradle (`HAND_POSES.phone_hold`) + `createThumbSwipe`
                          scrolling with screen content synchronized to thumb contact
  - `mode: 'text_one'`  — one-handed thumb texting (~30 WPM, ~380 ms IKI) driving soft keys
                          (or physical keypad on `keypad_phone_2000`)
  - `mode: 'text_two'`  — two-handed lower-edge cradle with alternating left/right thumbs
                          (~38 WPM, ~267 ms IKI, never striking in phase)
  - `mode: 'call'`      — raising & lowering a mobile phone OR desk telephone handset cleanly
                          to the ear with exact skull-ellipsoid clearance (zero head clipping),
                          natural 7 deg head tilt, and cord tracking (`followHandset`)
- `planTabletUse` / `poseTablet` / `applyTablet`:
  - Seated (desk-rested or held) and standing (forearm-cradled) tapping & swiping with an
    articulated index finger (`tabletPoint`) at realistic 85-115 ms tap dwell and smooth
    synchronized scrolling.
"""
import math
from ..js import (Error, Map, Obj, RangeError, Set, at, default, div, fields, freeze_data, get, includes, irange,
    iround, join, length, nil, put, rem, set_item, text as js_text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, hash01, lerp
from ..library.anchors import anchorsOf
from .figures import HAND_PRESETS, clonePose
from .hand_poses import HAND_POSES
from .hand_grasp import fitGrasp, fitPinchGrasp, graspSlab, placeGrasp
from .hand_motion import (createFingerPress, createGripDrift, createReachGrasp, createThumbSwipe, planHandTransition)
from .hand_model import createHandPose, createHandShapeBuffer
from .body_outline import armDepth, bodyOutlineOf
from .arm_posture import ARM_POSTURE_LIMITS, readArmPosture
from .prop_choreography import armAngles

# Supported realistic phone postures (`mode` or `posture` option in `planPhoneUse`).
PHONE_POSTURES = freeze_data(["ear", "lap", "two_thumbs"])

# Forearm-aligned palm cradle for ear calls & lap reading: soft-open fingers & thumb sit cleanly
# behind the phone back & outer rail (`<= 1.0 mm` penetration, zero front-glass protrusion).
EAR_CRADLE_POSE = createHandPose(Obj(thumb=[0, 8, 2, 4], index=[2, 6, 4, 2], middle=[2, 6, 4, 0], ring=[3, 6, 4, -2],
    little=[4, 6, 4, -4], arch=3, contact=[0, -0.024, 0.068]))

# Forearm-aligned two-thumb cradle: middle/ring/little curl cleanly under/behind the phone back
# with index bracing the upper side edge and thumb resting squarely over the lower screen surface.
TWO_THUMB_POSE = createHandPose(Obj(thumb=[20, 22, 16, 12], index=[14, 22, 14, 2], middle=[22, 34, 18, 0], ring=[26, 36,
    18, -2], little=[28, 34, 18, -4], arch=6, contact=[0, -0.024, 0.082]))

PHONE_SWIVELS = freeze_data([-0.25, -0.15, -0.05, 0.0, 0.05, 0.12, 0.20, 0.30, 0.44, 0.60, 0.78, 0.90])
_phArmPosture = Obj()
_phWrist = Obj(flex=0, dev=0, twist=0, elbow=0)
_phSwivelCache = Map()
from .activity_kit import (HALF_PI, RAD, ACTIVITY_HAND_POSES, minJerk, minJerkWindow, smoothBell, isArticulated,
    cloneBasePose, setPropHeld, deskElbowFloor, setHandPos, setHandQuat, worldToStage, createStageFrame,
    anchorStageFrame, localOffsetInProp, setPropStageTransform, alignPropAnchor, handQuatFromAxes,
    handQuatFromDorsalAndFingers, evalHeadEarFrame, enforceSkullClearance, applyGazeToward, applyReachLean,
    applyDeskBreath, applyStandingSway, figureBasis)

DEFAULT_MSG = "on my way now should arrive in ten minutes see you at the desk"
LEFT_SOFT = Set("qwertasdfgzxcvb")

# Pre-allocated scratch variables (zero per-call heap allocations).
_fwd = T.Vector3()
_right = T.Vector3()
_up = T.Vector3(0, 1, 0)
_pX = T.Vector3()
_pY = T.Vector3()
_pZ = T.Vector3()
_hX = T.Vector3()
_hY = T.Vector3()
_hZ = T.Vector3()
_vA = T.Vector3()
_vB = T.Vector3()
_vC = T.Vector3()
_vReadPos = T.Vector3()
_vEarPos = T.Vector3()
_vPhonePos = T.Vector3()
_vHandPos = T.Vector3()
_vGaze = T.Vector3()
_vRestPos = T.Vector3()
_vCradlePos = T.Vector3()
_vPrev = T.Vector3()
_vNext = T.Vector3()
_qSlab = T.Quaternion()
_qReadSlab = T.Quaternion()
_qEarSlab = T.Quaternion()
_qPhone = T.Quaternion()
_qHand = T.Quaternion()
_qHand2 = T.Quaternion()
_qRest = T.Quaternion()
_qBlend = T.Quaternion()
_qCradle = T.Quaternion()
_qEarHandset = T.Quaternion()
_qHalfX = T.Quaternion().setFromAxisAngle(T.Vector3(1, 0, 0), HALF_PI)
_qNegHalfX = T.Quaternion().setFromAxisAngle(T.Vector3(1, 0, 0), -HALF_PI)
_mBasis = T.Matrix4()
_screenFrame = createStageFrame()
_earFrame = Obj(headFrame=None, earPoint=T.Vector3(), earNormal=T.Vector3(), cheekDown=T.Vector3(),
    headForward=T.Vector3(), headUp=T.Vector3(), scale=1)
_gazeOpts = Obj(weight=0.9, maxYaw=0.45, maxPitch=0.64, thoraxShare=0.16)
_breathCall = Obj(rateHz=0.19, wristLock=False)
_breathDesk = Obj(rateHz=0.19, wristLock=True)
_swayOpts = Obj(amp=0.5)
_placeOpts = Obj(hand=0, flip=False)
_defaultTabUV = freeze_data([0.55, 0.45])

def tabStartUV(ev):
    return ev["from"] if ev.kind == "swipe" else None

def tabEndUV(ev):
    return ev.to if ev.kind == "swipe" else None

def screenToStageAt(sf, sw, sh, u, v, lift, target):
    return target.copy(sf.origin).addScaledVector(sf.x, (u - 0.5) * sw).addScaledVector(sf.y,
        (v - 0.5) * sh).addScaledVector(sf.z, lift)

_softOut = [0.5, 0.2, -1]
COS22 = math.cos(22 * RAD)
SIN22 = math.sin(22 * RAD)

# Computes stage-space holding hand orientation from the phone's slab axes `(pX, pY, pZ)`
# matching `HAND_POSES.phone_hold` (`20_grasp_phone.png`) for either hand.
def phoneCradleHandQuat(hand, pX, pY, pZ, out):
    if hand == 0:
        # Right hand: fingers wrap across back toward left edge (-pX), thumb on front (+pZ).
        _hX.copy(pX).multiplyScalar(SIN22).addScaledVector(pY, COS22).normalize()
        _hY.copy(pZ).negate().normalize()
        _hZ.copy(pX).multiplyScalar(-COS22).addScaledVector(pY, SIN22).normalize()
    else:
        # Left hand (mirrored X in hand_mesh.js): fingers wrap across back toward right edge (+pX).
        _hX.copy(pX).multiplyScalar(SIN22).addScaledVector(pY, -COS22).normalize()
        _hY.copy(pZ).negate().normalize()
        _hZ.copy(pX).multiplyScalar(COS22).addScaledVector(pY, SIN22).normalize()
    return handQuatFromAxes(_hX, _hY, _hZ, out)

# Computes stage-space hand orientation for two-handed thumb typing on left (1) or right (0) edge.
def twoHandEdgeQuat(hand, pX, pY, pZ, out):
    s = 1 if hand == 0 else -1
    # Fingers curl behind the phone back (-pZ) toward the midline (-s * pX); palm faces the phone
    # back/edge so the thumb lies naturally in front of the lower soft keyboard (+pZ).
    _hY.copy(pZ).multiplyScalar(-0.78).addScaledVector(pX, s * 0.62).normalize()
    _hZ.copy(pX).multiplyScalar(-s * 0.62).addScaledVector(pZ, -0.76).addScaledVector(pY, 0.16)
    _hZ.addScaledVector(_hY, -_hZ.dot(_hY)).normalize()
    _hX.crossVectors(_hY, _hZ).normalize()
    return handQuatFromAxes(_hX, _hY, _hZ, out)

# Computes stage-space hand orientation aligned with a solved forearm direction `foreDir` while
# keeping the dorsal face (+hY) oriented outward away from the phone back (-pZ) and preventing the
# finger axis (+hZ) from tilting into the phone slab (`hZ . pZ <= 0`).
def forearmAlignedPhoneQuat(foreDir, pZ, out):
    _hZ.copy(foreDir).normalize()
    # Project out any inward (+pZ) component so fingertips lie tangent to (never poking into) the back.
    intoBack = _hZ.dot(pZ)
    if intoBack > -0.02:
        _hZ.addScaledVector(pZ, -(intoBack + 0.02)).normalize()
    _hY.copy(pZ).negate()
    _hY.addScaledVector(_hZ, -_hY.dot(_hZ))
    if _hY.lengthSq() < 1e-6:
        _hY.set(0, 1, 0).addScaledVector(_hZ, -_hZ.y)
    _hY.normalize()
    _hX.crossVectors(_hY, _hZ).normalize()
    return handQuatFromAxes(_hX, _hY, _hZ, out)

# Computes stage-space hand orientation for forearm-aligned phone-to-ear hold (fallback seed).
def earAlignedHandQuat(figure, base, hand, phonePos, pX, pY, pZ, out):
    s = figure.dims.scale
    toOwnSide = 1 if hand == 0 else -1
    buildExtra = 0.04 * max(0, default(figure.build, 1) - 0.88)
    figureBasis(base, _fwd, _right)
    shY = (base.root.y if truthy(base.root.y) else 0) + (base.hips.dy or 0) + 0.50 * s
    shLat = toOwnSide * (0.21 + buildExtra) * s
    ex = base.root.x + _right.x * (shLat + toOwnSide * 0.06 * s) + _fwd.x * (0.16 * s)
    ey = shY - 0.20 * s
    ez = base.root.z + _right.z * (shLat + toOwnSide * 0.06 * s) + _fwd.z * (0.16 * s)
    _vPrev.set(phonePos.x - ex, phonePos.y - ey, phonePos.z - ez).normalize()
    return forearmAlignedPhoneQuat(_vPrev, pZ, out)

# Computes stage-space hand orientation for low waist/lap phone holding (fallback seed).
def lapAlignedHandQuat(figure, base, hand, phonePos, pZ, out):
    s = figure.dims.scale
    toOwnSide = 1 if hand == 0 else -1
    buildExtra = 0.04 * max(0, default(figure.build, 1) - 0.88)
    figureBasis(base, _fwd, _right)
    shY = (base.root.y if truthy(base.root.y) else 0) + (base.hips.dy or 0) + 0.50 * s
    shLat = toOwnSide * (0.20 + buildExtra) * s
    ex = base.root.x + _right.x * (shLat + toOwnSide * 0.04 * s) + _fwd.x * (0.04 * s)
    ey = shY - 0.30 * s
    ez = base.root.z + _right.z * (shLat + toOwnSide * 0.04 * s) + _fwd.z * (0.04 * s)
    _vPrev.set(phonePos.x - ex, phonePos.y - ey, phonePos.z - ez).normalize()
    return forearmAlignedPhoneQuat(_vPrev, pZ, out)

# Computes stage-space hand orientation for symmetric two-thumb texting (`mode: 'two_thumbs'`):
# Fingers align forward-upward-inward along the natural forearm from the low outer elbow to the
# lower side rail, keeping both wrists strictly relaxed (<= 34 deg flex, <= 12 deg radial/ulnar)
# while cradling the phone back and placing both thumbs over the screen surface.
def twoThumbAlignedHandQuat(hand, pX, pY, pZ, out):
    s = 1 if hand == 0 else -1  # right edge = +pX (hand 0), left edge = -pX (hand 1)
    # Palm (-hY) faces inward-upward toward the phone back & side edge (`+pZ` & `-s * pX`).
    # Fingers (+hZ) follow the natural forearm forward-upward-inward (`+pY` & `-s * pX` & `-pZ`).
    _hZ.copy(pY).multiplyScalar(0.76).addScaledVector(pX, -s * 0.42).addScaledVector(pZ, -0.49).normalize()
    _hY.copy(pZ).multiplyScalar(-0.82).addScaledVector(pX, s * 0.57)
    _hY.addScaledVector(_hZ, -_hY.dot(_hZ)).normalize()
    _hX.crossVectors(_hY, _hZ).normalize()
    return handQuatFromAxes(_hX, _hY, _hZ, out)

# Builds a low waist/lap phone pose with realistic ~50 deg upward screen tilt and downward gaze.
def evalLapPhonePose(figure, base, hand, standing, outPos, outSlabQuat):
    s = figure.dims.scale
    # `_right` points to the figure's anatomical right (-X when facing +Z): hand 0 -> +1, hand 1 -> -1.
    toOwnSide = 1 if hand == 0 else -1
    buildExtra = 0.036 * max(0, default(figure.build, 1) - 0.88)
    figureBasis(base, _fwd, _right)
    seated = (figure.dims.hipStand if nil(got := get(base.hips, "dy")) else got) < figure.dims.hipStand * 0.82
    hipY = (base.root.y if truthy(base.root.y) else 0) + (base.hips.dy or 0)
    headY = hipY + 0.68 * s
    phoneY = hipY + 0.195 * s if seated else hipY + (0.245 if standing else 0.22) * s
    forward = (0.38 if seated else 0.38 + buildExtra) * s
    lat = toOwnSide * (0.19 + 0.045 * max(0, default(figure.build, 1) - 0.88)) * s
    outPos.set(base.root.x + _fwd.x * forward + _right.x * lat, phoneY, base.root.z + _fwd.z * forward + _right.z * lat)
    # Screen normal (+pZ) points up toward the viewer's eyes (~50 deg screen tilt).
    _vA.set(base.root.x, headY + 0.06 * s, base.root.z)
    _pZ.subVectors(_vA, outPos).normalize()
    _pX.crossVectors(_up, _pZ).normalize()
    _pY.crossVectors(_pZ, _pX).normalize()
    _mBasis.makeBasis(_pX, _pY, _pZ)
    outSlabQuat.setFromRotationMatrix(_mBasis)

# Builds a symmetric chest/lap two-thumb texting phone pose clear of dressed coats & lapels.
def evalTwoThumbsPhonePose(figure, base, standing, outPos, outSlabQuat):
    s = figure.dims.scale
    buildExtra = 0.058 * max(0, default(figure.build, 1) - 0.88)
    figureBasis(base, _fwd, _right)
    seated = (figure.dims.hipStand if nil(got := get(base.hips, "dy")) else got) < figure.dims.hipStand * 0.82
    hipY = (base.root.y if truthy(base.root.y) else 0) + (base.hips.dy or 0)
    headY = hipY + 0.68 * s
    phoneY = hipY + 0.23 * s if seated else hipY + (0.285 if standing else 0.25) * s
    forward = (0.395 + buildExtra) * s
    outPos.set(base.root.x + _fwd.x * forward, phoneY, base.root.z + _fwd.z * forward)
    _vA.set(base.root.x, headY + 0.04 * s, base.root.z)
    _pZ.subVectors(_vA, outPos).normalize()
    _pX.crossVectors(_up, _pZ).normalize()
    _pY.crossVectors(_pZ, _pX).normalize()
    _mBasis.makeBasis(_pX, _pY, _pZ)
    outSlabQuat.setFromRotationMatrix(_mBasis)

# Probes and caches a clear, relaxed-wrist, elbow-below-shoulder swivel (and optional exact
# forearm-aligned hand-in-slab quaternion) for a figure & phone target.
def probePhoneSwivel(figure, base, hand, handPos, handQuat, shape, cacheKey, opts=undefined):
    minDrop, slabQuat, alignForearm = fields(opts, minDrop=0.12, slabQuat=None, alignForearm=False)
    map = _phSwivelCache.get(figure)
    if not map:
        map = Map()
        _phSwivelCache.set(figure, map)
    if map.has(cacheKey):
        return map.get(cacheKey)

    before = figure.pose
    probe = clonePose(base)
    outline = bodyOutlineOf(figure) if figure.garments else None
    s = figure.dims.scale
    bestSw = default(base.hands[hand].swivel, 0)
    bestQRel = None
    bestScore = math.inf
    pZLocal = T.Vector3(0, 0, 1).applyQuaternion(slabQuat).normalize() if slabQuat else None
    qCand = T.Quaternion()
    fVec = T.Vector3()

    def run(*_):
        nonlocal bestScore, bestSw, bestQRel
        if outline:
            figure.applyPose(probe)
            outline.update(None, Obj(unpressed=True))
        for sw in PHONE_SWIVELS:
            hs = probe.hands[hand]
            hs.pos = [handPos.x, handPos.y, handPos.z]
            hs.quat = [handQuat.x, handQuat.y, handQuat.z, handQuat.w]
            hs.hold = 1
            hs.swivel = sw
            hs.roll = 0
            hs.elbowCarry = 0
            hs.shape = shape
            figure.applyPose(probe)
            if alignForearm and pZLocal:
                for iter_ in range(4):
                    st0 = figure.state.hands[hand]
                    fVec.subVectors(st0.wrist, st0.elbow).normalize()
                    forearmAlignedPhoneQuat(fVec, pZLocal, qCand)
                    hs.quat = [qCand.x, qCand.y, qCand.z, qCand.w]
                    figure.applyPose(probe)
            else:
                qCand.copy(handQuat)
            armAngles(figure, hand, _phWrist)
            readArmPosture(figure, hand, _phArmPosture)
            st = figure.state.hands[hand]
            drop = st.shoulder.y - st.elbow.y
            flexDeg = div(abs(_phWrist.flex), RAD)
            devDeg = div(abs(_phWrist.dev), RAD)
            pen = armDepth(figure, hand, Obj(outline=outline, includeHand=True, skipUpdate=True)) if outline else 0
            score = 16000 * pen + (400 if pen > 0.0005 else 0)
            score += (flexDeg / 24) ** 2 + (devDeg / 8) ** 2 * 2.5
            if flexDeg > 30:
                score += 60 * (flexDeg - 30)
            if devDeg > 10:
                score += 120 * (devDeg - 10)
            if drop < minDrop * s:
                score += 8000 * (minDrop * s - drop) + 500
            if _phArmPosture.inside > 0:
                score += 2000 * _phArmPosture.inside
            if _phArmPosture.flexion > 82:
                score += 40 * (_phArmPosture.flexion - 82)
            if _phArmPosture.abduction > ARM_POSTURE_LIMITS.abduction - 2:
                score += 16 * (_phArmPosture.abduction - (ARM_POSTURE_LIMITS.abduction - 2))
            if _phArmPosture.drawnIn > 0.12:
                score += 450 * (_phArmPosture.drawnIn - 0.12)
            if _phArmPosture.drawnIn > ARM_POSTURE_LIMITS.drawnIn and _phArmPosture.goesOut > ARM_POSTURE_LIMITS.goesOut:
                score += 2500
            score += (st.residual / 0.004) ** 2
            if score < bestScore:
                bestScore = score
                bestSw = sw
                if slabQuat:
                    bestQRel = slabQuat.clone().invert().multiply(qCand)
        if before:
            figure.applyPose(before)
    if get(figure.garments, "rest"):
        figure.garments.rest(run)
    else:
        run()

    res = freeze_data(Obj(swivel=bestSw, qRel=bestQRel))
    map.set(cacheKey, res)
    return res

# Evaluates and caches a 5-knot canonical `(swivel, qRel)` profile across `callW in [0, 1]`
# directly from `base` (independent of `t` or sway -> bit-exact seek parity) so the wrist stays
# near-neutral throughout the entire lap-to-ear raise, hold, and lower.
def probeEarArc(phone, figure, base, hand, standing, shape, cacheKey):
    map = _phSwivelCache.get(figure)
    if not map:
        map = Map()
        _phSwivelCache.set(figure, map)
    if map.has(cacheKey):
        return map.get(cacheKey)

    info = phone.userData.info or Obj()
    phoneD = default(info.d, 0.1496)
    phoneT = default(info.h if nil(info.thickness) else info.thickness, 0.0085)
    s = figure.dims.scale
    side = 1 if hand else -1
    backStand = phoneT * 0.5 + 0.024 * s
    lapDrop = max(0.022, phoneD * 0.5 - 0.046 * s)
    dropAlong = max(0.048 * s, lapDrop)

    # Canonical lap pose from `base` (no time-dependent sway).
    pLap = T.Vector3()
    qLapSlab = T.Quaternion()
    evalLapPhonePose(figure, base, hand, standing, pLap, qLapSlab)
    lY = T.Vector3(0, 1, 0).applyQuaternion(qLapSlab).normalize()
    lZ = T.Vector3(0, 0, 1).applyQuaternion(qLapSlab).normalize()
    hLap = pLap.clone().addScaledVector(lZ, -backStand).addScaledVector(lY, -lapDrop)
    qSeed = T.Quaternion()
    lapAlignedHandQuat(figure, base, hand, hLap, lZ, qSeed)
    lapSol = probePhoneSwivel(figure, base, hand, hLap, qSeed, shape, f"{js_text(cacheKey)}|l", Obj(minDrop=0.22,
        slabQuat=qLapSlab, alignForearm=True))

    # Canonical peak-ear pose from `base` with fixed ear head tilt (`roll = side * 0.08`, `yaw = -side * 0.04`).
    earBase = clonePose(base)
    earBase.head.roll = (earBase.head.roll or 0) + side * 0.08
    earBase.head.yaw = (earBase.head.yaw or 0) - side * 0.04
    pEar = T.Vector3()
    qEarSlab = T.Quaternion()
    evalEarPhonePose(phone, figure, earBase, hand, pEar, qEarSlab)
    earNorm = _earFrame.earNormal.clone()
    eX = T.Vector3(1, 0, 0).applyQuaternion(qEarSlab).normalize()
    eY = T.Vector3(0, 1, 0).applyQuaternion(qEarSlab).normalize()
    eZ = T.Vector3(0, 0, 1).applyQuaternion(qEarSlab).normalize()
    hEar = pEar.clone().addScaledVector(eZ, -backStand).addScaledVector(eY, -dropAlong)
    earAlignedHandQuat(figure, earBase, hand, hEar, eX, eY, eZ, qSeed)
    earSol = probePhoneSwivel(figure, earBase, hand, hEar, qSeed, shape, f"{js_text(cacheKey)}|e", Obj(minDrop=0.14,
        slabQuat=qEarSlab, alignForearm=True))

    # Sample exact forearm-aligned `qRel` along the raise arc at 5 knots `w = 0, 0.25, 0.5, 0.75, 1`.
    knots = [0, 0.25, 0.5, 0.75, 1]
    qRels = []
    before = figure.pose
    probe = clonePose(base)
    pCur = T.Vector3()
    qCur = T.Quaternion()
    cY = T.Vector3()
    cZ = T.Vector3()
    hCur = T.Vector3()
    fVec = T.Vector3()
    qCand = T.Quaternion()
    def run(*_):
        for k in range(len(knots)):
            w = knots[k]
            if k == 0:
                qRels.append(lapSol.qRel.clone())
                continue
            if k == len(knots) - 1:
                qRels.append(earSol.qRel.clone())
                continue
            probe.head.roll = (base.head.roll or 0) + side * 0.08 * w
            probe.head.yaw = (base.head.yaw or 0) - side * 0.04 * w
            pCur.lerpVectors(pLap, pEar, w).addScaledVector(earNorm, smoothBell(w) * 0.045)
            qCur.slerpQuaternions(qLapSlab, qEarSlab, w)
            cY.set(0, 1, 0).applyQuaternion(qCur).normalize()
            cZ.set(0, 0, 1).applyQuaternion(qCur).normalize()
            hCur.copy(pCur).addScaledVector(cZ, -backStand).addScaledVector(cY, -lerp(lapDrop, dropAlong, w))
            qCand.copy(qCur).multiply(at(qRels, k - 1))
            hs = probe.hands[hand]
            hs.pos = [hCur.x, hCur.y, hCur.z]
            hs.quat = [qCand.x, qCand.y, qCand.z, qCand.w]
            hs.hold = 1
            hs.swivel = lerp(lapSol.swivel, earSol.swivel, w)
            hs.roll = 0
            hs.elbowCarry = 0
            hs.shape = shape
            figure.applyPose(probe)
            for it in range(4):
                st0 = figure.state.hands[hand]
                fVec.subVectors(st0.wrist, st0.elbow).normalize()
                forearmAlignedPhoneQuat(fVec, cZ, qCand)
                hs.quat = [qCand.x, qCand.y, qCand.z, qCand.w]
                figure.applyPose(probe)
            qRels.append(qCur.clone().invert().multiply(qCand))
        if before:
            figure.applyPose(before)
    if get(figure.garments, "rest"):
        figure.garments.rest(run)
    else:
        run()

    res = freeze_data(Obj(lapSw=lapSol.swivel, earSw=earSol.swivel, qRels=qRels))
    map.set(cacheKey, res)
    return res

# Builds a reading/texting phone pose in front of the figure's chest at viewing distance `viewDist`.
def evalViewingPhonePose(figure, base, viewDist, standing, outPos, outSlabQuat):
    s = figure.dims.scale
    figureBasis(base, _fwd, _right)
    headY = (base.root.y if truthy(base.root.y) else 0) + (base.hips.dy or 0) + 0.68 * s
    dist = clamp(default(viewDist, 0.35 * s), 0.27, 0.43)
    # Hold slightly below chest height (~28 deg below eyes -> natural ~32-36 deg neck flexion).
    drop = dist * (0.56 if standing else 0.48)
    forward = dist * (0.80 if standing else 0.85)
    outPos.set(base.root.x + _fwd.x * forward, headY - drop, base.root.z + _fwd.z * forward)
    # Screen normal (+pZ) points straight toward the viewer's head!
    _vA.set(base.root.x, headY, base.root.z)
    _pZ.subVectors(_vA, outPos).normalize()
    # Screen right (+pX) is horizontal to the figure's right.
    _pX.crossVectors(_up, _pZ).normalize()
    _pY.crossVectors(_pZ, _pX).normalize()
    _mBasis.makeBasis(_pX, _pY, _pZ)
    outSlabQuat.setFromRotationMatrix(_mBasis)

# Builds the phone-at-ear pose strictly clearing the figure's skull ellipsoid.
def evalEarPhonePose(phone, figure, pose, hand, outPos, outSlabQuat):
    info = phone.userData.info or Obj()
    w = default(info.w, 0.0715)
    d = default(info.d, 0.1496)
    t = default(info.h if nil(info.thickness) else info.thickness, 0.0085)
    evalHeadEarFrame(figure, pose, hand, _earFrame)
    # Phone +pZ (screen/earpiece) faces inward toward the ear (-earNormal).
    # Phone -pY (ear -> mic) runs along `cheekDown` toward the mouth!
    _pZ.copy(_earFrame.earNormal).negate().normalize()
    _pY.copy(_earFrame.cheekDown).negate()
    _pY.addScaledVector(_pZ, -_pY.dot(_pZ)).normalize()
    _pX.crossVectors(_pY, _pZ).normalize()
    _mBasis.makeBasis(_pX, _pY, _pZ)
    outSlabQuat.setFromRotationMatrix(_mBasis)

    # Place `ear` anchor (at y = +d/2 - 0.0085, z = +t/2 in slab space) 8 mm outside the ear surface.
    earY = d * 0.5 - 0.0085
    outPos.copy(_earFrame.earPoint).addScaledVector(_earFrame.earNormal, t * 0.5 + 0.008).addScaledVector(_pY, -earY)

    # Guarantee ALL 8 corners of the phone body clear the skull ellipsoid by >= 6 mm.
    enforceSkullClearance(outPos, outSlabQuat, w * 0.5, d * 0.5, t * 0.5, _earFrame, 0.006)

# ── Phone & Desk Telephone Planner ───────────────────────────────────────────
def planPhoneUse(opts=undefined, *_):
    """Plans a deterministic, seek-safe phone interaction on a handheld phone (`createHandheld`)
    or desk telephone (`createDeskTelephone`).

    Options:
    - `phone`: handheld phone or desk telephone from `devices.js`
    - `mode`: `'scroll'` | `'text_one'` | `'text_two'` | `'call'` | `'ear'` | `'lap'` | `'two_thumbs'`
    - `posture`: optional alias for `'ear'` | `'lap'` | `'two_thumbs'`
    - `hand`: dominant hand `0` (right, default) or `1` (left)
    - `text`: message string for `'text_one'` / `'text_two'` / `'two_thumbs'`
    - `wpm`: typing rate (default 30 for one-thumb, 38 for two-thumb)
    - `scrollCycles`: number of scroll strokes for `'scroll'` / `'lap'` mode (default 4)
    - `callHold`: seconds held at ear in `'call'` / `'ear'` mode (default 2.4)
    - `holdOnly`: in `'ear'` mode, stay steadily at the ear without raise/lower
    - `standing`: whether the figure is standing (adds subtle pinned-foot sway)
    - `viewDistance`: viewing distance in metres (default ~0.35 * scale)
    """
    phone, mode, posture, hand, text, wpm, scrollCycles, callHold, holdOnly, standing, viewDistance, seed = fields(opts,
        phone=undefined, mode=None, posture=None, hand=0, text=DEFAULT_MSG, wpm=None, scrollCycles=4, callHold=2.4,
        holdOnly=False, standing=False, viewDistance=None, seed="phone")
    if not phone:
        raise RangeError("planPhoneUse: phone is required")
    if hand != 0 and hand != 1:
        raise RangeError("planPhoneUse: hand must be 0 or 1")
    if posture is not None and not includes(PHONE_POSTURES, posture):
        raise RangeError(f"planPhoneUse: unknown posture \"{js_text(posture)}\" (expected {join(PHONE_POSTURES, ", ")})")
    isDeskPhone = bool(get(get(phone.userData, "anchors"), "handset"))
    resolvedMode = mode or posture or ("call" if isDeskPhone else "text_two")
    if not resolvedMode in ("scroll", "text_one", "text_two", "call", "ear", "lap", "two_thumbs",):
        raise RangeError(f"planPhoneUse: unknown mode \"{js_text(resolvedMode)}\"")
    if isDeskPhone and resolvedMode != "call" and resolvedMode != "ear":
        raise RangeError("planPhoneUse: desk telephone supports mode \"call\" or \"ear\"")

    info = phone.userData.info or Obj()
    api = phone.userData.api or Obj()
    isKeypad = bool(info.keyboard)
    tapPressOne = createFingerPress(HAND_POSES.phone_hold, 0, Obj(travel=0.0045, down=0.34, hold=0.28, enslave=0.2))
    tapPressTwo = createFingerPress(ACTIVITY_HAND_POSES.twoHandPhone, 0, Obj(travel=0.0045, down=0.34, hold=0.28,
        enslave=0.2))
    tapPressTwoThumbs = createFingerPress(TWO_THUMB_POSE, 0, Obj(travel=0.0040, down=0.36, hold=0.28, enslave=0.16))
    minThumbDur = max(tapPressOne.minimum("everyday"), tapPressTwo.minimum("everyday"),
        tapPressTwoThumbs.minimum("everyday")) * 1.25
    strokeDur = max(0.24, minThumbDur)

    taps = []
    handTaps = [[], []]
    scrolls = []
    duration = 4.0
    callTiming = None

    if resolvedMode == "scroll" or resolvedMode == "lap":
        clock = 0.45
        for i in irange(scrollCycles):
            dur = 0.95 + 0.16 * hash01(f"{seed}.sc", i)
            dist = 0.020 + 0.004 * hash01(f"{seed}.sd", i)
            scrolls.append(Obj(tStart=clock, tEnd=clock + dur, duration=dur, span=dist, index=i))
            clock += dur + 1.15 + 0.55 * hash01(f"{seed}.dw", i)
        duration = clock + 0.3
    elif resolvedMode == "text_one" or resolvedMode == "text_two" or resolvedMode == "two_thumbs":
        two = resolvedMode == "text_two" or resolvedMode == "two_thumbs"
        rate = (38 if two else 30) if nil(wpm) else wpm
        meanIki = div(12, rate)  # ~0.316 s two-thumb, ~0.400 s one-thumb
        clock = 0.30
        lastEnd = [0, 0]
        prevH = -1
        for i in range(len(text)):
            ch = text[i].lower()
            if ch == "\n" or ch == "\r":
                continue
            h = hand
            if two:
                if ch == " ":
                    h = 0
                else:
                    h = 1 if LEFT_SOFT.has(ch) else 0
            r1 = hash01(f"{seed}.ti", i)
            r2 = hash01(f"{seed}.ti2", i)
            iki = meanIki * math.exp(0.24 * ((r1 + r2 - 1) * 1.4))
            if two and h == prevH:
                iki *= 1.16
            if ch == " ":
                iki *= 1.18
            iki = clamp(iki, 0.18, 0.65)

            dur = clamp(strokeDur * (0.95 + 0.16 * hash01(f"{seed}.td", i)), minThumbDur, 0.34)
            tStart = max(clock, lastEnd[h] + 0.03)
            uKey = 0.5
            vKey = 0.18
            keyIdx = -1
            kpRow = -1
            kpCol = -1
            if isKeypad and callable(get(api, "keyOf")):
                digits = "1234567890"
                dCh = digits[rem(i, len(digits))]
                rc = api.keyOf(dCh)
                kpRow = rc[0]
                kpCol = rc[1]
            elif callable(get(api, "softKey")):
                try:
                    api.softKey(ch, _softOut)
                    uKey = _softOut[0]
                    vKey = _softOut[1]
                    keyIdx = _softOut[2]
                except Error:
                    api.softKey(" ", _softOut)
                    uKey = _softOut[0]
                    vKey = _softOut[1]
                    keyIdx = _softOut[2]
            ev = Obj(index=len(taps), char=ch, hand=h, uKey=uKey, vKey=vKey, keyIdx=keyIdx, kpRow=kpRow, kpCol=kpCol,
                tStart=tStart, tDown=tStart + dur * 0.34, tRelease=tStart + dur * 0.62, tEnd=tStart + dur, duration=dur)
            taps.append(ev)
            handTaps[h].append(ev)
            put(lastEnd, h, ev.tEnd)
            prevH = h
            clock = tStart + iki
        duration = max(lastEnd[0], lastEnd[1], clock) + 0.35
    elif resolvedMode == "call" or resolvedMode == "ear":
        if isDeskPhone:
            # Desk telephone: reach (0.95 s) -> grip (0.20 s) -> lift to ear (1.20 s) -> hold -> return (1.20 s) -> release (0.95 s).
            tReachEnd = 0.95
            tLiftStart = 1.15
            tAtEar = 2.35
            tLowerStart = tAtEar + max(0.8, callHold)
            tSeated = tLowerStart + 1.20
            tEnd = tSeated + 0.95
            callTiming = Obj(tReachEnd=tReachEnd, tLiftStart=tLiftStart, tAtEar=tAtEar, tLowerStart=tLowerStart,
                tSeated=tSeated, tEnd=tEnd)
            duration = tEnd
        elif resolvedMode == "ear" and holdOnly:
            dur = max(1.2, callHold)
            callTiming = Obj(tLiftStart=-1, tAtEar=0, tLowerStart=dur + 1, tLowerEnd=dur + 2, tEnd=dur)
            duration = dur
        else:
            # Mobile phone: low waist/read pose (0.45 s) -> raise to ear (1.05 s) -> talk hold -> lower (1.05 s) -> rest (0.40 s).
            tLiftStart = 0.45
            tAtEar = 1.50
            tLowerStart = tAtEar + max(0.8, callHold)
            tLowerEnd = tLowerStart + 1.05
            tEnd = tLowerEnd + 0.40
            callTiming = Obj(tLiftStart=tLiftStart, tAtEar=tAtEar, tLowerStart=tLowerStart, tLowerEnd=tLowerEnd,
                tEnd=tEnd)
            duration = tEnd

    # Record initial resting handset transform on desk telephone so seek parity is bit-exact.
    cradlePos = None
    cradleQuat = None
    if isDeskPhone:
        hs = phone.userData.anchors.handset
        cradlePos = hs.position.clone()
        cradleQuat = hs.quaternion.clone()

    swipeCache = Map()
    handsetFitCache = Map()
    callTransition = planHandTransition(HAND_POSES.phone_hold, ACTIVITY_HAND_POSES.phoneCall, Obj(duration=0.95,
        tier="everyday"))

    return Obj(phone=phone, mode=resolvedMode, isDeskPhone=isDeskPhone, isKeypad=isKeypad, hand=hand, standing=standing,
        viewDistance=viewDistance, taps=taps, handTaps=handTaps, scrolls=scrolls, callTiming=callTiming,
        callTransition=callTransition, tapPressOne=tapPressOne, tapPressTwo=tapPressTwo,
        tapPressTwoThumbs=tapPressTwoThumbs, holdOnly=holdOnly, cradlePos=cradlePos, cradleQuat=cradleQuat,
        swipeCache=swipeCache, handsetFitCache=handsetFitCache, driftOne=createGripDrift(HAND_POSES.phone_hold,
        Obj(amplitude=0.9, period=3.6, seed=41)), driftCall=createGripDrift(ACTIVITY_HAND_POSES.phoneCall,
        Obj(amplitude=0.6, period=3.8, seed=47)), driftEar=createGripDrift(EAR_CRADLE_POSE, Obj(amplitude=0.5,
        period=3.8, seed=59)), shapeBufs=[createHandShapeBuffer(), createHandShapeBuffer()],
        driftBuf=createHandShapeBuffer(), duration=duration, seed=seed)

def getSwipeForFigure(plan, figure):
    swipe = plan.swipeCache.get(figure)
    if not swipe:
        # Solve thumb swipe in canonical hand space (tangent to the phone face in `phone_hold`),
        # scaling smoothly with the figure via `rig.scale` so joint rates stay uniform across heights.
        swipe = createThumbSwipe(HAND_POSES.phone_hold, Obj(span=0.018, lift=0.005))
        plan.swipeCache.set(figure, swipe)
    return swipe

def getHandsetFit(plan, figure):
    entry = plan.handsetFitCache.get(figure)
    if not entry:
        hs = plan.phone.userData.anchors.handset
        gripAnchor = get(get(anchorsOf(hs), "grips"), 0)
        fit = fitGrasp(gripAnchor, Obj(figure=figure))
        reach = planHandTransition(HAND_POSES.relaxed, fit.shape, Obj(duration=0.95, tier="everyday", figure=figure))
        drift = createGripDrift(fit.shape, Obj(amplitude=0.8, period=3.4, seed=53))
        entry = Obj(fit=fit, gripAnchor=gripAnchor, reach=reach, drift=drift)
        plan.handsetFitCache.set(figure, entry)
    return entry

# Finds active tap in a per-hand tap list.
def activeTapAt(list_, t):
    for i in range(len(list_)):
        ev = list_[i]
        if t >= ev.tStart and t <= ev.tEnd:
            return ev
        if ev.tStart > t:
            break
    return None

def posePhone(figure, base, opts=undefined, *_):
    """Evaluates a frame-pure phone or desk-telephone pose at time `t` (seconds) along `plan`."""
    plan, t, deskTopY, drive, gazeWeight, out = fields(opts, plan=undefined, t=0, deskTopY=None, drive=True,
        gazeWeight=0.92, out=None)
    if not plan:
        raise RangeError("posePhone: plan from planPhoneUse is required")
    pose = cloneBasePose(base, out)
    stage = figure.root.parent
    s = figure.dims.scale
    tc = clamp(t, 0, plan.duration)
    hand = plan.hand
    other = 1 - hand
    api = plan.phone.userData.api or Obj()
    floor = deskElbowFloor(deskTopY, s)

    if plan.standing:
        _swayOpts.amp = 0.5
        applyStandingSway(figure, pose, tc, _swayOpts)
    applyDeskBreath(figure, pose, tc, _breathCall)

    # ── Desk telephone handset call ────────────────────────────────────────────
    if get(plan, "isDeskPhone"):
        tel = plan.phone
        hs = tel.userData.anchors.handset
        src = getHandsetFit(plan, figure)
        fit, gripAnchor, reach, drift = src.fit, src.gripAnchor, src.reach, src.drift
        ct = plan.callTiming

        # Head tilts naturally 7 deg toward the calling ear while handset is raised.
        callW_2 = minJerkWindow(tc, ct.tLiftStart, ct.tAtEar, ct.tLowerStart, ct.tSeated)
        side = 1 if hand else -1
        pose.head.roll = (pose.head.roll or 0) + side * 0.11 * callW_2
        pose.head.yaw = (pose.head.yaw or 0) - side * 0.05 * callW_2
        # Gentle listening nods during hold.
        if tc > ct.tAtEar and tc < ct.tLowerStart:
            talkU = (tc - ct.tAtEar) / max(1e-6, ct.tLowerStart - ct.tAtEar)
            pose.head.pitch = (pose.head.pitch or 0) + 0.04 * math.sin(talkU * math.pi * 3) * smoothBell(talkU)

        # Restore cradle rest transform first to query exact stage cradle pose.
        hs.position.copy(plan.cradlePos)
        hs.quaternion.copy(plan.cradleQuat)
        tel.updateWorldMatrix(True, True)
        hs.getWorldPosition(_vCradlePos)
        worldToStage(stage, _vCradlePos, _vCradlePos)
        hs.getWorldQuaternion(_qCradle)
        if stage:
            stage.getWorldQuaternion(_qHand2)
            _qCradle.premultiply(_qHand2.invert())

        # Compute exact ear-target handset stage pose with zero skull penetration.
        # Handset local: -X is ear cap, +X is mic cap, -Y is cap opening (+Z of ear anchor after rotX(+HALF)).
        evalHeadEarFrame(figure, pose, hand, _earFrame)
        hsLen = default(undefined if nil(hs.userData.info) else length(hs.userData.info), 0.208)
        # Handset +X runs from ear toward mic (cheekDown); handset -Y faces the ear (-earNormal).
        _pX.copy(_earFrame.cheekDown).normalize()
        _pY.copy(_earFrame.earNormal).normalize()  # +Y points away from ear so cap openings (-Y) face ear!
        _pZ.crossVectors(_pX, _pY).normalize()
        _pY.crossVectors(_pZ, _pX).normalize()
        _mBasis.makeBasis(_pX, _pY, _pZ)
        _qEarHandset.setFromRotationMatrix(_mBasis)

        localOffsetInProp(hs, tel.userData.anchors.ear, _vA)
        _vA.applyQuaternion(_qEarHandset)
        _vEarPos.copy(_earFrame.earPoint).addScaledVector(_earFrame.earNormal, 0.008).sub(_vA)
        enforceSkullClearance(_vEarPos, _qEarHandset, hsLen * 0.5, 0.030, 0.028, _earFrame, 0.005)

        # Drive handset position & orientation along raise/hold/return path.
        liftArc = 0
        if tc >= ct.tLiftStart and tc < ct.tAtEar:
            u = (tc - ct.tLiftStart) / max(1e-9, ct.tAtEar - ct.tLiftStart)
            liftArc = smoothBell(u) * 0.06
        elif tc > ct.tLowerStart and tc <= ct.tSeated:
            u = (tc - ct.tLowerStart) / max(1e-9, ct.tSeated - ct.tLowerStart)
            liftArc = smoothBell(u) * 0.06
        _vPhonePos.lerpVectors(_vCradlePos, _vEarPos, callW_2)
        _vPhonePos.y += liftArc
        _vPhonePos.addScaledVector(_earFrame.earNormal, liftArc * 0.5)
        _qPhone.slerpQuaternions(_qCradle, _qEarHandset, callW_2)

        if drive:
            if callW_2 > 1e-5:
                setPropStageTransform(hs, stage, _vPhonePos, _qPhone)
                setPropHeld(hs, True)
            else:
                hs.position.copy(plan.cradlePos)
                hs.quaternion.copy(plan.cradleQuat)
                hs.updateMatrix()
                hs.updateWorldMatrix(False, True)
                setPropHeld(hs, False)
            if callable(get(api, "setHook")):
                api.setHook(0.006 * (1 - clamp(callW_2 * 4, 0, 1)))
            if callable(get(api, "followHandset")):
                api.followHandset()

        # Place hand: reach -> grip & carry -> release & return.
        # Pick the `placeGrasp` flip whose finger axis (+Z) aligns forward along the figure's reach
        # (evaluated at the cradle so flip choice is constant across the whole call!).
        hState = pose.hands[hand]
        basePos = base.hands[hand].pos
        _vRestPos.set(basePos[0], basePos[1], basePos[2])
        figureBasis(pose, _fwd, _right)
        # Test cradle orientation once using `_vPrev` to pick the natural forearm-aligned grip sign.
        savedPos = _vA.copy(hs.position)
        savedQuat = _qRest.copy(hs.quaternion)
        hs.position.copy(plan.cradlePos)
        hs.quaternion.copy(plan.cradleQuat)
        hs.updateMatrix()
        hs.updateWorldMatrix(True, True)
        _placeOpts.hand = hand
        _placeOpts.flip = False
        placeGrasp(hState, fit, gripAnchor, figure, _placeOpts)
        _qHand.set(hState.quat[0], hState.quat[1], hState.quat[2], hState.quat[3])
        _vB.set(0, 0, 1).applyQuaternion(_qHand)
        flipGrip = _vB.dot(_fwd) < 0
        # Restore live handset transform and place the hand cleanly on it.
        hs.position.copy(savedPos)
        hs.quaternion.copy(savedQuat)
        hs.updateMatrix()
        hs.updateWorldMatrix(True, True)
        _placeOpts.flip = flipGrip
        placeGrasp(hState, fit, gripAnchor, figure, _placeOpts)
        _vHandPos.set(hState.pos[0], hState.pos[1], hState.pos[2])
        _qHand.set(hState.quat[0], hState.quat[1], hState.quat[2], hState.quat[3])

        if tc < ct.tReachEnd:
            u = clamp(tc / max(1e-9, ct.tReachEnd), 0, 1)
            k = minJerk(u)
            _vA.lerpVectors(_vRestPos, _vHandPos, k)
            _vA.y += smoothBell(u) * 0.032
            setHandPos(hState, _vA.x, _vA.y, _vA.z)
            # Ramp orientation hold smoothly over the second half of reach so forearm twist stays gentle.
            hState.hold = minJerk(clamp((u - 0.15) / 0.85, 0, 1))
            if isArticulated(figure):
                reach.sample(u * reach.duration, plan.shapeBufs[hand])
                hState.shape = plan.shapeBufs[hand]
            else:
                hState.shape = HAND_PRESETS.handle_grip
        elif tc <= ct.tSeated:
            if isArticulated(figure):
                drift.sample(tc, plan.shapeBufs[hand])
                hState.shape = plan.shapeBufs[hand]
            else:
                hState.shape = HAND_PRESETS.handle_grip
        else:
            u = clamp((tc - ct.tSeated) / max(1e-9, ct.tEnd - ct.tSeated), 0, 1)
            k = minJerk(u)
            _vA.lerpVectors(_vHandPos, _vRestPos, k)
            _vA.y += smoothBell(u) * 0.032
            setHandPos(hState, _vA.x, _vA.y, _vA.z)
            hState.hold = 1 - minJerk(clamp(u / 0.85, 0, 1))
            if isArticulated(figure):
                reach.sample((1 - u) * reach.duration, plan.shapeBufs[hand])
                hState.shape = plan.shapeBufs[hand]
            else:
                hState.shape = HAND_PRESETS.relaxed
        reachEng = minJerk(clamp(div(tc, ct.tReachEnd), 0, 1)) if tc < ct.tReachEnd else 1 - minJerk(clamp(div(tc
            - ct.tSeated, ct.tEnd - ct.tSeated), 0, 1)) if tc > ct.tSeated else 1
        # Let the elbow travel smoothly on its natural IK path without a hard vertical floor clamp
        # (a hard floor creates a C0 corner as the elbow lifts off the desk toward the ear).
        hState.floor = None
        baseSw = default(base.hands[hand].swivel, -0.45)
        hState.swivel = lerp(lerp(baseSw, -0.32, reachEng), 0.0, callW_2)
        hState.elbowCarry = callW_2 * 0.35
        applyReachLean(figure, pose, hand, _vHandPos, reachEng * (1 - callW_2), 0.22)

        pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="phone", mode="call", callWeight=0,
            typedCount=0, scroll=0))
        pose.activity.kind = "phone"
        pose.activity.mode = "call"
        pose.activity.callWeight = callW_2
        return pose

    # ── Handheld smartphone / keypad phone ─────────────────────────────────────
    phone = plan.phone
    info = phone.userData.info or Obj()
    phoneW = default(info.w, 0.0715)
    phoneD = default(info.d, 0.1496)
    phoneT = default(info.h if nil(info.thickness) else info.thickness, 0.0085)
    slabNode = phone.userData.anchors.slab
    isNewPosture = plan.mode == "ear" or plan.mode == "lap" or plan.mode == "two_thumbs"

    if plan.mode == "lap" or plan.mode == "ear":
        evalLapPhonePose(figure, pose, hand, plan.standing, _vReadPos, _qReadSlab)
    elif plan.mode == "two_thumbs":
        evalTwoThumbsPhonePose(figure, pose, plan.standing, _vReadPos, _qReadSlab)
    else:
        evalViewingPhonePose(figure, pose, plan.viewDistance, plan.standing, _vReadPos, _qReadSlab)

    callW = 0
    if plan.mode == "call" or plan.mode == "ear":
        ct = plan.callTiming
        callW = 1 if plan.mode == "ear" and plan.holdOnly else minJerkWindow(tc, ct.tLiftStart, ct.tAtEar,
            ct.tLowerStart, ct.tLowerEnd)
        side = 1 if hand else -1
        pose.head.roll = (pose.head.roll or 0) + side * (0.08 if plan.mode == "ear" else 0.12) * callW
        pose.head.yaw = (pose.head.yaw or 0) - side * (0.04 if plan.mode == "ear" else 0.06) * callW
        if tc > ct.tAtEar and tc < ct.tLowerStart:
            talkU = (tc - ct.tAtEar) / max(1e-6, ct.tLowerStart - ct.tAtEar)
            pose.head.pitch = (pose.head.pitch or 0) + 0.035 * math.sin(talkU * math.pi * 3) * smoothBell(talkU)
        evalEarPhonePose(phone, figure, pose, hand, _vEarPos, _qEarSlab)
        _vPhonePos.lerpVectors(_vReadPos, _vEarPos, callW)
        # Gentle outward arc during raise/lower so phone never brushes shoulder or chin.
        arc = smoothBell((tc - ct.tLiftStart) / max(1e-9, ct.tAtEar
            - ct.tLiftStart)) if tc >= ct.tLiftStart and tc < ct.tAtEar else smoothBell((tc - ct.tLowerStart)
            / max(1e-9, ct.tLowerEnd - ct.tLowerStart)) if tc > ct.tLowerStart and tc <= ct.tLowerEnd else 0
        _vPhonePos.addScaledVector(_earFrame.earNormal, arc * 0.045)
        _qSlab.slerpQuaternions(_qReadSlab, _qEarSlab, callW)
    else:
        _vPhonePos.copy(_vReadPos)
        _qSlab.copy(_qReadSlab)

    # Convert slab orientation back to phone root orientation (`slab.rotation.x = -HALF_PI`).
    _qPhone.copy(_qSlab).multiply(_qHalfX)
    if drive:
        alignPropAnchor(phone, slabNode, stage, _vPhonePos, _qPhone)
        setPropHeld(phone, True)

    # Extract phone slab unit axes in stage space from `_qSlab`.
    _pX.set(1, 0, 0).applyQuaternion(_qSlab).normalize()
    _pY.set(0, 1, 0).applyQuaternion(_qSlab).normalize()
    _pZ.set(0, 0, 1).applyQuaternion(_qSlab).normalize()

    scrollMetres = 0
    typedCount = 0
    highlight = -1

    if plan.mode == "ear" or plan.mode == "lap":
        hState = pose.hands[hand]
        isEar = plan.mode == "ear"
        # Seat palm cleanly behind the phone back (`-pZ` side) so every digit clears the slab (`<= 1.0 mm`
        # penetration). At the ear, grip the lower-mid body along the cheek-jaw line so the wrist stays
        # neutral and the elbow hangs comfortably below shoulder height.
        backStand = phoneT * 0.5 + 0.024 * s
        lapDrop = max(0.022, phoneD * 0.5 - 0.046 * s)
        earDrop = max(0.048 * s, lapDrop)
        dropAlong = lerp(lapDrop, earDrop, callW) if isEar else lapDrop
        _vHandPos.copy(_vPhonePos).addScaledVector(_pZ, -backStand).addScaledVector(_pY, -dropAlong)
        shape = EAR_CRADLE_POSE if isArticulated(figure) else HAND_PRESETS.cup_cradle
        swKey = f"ph|{js_text(plan.mode)}|{js_text(hand)}|{iround(base.hips.dy * 100)}|{1 if plan.standing else 0}"
        sw = default(base.hands[hand].swivel, 0)
        if isEar:
            arcSol = probeEarArc(phone, figure, base, hand, plan.standing, shape, f"{swKey}|arc")
            sw = lerp(arcSol.lapSw, arcSol.earSw, callW)
            seg = callW * 4
            idx = min(3, math.floor(seg))
            frac = seg - idx
            _qBlend.slerpQuaternions(arcSol.qRels[idx], arcSol.qRels[idx + 1], frac)
            _qHand.copy(_qSlab).multiply(_qBlend)
        else:
            # Canonical lap probe directly from `base` for bit-exact seek parity.
            cPos = _vPrev
            cSlab = _qRest
            evalLapPhonePose(figure, base, hand, plan.standing, cPos, cSlab)
            lY = _vB.set(0, 1, 0).applyQuaternion(cSlab).normalize()
            lZ = _vC.set(0, 0, 1).applyQuaternion(cSlab).normalize()
            cHand = _vNext.copy(cPos).addScaledVector(lZ, -backStand).addScaledVector(lY, -lapDrop)
            lapAlignedHandQuat(figure, base, hand, cHand, lZ, _qHand2)
            lapSol = probePhoneSwivel(figure, base, hand, cHand, _qHand2, shape, f"{swKey}|l", Obj(minDrop=0.22,
                slabQuat=cSlab, alignForearm=True))
            sw = lapSol.swivel
            _qHand.copy(_qSlab).multiply(lapSol.qRel)
        setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z)
        setHandQuat(hState, _qHand, 1)
        hState.floor = floor
        hState.swivel = sw
        hState.elbowCarry = 0
        hState.roll = 0

        if isArticulated(figure):
            if plan.mode == "lap":
                if drive and callable(get(api, "setContent")):
                    api.setContent("list")
                for i in irange(length(plan.scrolls)):
                    sc = plan.scrolls[i]
                    if tc >= sc.tEnd:
                        scrollMetres += sc.span
                    elif tc >= sc.tStart:
                        u = div(tc - sc.tStart, sc.duration)
                        scrollMetres += sc.span * minJerk(clamp(u / 0.5, 0, 1))
                        break
                plan.driftEar.sample(tc, plan.shapeBufs[hand])
                hState.shape = plan.shapeBufs[hand]
                if drive and callable(get(api, "setScroll")):
                    api.setScroll(scrollMetres)
            else:
                plan.driftEar.sample(tc, plan.shapeBufs[hand])
                hState.shape = plan.shapeBufs[hand]
        else:
            hState.shape = HAND_PRESETS.cup_cradle
        # Keep the free resting arm riding cleanly with standing sway so jacket sleeves never brush the trunk.
        if plan.standing and figure.garments:
            otherToSide = 1 if other == 0 else -1
            figureBasis(pose, _fwd, _right)
            dx = (pose.hips.dx or 0) - (base.hips.dx or 0)
            dz = (pose.hips.dz or 0) - (base.hips.dz or 0)
            oh = pose.hands[other]
            put(oh.pos, 0, base.hands[other].pos[0] + dx + _right.x * (otherToSide * 0.016 * s))
            put(oh.pos, 2, base.hands[other].pos[2] + dz + _right.z * (otherToSide * 0.016 * s))
        pose.hands[other].floor = floor
    elif plan.mode == "two_thumbs":
        # Symmetric two-thumb texting posture: both hands cradle lower side edges cleanly behind the
        # phone back (`<= 1.0 mm` penetration, zero left/right hand overlap) with relaxed wrists and
        # alternating thumbs resting right over the screen surface.
        if drive and not get(plan, "isKeypad") and callable(get(api, "setContent")):
            api.setContent("message")
        if drive and get(plan, "isKeypad") and callable(get(api, "releaseKeys")):
            api.releaseKeys()
        for i in irange(length(plan.taps)):
            if tc >= plan.taps[i].tDown:
                typedCount = i + 1
            else:
                break

        # Canonical two-thumb swivel probe directly from `base` (independent of `t` for seek parity).
        evalTwoThumbsPhonePose(figure, base, plan.standing, _vPrev, _qRest)
        for h in range(2):
            hState = pose.hands[h]
            side = 1 if h == 0 else -1  # right edge = +pX (hand 0), left edge = -pX (hand 1)
            twoThumbAlignedHandQuat(h, _pX, _pY, _pZ, _qHand)
            girthSpread = 0.008 * max(0, default(figure.build, 1) - 0.95)
            _vHandPos.copy(_vPhonePos).addScaledVector(_pX, side * (phoneW * 0.5 + (0.016 + girthSpread)
                * s)).addScaledVector(_pY, -phoneD * 0.24).addScaledVector(_pZ, -(phoneT * 0.5 + 0.013 * s))
            shapeBase = TWO_THUMB_POSE if isArticulated(figure) else HAND_PRESETS.book_hold
            swKey = f"ph|two_thumbs|{h}|{iround(base.hips.dy * 100)}|{1 if plan.standing else 0}"
            _vA.set(1, 0, 0).applyQuaternion(_qRest).normalize()
            _vB.set(0, 1, 0).applyQuaternion(_qRest).normalize()
            _vC.set(0, 0, 1).applyQuaternion(_qRest).normalize()
            twoThumbAlignedHandQuat(h, _vA, _vB, _vC, _qHand2)
            _vNext.copy(_vPrev).addScaledVector(_vA, side * (phoneW * 0.5 + (0.016 + girthSpread)
                * s)).addScaledVector(_vB, -phoneD * 0.24).addScaledVector(_vC, -(phoneT * 0.5 + 0.013 * s))
            sw = probePhoneSwivel(figure, base, h, _vNext, _qHand2, shapeBase, swKey, Obj(minDrop=0.20)).swivel
            setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z)
            setHandQuat(hState, _qHand, 1)
            hState.floor = floor
            hState.swivel = sw
            hState.elbowCarry = 0
            hState.roll = 0

            ev = activeTapAt(plan.handTaps[h], tc)
            if isArticulated(figure):
                if ev:
                    u = clamp(div(tc - ev.tStart, ev.duration), 0, 1)
                    plan.tapPressTwoThumbs.sample(u, plan.shapeBufs[h])
                    depth = plan.tapPressTwoThumbs.depth(u)
                    reachU = clamp(1 - ev.uKey if h == 0 else ev.uKey, 0, 0.65)
                    plan.shapeBufs[h].joints[0] += (reachU - 0.25) * 0.14 * depth
                    plan.shapeBufs[h].joints[1] += (ev.vKey - 0.18) * 0.14 * depth
                    if depth > 0.55:
                        highlight = ev.keyIdx
                        if drive and get(plan, "isKeypad") and ev.kpRow >= 0:
                            api.pressKey(ev.kpRow, ev.kpCol, default(get(info.keyboard, "travel"), 0.0006) * depth)
                    hState.shape = plan.shapeBufs[h]
                else:
                    hState.shape = TWO_THUMB_POSE
            else:
                hState.shape = HAND_PRESETS.book_hold

        if drive:
            if callable(get(api, "setTyped")):
                api.setTyped(typedCount)
            if callable(get(api, "setHighlight")):
                api.setHighlight(highlight)
            if callable(get(api, "setTime")):
                api.setTime(tc)
    elif plan.mode == "scroll" or plan.mode == "text_one" or plan.mode == "call":
        hState = pose.hands[hand]
        phoneCradleHandQuat(hand, _pX, _pY, _pZ, _qHand)
        # Align hand contact onto the phone slab centre; during a call shift slightly behind the back
        # face and lower on the body so fingers cradle the back & rails with zero cheek/ear clipping.
        _vHandPos.copy(_vPhonePos).addScaledVector(_pZ, -(0.0006 + 0.008 * s * callW)).addScaledVector(_pY,
            -0.012 * callW)
        setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z)
        setHandQuat(hState, _qHand, 1)
        hState.floor = floor
        hState.swivel = lerp(-0.48, -0.62, callW)
        hState.elbowCarry = callW * 0.50

        if plan.mode == "scroll":
            if drive and callable(get(api, "setContent")):
                api.setContent("list")
            swipe = getSwipeForFigure(plan, figure)
            activeSwipe = None
            for i in irange(length(plan.scrolls)):
                sc = plan.scrolls[i]
                if tc >= sc.tEnd:
                    scrollMetres += sc.span
                elif tc >= sc.tStart:
                    activeSwipe = sc
                    u = div(tc - sc.tStart, sc.duration)
                    # Scroll advances strictly during the contact half-cycle (u in [0, 0.5]).
                    scrollMetres += sc.span * minJerk(clamp(u / 0.5, 0, 1))
                    break
            if isArticulated(figure):
                # Rest cleanly at `swipe.sample(0)` between swipes (zero velocity at u = 0 and u = 1)
                # with subtle grip-drift layered on the non-thumb digits so there is zero thumb step!
                u = clamp(div(tc - activeSwipe.tStart, activeSwipe.duration), 0, 1) if activeSwipe else 0
                swipe.sample(u, plan.shapeBufs[hand])
                plan.driftOne.sample(tc, plan.driftBuf)
                dst = plan.shapeBufs[hand].joints
                dr = plan.driftBuf.joints
                baseJ = HAND_POSES.phone_hold.joints
                for j in range(4, len(dst)):
                    dst[j] += (dr[j] - baseJ[j]) * 0.8
                hState.shape = plan.shapeBufs[hand]
            else:
                hState.shape = HAND_PRESETS.cup_cradle
            if drive and callable(get(api, "setScroll")):
                api.setScroll(scrollMetres)
        elif plan.mode == "text_one":
            if drive and not get(plan, "isKeypad") and callable(get(api, "setContent")):
                api.setContent("message")
            if drive and get(plan, "isKeypad") and callable(get(api, "releaseKeys")):
                api.releaseKeys()
            ev = activeTapAt(plan.handTaps[hand], tc)
            for i in irange(length(plan.taps)):
                if tc >= plan.taps[i].tDown:
                    typedCount = i + 1
                else:
                    break
            if isArticulated(figure):
                if ev:
                    u = clamp(div(tc - ev.tStart, ev.duration), 0, 1)
                    plan.tapPressOne.sample(u, plan.shapeBufs[hand])
                    depth = plan.tapPressOne.depth(u)
                    # Subtle lateral thumb aim toward the target key column (well inside thumbBaseRate).
                    aim = (ev.uKey - 0.5) * 0.14 * depth
                    plan.shapeBufs[hand].joints[0] += aim
                    if depth > 0.55:
                        highlight = ev.keyIdx
                        if drive and get(plan, "isKeypad") and ev.kpRow >= 0:
                            api.pressKey(ev.kpRow, ev.kpCol, default(get(info.keyboard, "travel"), 0.0006) * depth)
                else:
                    plan.driftOne.sample(tc, plan.shapeBufs[hand])
                hState.shape = plan.shapeBufs[hand]
            else:
                hState.shape = HAND_PRESETS.cup_cradle
            if drive:
                if callable(get(api, "setTyped")):
                    api.setTyped(typedCount)
                if callable(get(api, "setHighlight")):
                    api.setHighlight(highlight)
                if callable(get(api, "setTime")):
                    api.setTime(tc)
        else:
            # Mobile call: smoothly open thumb & fingertips onto the side rails (`phoneCall`) as the
            # phone rises to the ear so zero hand skin ever protrudes past the front glass into the skull.
            if isArticulated(figure):
                ct = plan.callTiming
                shapeU = callW
                if tc >= ct.tLiftStart and tc <= ct.tAtEar:
                    shapeU = clamp((tc - ct.tLiftStart) / max(1e-9, ct.tAtEar - ct.tLiftStart), 0, 1)
                elif tc >= ct.tLowerStart and tc <= ct.tLowerEnd:
                    shapeU = 1 - clamp((tc - ct.tLowerStart) / max(1e-9, ct.tLowerEnd - ct.tLowerStart), 0, 1)
                plan.callTransition.sample(shapeU * plan.callTransition.duration, plan.shapeBufs[hand])
                hState.shape = plan.shapeBufs[hand]
            else:
                hState.shape = HAND_PRESETS.cup_cradle

        # Free hand stays relaxed at rest (from `base`).
        pose.hands[other].floor = floor
    else:
        # Two-handed thumb texting (`mode: 'text_two'`).
        if drive and not get(plan, "isKeypad") and callable(get(api, "setContent")):
            api.setContent("message")
        if drive and get(plan, "isKeypad") and callable(get(api, "releaseKeys")):
            api.releaseKeys()
        for i in irange(length(plan.taps)):
            if tc >= plan.taps[i].tDown:
                typedCount = i + 1
            else:
                break

        for h in range(2):
            hState = pose.hands[h]
            side = 1 if h == 0 else -1  # right edge = +pX, left edge = -pX
            twoHandEdgeQuat(h, _pX, _pY, _pZ, _qHand)
            # Cradle the lower-left and lower-right edges behind the phone back so both thumbs sit
            # squarely over the lower soft QWERTY keyboard zone.
            _vHandPos.copy(_vPhonePos).addScaledVector(_pX, side * (phoneW * 0.5 + 0.011 * s)).addScaledVector(_pY,
                -phoneD * 0.34).addScaledVector(_pZ, -(phoneT * 0.5 + 0.011 * s))
            setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z)
            setHandQuat(hState, _qHand, 1)
            hState.floor = floor
            hState.swivel = -0.50
            hState.roll = 0

            ev = activeTapAt(plan.handTaps[h], tc)
            if isArticulated(figure):
                if ev:
                    u = clamp(div(tc - ev.tStart, ev.duration), 0, 1)
                    plan.tapPressTwo.sample(u, plan.shapeBufs[h])
                    depth = plan.tapPressTwo.depth(u)
                    # Gentle thumb swing inward toward the key column, capped safely inside thumbBaseRate.
                    reachU = clamp(1 - ev.uKey if h == 0 else ev.uKey, 0, 0.65)
                    plan.shapeBufs[h].joints[0] += (reachU - 0.25) * 0.16 * depth
                    plan.shapeBufs[h].joints[1] += (ev.vKey - 0.18) * 0.18 * depth
                    if depth > 0.55:
                        highlight = ev.keyIdx
                        if drive and get(plan, "isKeypad") and ev.kpRow >= 0:
                            api.pressKey(ev.kpRow, ev.kpCol, default(get(info.keyboard, "travel"), 0.0006) * depth)
                    hState.shape = plan.shapeBufs[h]
                else:
                    hState.shape = ACTIVITY_HAND_POSES.twoHandPhone
            else:
                hState.shape = HAND_PRESETS.book_hold

        if drive:
            if callable(get(api, "setTyped")):
                api.setTyped(typedCount)
            if callable(get(api, "setHighlight")):
                api.setHighlight(highlight)
            if callable(get(api, "setTime")):
                api.setTime(tc)

    # Screen-gaze alignment (neck flexed ~30-36 deg when looking at phone, easing out during call).
    screenGazeW = gazeWeight * (1 - callW)
    if screenGazeW > 1e-4:
        _vGaze.copy(_vPhonePos)
        _gazeOpts.weight = screenGazeW
        _gazeOpts.maxYaw = 0.42
        _gazeOpts.maxPitch = 0.66
        _gazeOpts.thoraxShare = 0.15
        applyGazeToward(figure, pose, _vGaze, _gazeOpts)

    pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="phone", mode=plan.mode, callWeight=0,
        typedCount=0, scroll=0, highlight=-1))
    pose.activity.kind = "phone"
    pose.activity.mode = plan.mode
    pose.activity.callWeight = callW
    pose.activity.typedCount = typedCount
    pose.activity.scroll = scrollMetres
    pose.activity.highlight = highlight
    return pose

def applyPhone(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(posePhone(figure, base, opts))

# ── Tablet Tap & Swipe Controller ────────────────────────────────────────────
def planTabletUse(opts=undefined, *_):
    """Plans a deterministic sequence of taps and scroll swipes on a catalog tablet (`createHandheld`
    with `tablet_2010` / `tablet_2025`, or any object with a `screen` contract anchor).
    """
    tablet, hand, held, standing, actions, seed = fields(opts, tablet=undefined, hand=0, held=False, standing=False,
        actions=None, seed="tablet")
    if not tablet:
        raise RangeError("planTabletUse: tablet is required")
    if hand != 0 and hand != 1:
        raise RangeError("planTabletUse: hand must be 0 or 1")
    screenAnchor = get(anchorsOf(tablet), "screen")
    if not screenAnchor:
        raise RangeError("planTabletUse: tablet must expose a screen contract anchor")

    specs = actions or [Obj(kind="tap", u=0.36, v=0.64), Obj(kind="tap", u=0.62, v=0.52), Obj({"kind": "swipe",
        "from": [0.52, 0.30], "to": [0.52, 0.66]}), Obj(kind="tap", u=0.48, v=0.44), Obj({"kind": "swipe",
        "from": [0.50, 0.32], "to": [0.50, 0.68]})]

    timeline = []
    clock = 0.45
    for i in range(len(specs)):
        a = specs[i]
        if a.kind == "swipe":
            dur = 0.52 + 0.08 * hash01(f"{seed}.sw", i) if nil(a.duration) else a.duration
            settle = 0.36
            timeline.append(Obj({"kind": "swipe", "from": a["from"] or [0.5, 0.32],
                "to": a.to if truthy(a.to) else [0.5, 0.66], "tMoveEnd": clock, "tTouch": clock + 0.18,
                "tLift": clock + 0.18 + dur, "tEnd": clock + 0.18 + dur + 0.18, "distance": math.hypot((a.to[0]
                - a["from"][0]) * screenAnchor.width, (a.to[1] - a["from"][1]) * screenAnchor.height)}))
            clock += 0.36 + dur + settle
        else:
            dwell = default(a.dwell, 0.10)  # ~100 ms touch tap contact (Hafez 2026: 85 ms mean).
            dip = 0.16
            timeline.append(Obj(kind="tap", u=default(a.u, 0.5), v=default(a.v, 0.5), row=default(a.row, i % 6),
                tTouch=clock + dip, tLift=clock + dip + dwell, tStart=clock, tEnd=clock + 2 * dip + dwell))
            clock += 2 * dip + dwell + 0.48 + 0.22 * hash01(f"{seed}.tp", i)

    gripCache = Map()
    return Obj(tablet=tablet, screenAnchor=screenAnchor, hand=hand, held=held, standing=standing, timeline=timeline,
        duration=clock + 0.35, gripCache=gripCache, shapeBuf=createHandShapeBuffer(), seed=seed)

def getTabletHoldFit(plan, figure):
    fit = plan.gripCache.get(figure)
    if not fit:
        t = default(get(plan.tablet.userData.info, "h") if nil(got := get(plan.tablet.userData.info,
            "thickness")) else got, 0.010)
        fit = fitPinchGrasp(Obj(style="book", thickness=clamp(t, 0.005, 0.025), size=[0.10, 0.14], offset=0.032,
            edge=True, figure=figure))
        plan.gripCache.set(figure, fit)
    return fit

def poseTablet(figure, base, opts=undefined, *_):
    """Evaluates a frame-pure tablet tapping and swiping pose at time `t` (seconds)."""
    plan, t, deskTopY, drive, gazeWeight, out = fields(opts, plan=undefined, t=0, deskTopY=None, drive=True,
        gazeWeight=0.9, out=None)
    if not plan:
        raise RangeError("poseTablet: plan from planTabletUse is required")
    pose = cloneBasePose(base, out)
    stage = figure.root.parent
    s = figure.dims.scale
    tc = clamp(t, 0, plan.duration)
    hand = plan.hand
    other = 1 - hand
    api = plan.tablet.userData.api or Obj()
    floor = deskElbowFloor(deskTopY, s)

    if plan.standing:
        _swayOpts.amp = 0.45
        applyStandingSway(figure, pose, tc, _swayOpts)
    applyDeskBreath(figure, pose, tc, _breathCall if plan.held else _breathDesk)

    # If held, place the tablet in front of the torso and cradle its opposite edge with `other`.
    if plan.held:
        evalViewingPhonePose(figure, pose, 0.40 * s, plan.standing, _vPhonePos, _qSlab)
        _qPhone.copy(_qSlab).multiply(_qHalfX)
        if drive:
            alignPropAnchor(plan.tablet, plan.tablet.userData.anchors.slab, stage, _vPhonePos, _qPhone)
            setPropHeld(plan.tablet, True)
        grips = get(anchorsOf(plan.tablet), "grips")
        edgeAnchor = None
        if truthy(grips):
            want = "left" if other == 1 else "right"
            for i in range(len(grips)):
                if grips[i].name == want:
                    edgeAnchor = grips[i]
                    break
            if not edgeAnchor:
                edgeAnchor = grips[1]
        if edgeAnchor:
            plan.tablet.updateWorldMatrix(True, True)
            fit = getTabletHoldFit(plan, figure)
            _placeOpts.hand = other
            _placeOpts.flip = False
            placeGrasp(pose.hands[other], fit, edgeAnchor, figure, _placeOpts)
            pose.hands[other].floor = floor
            pose.hands[other].swivel = -0.52
            if not isArticulated(figure):
                pose.hands[other].shape = HAND_PRESETS.book_hold

    # Read live tablet screen frame directly from contract anchor.
    anchorStageFrame(plan.screenAnchor, stage, _screenFrame)
    sX, sY, sZ = _screenFrame.x, _screenFrame.y, _screenFrame.z
    sw = plan.screenAnchor.width
    sh = plan.screenAnchor.height

    # Determine current `(u, v)` and hover height `lift` of the pointing index fingertip.
    hoverH = 0.022
    contactH = 0.0005  # Exact glass contact with zero penetration!
    curU = 0.55
    curV = 0.45
    lift = hoverH
    scrollTotal = 0
    highlight = -1
    phase = "hover"

    list_ = plan.timeline
    handled = False
    for i in range(len(list_)):
        ev = list_[i]
        evStart = ev.tMoveEnd if ev.kind == "swipe" else ev.tStart
        if tc >= ev.tEnd:
            if ev.kind == "swipe":
                scrollTotal += ev.distance
            continue
        if tc < evStart:
            prev = at(list_, i - 1) if i > 0 else None
            fromPt = tabEndUV(prev) if prev else _defaultTabUV
            fx = at(fromPt, 0) if truthy(fromPt) else prev.u
            fy = at(fromPt, 1) if truthy(fromPt) else prev.v
            toPt = tabStartUV(ev)
            tx = at(toPt, 0) if truthy(toPt) else ev.u
            ty = at(toPt, 1) if truthy(toPt) else ev.v
            t0 = prev.tEnd if prev else 0
            u = clamp((tc - t0) / max(1e-6, evStart - t0), 0, 1)
            k = minJerk(u)
            curU = lerp(fx, tx, k)
            curV = lerp(fy, ty, k)
            lift = hoverH + smoothBell(u) * 0.012
            phase = "travel"
            handled = True
            break
        if ev.kind == "tap":
            curU = ev.u
            curV = ev.v
            downW = minJerkWindow(tc, ev.tStart, ev.tTouch, ev.tLift, ev.tEnd)
            lift = lerp(hoverH, contactH, downW)
            if downW > 0.7:
                highlight = ev.row
            phase = "tap_contact" if downW > 0.7 else "tap"
            handled = True
            break
        else:
            # Swipe: lower onto `from` -> glide smoothly on glass to `to` -> lift off.
            touchW = minJerkWindow(tc, ev.tMoveEnd, ev.tTouch, ev.tLift, ev.tEnd)
            lift = lerp(hoverH, contactH, touchW)
            slideU = minJerk(clamp((tc - ev.tTouch) / max(1e-6, ev.tLift - ev.tTouch), 0, 1))
            curU = lerp(ev["from"][0], ev.to[0], slideU)
            curV = lerp(ev["from"][1], ev.to[1], slideU)
            scrollTotal += ev.distance * slideU
            phase = "swipe_contact" if touchW > 0.7 else "swipe"
            handled = True
            break
    if not handled and len(list_) > 0:
        last = list_[len(list_) - 1]
        lp = tabEndUV(last)
        curU = at(lp, 0) if truthy(lp) else last.u
        curV = at(lp, 1) if truthy(lp) else last.v
        lift = hoverH

    screenToStageAt(_screenFrame, sw, sh, curU, curV, lift, _vHandPos)

    # Orient pointing hand pitched ~30 deg above the screen plane so ONLY the index tip meets
    # the glass while the curled middle/ring/little fingers and thumb stay >= 25 mm clear!
    sideSign = 1 if hand == 0 else -1
    _hZ.copy(sY).multiplyScalar(0.76).addScaledVector(sX, -sideSign * 0.36).addScaledVector(sZ, -0.54).normalize()
    _hY.copy(sZ).addScaledVector(_hZ, -sZ.dot(_hZ)).normalize()
    _hX.crossVectors(_hY, _hZ).normalize()
    handQuatFromAxes(_hX, _hY, _hZ, _qHand)

    actH = pose.hands[hand]
    setHandPos(actH, _vHandPos.x, _vHandPos.y, _vHandPos.z)
    setHandQuat(actH, _qHand, 1)
    actH.floor = floor
    actH.swivel = -0.50
    actH.roll = 0
    actH.shape = ACTIVITY_HAND_POSES.tabletPoint if isArticulated(figure) else HAND_PRESETS.writing_pinch

    if drive:
        if callable(get(api, "setContent")):
            api.setContent("list")
        if callable(get(api, "setScroll")):
            api.setScroll(scrollTotal)
        if callable(get(api, "setHighlight")):
            api.setHighlight(highlight)

    pose.spine.pitch = (pose.spine.pitch or 0) + (0.04 if plan.held else 0.12)
    applyReachLean(figure, pose, hand, _vHandPos, 1, 0.24)
    _gazeOpts.weight = gazeWeight
    _gazeOpts.maxYaw = 0.45
    _gazeOpts.maxPitch = 0.64
    _gazeOpts.thoraxShare = 0.16
    applyGazeToward(figure, pose, _vHandPos, _gazeOpts)

    pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="tablet", phase=phase, u=curU, v=curV, lift=lift,
        scroll=scrollTotal, highlight=highlight))
    pose.activity.kind = "tablet"
    pose.activity.phase = phase
    pose.activity.u = curU
    pose.activity.v = curV
    pose.activity.lift = lift
    pose.activity.scroll = scrollTotal
    pose.activity.highlight = highlight
    return pose

def applyTablet(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseTablet(figure, base, opts))

PHONE_ACTIVITY_CATALOG = freeze_data(Obj(postures=PHONE_POSTURES, planPhoneUse=planPhoneUse, posePhone=posePhone,
    applyPhone=applyPhone, planTabletUse=planTabletUse, poseTablet=poseTablet, applyTablet=applyTablet))
