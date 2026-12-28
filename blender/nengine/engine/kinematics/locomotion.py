# SPDX-License-Identifier: MIT
# Translated from src/kinematics/locomotion.js. Do not edit.
"""NEngine Kinematics — Biomechanical Locomotion, Seated Transfers, Turning & Reaching

Pure analytical biomechanics calibrated to verified commercial-safe literature & datasets:
- Gait cycle: Perry & Burnfield (2010); Winter (2009); Murray et al. (1967);
  Lamoth et al. (2002); Bruijn et al. (2008); Meyns et al. (2013); CMU & 100STYLE invariants
- Sit-to-Stand / Stand-to-Sit: Schenkman et al. (1990); Kralj et al. (1990); Roebroeck et al. (1994)
- Cephalocaudal Turning: Patla et al. (1999); Hollands et al. (2004)
- Curved Via-Point Reach & Prehension: Flash & Hogan (1985); Atkeson & Hollerbach (1985); Jeannerod (1984)
"""
import math
from ..js import Float64Array, Obj, at, default, div, get, irange, is_view, power, put, rem, sign, undefined
from .springs import clamp, minJerk, minJerkDeriv
from .biomech import planGait
from .gait_cycle import createWalkGait, stanceMargin
from .ik_spine_foot import solve2BoneSoftIK, distributeSpine, evalReverseFoot, DEFAULT_FOOT_DIMS

PI = math.pi
TAU = math.pi * 2
DEG = math.pi / 180

# Ephemeral pre-allocated scratch buffers (never persist across frames).
_hipR = Float64Array(3)
_hipL = Float64Array(3)
_pelvisQ = Float64Array(4)
_rP0 = Float64Array(3)
_rPf = Float64Array(3)
_rDv = Float64Array(3)

# Flat scratch step tables for zero-GC evalTurnWalkTurn: [tStart, tEnd, x, z, yaw] x MAX_STANCES
MAX_STANCES = 96
_leftStances = Float64Array(MAX_STANCES * 5)
_rightStances = Float64Array(MAX_STANCES * 5)
_twtPair0 = Float64Array(2)
_twtPair1 = Float64Array(2)

def wrapAngle(rad):
    a = rem(rad + PI, TAU)
    if a < 0:
        a += TAU
    return a - PI

def readVec3(src, dst=undefined):
    if isinstance(src, list) or is_view(src):
        dst[0] = src[0]
        dst[1] = src[1]
        dst[2] = src[2]
    else:
        dst[0] = get(src, "x")
        dst[1] = get(src, "y")
        dst[2] = get(src, "z")

def yawToQuat(yaw, dst):
    half = 0.5 * yaw
    dst[0] = 0
    dst[1] = math.sin(half)
    dst[2] = 0
    dst[3] = math.cos(half)

def cruiseProgress(u, r):
    """Cosine-ramped cruise progress: constant speed 1 / (1 - r) between ramps of length r."""
    if not u > 0:
        return 0
    if u >= 1:
        return 1
    def ramp(x):
        return 0.5 * x - r / TAU * math.sin(div(PI * x, r))
    return div(ramp(u) if u < r else u - 0.5 * r if u <= 1 - r else 1 - r - ramp(1 - u), 1 - r)

def invCruiseProgress(p, r):
    """Phase at which `cruiseProgress` reaches p. Exact on the plateau, bisected on the ramps."""
    if p <= 0:
        return 0
    if p >= 1:
        return 1
    edge = div(0.5 * r, 1 - r)
    if p >= edge and p <= 1 - edge:
        return p * (1 - r) + 0.5 * r
    lo = 0 if p < edge else 1 - r
    hi = r if p < edge else 1
    for i in range(48):
        mid = 0.5 * (lo + hi)
        if cruiseProgress(mid, r) < p:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)

def evalViaPointBasis(u, u1=undefined):
    """Compute Flash & Hogan curved via-point basis psi_{u1}(u).
    For symmetric midpoint u1 = 0.5: psi_{0.5}(u) = 64 * u^3 * (1 - u)^3 (C2, peaks at 1.0).
    For general u1 in (0.1, 0.9): normalized Beta-bump with a, b >= 3 and a/(a+b) = u1.
    """
    if u1 is undefined:
        u1 = 0.5
    x = clamp(u, 0, 1)
    if x <= 0 or x >= 1:
        return 0
    om = 1 - x
    if abs(u1 - 0.5) < 1e-6:
        prod = x * om
        return 64 * prod * prod * prod
    peakU = clamp(u1, 0.1, 0.9)
    a = 6 * peakU
    b = 6 * (1 - peakU)
    minExp = min(a, b)
    if minExp < 3:
        k = div(3, minExp)
        a *= k
        b *= k
    norm = power(peakU, a) * power(1 - peakU, b)
    return power(x, a) * power(om, b) / norm if norm > 1e-12 else 0

def evalViaPointBasisDeriv(u, u1=undefined):
    if u1 is undefined:
        u1 = 0.5
    x = clamp(u, 0, 1)
    if x <= 1e-9 or x >= 1 - 1e-9:
        return 0
    om = 1 - x
    if abs(u1 - 0.5) < 1e-6:
        return 192 * x * x * om * om * (1 - 2 * x)
    peakU = clamp(u1, 0.1, 0.9)
    a = 6 * peakU
    b = 6 * (1 - peakU)
    minExp = min(a, b)
    if minExp < 3:
        k = div(3, minExp)
        a *= k
        b *= k
    norm = power(peakU, a) * power(1 - peakU, b)
    if not norm > 1e-12:
        return 0
    return div(power(x, a - 1) * power(om, b - 1) * (a * om - b * x), norm)

