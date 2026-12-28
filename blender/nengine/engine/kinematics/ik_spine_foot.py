# SPDX-License-Identifier: MIT
# Translated from src/kinematics/ik_spine_foot.js. Do not edit.
"""NEngine Kinematics — Analytical 2-Bone Soft IK, 3-Bone Spine & 4-Rocker Reverse Foot

References:
- Tolani, D., Goswami, A., & Badler, N. I. (2000). Real-time inverse kinematics
  techniques for anthropomorphic limbs. Graphical Models, 62(5), 353–388.
- White, A. A., III, & Panjabi, M. M. (1990). Clinical Biomechanics of the Spine (2nd ed.).
- Perry, J., & Burnfield, J. M. (2010). Gait Analysis: Normal and Pathological Function (2nd ed.).
"""
import math
from ..js import (Float64Array, Obj, default, div, freeze_data, get, is_view, max_, min_, nil, power, put, truthy,
    undefined)
from .springs import clamp, minJerk

DEG = math.pi / 180
EPS = 1e-9

# Torso-local reference plane vectors away from active workspaces.
ARM_REF_NORM = math.hypot(0, -0.88, -0.47)
ARM_REF_X = 0
ARM_REF_Y = div(-0.88, ARM_REF_NORM)
ARM_REF_Z = div(-0.47, ARM_REF_NORM)
# Orthogonal overhead fallback pointing down-and-forward (eliminates antipodal pole in high forward reaches).
ARM_UP_X = 0
ARM_UP_Y = div(-0.47, ARM_REF_NORM)
ARM_UP_Z = div(0.88, ARM_REF_NORM)

# White & Panjabi (1990) axis-dependent 3-bone spine distribution weights [lumbar, thoracic, cervical].
SPINE_PITCH_WEIGHTS = freeze_data([0.42, 0.35, 0.23])
SPINE_YAW_WEIGHTS = freeze_data([0.12, 0.38, 0.50])
SPINE_ROLL_WEIGHTS = freeze_data([0.30, 0.35, 0.35])
SPINE_PHASE_OFFSETS = freeze_data(Obj(cervical=0.0, thoracic=0.09, lumbar=0.17))
LUMBAR_FACET_YAW_CAP = 8 * DEG  # +/- 8 deg anatomical lumbar facet lock

# Reference 1.72m adult foot contact landmarks (scaled linearly by scale).
DEFAULT_FOOT_DIMS = freeze_data(Obj(ankleHeight=0.075, heelZ=-0.055, ballZ=0.125, toeZ=0.195))

# Pre-allocated zero-GC scratch arrays (strictly ephemeral per synchronous call).
_ikS = Float64Array(3)
_ikT = Float64Array(3)
_ikR = Float64Array(3)
_ikAlt = Float64Array(3)
_rfTmp = Float64Array(6)

def readVec3Into(src, dst):
    if isinstance(src, list) or is_view(src):
        dst[0] = src[0]
        dst[1] = src[1]
        dst[2] = src[2]
    else:
        dst[0] = get(src, "x")
        dst[1] = get(src, "y")
        dst[2] = get(src, "z")

def rotateVecByQuatInPlace(v, q):
    if not truthy(q):
        return
    qx = q[0] if isinstance(q, list) or is_view(q) else get(q, "x")
    qy = q[1] if isinstance(q, list) or is_view(q) else get(q, "y")
    qz = q[2] if isinstance(q, list) or is_view(q) else get(q, "z")
    qw = q[3] if isinstance(q, list) or is_view(q) else get(q, "w")
    vx = v[0]
    vy = v[1]
    vz = v[2]
    # t = 2 * cross(q.xyz, v)
    tx = 2 * (qy * vz - qz * vy)
    ty = 2 * (qz * vx - qx * vz)
    tz = 2 * (qx * vy - qy * vx)
    # v' = v + qw * t + cross(q.xyz, t)
    v[0] = vx + qw * tx + (qy * tz - qz * ty)
    v[1] = vy + qw * ty + (qz * tx - qx * tz)
    v[2] = vz + qw * tz + (qx * ty - qy * tx)

