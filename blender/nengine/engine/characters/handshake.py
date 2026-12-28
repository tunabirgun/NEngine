# SPDX-License-Identifier: MIT
# Translated from src/characters/handshake.js. Do not edit.
"""NEngine Two-Person Natural Handshake (Pure CPU, Deterministic, Seek-Safe)

Plans and evaluates a natural standing or seated handshake between two figures across
height differences (0–35+ cm), garment cuts, and arm postures (`standard` and `relaxed`):
  1. Gaze & open-hand approach with forearm pronated to neutral thumb-up
  2. Thumb webs meeting cleanly with zero hand-through-hand mesh penetration
  3. Two to three unhurried vertical shakes with sympathetic elbow/shoulder follow-through
  4. Fingers uncurling before lateral separation and smooth return to rest

Pure and seek-safe: `poseHandshake()` and `plan.pose(t)` never mutate base poses,
preserve exact boundary identity (< 1e-9) at `t <= 0` and `t >= duration`, and return
bit-identical transforms in any evaluation order.
"""
import math
from ..js import (Float64Array, JsTypeError, Map, Obj, RangeError, at, default, div, fields, fixed, freeze_data, get,
    is_finite, join, merge, nil, slice_of, text, truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, wrapAngle, glide, pi, tau)
from ..kinematics.index import distributeSpine, LUMBAR_FACET_YAW_CAP
from .figures import RIG, HAND_PRESETS, blendHandShape, clonePose
from .body_outline import bodyOutlineOf, armDepth
from .clothing import restClothes
from .arm_posture import ARM_POSTURE_LIMITS, readArmPosture
from .hand_model import (HAND_FORM, createHandFrame, createHandJoints, createHandPose, readHandShape, solveHandFrame)

HANDSHAKE_DEFAULTS = freeze_data(Obj(duration=2.5, shakes=2, shakeAmplitude=0.036, hand=0,  # 0 = right hand
))

# Articulated hand presets for approach/release and warm clasp.
# In canonical right-hand coordinates: wrist origin, +Z fingers, -Y palm, +X thumb.
OPEN_APPROACH_POSE = createHandPose(Obj(thumb=[6, 28, 4, 8], index=[10, 12, 6, 2], middle=[12, 14, 7, 0], ring=[15, 14,
    7, 1], little=[18, 14, 7, 3], arch=4, contact=[0, -0.018, 0.056]))

def buildClaspPose(curlScale=undefined, thumbLift=undefined):
    if curlScale is undefined:
        curlScale = 1.0
    if thumbLift is undefined:
        thumbLift = 0.0
    c = clamp(curlScale, 0.2, 1.15)
    tl = clamp(thumbLift, -12, 24)
    return createHandPose(Obj(thumb=[12 - tl * 0.4, 30 + tl * 0.5, 10 - tl * 0.25, 14 - tl * 0.25], index=[24 * c,
        32 * c, 18 * c, 2], middle=[28 * c, 36 * c, 20 * c, 0], ring=[31 * c, 38 * c, 20 * c, 1], little=[34 * c,
        36 * c, 18 * c, 2], arch=7 * c, contact=[0, -0.018, 0.056]))

HANDSHAKE_SHAPES = freeze_data(Obj(approach=OPEN_APPROACH_POSE, clasp=buildClaspPose(1.0, 0.0)))

_planCache = Map()
_v0 = T.Vector3()
_v1 = T.Vector3()
_v2 = T.Vector3()
_v3 = T.Vector3()
_vUp = T.Vector3(0, 1, 0)
_m0 = T.Matrix4()
_q0 = T.Quaternion()
_q1 = T.Quaternion()
_posture = Obj()

def isRelaxedArm(figure):
    return not nil(get(figure, "standingSwivel")) and figure.standingSwivel > -0.4

def c2CosRamp(u, r=0.26):
    if not u > 0:
        return 0
    if u >= 1:
        return 1
    rr = clamp(r, 0.08, 0.5)
    def ramp(s):
        return 0.5 * s - div(rr, tau) * math.sin(div(pi * s, rr))
    area = ramp(u) if u < rr else 0.5 * rr + (u - rr) if u <= 1 - rr else 1 - rr - ramp(1 - u)
    return div(area, 1 - rr)

def smoothTrap(u, a, b, c, d):
    if u <= a or u >= d:
        return 0
    if u < b:
        return c2CosRamp(div(u - a, b - a), 0.26)
    if u <= c:
        return 1
    return 1 - c2CosRamp(div(u - c, d - c), 0.26)