def evalGaitPose(phase, speed=undefined, scale=undefined, opts=None, out=None):
    """Biomechanical human gait pose evaluator calibrated to CMU/100STYLE & Perry/Winter norms.

    Features at nominal speed (1.3 m/s, scale = 1.0):
    - 61% stance / 39% swing, 11% double support per heel strike (22% total)
    - ~4.5 cm 2nd-harmonic vertical CoM vault
    - ~2.5 cm 1st-harmonic stance-ward lateral CoM sway
    - +/- 4.5 deg frontal pelvic obliquity (swing-side hip drop)
    - Speed-dependent pelvis/thorax transverse counter-rotation (in-phase slow -> anti-phase normal/brisk)
    - Contralateral flexed arm swing with elbow strictly in 15–35 deg (never locked straight)
    - Paired with Perry & Burnfield 4-rocker evalReverseFoot (0.000 mm stance foot slip) and 2-bone soft leg IK
    """
    if speed is undefined:
        speed = 1.3
    if scale is undefined:
        scale = 1.0
    o = opts or Obj()
    s = max(0.1, scale)
    v = clamp(speed, 0, 3.0)
    vRatio = clamp(v / 1.3, 0, 1.6)

    # Stance fraction: 0.61 at nominal 1.3 m/s; shifts toward 0.64 slow and 0.55 brisk (1.8 m/s).
    stanceFraction = undefined
    if o.stanceFraction is not undefined:
        stanceFraction = clamp(o.stanceFraction, 0.52, 0.68)
    elif v <= 1.3:
        stanceFraction = 0.64 - 0.03 * clamp((v - 0.6) / 0.7, 0, 1)
    else:
        stanceFraction = 0.61 - 0.06 * clamp((v - 1.3) / 0.5, 0, 1)
    swingFraction = 1 - stanceFraction
    doubleSupportFraction = max(0, stanceFraction - 0.5)

    strideLen = o.strideLen if o.strideLen is not undefined else 1.36 * s * power(clamp(vRatio, 0.25, 1.6), 0.58)
    stepHeight = default(o.stepHeight, 0.030) * s
    floorY = default(o.floorY, 0)
    startZ = default(o.startZ, 0)
    worldAdvance = o.worldAdvance is not False
    pelvisBaseY = default(o.pelvisHeight, 0.93) * s
    hipHalfWidth = default(o.hipHalfWidth, 0.095) * s
    stanceHalfWidth = default(o.stanceHalfWidth, 0.088) * s
    thighLen = default(o.thighLen, 0.435) * s
    shankLen = default(o.shankLen, 0.430) * s

    phi = rem(rem(phase, 1) + 1, 1)

    # 2nd-harmonic vertical CoM vault (~4.5 cm peak-to-peak at nominal speed & scale = 1.0)
    vaultScale = clamp(vRatio, 0.35, 1.25)
    vaultAmp = 0.0225 * s * vaultScale
    comVaultY = -vaultAmp * math.cos(4 * PI * (phi - 0.05))

    # 1st-harmonic stance-ward lateral CoM sway (2.5 cm half-amplitude at nominal speed & scale = 1.0).
    # Right-handed Y-up, +Z forward: right = -X, left = +X (right stance sways toward -X).
    swayScale = clamp(0.4 + 0.6 * vRatio, 0.4, 1.2)
    swayAmp = 0.025 * s * swayScale
    comSwayX = -swayAmp * math.sin(TAU * phi)

    # Forward progression + subtle 2nd-harmonic fore-aft CoM surge
    comSurgeZ = 0.008 * s * vaultScale * math.sin(4 * PI * phi)
    pelvisZ = startZ + (phase * strideLen if worldAdvance else 0) + comSurgeZ
    pelvisY = floorY + pelvisBaseY + comVaultY
    pelvisX = default(o.startX, 0) + comSwayX

    # Frontal pelvic obliquity: +/- 4.5 deg (swing-side hip drops during single-limb support)
    obliqScale = clamp(vRatio, 0.35, 1.2)
    pelvisRoll = -(4.5 * DEG) * obliqScale * math.sin(TAU * (phi - 0.04))

    # Speed-dependent pelvis vs thorax transverse counter-rotation (Lamoth et al., 2002; Bruijn et al., 2008)
    rotScale = clamp(vRatio, 0.35, 1.4)
    pelvisYawAmp = 4.5 * DEG * rotScale
    thoraxYawAmp = 6.0 * DEG * rotScale
    # Transition from ~55 deg (slow walk <0.65 m/s) to ~172 deg (anti-phase normal/brisk >= 1.15 m/s)
    speedPhaseBlend = minJerk(clamp((v - 0.55) / 0.65, 0, 1))
    pelvisThoraxPhaseRad = (55 + 117 * speedPhaseBlend) * DEG

    # At right contact (phi = 0) the right hip is forward and the right shoulder back.
    pelvisYaw = pelvisYawAmp * math.cos(TAU * phi)
    thoraxYaw = thoraxYawAmp * math.cos(TAU * phi + pelvisThoraxPhaseRad)
    trunkPitch = 3.5 * DEG * clamp(vRatio, 0.2, 1.6)

    # Contralateral arm swing (180 deg anti-phase to ipsilateral leg, ~6% lag) & flexed elbow (15–35 deg)
    armAmp = 22 * DEG * clamp(vRatio, 0.3, 1.45)
    rSwingWave = -math.cos(TAU * (phi - 0.06))  # -1 at right HS (right arm back), +1 at left HS (right arm forward)
    lSwingWave = -math.cos(TAU * (phi + 0.5 - 0.06))
    rightShoulderPitch = armAmp * rSwingWave + 3 * DEG
    leftShoulderPitch = armAmp * lSwingWave + 3 * DEG

    # Elbow flexion strictly inside [15 deg, 35 deg] (never locked at 0 deg)
    rightElbowFlex = 25 * DEG + 10 * DEG * rSwingWave
    leftElbowFlex = 25 * DEG + 10 * DEG * lSwingWave

    # Prepare reusable output structure
    res = out or Obj(phase=0, speed=0, scale=1, strideLen=0, stanceFraction=0, swingFraction=0, doubleSupportFraction=0,
        pelvisPos=[0, 0, 0], comVaultY=0, comSwayX=0, pelvisPitch=0, pelvisYaw=0, pelvisRoll=0, thoraxYaw=0,
        pelvisThoraxPhaseDeg=0, trunkPitch=0, rightShoulderPitch=0, leftShoulderPitch=0, rightElbowFlex=0,
        leftElbowFlex=0, spine=None, rightFoot=None, leftFoot=None, rightLegIK=None, leftLegIK=None, rightAnkleAngle=0,
        leftAnkleAngle=0)

    res.phase = phi
    res.speed = v
    res.scale = s
    res.strideLen = strideLen
    res.stanceFraction = stanceFraction
    res.swingFraction = swingFraction
    res.doubleSupportFraction = doubleSupportFraction

    res.pelvisPos[0] = pelvisX
    res.pelvisPos[1] = pelvisY
    res.pelvisPos[2] = pelvisZ
    res.comVaultY = comVaultY
    res.comSwayX = comSwayX
    res.pelvisPitch = trunkPitch * 0.35
    res.pelvisYaw = pelvisYaw
    res.pelvisRoll = pelvisRoll
    res.thoraxYaw = thoraxYaw
    res.pelvisThoraxPhaseDeg = pelvisThoraxPhaseRad / DEG
    res.trunkPitch = trunkPitch
    res.rightShoulderPitch = rightShoulderPitch
    res.leftShoulderPitch = leftShoulderPitch
    res.rightElbowFlex = rightElbowFlex
    res.leftElbowFlex = leftElbowFlex

    # Distribute spine pitch/yaw/roll with rigid lumbar facet cap (+/- 8 deg)
    res.spine = distributeSpine(trunkPitch, thoraxYaw - pelvisYaw, -pelvisRoll * 0.55, Obj(gazeStabilize=0.75),
        res.spine)

    # Pair both feet with Perry & Burnfield 4-rocker reverse-foot pivots (0.000 mm stance slip).
    # Mid-stance occurs at 0.5 * stanceFraction, aligning pelvis directly over planted foot.
    midStanceOffset = 0.5 * stanceFraction * strideLen
    footDims = o.footDims or None

    # Right-handed Y-up, +Z forward: right foot at -X, left foot at +X.
    res.rightFoot = evalReverseFoot(phase, strideLen, stepHeight, footDims, Obj(scale=s, stanceFraction=stanceFraction,
        footX=default(o.startX, 0) - stanceHalfWidth, floorY=floorY, footZ=startZ + midStanceOffset,
        worldAdvance=worldAdvance), res.rightFoot)

    res.leftFoot = evalReverseFoot(phase + 0.5, strideLen, stepHeight, footDims, Obj(scale=s,
        stanceFraction=stanceFraction, footX=default(o.startX, 0) + stanceHalfWidth, floorY=floorY,
        footZ=startZ + midStanceOffset - 0.5 * strideLen, worldAdvance=worldAdvance), res.leftFoot)

    # Solve 2-bone soft leg IK from rotated hip sockets to world reverse-foot ankles.
    # Right hip (-X_local) = (-cosY, 0, +sinY); Left hip (+X_local) = (+cosY, 0, -sinY).
    cosY = math.cos(pelvisYaw)
    sinY = math.sin(pelvisYaw)
    hipDrop = math.sin(pelvisRoll) * hipHalfWidth

    _hipR[0] = pelvisX - hipHalfWidth * cosY
    _hipR[1] = pelvisY - hipDrop
    _hipR[2] = pelvisZ + hipHalfWidth * sinY

    _hipL[0] = pelvisX + hipHalfWidth * cosY
    _hipL[1] = pelvisY + hipDrop
    _hipL[2] = pelvisZ - hipHalfWidth * sinY

    yawToQuat(pelvisYaw, _pelvisQ)

    res.rightLegIK = solve2BoneSoftIK(_hipR, res.rightFoot.ankle, thighLen, shankLen, -0.04, Obj(limbType="leg",
        frameQuat=_pelvisQ), res.rightLegIK)
    res.leftLegIK = solve2BoneSoftIK(_hipL, res.leftFoot.ankle, thighLen, shankLen, 0.04, Obj(limbType="leg",
        frameQuat=_pelvisQ), res.leftLegIK)

    # Separate anatomical ankle joint angle from world foot-to-floor pitch.
    rShankPitch = math.atan2(res.rightLegIK.lowerDir[2], -float(res.rightLegIK.lowerDir[1]))
    lShankPitch = math.atan2(res.leftLegIK.lowerDir[2], -float(res.leftLegIK.lowerDir[1]))
    res.rightAnkleAngle = res.rightFoot.footPitch + rShankPitch
    res.leftAnkleAngle = res.leftFoot.footPitch + lShankPitch

    return res