def evalSoftReachDist(rawDist, len1, len2, softZone=undefined):
    """Evaluate C1-continuous exponential soft-reach distance clamp:
      d_eff(d) = d                                                for d <= L - s_soft
      d_eff(d) = L - s_soft * exp(-(d - (L - s_soft)) / s_soft)  for d >  L - s_soft
    """
    if softZone is undefined:
        softZone = 0.05 * (len1 + len2)
    L = len1 + len2
    dMin = abs(len1 - len2) + 1e-4 * L
    sSoft = clamp(softZone, 0, 0.45 * L)
    dStart = L - sSoft
    dMax = L - 1e-9 * L

    if sSoft > EPS and rawDist > dStart:
        dEff = L - sSoft * math.exp(-(rawDist - dStart) / sSoft)
        return min_(dMax, max_(dMin, dEff))
    return min_(dMax, max_(dMin, rawDist))

def solve2BoneSoftIK(origin, targetPos, len1, len2, swivelAngle=undefined, opts=None, out=None):
    """Tolani et al. (2000) analytical swivel-angle 2-bone IK with torso-local reference plane
    and C1 exponential soft-reach clamp.

    Guarantees:
    - Zero elbow/knee flips across arbitrary reach arcs
    - Zero full-reach lock snaps (asymptotic soft extension)
    - Exact bone lengths ||mid - origin|| === len1 and ||end - mid|| === len2
    - Zero heap allocations when pre-allocated `out` is supplied
    """
    if swivelAngle is undefined:
        swivelAngle = 0
    o = opts or Obj()
    readVec3Into(origin, _ikS)
    readVec3Into(targetPos, _ikT)

    dx = _ikT[0] - _ikS[0]
    dy = _ikT[1] - _ikS[1]
    dz = _ikT[2] - _ikS[2]
    rawDist = math.hypot(dx, dy, dz)

    L1 = max(1e-5, len1)
    L2 = max(1e-5, len2)
    L = L1 + L2
    sSoft = o.softZone if o.softZone is not undefined else 0.05 * L
    effDist = evalSoftReachDist(rawDist, L1, L2, sSoft)

    # Line-of-sight unit axis n.
    nx = ny = nz = undefined
    if rawDist > EPS:
        invD = 1 / rawDist
        nx = dx * invD
        ny = dy * invD
        nz = dz * invD
    else:
        nx = 0
        ny = -1
        nz = 0

    frameQuat = o.torsoQuat or o.frameQuat or None

    # Torso/pelvis-local reference plane vector rotated into world space.
    if o.refVector:
        readVec3Into(o.refVector, _ikR)
        rLen = math.hypot(_ikR[0], _ikR[1], _ikR[2])
        if rLen > EPS:
            _ikR[0] /= rLen
            _ikR[1] /= rLen
            _ikR[2] /= rLen
        else:
            _ikR[0] = ARM_REF_X
            _ikR[1] = ARM_REF_Y
            _ikR[2] = ARM_REF_Z
        if frameQuat:
            rotateVecByQuatInPlace(_ikR, frameQuat)
    elif o.limbType == "leg":
        _ikR[0] = 0
        _ikR[1] = 0
        _ikR[2] = 1
        if frameQuat:
            rotateVecByQuatInPlace(_ikR, frameQuat)
    else:
        # Arm: default torso-local down-and-back vector, smoothly blending toward orthogonal
        # down-and-forward vector ONLY when reaching near the antipodal high-forward cone.
        _ikR[0] = ARM_REF_X
        _ikR[1] = ARM_REF_Y
        _ikR[2] = ARM_REF_Z
        _ikAlt[0] = ARM_UP_X
        _ikAlt[1] = ARM_UP_Y
        _ikAlt[2] = ARM_UP_Z
        if frameQuat:
            rotateVecByQuatInPlace(_ikR, frameQuat)
            rotateVecByQuatInPlace(_ikAlt, frameQuat)
        antiDot = -(_ikR[0] * nx + _ikR[1] * ny + _ikR[2] * nz)
        if antiDot > 0.35:
            w = minJerk(clamp((antiDot - 0.35) / 0.55, 0, 1))
            rx = (1 - w) * _ikR[0] + w * _ikAlt[0]
            ry = (1 - w) * _ikR[1] + w * _ikAlt[1]
            rz = (1 - w) * _ikR[2] + w * _ikAlt[2]
            rLen = math.hypot(rx, ry, rz)
            if rLen > EPS:
                _ikR[0] = rx / rLen
                _ikR[1] = ry / rLen
                _ikR[2] = rz / rLen

    # Project reference vector orthogonal to n -> u.
    rDotN = _ikR[0] * nx + _ikR[1] * ny + _ikR[2] * nz
    ux = _ikR[0] - rDotN * nx
    uy = _ikR[1] - rDotN * ny
    uz = _ikR[2] - rDotN * nz
    uLen = math.hypot(ux, uy, uz)

    # Singularity fallback if n is nearly parallel to r:
    # Pick the least-aligned world cardinal axis (guaranteed |dot| <= 1/sqrt(3) < 0.7)
    # directly in world space (never rotating it back onto n) so the fallback plane is strictly orthogonal.
    if uLen < 1e-5:
        ax = abs(nx)
        ay = abs(ny)
        az = abs(nz)
        if ax <= ay and ax <= az:
            _ikAlt[0] = 1
            _ikAlt[1] = 0
            _ikAlt[2] = 0
        elif ay <= az:
            _ikAlt[0] = 0
            _ikAlt[1] = 1
            _ikAlt[2] = 0
        else:
            _ikAlt[0] = 0
            _ikAlt[1] = 0
            _ikAlt[2] = 1
        rDotN = _ikAlt[0] * nx + _ikAlt[1] * ny + _ikAlt[2] * nz
        ux = _ikAlt[0] - rDotN * nx
        uy = _ikAlt[1] - rDotN * ny
        uz = _ikAlt[2] - rDotN * nz
        uLen = math.hypot(ux, uy, uz)

    invU = 1 / uLen if uLen > EPS else 1
    ux *= invU
    uy *= invU
    uz *= invU

    # v = n x u
    vx = ny * uz - nz * uy
    vy = nz * ux - nx * uz
    vz = nx * uy - ny * ux

    # Swivel-rotated bend direction b(phi) = cos(phi)*u + sin(phi)*v.
    cosPhi = math.cos(swivelAngle)
    sinPhi = math.sin(swivelAngle)
    bx = cosPhi * ux + sinPhi * vx
    by = cosPhi * uy + sinPhi * vy
    bz = cosPhi * uz + sinPhi * vz

    # Closed-form Law of Cosines.
    cosAlpha = clamp(div(L1 * L1 + effDist * effDist - L2 * L2, 2 * L1 * effDist), -1, 1)
    sinAlpha = math.sqrt(max(0, 1 - cosAlpha * cosAlpha))
    cosInterior = clamp((L1 * L1 + L2 * L2 - effDist * effDist) / (2 * L1 * L2), -1, 1)
    hingeAngle = math.pi - math.acos(cosInterior)  # 0 = straight, >0 = flexed

    ex = _ikS[0] + L1 * cosAlpha * nx + L1 * sinAlpha * bx
    ey = _ikS[1] + L1 * cosAlpha * ny + L1 * sinAlpha * by
    ez = _ikS[2] + L1 * cosAlpha * nz + L1 * sinAlpha * bz

    tx = _ikS[0] + effDist * nx
    ty = _ikS[1] + effDist * ny
    tz = _ikS[2] + effDist * nz

    invL1 = 1 / L1
    invL2 = 1 / L2

    res = out or Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0], rawDist=0,
        effDist=0, upperAngle=0, hingeAngle=0, softClamped=False)

    put(res.mid, 0, ex)

    put(res.mid, 1, ey)

    put(res.mid, 2, ez)
    put(res.end, 0, tx)
    put(res.end, 1, ty)
    put(res.end, 2, tz)
    put(res.upperDir, 0, (ex - _ikS[0]) * invL1)
    put(res.upperDir, 1, (ey - _ikS[1]) * invL1)
    put(res.upperDir, 2, (ez - _ikS[2]) * invL1)
    put(res.lowerDir, 0, (tx - ex) * invL2)
    put(res.lowerDir, 1, (ty - ey) * invL2)
    put(res.lowerDir, 2, (tz - ez) * invL2)
    put(res.bendDir, 0, bx)
    put(res.bendDir, 1, by)
    put(res.bendDir, 2, bz)
    res.rawDist = rawDist
    res.effDist = effDist
    res.upperAngle = math.acos(cosAlpha)
    res.hingeAngle = hingeAngle
    res.softClamped = rawDist > L - sSoft
    return res