def buildSpineDistribution(spine, basePose):
    bs = basePose.spine or Obj()
    startDist = basePose.spineDistribution or distributeSpine(bs.pitch or 0, bs.yaw or 0, bs.roll or 0,
        Obj(gazeStabilize=0, pitchWeights=[0.42, 0.58, 0.0], yawWeights=[0.14, 0.86, 0.0], rollWeights=[0.35, 0.65,
        0.0], lumbarYawCap=LUMBAR_FACET_YAW_CAP, cervicalCoupling=0))
    delta = distributeSpine((spine.pitch or 0) - (bs.pitch or 0), (spine.yaw or 0) - (bs.yaw or 0),
        (spine.roll or 0) - (bs.roll or 0), Obj(gazeStabilize=0, pitchWeights=[0.40, 0.60, 0.0], yawWeights=[0.12, 0.88,
        0.0], rollWeights=[0.34, 0.66, 0.0], lumbarYawCap=LUMBAR_FACET_YAW_CAP, cervicalCoupling=0))
    out = Obj(lumbar=Obj(pitch=(get(startDist.lumbar, "pitch") or 0) + delta.lumbar.pitch, yaw=(get(startDist.lumbar,
        "yaw") or 0) + delta.lumbar.yaw, roll=(get(startDist.lumbar, "roll") or 0) + delta.lumbar.roll),
        thoracic=Obj(pitch=(get(startDist.thoracic, "pitch") or 0) + delta.thoracic.pitch, yaw=(get(startDist.thoracic,
        "yaw") or 0) + delta.thoracic.yaw, roll=(get(startDist.thoracic, "roll") or 0) + delta.thoracic.roll),
        cervical=Obj(pitch=(get(startDist.cervical, "pitch") or 0) + delta.cervical.pitch, yaw=(get(startDist.cervical,
        "yaw") or 0) + delta.cervical.yaw, roll=(get(startDist.cervical, "roll") or 0) + delta.cervical.roll))
    if abs(out.lumbar.yaw) > LUMBAR_FACET_YAW_CAP:
        excess = out.lumbar.yaw - clamp(out.lumbar.yaw, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP)
        out.lumbar.yaw = clamp(out.lumbar.yaw, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP)
        out.thoracic.yaw += excess * 0.65
        out.cervical.yaw += excess * 0.35
    return out

def clampHipHeightForFeet(figure, pose):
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

def clampReach(pos, sh, armReach, maxRatio=0.88, minRatio=0.22):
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
    bow, lift, rootYaw, side = fields(opts, bow=0, lift=0, rootYaw=0, side=-1)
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
    return [sh.x + dx * rad + side * lx * bow * scale * arc, sh.y + dy * rad + lift * scale * arc,
        sh.z + dz * rad + side * lz * bow * scale * arc]

def makeHandQuat(dorsalDir, fingerDir, thumbHint=undefined):
    """Builds the canonical right-hand quaternion `[x, y, z, w]` whose `+X` (thumb) aligns with
    `thumbDir`, `+Y` (dorsal) aligns with `dorsalDir`, and `+Z` (fingers) aligns with `fingerDir`.
    """
    if thumbHint is undefined:
        thumbHint = _vUp
    y = _v0.copy(dorsalDir).normalize()
    z = _v1.copy(fingerDir)
    z.addScaledVector(y, -z.dot(y))
    if z.lengthSq() < 1e-8:
        z.set(0, 0, 1).addScaledVector(y, -y.z)
    z.normalize()
    x = _v2.crossVectors(y, z).normalize()
    if x.dot(thumbHint) < 0:
        x.negate()
        y.negate()
    _m0.makeBasis(x, y, z)
    _q0.setFromRotationMatrix(_m0).normalize()
    return [_q0.x, _q0.y, _q0.z, _q0.w]

def collectHandBallsWorld(figure, shape, wristPos, handQuat, outBuf):
    """Samples the articulated palm + digit spheres of a hand in canonical right-hand space and
    transforms them into handshake-meeting coordinates to measure exact minimum skin-to-skin gap
    between Hand A and Hand B.
    """
    s = figure.dims.scale
    form = get(get(get(figure.arms, 0), "rig"), "form") or HAND_FORM
    frame = createHandFrame(form)
    joints = createHandJoints()
    contact = [0, 0, 0]
    readHandShape(shape, joints, contact)
    solveHandFrame(joints, frame)

    _q1.set(handQuat[0], handQuat[1], handQuat[2], handQuat[3])
    # In figures.js, `hand.pos` places the `contact` point in stage space, so wrist = pos - R * (contact * s)
    cOff = _v3.set(contact[0] * s, contact[1] * s, contact[2] * s).applyQuaternion(_q1)
    wx = wristPos[0] - cOff.x
    wy = wristPos[1] - cOff.y
    wz = wristPos[2] - cOff.z

    n = 0
    def push(lx=undefined, ly=undefined, lz=undefined, r=undefined, *_):
        nonlocal n
        _v0.set(lx * s, ly * s, lz * s).applyQuaternion(_q1)
        o = ((n := n + 1) - 1) * 4
        outBuf[o] = wx + _v0.x
        outBuf[o + 1] = wy + _v0.y
        outBuf[o + 2] = wz + _v0.z
        outBuf[o + 3] = r * s

    # All 80 digit spheres (16 per digit)
    B = frame.balls
    for i in range(80):
        push(B[4 * i], B[4 * i + 1], B[4 * i + 2], B[4 * i + 3])
    # Palm volume spheres along the 7 palm cones
    P = form.palm
    for k in range(0, len(P), 8):
        ax = P[k]
        ay = P[k + 1]
        az = P[k + 2]
        ra = P[k + 3]
        bx = P[k + 4]
        by = P[k + 5]
        bz = P[k + 6]
        rb = P[k + 7]
        for j in range(4):
            t = div(j, 3)
            push(lerp(ax, bx, t), lerp(ay, by, t), lerp(az, bz, t), lerp(ra, rb, t))
    # Distal forearm / sleeve cuff spheres so opposing fingertips never clip the wrist cuff
    cuffR = 0.046 if figure.garments else 0.036
    push(0, 0, -0.014, cuffR * 0.88)
    push(0, 0, -0.042, cuffR)
    push(0, 0, -0.072, cuffR * 1.05)
    return n