def evalSitToStand(u, scale=undefined, opts=None, out=None):
    """Schenkman et al. (1990) 4-phase Sit-to-Stand evaluator (nominal duration 1.80 s).

    - Phase I  [0.00, 0.35] Flexion-Momentum: pelvis stays planted on seat while trunk leans
      35–45 deg forward (nominal 40 deg) BEFORE seat-off to project CoM over feet.
    - Phase II [0.35, 0.52] Momentum Transfer: seat-off -> maximal ankle dorsiflexion (~22 deg).
    - Phase III[0.52, 0.85] Vertical Extension: hips/knees extend smoothly; trunk unfolds to 0 deg.
    - Phase IV [0.85, 1.00] Stabilization: subtle critically-damped AP micro-settle to quiet standing.
    """
    if scale is undefined:
        scale = 1.0
    o = opts or Obj()
    s = max(0.1, scale)
    uc = clamp(u, 0, 1)

    floorY = default(o.floorY, 0)
    seatHeight = default(o.seatHeight, 0.45) * s
    sitPelvisY = floorY + seatHeight + 0.08 * s
    standPelvisY = floorY + default(o.standPelvisY, 0.93) * s
    seatZ = default(o.seatZ, 0)
    footZBase = seatZ + default(o.footOffsetZ, 0.28) * s
    peakTrunkLean = clamp(default(o.peakTrunkLean, 40 * DEG), 35 * DEG, 45 * DEG)

    pelvisY = sitPelvisY
    pelvisZ = seatZ
    trunkPitch = 0
    ankleDF = 5 * DEG
    footZ = footZBase
    seatContact = True
    phaseIndex = 1
    phaseName = "flexion_momentum"

    liftTotal = standPelvisY - sitPelvisY
    forwardTotal = footZBase - 0.035 * s - seatZ
    # One continuous rise after seat-off. Forward travel settles first; the lift peaks early and slows
    # into standing, unlike the late braking of `evalStandToSit`.
    forwardQ = minJerk((uc - 0.35) / 0.39)
    liftQ = minJerk(1 - power(1 - clamp((uc - 0.35) / 0.6, 0, 1), 1.35))

    if uc <= 0.35:
        # Phase I: Flexion-Momentum — pelvis planted on seat, trunk leans 35–45 deg forward!
        p = minJerk(uc / 0.35)
        pelvisY = sitPelvisY
        pelvisZ = seatZ + 0.032 * s * p
        trunkPitch = peakTrunkLean * p
        ankleDF = (5 + 10 * p) * DEG
        footZ = footZBase - 0.035 * s * p  # Slight foot tuck under knees
        seatContact = True
        phaseIndex = 1
        phaseName = "flexion_momentum"
    elif uc <= 0.52:
        # Phase II: Momentum Transfer — seat-off to maximal ankle dorsiflexion (~22 deg)
        p = minJerk((uc - 0.35) / 0.17)
        localU = (uc - 0.35) / 0.17
        pelvisY = sitPelvisY + liftTotal * liftQ
        pelvisZ = seatZ + 0.032 * s + (forwardTotal - 0.032 * s) * forwardQ
        # Slight momentum-carry peak right past seat-off before starting extension
        trunkPitch = peakTrunkLean * (1 - 0.20 * p) + 1.5 * DEG * math.sin(PI * localU) ** 2
        ankleDF = (15 + 7 * p) * DEG  # Peaks at 22 deg
        footZ = footZBase - 0.035 * s
        seatContact = False
        phaseIndex = 2
        phaseName = "momentum_transfer"
    elif uc <= 0.85:
        # Phase III: Vertical Extension — simultaneous hip/knee extension & trunk unfolding
        p = minJerk((uc - 0.52) / 0.33)
        pelvisY = sitPelvisY + liftTotal * liftQ
        pelvisZ = seatZ + 0.032 * s + (forwardTotal - 0.032 * s) * forwardQ
        trunkPitch = peakTrunkLean * 0.80 * (1 - p)
        ankleDF = 22 * DEG * (1 - p)
        footZ = footZBase - 0.035 * s
        seatContact = False
        phaseIndex = 3
        phaseName = "vertical_extension"
    else:
        # Phase IV: Stabilization — subtle damped AP sway decaying to exact standing neutral at u = 1
        q = (uc - 0.85) / 0.15
        fade = 1 - minJerk(q)
        sway = minJerk(q / 0.4) * math.sin(TAU * q) * math.exp(-3.2 * q) * fade
        pelvisY = sitPelvisY + liftTotal * liftQ
        pelvisZ = seatZ + forwardTotal + 0.011 * s * sway
        trunkPitch = 1.1 * DEG * sway
        ankleDF = 0
        footZ = footZBase - 0.035 * s
        seatContact = False
        phaseIndex = 4
        phaseName = "stabilization"

    res = out or Obj(u=0, phase=1, phaseName="", seatContact=True, pelvisPos=[0, 0, 0], pelvisLift=0, trunkPitch=0,
        ankleDorsiflexion=0, footZ=0, spine=None)

    res.u = uc
    res.phase = phaseIndex
    res.phaseName = phaseName
    res.seatContact = seatContact
    res.pelvisPos[0] = default(o.x, 0)
    res.pelvisPos[1] = pelvisY
    res.pelvisPos[2] = pelvisZ
    res.pelvisLift = pelvisY - sitPelvisY
    res.trunkPitch = trunkPitch
    res.ankleDorsiflexion = ankleDF
    res.footZ = footZ
    res.spine = distributeSpine(trunkPitch, 0, 0, Obj(gazeStabilize=0.65), res.spine)
    return res