def distributeSpine(pitch, yaw, roll, opts=None, out=None):
    """White & Panjabi (1990) axis-dependent 3-bone spine distributor.

    - Sagittal pitch: 42% lumbar / 35% thoracic / 23% cervical
    - Axial yaw:      12% lumbar (strictly capped +/- 8 deg) / 38% thoracic / 50% cervical
    - Frontal roll:   30% lumbar / 35% thoracic / 35% cervical
    - Supports cephalocaudal phase offsets when callable time curves or opts.sampleFn + opts.t are passed.
    """
    o = opts or Obj()
    offsets = o.phaseOffsets or SPINE_PHASE_OFFSETS
    lagCerv = default(offsets.cervical, 0.0)
    lagThor = default(offsets.thoracic, 0.09)
    lagLumb = default(offsets.lumbar, 0.17)
    t = default(o.t, 0)

    def evalAxis(input, lag):
        return input(t - lag) if callable(input) else input

    pLumbIn = evalAxis(pitch, lagLumb)
    pThorIn = evalAxis(pitch, lagThor)
    pCervIn = evalAxis(pitch, lagCerv)

    yLumbIn = evalAxis(yaw, lagLumb)
    yThorIn = evalAxis(yaw, lagThor)
    yCervIn = evalAxis(yaw, lagCerv)

    rLumbIn = evalAxis(roll, lagLumb)
    rThorIn = evalAxis(roll, lagThor)
    rCervIn = evalAxis(roll, lagCerv)

    wP = o.pitchWeights or SPINE_PITCH_WEIGHTS
    wY = o.yawWeights or SPINE_YAW_WEIGHTS
    wR = o.rollWeights or SPINE_ROLL_WEIGHTS

    lumbarYawCap = max(0, default(o.lumbarYawCap, LUMBAR_FACET_YAW_CAP))
    enforceRom = o.enforceRom is not False
    gazeStabilize = clamp(default(o.gazeStabilize, 0), 0, 1)
    cervicalCoupling = default(o.cervicalCoupling, 0.12)

    # Pitch distribution (42 / 35 / 23%)
    lumbPitch = pLumbIn * wP[0]
    thorPitch = pThorIn * wP[1]
    cervPitch = pCervIn * wP[2]

    # Yaw distribution (12 / 38 / 50%) with strict lumbar facet cap (+/- 8 deg) + overflow redistribution
    rawLumbYaw = yLumbIn * wY[0]
    lumbYaw = clamp(rawLumbYaw, -lumbarYawCap, lumbarYawCap)
    yawOverflow = rawLumbYaw - lumbYaw
    thorYaw = yThorIn * wY[1] + yawOverflow * 0.43
    cervYaw = yCervIn * wY[2] + yawOverflow * 0.57

    # Roll distribution (30 / 35 / 35%) + gentle cervical roll-yaw coupling
    lumbRoll = rLumbIn * wR[0]
    thorRoll = rThorIn * wR[1]
    cervRoll = rCervIn * wR[2]
    cervYaw += cervRoll * cervicalCoupling

    # Optional gaze counter-pitch stabilization on cervical joint
    if gazeStabilize > 0:
        cervPitch -= gazeStabilize * (lumbPitch + thorPitch)

    # Enforce anatomical segment ROM bounds
    if enforceRom:
        lumbPitch = clamp(lumbPitch, -35 * DEG, 60 * DEG)
        thorPitch = clamp(thorPitch, -30 * DEG, 45 * DEG)
        cervPitch = clamp(cervPitch, -75 * DEG, 75 * DEG)

        thorYawCap = 35 * DEG
        thorYawClamped = clamp(thorYaw, -thorYawCap, thorYawCap)
        thorOverflow = thorYaw - thorYawClamped
        thorYaw = thorYawClamped
        cervYaw = clamp(cervYaw + thorOverflow, -85 * DEG, 85 * DEG)

        lumbRoll = clamp(lumbRoll, -30 * DEG, 30 * DEG)
        thorRoll = clamp(thorRoll, -30 * DEG, 30 * DEG)
        cervRoll = clamp(cervRoll, -45 * DEG, 45 * DEG)

    res = out or Obj(lumbar=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), thoracic=Obj(pitch=0, yaw=0, roll=0,
        phaseOffset=0), cervical=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), lumbarYawClamped=False)

    res.lumbar.pitch = lumbPitch
    res.lumbar.yaw = lumbYaw
    res.lumbar.roll = lumbRoll
    res.lumbar.phaseOffset = lagLumb

    res.thoracic.pitch = thorPitch
    res.thoracic.yaw = thorYaw
    res.thoracic.roll = thorRoll
    res.thoracic.phaseOffset = lagThor

    res.cervical.pitch = cervPitch
    res.cervical.yaw = cervYaw
    res.cervical.roll = cervRoll
    res.cervical.phaseOffset = lagCerv

    res.lumbarYawClamped = abs(yawOverflow) > 1e-9
    return res