_ballsA = Float64Array(128 * 4)
_ballsB = Float64Array(128 * 4)

def minPairHandGap(figA, shapeA, posA, quatA, figB, shapeB, posB, quatB):
    nA = collectHandBallsWorld(figA, shapeA, posA, quatA, _ballsA)
    nB = collectHandBallsWorld(figB, shapeB, posB, quatB, _ballsB)
    minGap = math.inf
    for i in range(nA):
        oa = i * 4
        ax = _ballsA[oa]
        ay = _ballsA[oa + 1]
        az = _ballsA[oa + 2]
        ra = _ballsA[oa + 3]
        for j in range(nB):
            ob = j * 4
            dx = ax - _ballsB[ob]
            dy = ay - _ballsB[ob + 1]
            dz = az - _ballsB[ob + 2]
            gap = math.hypot(dx, dy, dz) - (ra + _ballsB[ob + 3])
            if gap < minGap:
                minGap = gap
    return minGap

def solveClaspGeometry(figA, figB, dirX, dirZ, leftX, leftZ):
    """Solves the snug, zero-clipping hand-to-hand clasp parameters (`palmSep`, `webSep`,
    `claspShapeA`, `claspShapeB`) for two specific figures so thumb webs meet cleanly with
    zero finger-or-palm penetration.
    """
    sA = figA.dims.scale
    sB = figB.dims.scale
    avgS = 0.5 * (sA + sB)

    qA = makeHandQuat(T.Vector3(-leftX, 0.06, -leftZ), T.Vector3(dirX, -0.06, dirZ))
    qB = makeHandQuat(T.Vector3(leftX, 0.06, leftZ), T.Vector3(-dirX, -0.06, -dirZ))

    # Measure actual exact skin gap between Hand A and Hand B across compact natural clasp candidates.
    # Also verify at +/- 0.06 rad shake tilt so the clasp stays 0 mm clip throughout every shake pump.
    targetMinGap = 0.0055 * avgS
    qAUp = makeHandQuat(T.Vector3(-leftX, 0.06, -leftZ), T.Vector3(dirX, -0.06 + 0.06, dirZ))
    qBUp = makeHandQuat(T.Vector3(leftX, 0.06, leftZ), T.Vector3(-dirX, -0.06 + 0.06, -dirZ))
    qADn = makeHandQuat(T.Vector3(-leftX, 0.06, -leftZ), T.Vector3(dirX, -0.06 - 0.06, dirZ))
    qBDn = makeHandQuat(T.Vector3(leftX, 0.06, leftZ), T.Vector3(-dirX, -0.06 - 0.06, -dirZ))
    best = None

    for curl in [0.95, 0.82, 0.68, 0.54]:
        for thumbLift in [4, 10, 16, 22]:
            shp = buildClaspPose(curl, thumbLift)
            for webSep in [0.006, 0.016, 0.026, 0.036, 0.048]:
                for palmSep in [0.032, 0.038, 0.044, 0.050, 0.056, 0.062, 0.068]:
                    pA = [-leftX * (0.5 * palmSep * avgS) - dirX * (0.5 * webSep * avgS), 0,
                        -leftZ * (0.5 * palmSep * avgS) - dirZ * (0.5 * webSep * avgS)]
                    pB = [leftX * (0.5 * palmSep * avgS) + dirX * (0.5 * webSep * avgS), 0,
                        leftZ * (0.5 * palmSep * avgS) + dirZ * (0.5 * webSep * avgS)]
                    gap0 = minPairHandGap(figA, shp, pA, qA, figB, shp, pB, qB)
                    if gap0 < targetMinGap:
                        continue
                    # Also verify open approach/release fingers clear when approaching (+22 mm lat, +36 mm lon)
                    pAApp = [-leftX * (0.5 * (palmSep + 0.022) * avgS) - dirX * (0.5 * (webSep + 0.036) * avgS), 0,
                        -leftZ * (0.5 * (palmSep + 0.022) * avgS) - dirZ * (0.5 * (webSep + 0.036) * avgS)]
                    pBApp = [leftX * (0.5 * (palmSep + 0.022) * avgS) + dirX * (0.5 * (webSep + 0.036) * avgS), 0,
                        leftZ * (0.5 * (palmSep + 0.022) * avgS) + dirZ * (0.5 * (webSep + 0.036) * avgS)]
                    gapApp = minPairHandGap(figA, OPEN_APPROACH_POSE, pAApp, qA, figB, OPEN_APPROACH_POSE, pBApp, qB)
                    if gapApp < targetMinGap:
                        continue
                    gap = min(gap0, gapApp, minPairHandGap(figA, shp, pA, qAUp, figB, shp, pB, qBUp),
                        minPairHandGap(figA, shp, pA, qADn, figB, shp, pB, qBDn))
                    if gap >= targetMinGap:
                        score = palmSep * 4 + webSep * 3 + (1 - curl) * 0.6 + thumbLift * 0.004
                        if not best or score < best.score:
                            best = Obj(score=score, palmSep=palmSep * avgS, webSep=webSep * avgS, curl=curl,
                                thumbLift=thumbLift, claspShape=shp, gap=gap, qA=qA, qB=qB)
                        break
        if best and best.palmSep <= 0.050 * avgS and best.webSep <= 0.028 * avgS:
            break

    if not best:
        shp = buildClaspPose(0.54, 22)
        best = Obj(palmSep=0.066 * avgS, webSep=0.046 * avgS, curl=0.54, thumbLift=22, claspShape=shp, gap=targetMinGap,
            qA=qA, qB=qB)
    return best