def evalStandToSit(u, scale=undefined, opts=None, out=None):
    """Kralj et al. (1990) asymmetric Stand-to-Sit evaluator (10–20% longer than STS, nominal 2.15 s).

    Distinct from time-reversed STS:
    - Phase 1 [0.00, 0.14] Initiation & leg check against seat front
    - Phase 2 [0.14, 0.70] Eccentric quadriceps braking descent (anterior trunk lean 32–42 deg + posterior hip travel)
    - Phase 3 [0.70, 0.78] Damped seat touchdown & 4–8 mm cushion compression settle
    - Phase 4 [0.78, 1.00] Post-touchdown trunk unfold upright against backrest
    """
    if scale is undefined:
        scale = 1.0
    o = opts or Obj()
    s = max(0.1, scale)
    uc = clamp(u, 0, 1)

    floorY = default(o.floorY, 0)
    seatHeight = default(o.seatHeight, 0.45) * s
    sitPelvisY = floorY + seatHeight + 0.08 * s
    standPelvisY = floorY + default(o.standPelvisY, 0.93) * s
    seatZ = default(o.seatZ, 0)
    standZ = seatZ + default(o.footOffsetZ, 0.245) * s
    peakTrunkLean = clamp(default(o.peakTrunkLean, 37 * DEG), 32 * DEG, 42 * DEG)
    cushionDepth = clamp(default(o.cushionCompression, 0.006), 0.004, 0.008) * s

    pelvisY = standPelvisY
    pelvisZ = standZ
    trunkPitch = 0
    ankleDF = 0
    seatContact = False
    cushionCompression = 0
    phaseIndex = 1
    phaseName = "initiation"

    dropTotal = standPelvisY - sitPelvisY

    if uc <= 0.14:
        # Phase 1: Chair check & initial hip hinge
        p = minJerk(uc / 0.14)
        pelvisY = standPelvisY - 0.025 * dropTotal * p
        pelvisZ = standZ - 0.035 * s * p
        trunkPitch = 11 * DEG * p
        ankleDF = 6 * DEG * p
        seatContact = False
        phaseIndex = 1
        phaseName = "initiation"
    elif uc <= 0.70:
        # Phase 2: Slow eccentric quadriceps braking descent (56% of cycle)
        raw = (uc - 0.14) / 0.56
        # Decelerated landing warp (eccentric control slows vertical velocity before touchdown)
        brakeU = 1 - power(1 - raw, 1.35)
        p = minJerk(brakeU)
        pelvisY = standPelvisY - dropTotal * (0.025 + 0.975 * p)
        pelvisZ = standZ - 0.035 * s - (standZ - 0.035 * s - seatZ) * p
        trunkPitch = 11 * DEG + (peakTrunkLean - 11 * DEG) * minJerk(clamp(raw / 0.82, 0, 1))
        ankleDF = 6 * DEG + 14 * DEG * math.sin(PI * raw)
        seatContact = False
        phaseIndex = 2
        phaseName = "eccentric_descent"
    elif uc <= 0.78:
        # Phase 3: Damped seat touchdown & 4–8 mm cushion compression settle
        q = (uc - 0.70) / 0.08
        compressWave = math.sin(PI * q) * math.exp(-1.1 * q)
        cushionCompression = cushionDepth * compressWave
        pelvisY = sitPelvisY - cushionCompression
        pelvisZ = seatZ
        trunkPitch = peakTrunkLean * (1 - 0.06 * minJerk(q))
        ankleDF = 5 * DEG * (1 - minJerk(q))
        seatContact = True
        phaseIndex = 3
        phaseName = "seat_touchdown"
    else:
        # Phase 4: Unfold trunk upright ONLY after seat touchdown
        p = minJerk((uc - 0.78) / 0.22)
        pelvisY = sitPelvisY
        pelvisZ = seatZ
        trunkPitch = peakTrunkLean * 0.94 * (1 - p)
        ankleDF = 0
        seatContact = True
        phaseIndex = 4
        phaseName = "trunk_unfold"

    res = out or Obj(u=0, phase=1, phaseName="", seatContact=False, cushionCompression=0, pelvisPos=[0, 0, 0],
        pelvisLift=0, trunkPitch=0, ankleDorsiflexion=0, spine=None)

    res.u = uc
    res.phase = phaseIndex
    res.phaseName = phaseName
    res.seatContact = seatContact
    res.cushionCompression = cushionCompression
    res.pelvisPos[0] = default(o.x, 0)
    res.pelvisPos[1] = pelvisY
    res.pelvisPos[2] = pelvisZ
    res.pelvisLift = pelvisY - sitPelvisY
    res.trunkPitch = trunkPitch
    res.ankleDorsiflexion = ankleDF
    res.spine = distributeSpine(trunkPitch, 0, 0, Obj(gazeStabilize=0.55), res.spine)
    return res