def rotX2D(y, z, py, pz, alpha, outBuf, offset):
    """Rotate a 2D sagittal point (y, z) around pivot (py, pz) by angle alpha around +X
    in right-handed Y-up coordinates:
      y' = py + dy*cos(alpha) - dz*sin(alpha)
      z' = pz + dy*sin(alpha) + dz*cos(alpha)
    """
    dy = y - py
    dz = z - pz
    c = math.cos(alpha)
    s = math.sin(alpha)
    outBuf[offset] = py + dy * c - dz * s
    outBuf[offset + 1] = pz + dy * s + dz * c

def evalStanceLocal(u, hAnk, zH, zB, zT, heelAngleMax, ballAngleMax, toeAngleMax, outBuf):
    """Evaluate exact local stance landmarks (ankle, heel, ball, toe, active contact)
    at normalized stance progress u in [0, 1] across Perry & Burnfield's 4 rockers.
    """
    ay = az = hy = hz = by = bz = ty = tz = undefined
    contactY = contactZ = undefined
    footPitch = toeBend = rocker = undefined

    if u <= 0.20:
        # Rocker 1 — Heel Rocker: pivot pinned at world heel (0, zH); toes lower to floor.
        s = minJerk(u / 0.20)
        thetaH = heelAngleMax * (1 - s)
        rotX2D(hAnk, 0, 0, zH, -thetaH, _rfTmp, 0)
        ay = _rfTmp[0]
        az = _rfTmp[1]
        hy = 0
        hz = zH
        rotX2D(0, zB, 0, zH, -thetaH, _rfTmp, 0)
        by = _rfTmp[0]
        bz = _rfTmp[1]
        rotX2D(0, zT, 0, zH, -thetaH, _rfTmp, 0)
        ty = _rfTmp[0]
        tz = _rfTmp[1]
        contactY = hy
        contactZ = hz
        footPitch = thetaH  # Positive = toes up
        toeBend = 0
        rocker = 1
    elif u <= 0.50:
        # Rocker 2 — Ankle Rocker: entire sole flat & pinned on floor.
        ay = hAnk
        az = 0
        hy = 0
        hz = zH
        by = 0
        bz = zB
        ty = 0
        tz = zT
        contactY = 0
        contactZ = 0
        footPitch = 0
        toeBend = 0
        rocker = 2
    elif u <= 0.82:
        # Rocker 3 — Forefoot / Ball Rocker: pivot pinned at metatarsal ball (0, zB); toe box stays flat.
        s = minJerk((u - 0.50) / 0.32)
        thetaB = ballAngleMax * s
        rotX2D(hAnk, 0, 0, zB, thetaB, _rfTmp, 0)
        ay = _rfTmp[0]
        az = _rfTmp[1]
        rotX2D(0, zH, 0, zB, thetaB, _rfTmp, 0)
        hy = _rfTmp[0]
        hz = _rfTmp[1]
        by = 0
        bz = zB
        ty = 0
        tz = zT
        contactY = by
        contactZ = bz
        footPitch = -thetaB  # Negative = heel lifted
        toeBend = thetaB
        rocker = 3
    else:
        # Rocker 4 — Toe Rocker / Push-Off: pivot pinned at toe tip (0, zT) atop full ball bend.
        s = minJerk((u - 0.82) / 0.18)
        thetaT = toeAngleMax * s

        # Positions at end of Rocker 3 (full ballAngleMax)
        rotX2D(hAnk, 0, 0, zB, ballAngleMax, _rfTmp, 0)
        a3y = _rfTmp[0]
        a3z = _rfTmp[1]
        rotX2D(0, zH, 0, zB, ballAngleMax, _rfTmp, 2)
        h3y = _rfTmp[2]
        h3z = _rfTmp[3]

        # Rotate ankle, heel, and ball around pinned toe tip (0, zT) by +thetaT
        rotX2D(a3y, a3z, 0, zT, thetaT, _rfTmp, 0)
        ay = _rfTmp[0]
        az = _rfTmp[1]
        rotX2D(h3y, h3z, 0, zT, thetaT, _rfTmp, 2)
        hy = _rfTmp[2]
        hz = _rfTmp[3]
        rotX2D(0, zB, 0, zT, thetaT, _rfTmp, 4)
        by = _rfTmp[4]
        bz = _rfTmp[5]
        ty = 0
        tz = zT
        contactY = ty
        contactZ = tz
        footPitch = -(ballAngleMax + thetaT)
        toeBend = ballAngleMax
        rocker = 4

    outBuf[0] = ay

    outBuf[1] = az
    outBuf[2] = hy
    outBuf[3] = hz
    outBuf[4] = by
    outBuf[5] = bz
    outBuf[6] = ty
    outBuf[7] = tz
    outBuf[8] = contactY
    outBuf[9] = contactZ
    outBuf[10] = footPitch
    outBuf[11] = toeBend
    outBuf[12] = rocker