def evalArmPosturePenalty(figure, hand):
    readArmPosture(figure, hand, _posture)
    pen = 0
    if _posture.inside > -0.002:
        pen += (_posture.inside + 0.002) * 500
    if _posture.drawnIn > 0.41 and _posture.goesOut > 0.21:
        pen += (_posture.drawnIn - 0.41 + (_posture.goesOut - 0.21)) * 220
    if _posture.abduction > 45:
        pen += (_posture.abduction - 45) * 4
    if _posture.flexion > 73:
        pen += (_posture.flexion - 73) * 4
    if _posture.extension > 50:
        pen += (_posture.extension - 50) * 4
    if _posture.level > -0.058 and _posture.raised < 0.03:
        pen += (_posture.level + 0.058) * 180
    if _posture.behind > 0.22:
        pen += (_posture.behind - 0.22) * 180
    res = get(at(figure.state.hands, hand), "residual") or 0
    if res > 0.0005:
        pen += (res - 0.0005) * 600
    return pen

def planHandshake(figureA, figureB, baseA, baseB, opts=undefined):
    """Plans a natural two-person handshake (`planHandshake`).

    @param {object} figureA - First figure from `createFigure()`
    @param {object} figureB - Second figure from `createFigure()`
    @param {object} baseA - Standing or seated base pose for `figureA` (never mutated)
    @param {object} baseB - Standing or seated base pose for `figureB` (never mutated)
    @param {object} [opts] - `{ duration, shakes, shakeAmplitude }`
    """
    if opts is undefined:
        opts = Obj()
    if not get(figureA, "root") or not get(figureB, "root"):
        raise JsTypeError("planHandshake: expected two figures from createFigure()")
    if not get(baseA, "root") or not get(baseB, "root"):
        raise JsTypeError("planHandshake: expected baseA and baseB pose objects")
    duration = HANDSHAKE_DEFAULTS.duration if nil(opts.duration) else opts.duration
    shakes = HANDSHAKE_DEFAULTS.shakes if nil(opts.shakes) else opts.shakes
    shakeAmp = HANDSHAKE_DEFAULTS.shakeAmplitude if nil(opts.shakeAmplitude) else opts.shakeAmplitude
    if not duration >= 1.2 or not is_finite(duration):
        raise RangeError(f"planHandshake: duration must be >= 1.2 s (got {text(duration)})")
    if not (shakes >= 1 and shakes <= 5) or not is_finite(shakes):
        raise RangeError(f"planHandshake: shakes must be between 1 and 5 (got {text(shakes)})")

    sA = figureA.dims.scale
    sB = figureB.dims.scale
    avgS = 0.5 * (sA + sB)
    minS = min(sA, sB)
    isSeatedA = baseA.hips.dy < figureA.dims.hipStand * 0.82
    isSeatedB = baseB.hips.dy < figureB.dims.hipStand * 0.82

    # Horizontal unit axis from A to B
    dirX = baseB.root.x - baseA.root.x
    dirZ = baseB.root.z - baseA.root.z
    dist0 = math.hypot(dirX, dirZ)
    if dist0 > 1e-4:
        dirX /= dist0
        dirZ /= dist0
    else:
        dirX = math.sin(baseA.root.yaw or 0)
        dirZ = math.cos(baseA.root.yaw or 0)
    # A's left axis (+X when A faces +Z): (+dirZ, 0, -dirX)
    leftX = dirZ
    leftZ = -dirX

    idealYawA = math.atan2(dirX, dirZ)
    idealYawB = math.atan2(-float(dirX), -float(dirZ))
    alignA = clamp(wrapAngle(idealYawA - (baseA.root.yaw or 0)), -0.40, 0.40)
    alignB = clamp(wrapAngle(idealYawB - (baseB.root.yaw or 0)), -0.40, 0.40)

    dh = figureA.dims.height - figureB.dims.height
    # Gentle polite lean when partners stand far apart (> 0.88 m) or differ substantially in height
    extraReachDist = max(0, dist0 - 0.86 * avgS)
    baseLean = clamp(0.04 + extraReachDist * 0.30, 0.04, 0.22)
    leanA = clamp(baseLean + max(0, dh) * 0.22, 0.04, 0.26)
    leanB = clamp(baseLean + max(0, -dh) * 0.22, 0.04, 0.26)
    hipFwdA = clamp(extraReachDist * 0.08, 0, 0.036 * sA) if not isSeatedA else 0.010 * sA
    hipFwdB = clamp(extraReachDist * 0.08, 0, 0.036 * sB) if not isSeatedB else 0.010 * sB
    hipDropA = clamp((dh - 0.14) * 0.18, 0, 0.055 * sA) if not isSeatedA and dh > 0.14 else 0
    hipDropB = clamp((-dh - 0.14) * 0.18, 0, 0.055 * sB) if not isSeatedB and dh < -0.14 else 0

    # Measure base & peak shoulders + heads using live poses under restClothes (exact, zero drift!)
    savedA = figureA.pose
    savedB = figureB.pose
    shBaseA = [T.Vector3(), T.Vector3()]
    shBaseB = [T.Vector3(), T.Vector3()]
    shPeakA = [T.Vector3(), T.Vector3()]
    shPeakB = [T.Vector3(), T.Vector3()]
    headPeakA = T.Vector3()
    headPeakB = T.Vector3()

    def applyTorsoAt(pose, fig, base, align, lean, hipFwd, hipDrop, wBody, headPitchGoal):
        pose.hips.dz = (base.hips.dz or 0) + hipFwd * wBody
        pose.hips.dy = base.hips.dy - hipDrop * wBody
        clampHipHeightForFeet(fig, pose)
        pose.spine.pitch = (base.spine.pitch or 0) + lean * wBody
        pose.spine.yaw = (base.spine.yaw or 0) + align * 0.45 * wBody
        pose.head.yaw = (base.head.yaw or 0) + align * 0.55 * wBody
        pose.head.pitch = (base.head.pitch or 0) + headPitchGoal * wBody
        pose.chestLift = (base.chestLift or 0) + 0.006 * fig.dims.scale * wBody
        pose.spineDistribution = buildSpineDistribution(pose.spine, base)

    headPitchA = 0
    headPitchB = 0
    meetPoint = [0, 1.0, 0]
    swivelA = 0.14 if isRelaxedArm(figureA) else -0.62
    swivelB = 0.14 if isRelaxedArm(figureB) else -0.62
    restOutA = 0
    restOutB = 0

    clasp = solveClaspGeometry(figureA, figureB, dirX, dirZ, leftX, leftZ)
    stage = figureA.root.parent
    def toStage(v):
        return stage.worldToLocal(v) if stage else v

    def fn(*_):
        nonlocal headPitchA, headPitchB, meetPoint, swivelA, swivelB, restOutA, restOutB
        outA = bodyOutlineOf(figureA)
        outB = bodyOutlineOf(figureB)

        # 1. Read base shoulders
        figureA.applyPose(baseA)
        figureB.applyPose(baseB)
        figureA.root.updateMatrixWorld(True)
        figureB.root.updateMatrixWorld(True)
        for i in range(2):
            toStage(figureA.arms[i].start.getWorldPosition(shBaseA[i]))
            toStage(figureB.arms[i].start.getWorldPosition(shBaseB[i]))

        # 2. Read peak torso shoulders + head heights to compute natural eye-contact pitch & meeting point
        pA = clonePose(baseA)
        pB = clonePose(baseB)
        applyTorsoAt(pA, figureA, baseA, alignA, leanA, hipFwdA, hipDropA, 1, 0)
        applyTorsoAt(pB, figureB, baseB, alignB, leanB, hipFwdB, hipDropB, 1, 0)
        figureA.applyPose(pA)
        figureB.applyPose(pB)
        figureA.root.updateMatrixWorld(True)
        figureB.root.updateMatrixWorld(True)
        for i in range(2):
            toStage(figureA.arms[i].start.getWorldPosition(shPeakA[i]))
            toStage(figureB.arms[i].start.getWorldPosition(shPeakB[i]))
        toStage(figureA.head.getWorldPosition(headPeakA))
        toStage(figureB.head.getWorldPosition(headPeakB))

        headHoriz = max(0.28, math.hypot(headPeakB.x - headPeakA.x, headPeakB.z - headPeakA.z))
        headPitchA = clamp(math.atan2(-float(headPeakB.y - headPeakA.y), headHoriz) - leanA * 0.55, -0.26, 0.26)
        headPitchB = clamp(math.atan2(-float(headPeakA.y - headPeakB.y), headHoriz) - leanB * 0.55, -0.26, 0.26)

        # Weighted horizontal midpoint between both right shoulders (hand 0)
        reachA = figureA.dims.armReach * 0.86
        reachB = figureB.dims.armReach * 0.86
        wMid = clamp(reachA / max(1e-4, reachA + reachB), 0.36, 0.64)

        mx = lerp(shPeakA[0].x, shPeakB[0].x, wMid)
        mz = lerp(shPeakA[0].z, shPeakB[0].z, wMid)
        # Natural handshake height: roughly elbow/solar-plexus height of the average partner,
        # clamped so shorter person's elbow stays well below shoulder level!
        rawY = 0.5 * (shPeakA[0].y + shPeakB[0].y) - 0.27 * avgS
        maxY = min(shPeakA[0].y - 0.08 * sA, shPeakB[0].y - 0.08 * sB)
        minY = max(shPeakA[0].y - 0.44 * sA, shPeakB[0].y - 0.44 * sB, 0.62 * minS)
        my = clamp(rawY, min(minY, maxY), maxY)
        meetPoint = [mx, my, mz]

        # 3. Optimize one constant swivel per figure against BOTH body outlines & ARM_POSTURE_LIMITS
        applyTorsoAt(pA, figureA, baseA, alignA, leanA, hipFwdA, hipDropA, 1, headPitchA)
        applyTorsoAt(pB, figureB, baseB, alignB, leanB, hipFwdB, hipDropB, 1, headPitchB)
        figureA.applyPose(pA)
        figureB.applyPose(pB)
        outA.update(None, Obj(unpressed=True))
        outB.update(None, Obj(unpressed=True))

        peakPosA = clampReach([meetPoint[0] - leftX * (0.5 * clasp.palmSep) - dirX * (0.5 * clasp.webSep), meetPoint[1],
            meetPoint[2] - leftZ * (0.5 * clasp.palmSep) - dirZ * (0.5 * clasp.webSep)], shPeakA[0],
            figureA.dims.armReach, 0.86, 0.24)
        peakPosB = clampReach([meetPoint[0] + leftX * (0.5 * clasp.palmSep) + dirX * (0.5 * clasp.webSep), meetPoint[1],
            meetPoint[2] + leftZ * (0.5 * clasp.palmSep) + dirZ * (0.5 * clasp.webSep)], shPeakB[0],
            figureB.dims.armReach, 0.86, 0.24)

        def pickSwivel(fig, base, pose, ownOut, otherOut, targetPos, targetQuat):
            relaxed = isRelaxedArm(fig)
            grid = [0.06, 0.14, 0.22, 0.30, 0.40, 0.50, -0.02] if relaxed else [-0.56, -0.66, -0.76, -0.86, -0.46]
            bestSw = grid[0]
            bestCost = math.inf
            for sw in grid:
                pose.hands[0] = merge(base.hands[0], pos=targetPos, quat=targetQuat, hold=1, swivel=sw, roll=-1.42,
                    shape=clasp.claspShape)
                fig.applyPose(pose)
                dOwn = armDepth(fig, 0, Obj(outline=ownOut, includeHand=True, from06=False, signed=True,
                    skipUpdate=True))
                dOther = armDepth(fig, 0, Obj(outline=otherOut, includeHand=True, from06=False, signed=True,
                    skipUpdate=True))
                pp = evalArmPosturePenalty(fig, 0)
                cost = max(0, dOwn + 0.005) * 1400 + max(0, dOther + 0.005) * 1400 + pp + abs(sw - (0.14 if relaxed
                    else -0.62)) * 0.4
                if cost < bestCost:
                    bestCost = cost
                    bestSw = sw
            return bestSw

        swivelA = pickSwivel(figureA, baseA, pA, outA, outB, peakPosA, clasp.qA)
        swivelB = pickSwivel(figureB, baseB, pB, outB, outA, peakPosB, clasp.qB)

        # Check resting left arm (hand 1) clearance under forward lean
        def pickRestOut(fig, base, pose, sh0, sh1, ownOut):
            if base.hips.dy < fig.dims.hipStand * 0.82 or base.hands[1].grip:
                return 0
            yaw = base.root.yaw or 0
            cs = math.cos(yaw)
            sn = math.sin(yaw)
            for om in [0, 0.015, 0.030, 0.045, 0.060]:
                push = om * fig.dims.scale
                pose.hands[1] = merge(base.hands[1], pos=[base.hands[1].pos[0] + (sh1.x - sh0.x) + push * cs,
                    base.hands[1].pos[1] + (sh1.y - sh0.y), base.hands[1].pos[2] + (sh1.z - sh0.z) - push * sn])
                fig.applyPose(pose)
                dOwn = armDepth(fig, 1, Obj(outline=ownOut, includeHand=True, from06=False, signed=True,
                    skipUpdate=True))
                if dOwn <= -0.004:
                    return push
            return 0.055 * fig.dims.scale
        restOutA = pickRestOut(figureA, baseA, pA, shBaseA[1], shPeakA[1], outA)
        restOutB = pickRestOut(figureB, baseB, pB, shBaseB[1], shPeakB[1], outB)
    restClothes([figureA, figureB], fn)

    if savedA:
        figureA.applyPose(savedA)

        figureA.root.updateMatrixWorld(True)
    if savedB:
        figureB.applyPose(savedB)
        figureB.root.updateMatrixWorld(True)

    amp = clamp(shakeAmp, 0.015, 0.055) * minS

    # Phase timings:
    # [0.00, 0.28]: approach (arms extend open, palms slightly wider laterally)
    # [0.24, 0.34]: thumb-web meet & finger wrap
    # [0.34, 0.70]: 2-3 unhurried shakes
    # [0.70, 0.80]: fingers open first, palms ease apart laterally
    # [0.76, 1.00]: smooth return to rest
    def poseAtU(rawU, *_):
        uc = clamp(rawU if is_finite(rawU) else 0, 0, 1)
        poseA = clonePose(baseA)
        poseB = clonePose(baseB)
        if uc <= 0 or uc >= 1:
            contacts_2 = Obj(active=False, kind="handshake", meetPoint=meetPoint[:], shakes=shakes, claspGap=clasp.gap,
                allow=[])
            poseA.contacts = contacts_2
            poseB.contacts = contacts_2
            return Obj(poseA=poseA, poseB=poseB, contacts=contacts_2)

        wBody = smoothTrap(uc, 0.0, 0.28, 0.74, 1.0)
        wReach = smoothTrap(uc, 0.0, 0.28, 0.74, 1.0)
        wClose = smoothTrap(uc, 0.22, 0.32, 0.68, 0.78)
        wGrip = smoothTrap(uc, 0.24, 0.34, 0.66, 0.76)
        wShake = smoothTrap(uc, 0.34, 0.40, 0.64, 0.70)

        # Smooth vertical shake wave (exact 0 at start & end of shake window)
        shakePhase = clamp((uc - 0.34) / 0.36, 0, 1)
        shakeY = -amp * math.sin(tau * shakes * shakePhase) * wShake
        # Both hands pitch gently down when moving down and up when moving up (natural wrist follow-through)
        shakeTilt = -0.055 * math.sin(tau * shakes * shakePhase) * wShake

        applyTorsoAt(poseA, figureA, baseA, alignA, leanA, hipFwdA, hipDropA, wBody, headPitchA)
        applyTorsoAt(poseB, figureB, baseB, alignB, leanB, hipFwdB, hipDropB, wBody, headPitchB)

        # Lateral & longitudinal separation while open approaching/releasing so fingertips never brush
        latSep = clasp.palmSep + 0.044 * avgS * (1 - wClose)
        lonSep = clasp.webSep + 0.072 * avgS * (1 - wClose)

        curMeetX = meetPoint[0]
        curMeetY = meetPoint[1] + shakeY
        curMeetZ = meetPoint[2]

        qA = makeHandQuat(T.Vector3(-leftX, 0.06, -leftZ), T.Vector3(dirX, -0.06 + shakeTilt, dirZ))
        qB = makeHandQuat(T.Vector3(leftX, 0.06, leftZ), T.Vector3(-dirX, -0.06 + shakeTilt, -dirZ))

        shNowA0 = T.Vector3().lerpVectors(shBaseA[0], shPeakA[0], wBody)
        shNowB0 = T.Vector3().lerpVectors(shBaseB[0], shPeakB[0], wBody)
        shNowA1 = T.Vector3().lerpVectors(shBaseA[1], shPeakA[1], wBody)
        shNowB1 = T.Vector3().lerpVectors(shBaseB[1], shPeakB[1], wBody)

        tgtA = clampReach([curMeetX - leftX * (0.5 * latSep) - dirX * (0.5 * lonSep), curMeetY,
            curMeetZ - leftZ * (0.5 * latSep) - dirZ * (0.5 * lonSep)], shNowA0, figureA.dims.armReach, 0.88, 0.22)
        tgtB = clampReach([curMeetX + leftX * (0.5 * latSep) + dirX * (0.5 * lonSep), curMeetY,
            curMeetZ + leftZ * (0.5 * latSep) + dirZ * (0.5 * lonSep)], shNowB0, figureB.dims.armReach, 0.88, 0.22)

        fromA0 = [baseA.hands[0].pos[0] + (shNowA0.x - shBaseA[0].x), baseA.hands[0].pos[1] + (shNowA0.y
            - shBaseA[0].y), baseA.hands[0].pos[2] + (shNowA0.z
            - shBaseA[0].z)] if not isSeatedA else baseA.hands[0].pos
        fromB0 = [baseB.hands[0].pos[0] + (shNowB0.x - shBaseB[0].x), baseB.hands[0].pos[1] + (shNowB0.y
            - shBaseB[0].y), baseB.hands[0].pos[2] + (shNowB0.z
            - shBaseB[0].z)] if not isSeatedB else baseB.hands[0].pos

        posA0 = blendHandArc(fromA0, tgtA, shNowA0, wReach, sA, Obj(bow=0.072, lift=0.018, rootYaw=baseA.root.yaw or 0,
            side=-1))
        posB0 = blendHandArc(fromB0, tgtB, shNowB0, wReach, sB, Obj(bow=0.072, lift=0.018, rootYaw=baseB.root.yaw or 0,
            side=-1))

        # Smooth finger progression: base -> open approach -> warm clasp -> open release -> base
        baseShapeA = baseA.hands[0].shape or HAND_PRESETS.relaxed
        baseShapeB = baseB.hands[0].shape or HAND_PRESETS.relaxed
        activeShapeA = blendHandShape(OPEN_APPROACH_POSE, clasp.claspShape, wGrip)
        activeShapeB = blendHandShape(OPEN_APPROACH_POSE, clasp.claspShape, wGrip)
        shapeA = blendHandShape(baseShapeA, activeShapeA, wReach)
        shapeB = blendHandShape(baseShapeB, activeShapeB, wReach)

        # Smooth orientation hold ramp after wrist roll aligns with thumb-up pronation (zero hand flip!)
        holdWeight = glide(0.10, 0.85, wReach)
        rollA = lerp(default(baseA.hands[0].roll, -1.32), -1.42, wReach)
        rollB = lerp(default(baseB.hands[0].roll, -1.32), -1.42, wReach)

        poseA.hands[0] = merge(baseA.hands[0], pos=posA0, quat=qA, hold=holdWeight,
            swivel=lerp(default(figureA.standingSwivel, -0.72) if nil(baseA.hands[0].swivel) else baseA.hands[0].swivel,
            swivelA, wReach), roll=rollA, shape=shapeA)
        poseB.hands[0] = merge(baseB.hands[0], pos=posB0, quat=qB, hold=holdWeight,
            swivel=lerp(default(figureB.standingSwivel, -0.72) if nil(baseB.hands[0].swivel) else baseB.hands[0].swivel,
            swivelB, wReach), roll=rollB, shape=shapeB)

        # Track resting left arms smoothly with shoulders + slight outward clearance under lean
        if not isSeatedA and not baseA.hands[1].grip:
            csA = math.cos(baseA.root.yaw or 0)
            snA = math.sin(baseA.root.yaw or 0)
            poseA.hands[1] = merge(baseA.hands[1], pos=[baseA.hands[1].pos[0] + (shNowA1.x - shBaseA[1].x) + restOutA
                * wBody * csA, baseA.hands[1].pos[1] + (shNowA1.y - shBaseA[1].y), baseA.hands[1].pos[2] + (shNowA1.z
                - shBaseA[1].z) - restOutA * wBody * snA])
        if not isSeatedB and not baseB.hands[1].grip:
            csB = math.cos(baseB.root.yaw or 0)
            snB = math.sin(baseB.root.yaw or 0)
            poseB.hands[1] = merge(baseB.hands[1], pos=[baseB.hands[1].pos[0] + (shNowB1.x - shBaseB[1].x) + restOutB
                * wBody * csB, baseB.hands[1].pos[1] + (shNowB1.y - shBaseB[1].y), baseB.hands[1].pos[2] + (shNowB1.z
                - shBaseB[1].z) - restOutB * wBody * snB])

        contacts = Obj(active=True, kind="handshake", meetPoint=[curMeetX, curMeetY, curMeetZ], palmSep=latSep,
            webSep=lonSep, shakes=shakes, claspGap=clasp.gap, clasped=wGrip > 0.5, allow=[[figureA.name, figureB.name,
            "handR", "handR"]])
        poseA.contacts = contacts
        poseB.contacts = contacts
        return Obj(poseA=poseA, poseB=poseB, contacts=contacts)

    def pose(t=undefined, *_):
        return poseAtU(div(t, duration))
    def apply(t, *_):
        res = pose(t)
        figureA.applyPose(res.poseA)
        figureB.applyPose(res.poseB)
        return res

    return freeze_data(Obj(kind="handshake", duration=duration, shakes=shakes, meetPoint=freeze_data(meetPoint[:]),
        claspGap=clasp.gap, palmSep=clasp.palmSep, webSep=clasp.webSep, poseAtU=poseAtU, pose=pose, apply=apply))