def writeStance(buf, idx, tStart, tEnd, x, z, yaw):
    o = idx * 5
    buf[o] = tStart
    buf[o + 1] = tEnd
    buf[o + 2] = x
    buf[o + 3] = z
    buf[o + 4] = yaw

def evalFootFromPlan(buf, count, t, floorY, stepHeight, outFoot):
    if count <= 0:
        put(outFoot.pos, 0, 0)
        put(outFoot.pos, 1, floorY)
        put(outFoot.pos, 2, 0)
        outFoot.yaw = 0
        outFoot.isStance = True
        outFoot.lift = 0
        return outFoot

    # Before first stance start or inside first stance
    if t <= buf[1]:
        put(outFoot.pos, 0, buf[2])
        put(outFoot.pos, 1, floorY)
        put(outFoot.pos, 2, buf[3])
        outFoot.yaw = buf[4]
        outFoot.isStance = True
        outFoot.lift = 0
        return outFoot

    for i in irange(count):
        o = i * 5
        tS = buf[o]
        tE = at(buf, o + 1)
        if t >= tS and t <= tE:
            # Strictly planted stance: mathematically 0.000 mm foot slip!
            put(outFoot.pos, 0, buf[o + 2])
            put(outFoot.pos, 1, floorY)
            put(outFoot.pos, 2, buf[o + 3])
            outFoot.yaw = buf[o + 4]
            outFoot.isStance = True
            outFoot.lift = 0
            return outFoot
        if i + 1 < count:
            no = (i + 1) * 5
            nextTS = buf[no]
            if t > tE and t < nextTS:
                v = clamp((t - tE) / max(1e-6, nextTS - tE), 0, 1)
                q = minJerk(v)
                x0 = at(buf, o + 2)
                z0 = at(buf, o + 3)
                y0 = at(buf, o + 4)
                x1 = at(buf, no + 2)
                z1 = at(buf, no + 3)
                y1 = at(buf, no + 4)
                lift = stepHeight * power(math.sin(PI * v), 1.5)
                put(outFoot.pos, 0, x0 + (x1 - x0) * q)
                put(outFoot.pos, 1, floorY + lift)
                put(outFoot.pos, 2, z0 + (z1 - z0) * q)
                outFoot.yaw = y0 + wrapAngle(y1 - y0) * q
                outFoot.isStance = False
                outFoot.lift = lift
                return outFoot

    # After last stance
    last = (count - 1) * 5
    put(outFoot.pos, 0, buf[last + 2])
    put(outFoot.pos, 1, floorY)
    put(outFoot.pos, 2, buf[last + 3])
    outFoot.yaw = buf[last + 4]
    outFoot.isStance = True
    outFoot.lift = 0
    return outFoot