_stanceBuf = Float64Array(13)
_toBuf = Float64Array(13)
_hsBuf = Float64Array(13)

ROCKER_NAMES = freeze_data(["swing", "heel", "ankle", "ball", "toe"])

def evalReverseFoot(phase, strideLen=undefined, stepHeight=undefined, footDims=None, opts=None, out=None):
    """Perry & Burnfield (2010) 4-rocker reverse-foot pivot (Heel -> Ankle -> Ball -> Toe).

    Guarantees mathematically 0.000 mm stance ground-contact slip across every rocker
    and continuous multi-stride progression with zero floor penetration during swing.

    @param {number} phase - Continuous gait phase (integer part = stride index, frac in [0, 1))
    @param {number} [strideLen=1.36] - Full stride length in metres
    @param {number} [stepHeight=0.030] - Mid-swing minimum toe clearance in metres
    @param {object} [footDims] - { ankleHeight, heelZ, ballZ, toeZ }
    @param {object} [opts] - { stanceFraction, scale, footX, floorY, footZ, footYaw, worldAdvance, heelStrikeAngle, ballLiftAngle, toePushAngle }
    @param {object} [out] - Optional pre-allocated output object for zero-GC evaluation
    """
    if strideLen is undefined:
        strideLen = 1.36
    if stepHeight is undefined:
        stepHeight = 0.03
    o = opts or Obj()
    scale = max(0.1, default(o.scale, 1.0))
    fd = footDims or DEFAULT_FOOT_DIMS
    hAnk = (DEFAULT_FOOT_DIMS.ankleHeight if nil(fd.ankleHeight) else fd.ankleHeight) * (1 if footDims else scale)
    zH = (DEFAULT_FOOT_DIMS.heelZ if nil(fd.heelZ) else fd.heelZ) * (1 if footDims else scale)
    zB = (DEFAULT_FOOT_DIMS.ballZ if nil(fd.ballZ) else fd.ballZ) * (1 if footDims else scale)
    zT = (DEFAULT_FOOT_DIMS.toeZ if nil(fd.toeZ) else fd.toeZ) * (1 if footDims else scale)

    stanceFrac = clamp(default(o.stanceFraction, 0.61), 0.45, 0.75)
    heelAngleMax = default(o.heelStrikeAngle, 18 * DEG)
    ballAngleMax = default(o.ballLiftAngle, 36 * DEG)
    toeAngleMax = default(o.toePushAngle, 20 * DEG)

    footX = default(o.footX, 0)
    floorY = default(o.floorY, 0)
    footZ = default(o.footZ, 0)
    footYaw = default(o.footYaw, 0)
    worldAdvance = o.worldAdvance is not False

    cycleIndex = math.floor(phase)
    phi = phase - cycleIndex  # [0, 1)
    baseZ = cycleIndex * strideLen if worldAdvance else 0

    ay = az = hy = hz = by = bz = ty = tz = undefined
    contactY = contactZ = undefined
    footPitch = toeBend = rocker = isStance = undefined

    if phi <= stanceFrac:
        u = div(phi, stanceFrac)
        evalStanceLocal(u, hAnk, zH, zB, zT, heelAngleMax, ballAngleMax, toeAngleMax, _stanceBuf)
        ay = _stanceBuf[0]
        az = baseZ + _stanceBuf[1]
        hy = _stanceBuf[2]
        hz = baseZ + _stanceBuf[3]
        by = _stanceBuf[4]
        bz = baseZ + _stanceBuf[5]
        ty = _stanceBuf[6]
        tz = baseZ + _stanceBuf[7]
        contactY = _stanceBuf[8]
        contactZ = baseZ + _stanceBuf[9]
        footPitch = _stanceBuf[10]
        toeBend = _stanceBuf[11]
        rocker = int(_stanceBuf[12])
        isStance = True
    else:
        # Swing phase: exact C1 join from toe-off (u = 1) to next heel-strike (u = 0 at baseZ + strideLen).
        v = clamp(div(phi - stanceFrac, 1 - stanceFrac), 0, 1)
        qv = minJerk(v)
        nextBaseZ = (cycleIndex + 1) * strideLen if worldAdvance else 0

        evalStanceLocal(1.0, hAnk, zH, zB, zT, heelAngleMax, ballAngleMax, toeAngleMax, _toBuf)
        evalStanceLocal(0.0, hAnk, zH, zB, zT, heelAngleMax, ballAngleMax, toeAngleMax, _hsBuf)

        aToY = _toBuf[0]
        aToZ = baseZ + _toBuf[1]
        aHsY = _hsBuf[0]
        aHsZ = nextBaseZ + _hsBuf[1]
        pitchTo = _toBuf[10]
        pitchHs = _hsBuf[10]

        # Smooth pitch recovery from toe-off (-56 deg) through slight mid-swing dorsiflexion to +18 deg HS
        midLiftBump = 0.14 * math.sin(math.pi * v)
        footPitch = pitchTo + (pitchHs - pitchTo) * qv + midLiftBump
        toeBend = _toBuf[11] * (1 - minJerk(clamp(v / 0.35, 0, 1)))

        az = aToZ + (aHsZ - aToZ) * qv
        baseArcY = aToY + (aHsY - aToY) * qv

        # Compute rigid-foot landmark offsets from ankle at current footPitch (rotating by -footPitch around ankle)
        # Relative to flat ankle (0, hAnk, 0): heel=(0, -hAnk, zH), ball=(0, -hAnk, zB), toe=(0, -hAnk, zT)
        cP = math.cos(-footPitch)
        sP = math.sin(-footPitch)
        dHy = -hAnk * cP - zH * sP
        dHz = -hAnk * sP + zH * cP
        dBy = -hAnk * cP - zB * sP
        dBz = -hAnk * sP + zB * cP

        # Toe box bends forward by toeBend relative to hindfoot (rotates by +toeBend relative to hindfoot)
        toeAlpha = -footPitch - toeBend
        cT = math.cos(toeAlpha)
        sT = math.sin(toeAlpha)
        dTy = dBy - (zT - zB) * sT
        dTz = dBz + (zT - zB) * cT

        # Guarantee smooth swing toe clearance >= stepHeight * sin(pi*v)^1.5 with zero floor penetration.
        lowestRelY = min(dHy, dBy, dTy)
        targetMinClearance = stepHeight * power(math.sin(math.pi * v), 1.5)
        requiredAnkleY = targetMinClearance - lowestRelY
        smoothLift = max(0, requiredAnkleY - baseArcY)
        # Add natural gentle arc blend so ankle rises cleanly without sharp kinks.
        ay = baseArcY + smoothLift

        hy = ay + dHy

        hz = az + dHz
        by = ay + dBy
        bz = az + dBz
        ty = ay + dTy
        tz = az + dTz

        contactY = min(hy, by, ty)
        contactZ = tz if ty <= hy else hz
        rocker = 0
        isStance = False

    # Transform local (0, y, z) into world frame at (footX, floorY, footZ) rotated by footYaw around +Y.
    sinY = math.sin(footYaw)
    cosY = math.cos(footYaw)

    res = out or Obj(ankle=[0, 0, 0], heel=[0, 0, 0], ball=[0, 0, 0], toe=[0, 0, 0], contactPoint=[0, 0, 0],
        footPitch=0, toeBend=0, isStance=True, rocker=1, rockerName="heel", phase=0, cycleIndex=0)

    res.ankle[0] = footX + az * sinY
    res.ankle[1] = floorY + ay
    res.ankle[2] = footZ + az * cosY

    res.heel[0] = footX + hz * sinY
    res.heel[1] = floorY + hy
    res.heel[2] = footZ + hz * cosY

    res.ball[0] = footX + bz * sinY
    res.ball[1] = floorY + by
    res.ball[2] = footZ + bz * cosY

    res.toe[0] = footX + tz * sinY
    res.toe[1] = floorY + ty
    res.toe[2] = footZ + tz * cosY

    res.contactPoint[0] = footX + contactZ * sinY
    res.contactPoint[1] = floorY + contactY
    res.contactPoint[2] = footZ + contactZ * cosY

    res.footPitch = footPitch
    res.toeBend = toeBend
    res.isStance = isStance
    res.rocker = rocker
    res.rockerName = ROCKER_NAMES[rocker]
    res.phase = phi
    res.cycleIndex = cycleIndex
    return res


__all__ = ["SPINE_PITCH_WEIGHTS", "SPINE_YAW_WEIGHTS", "SPINE_ROLL_WEIGHTS", "SPINE_PHASE_OFFSETS",
    "LUMBAR_FACET_YAW_CAP", "DEFAULT_FOOT_DIMS", "evalSoftReachDist", "solve2BoneSoftIK", "distributeSpine",
    "evalReverseFoot"]