def getCachedHandshakePlan(figureA, figureB, baseA, baseB, opts):
    mapA = _planCache.get(figureA)
    if not mapA:
        mapA = Map()
        _planCache.set(figureA, mapA)
    mapB = mapA.get(figureB)
    if not mapB:
        mapB = Map()
        mapA.set(figureB, mapB)

    key = join([fixed(baseA.root.x, 4), fixed(baseA.root.y if truthy(baseA.root.y) else 0, 4), fixed(baseA.root.z, 4),
        fixed(baseA.root.yaw or 0, 4), fixed(baseA.hips.dy, 4), fixed(baseB.root.x, 4),
        fixed(baseB.root.y if truthy(baseB.root.y) else 0, 4), fixed(baseB.root.z, 4), fixed(baseB.root.yaw or 0, 4),
        fixed(baseB.hips.dy, 4), fixed(HANDSHAKE_DEFAULTS.duration if nil(opts.duration) else opts.duration, 3),
        fixed(HANDSHAKE_DEFAULTS.shakes if nil(opts.shakes) else opts.shakes, 2),
        fixed(HANDSHAKE_DEFAULTS.shakeAmplitude if nil(opts.shakeAmplitude) else opts.shakeAmplitude, 4)], "|")

    plan = mapB.get(key)
    if not plan:
        plan = planHandshake(figureA, figureB, baseA, baseB, opts)
        if mapB.size > 32:
            mapB.clear()
        mapB.set(key, plan)
    return plan

def poseHandshake(figureA, figureB, baseA, baseB, u, opts=undefined):
    """Pure stateless handshake pose evaluator at normalized phase `u` in `[0, 1]`.
    Preserves exact boundary identity (`< 1e-9`) at `u <= 0` and `u >= 1`, never mutates base poses.
    """
    if opts is undefined:
        opts = Obj()
    plan = getCachedHandshakePlan(figureA, figureB, baseA, baseB, opts)
    return plan.poseAtU(u)

def applyHandshake(figureA, figureB, baseA, baseB, u, opts=undefined):
    """Evaluates and applies `poseHandshake` to both figures at normalized phase `u` in `[0, 1]`."""
    if opts is undefined:
        opts = Obj()
    res = poseHandshake(figureA, figureB, baseA, baseB, u, opts)
    figureA.applyPose(res.poseA)
    figureB.applyPose(res.poseB)
    return res