def evalTurnWalkTurn(t, config=None, out=None):
    """Cephalocaudal Turn-Walk-Turn controller (Patla et al., 1999; Hollands et al., 2004).

    Enforces:
    - 180 ms head lead (capped +/- 45 deg relative to thorax)
    - 100 ms thorax lead (capped +/- 22 deg relative to pelvis)
    - Planted-pivot turns with alternating single-foot stepping
    - <= 0.095 * scale lateral sidestep cap per pivot step
    - 0.000 mm stance foot slip across Turn 1, Walk, and Turn 2
    """
    c = config or Obj()
    s = max(0.1, default(c.scale, 1.0))
    floorY = default(c.floorY, 0)
    pelvisBaseY = default(c.pelvisHeight, 0.93) * s
    startPos = c.startPos or [0, 0, 0]
    sx = default(at(startPos, 0), 0)
    sz = default(at(startPos, 2), 0)

    startYaw = default(c.startYaw, 0)
    walkYaw = c.walkYaw if c.walkYaw is not undefined else startYaw + default(c.turn1Angle, PI * 0.5)
    endYaw = c.endYaw if c.endYaw is not undefined else walkYaw + default(c.turn2Angle, PI * 0.5)

    turn1Delta = wrapAngle(walkYaw - startYaw)
    turn2Delta = wrapAngle(endYaw - walkYaw)
    walkDist = max(0, default(c.walkDist, 2.4 * s))
    # `walkSpeed` is the cruising speed between the start and stop ramps.
    walkSpeed = max(0.25, default(c.walkSpeed, 1.25))
    cruise = clamp(default(c.cruise, 0.3), 0.08, 0.5)

    t0 = default(c.tStart, 0)
    def autoTurnDur(ang):
        a = abs(ang)
        if a < 1e-4:
            return 0
        # The minimum-jerk heading peaks at 150 deg/s.
        return max(0.45, 1.875 * a / (150 * DEG))
    turn1Dur = max(0, c.turn1Duration) if c.turn1Duration is not undefined else autoTurnDur(turn1Delta)
    walkDur = max(0, c.walkDuration) if c.walkDuration is not undefined else div(walkDist, walkSpeed * (1 - cruise))
    turn2Dur = max(0, c.turn2Duration) if c.turn2Duration is not undefined else autoTurnDur(turn2Delta)

    t1 = t0 + turn1Dur
    t2 = t1 + walkDur
    t3 = t2 + turn2Dur

    headLead = default(c.headLeadSec, 0.18)  # 180 ms
    thoraxLead = default(c.thoraxLeadSec, 0.10)  # 100 ms
    maxSidestep = default(c.maxSidestepRatio, 0.095) * s
    stanceHalfW = default(c.stanceHalfWidth, 0.088) * s
    hipHalfW = default(c.hipHalfWidth, 0.092) * s
    stepHeight = default(c.stepHeight, 0.032) * s

    walkDirX = math.sin(walkYaw)
    walkDirZ = math.cos(walkYaw)
    endX = sx + walkDirX * walkDist
    endZ = sz + walkDirZ * walkDist

    # Step count from the natural step length at the cruising speed.
    naturalStep = planGait(Obj(height=1.768 * s, pace=walkSpeed)).stepLength
    nWalkSteps = min(MAX_STANCES * 2 - 12, max(2, math.ceil(div(walkDist, naturalStep)
        - 0.15))) if walkDur > 1e-4 and walkDist > 1e-4 else 0

    # Pure closed-form pelvis yaw evaluator for cephalocaudal time-advance queries.
    def evalPelvisYawAt(tau):
        if tau <= t0:
            return startYaw
        if tau < t1 and turn1Dur > 0:
            return startYaw + turn1Delta * minJerk((tau - t0) / turn1Dur)
        if tau <= t2:
            return walkYaw
        if tau < t3 and turn2Dur > 0:
            return walkYaw + turn2Delta * minJerk((tau - t2) / turn2Dur)
        return endYaw

    pelvisYaw = evalPelvisYawAt(t)
    thoraxTargetYaw = evalPelvisYawAt(t + thoraxLead)
    headTargetYaw = evalPelvisYawAt(t + headLead)

    thoraxCap = 22 * DEG
    headCap = 45 * DEG
    relThoraxYaw = thoraxCap * math.tanh(wrapAngle(thoraxTargetYaw - pelvisYaw) / thoraxCap)
    thoraxYaw = pelvisYaw + relThoraxYaw
    relHeadYaw = headCap * math.tanh(wrapAngle(headTargetYaw - thoraxYaw) / headCap)
    headYaw = thoraxYaw + relHeadYaw

    # Pelvis XZ & gait phase
    pelvisX = sx
    pelvisZ = sz
    walkLeanPitch = 0
    gaitPhase = 0
    phaseName = "idle"

    if t < t0:
        phaseName = "pre_turn"
    elif t < t1:
        phaseName = "turn1"
    elif t <= t2 and walkDur > 0:
        phaseName = "walk"
        wU = clamp((t - t1) / walkDur, 0, 1)
        # Smooth eased pelvis arc progress; footsteps below are scheduled directly on this eased arc distance.
        wProg = cruiseProgress(wU, cruise)
        pelvisX = sx + walkDirX * walkDist * wProg
        pelvisZ = sz + walkDirZ * walkDist * wProg
    elif t < t3:
        phaseName = "turn2"
        pelvisX = endX
        pelvisZ = endZ
    else:
        phaseName = "post_turn"
        pelvisX = endX
        pelvisZ = endZ

    # Build deterministic zero-GC planted-pivot footstep schedule (left + right stances).
    # Unified right-handed Y-up, +Z-forward convention matching figures.js & motions.js:
    # forward = (sin(yaw), 0, cos(yaw))
    # left  (+1, +X_local) = (+cos(yaw), 0, -sin(yaw))
    # right (-1, -X_local) = (-cos(yaw), 0, +sin(yaw))
    nLeft = 0
    nRight = 0
    maxObservedSidestep = 0

    def footPosForInto(cx, cz, yaw, sideSign, dst):
        # sideSign: +1 left (+X_local), -1 right (-X_local)
        lx = math.cos(yaw)
        lz = -math.sin(yaw)
        dst[0] = cx + sideSign * stanceHalfW * lx
        dst[1] = cz + sideSign * stanceHalfW * lz
        return dst

    # Helper to clamp a pivot footstep's lateral excursion to <= maxSidestep (0.095 * s)
    def clampPivotTargetInto(prevX, prevZ, nextX, nextZ, refYaw, dst):
        nonlocal maxObservedSidestep
        dx = nextX - prevX
        dz = nextZ - prevZ
        lx = math.cos(refYaw)
        lz = -math.sin(refYaw)
        fx = math.sin(refYaw)
        fz = math.cos(refYaw)
        lat = dx * lx + dz * lz
        fwd = dx * fx + dz * fz
        cap = maxSidestep * 0.995
        if abs(lat) > cap:
            lat = sign(lat) * cap
        stepLat = abs(lat)
        if stepLat > maxObservedSidestep:
            maxObservedSidestep = stepLat
        dst[0] = prevX + lat * lx + fwd * fx
        dst[1] = prevZ + lat * lz + fwd * fz
        return dst

    footPosForInto(sx, sz, startYaw, -1, _twtPair0)
    curRX = _twtPair0[0]
    curRZ = _twtPair0[1]
    curRYaw = startYaw
    footPosForInto(sx, sz, startYaw, 1, _twtPair0)
    curLX = _twtPair0[0]
    curLZ = _twtPair0[1]
    curLYaw = startYaw
    rStanceStart = -1e6
    lStanceStart = -1e6

    # Helper to append a planted-pivot turn sequence around (cx, cz) from yawA to yawB over [ta, tb]
    def appendPivotTurn(cx, cz, yawA, deltaYaw, ta, tb):
        nonlocal curLX, curLZ, curLYaw, lStanceStart, nLeft, curRX, curRZ, curRYaw, rStanceStart, nRight
        dur = tb - ta
        if not dur > 1e-4 or abs(deltaYaw) < 1e-4:
            return
        # Choose sub-increments so every pivot step displacement stays strictly <= 0.095 * s and shoes never collide.
        maxAnglePerPair = 42 * DEG
        nPairs = max(1, math.ceil(abs(deltaYaw) / maxAnglePerPair))
        totalSingleSteps = nPairs * 2
        slotDur = dur / totalSingleSteps
        swingDur = slotDur * 0.72  # 28% double-support overlap -> zero airborne frames!
        # Lead with the turn-direction foot so it opens outward first and never crosses the planted shoe:
        # +deltaYaw turns LEFT (+1 leads); -deltaYaw turns RIGHT (-1 leads).
        leadLeft = deltaYaw > 0

        for k in range(nPairs):
            targetYaw = yawA + deltaYaw * div(k + 1, nPairs)
            firstSide = 1 if leadLeft else -1
            secondSide = -firstSide

            for sub in range(2):
                side = firstSide if sub == 0 else secondSide
                stepIdx = k * 2 + sub
                tSwingStart = ta + stepIdx * slotDur + slotDur * 0.14
                tSwingEnd = tSwingStart + swingDur
                footPosForInto(cx, cz, targetYaw, side, _twtPair0)

                if side == 1:
                    # Close current left stance, step left foot while right remains 100% planted
                    clampPivotTargetInto(curLX, curLZ, _twtPair0[0], _twtPair0[1], curLYaw, _twtPair1)
                    if nLeft < MAX_STANCES - 1:
                        writeStance(_leftStances, (nLeft := nLeft + 1) - 1, lStanceStart, tSwingStart, curLX, curLZ,
                            curLYaw)
                    curLX = _twtPair1[0]
                    curLZ = _twtPair1[1]
                    curLYaw = targetYaw
                    lStanceStart = tSwingEnd
                else:
                    # Close current right stance, step right foot while left remains 100% planted
                    clampPivotTargetInto(curRX, curRZ, _twtPair0[0], _twtPair0[1], curRYaw, _twtPair1)
                    if nRight < MAX_STANCES - 1:
                        writeStance(_rightStances, (nRight := nRight + 1) - 1, rStanceStart, tSwingStart, curRX, curRZ,
                            curRYaw)
                    curRX = _twtPair1[0]
                    curRZ = _twtPair1[1]
                    curRYaw = targetYaw
                    rStanceStart = tSwingEnd

    # 1. Turn 1 planted-pivot steps
    appendPivotTurn(sx, sz, startYaw, turn1Delta, t0, t1)

    # 2. Walk: an upright gait from leg geometry, scheduled by the eased distance the pelvis covers.
    gait = None
    if nWalkSteps > 0 and c.pelvisOnly is not True:
        stepLen = walkDist / nWalkSteps
        cruiseSpeed = div(walkDist, walkDur * (1 - cruise))
        margin = stanceMargin(cruiseSpeed / math.sqrt(s))
        def timeAt(dist):
            return t1 + invCruiseProgress(clamp(div(dist, walkDist), 0, 1), cruise) * walkDur
        # Contact of the last long step waits until the leg can reach the final foothold.
        lastContact = max((nWalkSteps - 1 + 0.5 - margin) * stepLen, walkDist - 0.3 * s)
        steps = []
        for k in range(nWalkSteps + 1):
            final = k >= nWalkSteps - 1
            steps.append(Obj(foot=k % 2, strike=timeAt(walkDist - 0.01 * stepLen if k == nWalkSteps else lastContact
                if k == nWalkSteps - 1 else (k + 0.5 - margin) * stepLen), off=math.inf if final else timeAt(lastContact
                + 2 * margin * stepLen) if k == nWalkSteps - 2 else timeAt((k + 1.5 + margin) * stepLen), final=final))
        def bodyAt(tau, dst=undefined, *_):
            prog = cruiseProgress(div(tau - t1, walkDur), cruise)
            dst.s = walkDist * prog
            dst.x = sx + walkDirX * dst.s
            dst.y = floorY
            dst.z = sz + walkDirZ * dst.s
            dst.yaw = walkYaw
            return dst
        def placeAt(dist, foot, dst, *_):
            footPosForInto(sx + walkDirX * dist, sz + walkDirZ * dist, walkYaw, 1 if foot else -1, _twtPair0)
            dst.x = _twtPair0[0]
            dst.y = floorY
            dst.z = _twtPair0[1]
            dst.yaw = walkYaw
            return dst
        gait = createWalkGait(Obj(leg=Obj(thigh=default(c.thighLen, 0.432) * s, shin=default(c.shankLen, 0.428) * s,
            hipX=hipHalfW, stance=stanceHalfW, rest=pelvisBaseY, peak=default(c.walkHeight, 0.948) * s, scale=s),
            foot=Obj(ankle=default(c.ankleHeight, 0.096) * s, heel=0.055 * s, ball=0.118 * s, toeTip=0.073 * s),
            steps=steps, start=[timeAt(0.02 * stepLen), timeAt((0.5 + margin) * stepLen)], stand=[Obj(x=curRX, y=floorY,
            z=curRZ, yaw=curRYaw), Obj(x=curLX, y=floorY, z=curLZ, yaw=curLYaw)], bodyAt=bodyAt, placeAt=placeAt,
            length=walkDist, t0=t1, t1=t2, cycle=div(2 * stepLen, cruiseSpeed), clearance=0.015 * s))
        for i in range(2):
            list_ = gait.holds[i]
            last = list_[len(list_) - 1]
            for k in range(len(list_) - 1):
                hold = list_[k]
                from_ = hold.strike if k else lStanceStart if i else rStanceStart
                if i:
                    writeStance(_leftStances, (nLeft := nLeft + 1) - 1, from_, hold.off, hold.x, hold.z, hold.yaw)
                else:
                    writeStance(_rightStances, (nRight := nRight + 1) - 1, from_, hold.off, hold.x, hold.z, hold.yaw)
            if i:
                curLX, curLZ, curLYaw, lStanceStart = last.x, last.z, last.yaw, last.strike
            else:
                curRX, curRZ, curRYaw, rStanceStart = last.x, last.z, last.yaw, last.strike

    # 3. Turn 2 planted-pivot steps
    appendPivotTurn(endX, endZ, walkYaw, turn2Delta, t2, t3)

    # Close final resting stances
    writeStance(_leftStances, (nLeft := nLeft + 1) - 1, lStanceStart, 1e6, curLX, curLZ, curLYaw)
    writeStance(_rightStances, (nRight := nRight + 1) - 1, rStanceStart, 1e6, curRX, curRZ, curRYaw)

    res = out or Obj(t=0, phaseName="idle", gaitPhase=0, pelvisPos=[0, 0, 0], pelvisYaw=0, thoraxYaw=0, headYaw=0,
        relThoraxYaw=0, relHeadYaw=0, headLeadSec=headLead, thoraxLeadSec=thoraxLead, maxSidestepDist=0,
        maxSidestepCap=maxSidestep, pelvisSway=0, pelvisTurn=0, pelvisList=0, walkEnvelope=0, leftFoot=Obj(pos=[0, 0,
        0], yaw=0, isStance=True, lift=0, pitch=0, toeBend=0, rocker=2), rightFoot=Obj(pos=[0, 0, 0], yaw=0,
        isStance=True, lift=0, pitch=0, toeBend=0, rocker=2), spine=None, timings=Obj(t0=t0, t1=t1, t2=t2, t3=t3))

    evalFootFromPlan(_leftStances, nLeft, t, floorY, stepHeight, res.leftFoot)
    evalFootFromPlan(_rightStances, nRight, t, floorY, stepHeight, res.rightFoot)

    for f in [res.leftFoot, res.rightFoot]:
        f.pitch = 0 if get(f, "isStance") else -0.14 * math.sin(PI * clamp(f.lift / max(1e-4, stepHeight), 0, 1))
        f.toeBend = 0
        f.rocker = 2 if get(f, "isStance") else 0
    pelvisY = floorY + pelvisBaseY
    res.pelvisSway = res.pelvisTurn = res.pelvisList = res.walkEnvelope = 0
    if gait and phaseName == "walk":
        p = gait.pelvisAt(t)
        pelvisY = floorY + p.height
        gaitPhase = p.phase
        walkLeanPitch = 3.5 * DEG * clamp(div(walkDist, walkDur * (1 - cruise)) / 1.3, 0.2, 1.6) * p.env
        res.pelvisSway = p.sway
        res.pelvisTurn = p.turn
        res.pelvisList = p.list
        res.walkEnvelope = p.env
        for i in range(2):
            f = res.leftFoot if i else res.rightFoot
            gait.footAt(i, t, f)
            f.isStance = f.planted
            f.lift = f.pos[1] - floorY

    res.t = t
    res.phaseName = phaseName
    res.gaitPhase = gaitPhase
    res.pelvisPos[0] = pelvisX
    res.pelvisPos[1] = pelvisY
    res.pelvisPos[2] = pelvisZ
    res.pelvisYaw = pelvisYaw
    res.thoraxYaw = thoraxYaw
    res.headYaw = headYaw
    res.relThoraxYaw = relThoraxYaw
    res.relHeadYaw = relHeadYaw
    res.headLeadSec = headLead
    res.thoraxLeadSec = thoraxLead
    res.maxSidestepDist = maxObservedSidestep
    res.maxSidestepCap = maxSidestep
    res.timings.t0 = t0
    res.timings.t1 = t1
    res.timings.t2 = t2
    res.timings.t3 = t3

    res.spine = distributeSpine(walkLeanPitch, relThoraxYaw + relHeadYaw * 0.5, 0, Obj(gazeStabilize=0.7), res.spine)

    return res

def evalCurvedReach(p0, pf, u, opts=None, out=None):
    """Flash & Hogan (1985) curved via-point minimum-jerk reach + Jeannerod (1984)
    asymmetric prehension velocity, peak grip aperture (65–72% MT, 1.20–1.30x width)
    and early forearm pronation/supination (~85–95% aligned by 45–55% MT).
    """
    o = opts or Obj()
    uc = clamp(u, 0, 1)
    scale = max(0.1, default(o.scale, 1.0))
    duration = max(1e-4, default(o.duration, 0.65))

    readVec3(p0, _rP0)
    readVec3(pf, _rPf)

    # Asymmetric Jeannerod transport homing (default 1.35 -> peak wrist speed in 38–45% MT across straight & curved arcs)
    homingExp = clamp(default(o.homingExponent, 1.35), 0.8, 2.0)
    om = 1 - uc
    uTr = 1 if uc >= 1 else 0 if uc <= 0 else 1 - power(om, homingExp)
    duTrDu = 0 if uc >= 1 else homingExp * power(om, homingExp - 1)

    q = minJerk(uTr)
    dqDuTr = minJerkDeriv(uTr)
    dqDu = dqDuTr * duTrDu

    viaU = clamp(default(o.viaU, 0.5), 0.1, 0.9)
    psi = evalViaPointBasis(uTr, viaU)
    dPsiDu = evalViaPointBasisDeriv(uTr, viaU) * duTrDu

    # Compute curved via-point arc deviation vector dPv
    if o.viaPoint:
        readVec3(o.viaPoint, _rDv)
        qVia = minJerk(viaU)
        _rDv[0] -= _rP0[0] + (_rPf[0] - _rP0[0]) * qVia
        _rDv[1] -= _rP0[1] + (_rPf[1] - _rP0[1]) * qVia
        _rDv[2] -= _rP0[2] + (_rPf[2] - _rP0[2]) * qVia
    elif o.arcOffset:
        readVec3(o.arcOffset, _rDv)
    else:
        sideSign = -1 if o.side == "left" else 1
        _rDv[0] = default(o.arcBow, 0.045) * scale * sideSign
        _rDv[1] = default(o.arcLift, 0.065) * scale
        _rDv[2] = 0

    dx = _rPf[0] - _rP0[0]
    dy = _rPf[1] - _rP0[1]
    dz = _rPf[2] - _rP0[2]

    px = _rP0[0] + dx * q + _rDv[0] * psi
    py = _rP0[1] + dy * q + _rDv[1] * psi
    pz = _rP0[2] + dz * q + _rDv[2] * psi

    invDur = 1 / duration
    vx = (dx * dqDu + _rDv[0] * dPsiDu) * invDur
    vy = (dy * dqDu + _rDv[1] * dPsiDu) * invDur
    vz = (dz * dqDu + _rDv[2] * dPsiDu) * invDur
    speed = math.hypot(vx, vy, vz)

    # Jeannerod (1984) Peak Grip Aperture: 1.20–1.30x objectWidth peaking at 65–72% MT, flush at u=1
    objectWidth = max(0.005, default(o.objectWidth, 0.075) * (1 if o.objectWidth is not undefined else scale))
    pgaScale = clamp(default(o.pgaScale, 1.25), 1.15, 1.35)
    pgaU = clamp(default(o.pgaU, 0.68), 0.62, 0.75)
    restAperture = o.restAperture if o.restAperture is not undefined else 0.35 * objectWidth
    peakAperture = pgaScale * objectWidth

    gripAperture = undefined
    if uc <= pgaU:
        gripAperture = restAperture + (peakAperture - restAperture) * minJerk(div(uc, pgaU))
    else:
        gripAperture = peakAperture + (objectWidth - peakAperture) * minJerk(div(uc - pgaU, 1 - pgaU))

    # Early forearm pronation/supination (~85–95% complete by 45–55% MT)
    pronStart = clamp(default(o.pronationStart, 0), -85 * DEG, 85 * DEG)
    pronTarget = clamp(default(o.pronationTarget, 55 * DEG), -85 * DEG, 85 * DEG)
    orientWindow = clamp(default(o.pronationWindow, 0.62), 0.45, 0.80)
    pronProgress = minJerk(clamp(div(uc, orientWindow), 0, 1))
    forearmPronation = pronStart + (pronTarget - pronStart) * pronProgress

    res = out or Obj(position=[0, 0, 0], velocity=[0, 0, 0], speed=0, transportProgress=0, arcWeight=0, gripAperture=0,
        gripApertureRatio=0, forearmPronation=0, pronationProgress=0)

    res.position[0] = px

    res.position[1] = py

    res.position[2] = pz
    res.velocity[0] = vx
    res.velocity[1] = vy
    res.velocity[2] = vz
    res.speed = speed
    res.transportProgress = q
    res.arcWeight = psi
    res.gripAperture = gripAperture
    res.gripApertureRatio = gripAperture / objectWidth
    res.forearmPronation = forearmPronation
    res.pronationProgress = pronProgress
    return res


__all__ = ["evalViaPointBasis", "evalGaitPose", "evalSitToStand", "evalStandToSit", "evalTurnWalkTurn",
    "evalCurvedReach"]
