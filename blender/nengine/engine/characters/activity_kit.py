# SPDX-License-Identifier: MIT
# Translated from src/characters/activity_kit.js. Do not edit.
"""NEngine Desk & Media Activity Choreography — Shared Kinematics, Frames & Hand Poses

Pure zero-GC utilities shared across the writing, typing, phone/tablet, reading, and
clicking/pointing controllers. Every function reads object contract anchors (`anchorsOf`)
and figure head/arm dimensions directly—never hardcoded prop heights or desk coordinates.
"""
import math
from ..js import (Float64Array, Obj, at, default, div, fields, freeze_data, get, length, nil, power, put, same, sign,
    truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, wrapAngle, pi, tau, DEG)
from ..kinematics.index import distributeSpine, evalBreathCycle
from ..library.anchors import anchorsOf, anchorPoint, anchorAxis
from .figures import RIG, clonePose, resolveHandShape
from .pose_schema import GAZE_LETS_GO, GAZE_FADE, clonePoseInto
from .hand_model import (HAND_FORM, createHandFrame, createHandPose, fingertipPadTo, readHandShape, solveHandFrame)

PI = pi
TAU = tau
HALF_PI = pi * 0.5
RAD = DEG

# ── Smooth C2 scalar profiles (never double-ease!) ───────────────────────────
def minJerk(u):
    """Minimum-jerk step 10u^3 - 15u^4 + 6u^5 in [0, 1]."""
    x = 0 if u <= 0 else 1 if u >= 1 else u
    return x * x * x * (10 + x * (6 * x - 15))

def minJerkWindow(x, a, b, c, d):
    """Smooth C2 window rising on [a, b] and falling on [c, d]."""
    if x <= a or x >= d:
        return 0
    if x < b:
        return minJerk((x - a) / max(1e-9, b - a))
    if x <= c:
        return 1
    return 1 - minJerk((x - c) / max(1e-9, d - c))

def smoothBell(u):
    """C2 bell sin^2(pi * u) in [0, 1], zero slope & zero value at both ends."""
    x = 0 if u <= 0 else 1 if u >= 1 else u
    s = math.sin(pi * x)
    return s * s

def softClamp(x, lim, *_):
    """Soft saturation clamp that stays C1 smooth up to `lim`."""
    cap = max(1e-5, abs(lim))
    knee = 0.8 * cap
    ax = abs(x)
    if ax <= knee:
        return x
    rem = cap - knee
    return sign(x) * (knee + rem * math.tanh(div(ax - knee, rem)))

# ── Verified activity hand shapes (all range- & overlap-checked across builds) ─
ACTIVITY_HAND_POSES = freeze_data(Obj(
# All five pads aligned cleanly above home row; thumb sits ready over spacebar with zero desk clip even on 11 mm laptops.
typingHome=createHandPose(Obj(thumb=[2, 4, 2, 6], index=[30.8, 40, 20], middle=[21.7, 48, 26], ring=[20.3, 46, 24],
    little=[28.7, 34, 18], arch=8, contact=[0, -0.047, 0.1169])), 
# Arched palm on the mouse hump: contact centred between index (left button) and middle
# (right button), thumb & ulnar fingers > 5 mm clear of desk at 1.89 m.
mouseGrip=createHandPose(Obj(thumb=[6, 4, 4, 8], index=[12, 22, 12, -2], middle=[9, 25, 14, 3], ring=[10, 22, 12, 6],
    little=[12, 20, 12, 10], arch=8, contact=[0.018, -0.0195, 0.078])), 
# Index shifts inward & curls down over the scroll wheel while palm & other digits hold steady.
mouseScroll=createHandPose(Obj(thumb=[6, 4, 4, 8], index=[20, 34, 20, -4], middle=[9, 25, 14, 4], ring=[10, 22, 12, 7],
    little=[12, 20, 12, 10], arch=8, contact=[0.018, -0.0195, 0.078])), 
# Two-handed lower-edge phone cradle: four fingers behind the back, thumb free over soft keys.
twoHandPhone=createHandPose(Obj(thumb=[16, 22, 18, 14], index=[18, 28, 16], middle=[22, 34, 18], ring=[26, 36, 18],
    little=[28, 34, 18], arch=6, contact=[0.004, -0.023, 0.080])), 
# Side-rail phone-call grip: thumb on near side rail, fingers flat-cupped on back & far rail
# so no digit protrudes past the front glass into the cheek or ear.
phoneCall=createHandPose(Obj(thumb=[4, -4, 4, 4], index=[6, 10, 6], middle=[7, 12, 6], ring=[8, 14, 6], little=[10, 14,
    6], arch=5, contact=[0.004, -0.0239, 0.080])), 
# Pointing index finger whose contact sits directly on the index fingertip pad.
tabletPoint=createHandPose(Obj(thumb=[20, 20, 16, 20], index=[10, 12, 8, 1], middle=[60, 82, 50], ring=[66, 80, 48],
    little=[70, 76, 46], arch=12, contact=[0.0328, -0.0253, 0.1404])), 
# Light thumb-index leaf-corner pinch for turning pages; middle/ring/little curl neatly behind
# and above the pinch slot so they stay clear of both the rising leaf and the desk surface.
pagePinch=createHandPose(Obj(thumb=[36, 18, 6, 6], index=[38, 42, 26, -4], middle=[54, 86, 54, 4], ring=[60, 86, 54, 6],
    little=[64, 82, 50, 8], arch=12, contact=[0.0227, -0.0497, 0.0954])), 
# Open soft fingertips smoothing a newly turned page.
pageSmooth=createHandPose(Obj(thumb=[2, 4, 4, 8], index=[14, 14, 8, 2], middle=[15, 15, 9, 0], ring=[17, 15, 9, 2],
    little=[20, 15, 8, 4], arch=5, contact=[0.008, -0.036, 0.135])), 
# Remote-control palm cradle with thumb ready over the keypad.
remoteHold=createHandPose(Obj(thumb=[14, 16, 18, 20], index=[34, 52, 32], middle=[40, 58, 36], ring=[44, 60, 36],
    little=[46, 56, 34], arch=10, contact=[0.004, -0.028, 0.078]))))

# ── Reusable module-level scratch (zero-GC hot path) ─────────────────────────
_mStageInv = T.Matrix4()
_mWork = T.Matrix4()
_mParentInv = T.Matrix4()
_vA = T.Vector3()
_vB = T.Vector3()
_vC = T.Vector3()
_vScl = T.Vector3()
_vOne = T.Vector3(1, 1, 1)
_qA = T.Quaternion()
_qB = T.Quaternion()
_euler = T.Euler(0, 0, 0, "XYZ")
_handFrame = createHandFrame(HAND_FORM)
_handJoints = Float64Array(21)
_handContact = [0, 0, 0]
_padRaw = Float64Array(3)
_spineOut = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), thoracic=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0),
    cervical=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), lumbarYawClamped=False)
_gazeDistOpts = freeze_data(Obj(gazeStabilize=0, pitchWeights=freeze_data([0.34, 0.66, 0]),
    yawWeights=freeze_data([0.12, 0.88, 0]), rollWeights=freeze_data([0.35, 0.65, 0]), cervicalCoupling=0))
_fkSpineLegacy = freeze_data(Obj(gazeStabilize=0, pitchWeights=freeze_data([0.42, 0.58, 0]),
    yawWeights=freeze_data([0.14, 0.86, 0]), rollWeights=freeze_data([0.35, 0.65, 0]), cervicalCoupling=0))
_fkEuler = T.Euler(0, 0, 0, "YXZ")
_fkQ0 = T.Quaternion()
_fkQ1 = T.Quaternion()
_fkQ2 = T.Quaternion()
_fkQ3 = T.Quaternion()
_fkQ4 = T.Quaternion()
_fkMRoot = T.Matrix4()
_fkMBody = T.Matrix4()
_fkMLocal = T.Matrix4()
_fkMHips = T.Matrix4()
_fkMLumb = T.Matrix4()
_fkMThor = T.Matrix4()
_fkMCerv = T.Matrix4()
_fkMHead = T.Matrix4()
_fkMTmp = T.Matrix4()
_fkPos = T.Vector3()
_fkScl = T.Vector3()
_fkZero = T.Vector3(0, 0, 0)
_fkSpineOut = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), thoracic=Obj(pitch=0, yaw=0, roll=0,
    phaseOffset=0), cervical=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), lumbarYawClamped=False)
_headFrameBuf = Obj(headStageMat=T.Matrix4(), headStageMatInv=T.Matrix4(), headPos=T.Vector3(), headQuat=T.Quaternion(),
    headForward=T.Vector3(), headUp=T.Vector3(), scale=1)
_breathOpts = Obj(rateHz=0.19, wristLock=True, scale=1)
# Zero-GC anatomical spine distributor matching `ik_spine_foot.js:distributeSpine` exactly.
LUMBAR_YAW_CAP = 8 * RAD

def distributeSpineZeroGC(pitch, yaw, roll, wP, wY, wR, out):
    lp = clamp(pitch * wP[0], -35 * RAD, 60 * RAD)
    tp = clamp(pitch * wP[1], -30 * RAD, 45 * RAD)
    cp = clamp(pitch * wP[2], -75 * RAD, 75 * RAD)
    rawLY = yaw * wY[0]
    ly = clamp(rawLY, -LUMBAR_YAW_CAP, LUMBAR_YAW_CAP)
    ov = rawLY - ly
    rawTY = yaw * wY[1] + ov * 0.43
    ty = clamp(rawTY, -35 * RAD, 35 * RAD)
    cy = clamp(yaw * wY[2] + ov * 0.57 + (rawTY - ty), -85 * RAD, 85 * RAD)
    lr = clamp(roll * wR[0], -30 * RAD, 30 * RAD)
    tr = clamp(roll * wR[1], -30 * RAD, 30 * RAD)
    cr = clamp(roll * wR[2], -45 * RAD, 45 * RAD)
    out.lumbar.pitch = lp
    out.lumbar.yaw = ly
    out.lumbar.roll = lr
    out.thoracic.pitch = tp
    out.thoracic.yaw = ty
    out.thoracic.roll = tr
    out.cervical.pitch = cp
    out.cervical.yaw = cy
    out.cervical.roll = cr
    return out

_breathOut = Obj(phase=0, breath=0, baseBreath=0, exertion=0, effectiveRateHz=0, chestExpansion=0, clavicleLift=0,
    thoracicPitch=0, shoulderRoll=0, headReadinessPitch=0, phrasePrepInhale=0, phraseExhaleProgress=0, wristLocked=True,
    wristOffsetX=0, wristOffsetY=0, wristOffsetZ=0, ikHandLockWeight=1)
SKULL_RX = 0.100
SKULL_RY = RIG.headR
SKULL_RZ = 0.110

_headPosArr = Float64Array(3)

# Pure Float64 YXZ Euler rotation of `_headPosArr` in-place (exact match to THREE.Euler 'YXZ').
def rotYXZInPlace(rx, ry, rz):
    x = _headPosArr[0]
    y = _headPosArr[1]
    z = _headPosArr[2]
    if rz:
        cz = math.cos(rz)
        sz = math.sin(rz)
        nx = x * cz - y * sz
        y = x * sz + y * cz
        x = nx
    if rx:
        cx = math.cos(rx)
        sx = math.sin(rx)
        ny = y * cx - z * sx
        z = y * sx + z * cx
        y = ny
    if ry:
        cy = math.cos(ry)
        sy = math.sin(ry)
        nx = x * cy + z * sy
        z = -x * sy + z * cy
        x = nx
    _headPosArr[0] = x
    _headPosArr[1] = y
    _headPosArr[2] = z

# Exact zero-GC head centre position in stage coordinates (matches `evalHeadStageFrameInto.headPos` to < 1e-14 m).
def evalHeadPosStage(figure, pose):
    s = figure.dims.scale
    r = pose.root
    h = pose.hips
    sp = pose.spine
    hd = pose.head
    dist = pose.spineDistribution or distributeSpineZeroGC(sp.pitch or 0, sp.yaw or 0, sp.roll or 0,
        _fkSpineLegacy.pitchWeights, _fkSpineLegacy.yawWeights, _fkSpineLegacy.rollWeights, _fkSpineOut)
    _headPosArr[0] = 0
    _headPosArr[1] = RIG.headFromCervicalY
    _headPosArr[2] = 0.004
    rotYXZInPlace((dist.cervical.pitch or 0) + (hd.pitch or 0) * 0.35, (dist.cervical.yaw or 0) + (hd.yaw or 0) * 0.35,
        (dist.cervical.roll or 0) + (hd.roll or 0) * 0.35)
    _headPosArr[1] += RIG.cervicalY
    _headPosArr[2] += 0.004
    rotYXZInPlace(dist.thoracic.pitch or 0, dist.thoracic.yaw or 0, dist.thoracic.roll or 0)
    _headPosArr[1] += RIG.lumbarY + div(pose.chestLift or 0, s)
    rotYXZInPlace(dist.lumbar.pitch or 0, dist.lumbar.yaw or 0, dist.lumbar.roll or 0)
    rotYXZInPlace(h.pitch or 0, h.yaw or 0, h.roll or 0)
    _headPosArr[0] = (_headPosArr[0] + div(h.dx or 0, s)) * s
    _headPosArr[1] = (_headPosArr[1] + div(h.dy or 0, s)) * s
    _headPosArr[2] = (_headPosArr[2] + div(h.dz or 0, s)) * s
    ry = r.yaw or 0
    if ry:
        cy = math.cos(ry)
        sy = math.sin(ry)
        x = _headPosArr[0]
        z = _headPosArr[2]
        _headPosArr[0] = x * cy + z * sy
        _headPosArr[2] = -x * sy + z * cy
    _headPosArr[0] += r.x if truthy(r.x) else 0
    _headPosArr[1] += r.y if truthy(r.y) else 0
    _headPosArr[2] += r.z if truthy(r.z) else 0
    return _headPosArr

# Zero-GC forward kinematics for the head stage frame (matches `lip_contact.js:evalHeadStageFrame`).
def evalHeadStageFrameInto(figure, pose, out=undefined):
    if out is undefined:
        out = _headFrameBuf
    s = figure.dims.scale
    r = pose.root
    h = pose.hips
    sp = pose.spine
    hd = pose.head

    _fkEuler.set(0, r.yaw or 0, 0, "YXZ")
    _fkQ0.setFromEuler(_fkEuler)
    _fkMRoot.compose(_fkPos.set(r.x if truthy(r.x) else 0, r.y if truthy(r.y) else 0, r.z if truthy(r.z) else 0), _fkQ0,
        _vOne)
    _fkMBody.compose(_fkZero, _fkQ1.identity(), _fkScl.set(s, s, s))
    _fkMLocal.multiplyMatrices(_fkMRoot, _fkMBody)

    _fkEuler.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ")
    _fkQ0.setFromEuler(_fkEuler)
    _fkMHips.compose(_fkPos.set(div(h.dx or 0, s), div(h.dy or 0, s), div(h.dz or 0, s)), _fkQ0, _vOne)

    dist = pose.spineDistribution or distributeSpineZeroGC(sp.pitch or 0, sp.yaw or 0, sp.roll or 0,
        _fkSpineLegacy.pitchWeights, _fkSpineLegacy.yawWeights, _fkSpineLegacy.rollWeights, _fkSpineOut)
    _fkEuler.set(dist.lumbar.pitch or 0, dist.lumbar.yaw or 0, dist.lumbar.roll or 0, "YXZ")
    _fkQ1.setFromEuler(_fkEuler)
    _fkMLumb.compose(_fkZero, _fkQ1, _vOne)

    _fkEuler.set(dist.thoracic.pitch or 0, dist.thoracic.yaw or 0, dist.thoracic.roll or 0, "YXZ")
    _fkQ2.setFromEuler(_fkEuler)
    _fkMThor.compose(_fkPos.set(0, RIG.lumbarY + div(pose.chestLift or 0, s), 0), _fkQ2, _vOne)

    _fkEuler.set((dist.cervical.pitch or 0) + (hd.pitch or 0) * 0.35, (dist.cervical.yaw or 0) + (hd.yaw or 0) * 0.35,
        (dist.cervical.roll or 0) + (hd.roll or 0) * 0.35, "YXZ")
    _fkQ3.setFromEuler(_fkEuler)
    _fkMCerv.compose(_fkPos.set(0, RIG.cervicalY, 0.004), _fkQ3, _vOne)

    _fkEuler.set((hd.pitch or 0) * 0.65, (hd.yaw or 0) * 0.65, (hd.roll or 0) * 0.65, "YXZ")
    _fkQ4.setFromEuler(_fkEuler)
    _fkMHead.compose(_fkPos.set(0, RIG.headFromCervicalY, 0.004), _fkQ4, _vOne)

    _fkMTmp.multiplyMatrices(_fkMHips, _fkMLumb)
    _fkMThor.premultiply(_fkMTmp)
    _fkMCerv.premultiply(_fkMThor)
    _fkMHead.premultiply(_fkMCerv)

    out.headStageMat.multiplyMatrices(_fkMLocal, _fkMHead)
    out.headStageMatInv.copy(out.headStageMat).invert()
    out.headStageMat.decompose(out.headPos, out.headQuat, _fkScl)
    out.headQuat.normalize()
    out.headForward.set(0, 0, 1).applyQuaternion(out.headQuat).normalize()
    out.headUp.set(0, 1, 0).applyQuaternion(out.headQuat).normalize()
    out.scale = s
    return out

def skullClearanceVec(v, headFrame):
    _vC.copy(v).applyMatrix4(headFrame.headStageMatInv)
    ux = _vC.x / SKULL_RX
    uy = div(_vC.y, SKULL_RY)
    uz = _vC.z / SKULL_RZ
    q = math.sqrt(ux * ux + uy * uy + uz * uz)
    if q < 1e-9:
        return -min(SKULL_RX, SKULL_RY, SKULL_RZ) * headFrame.scale
    gx = _vC.x / (SKULL_RX * SKULL_RX)
    gy = div(_vC.y, SKULL_RY * SKULL_RY)
    gz = _vC.z / (SKULL_RZ * SKULL_RZ)
    return q * (q - 1) / max(1e-9, math.sqrt(gx * gx + gy * gy + gz * gz)) * headFrame.scale

def isArticulated(figure):
    """True when `figure` uses the five-digit articulated hand rig."""
    return bool(get(get(get(get(figure, "arms"), 0), "rig"), "articulated"))

def cloneBasePose(base, out=undefined):
    """Copies `base` into pre-allocated `out` with strictly 0 heap allocations, or clones fresh."""
    if out is undefined:
        out = None
    if not out:
        return clonePose(base)
    pool = out._pool or None
    pr = base.root
    out.root.x = pr.x if truthy(pr.x) else 0
    out.root.y = pr.y if truthy(pr.y) else 0
    out.root.z = pr.z if truthy(pr.z) else 0
    out.root.yaw = pr.yaw or 0
    ph = base.hips
    out.hips.dx = ph.dx or 0
    out.hips.dy = ph.dy or 0
    out.hips.dz = ph.dz or 0
    out.hips.pitch = ph.pitch or 0
    out.hips.yaw = ph.yaw or 0
    out.hips.roll = ph.roll or 0
    ps = base.spine
    out.spine.pitch = ps.pitch or 0
    out.spine.yaw = ps.yaw or 0
    out.spine.roll = ps.roll or 0
    phd = base.head
    out.head.pitch = phd.pitch or 0
    out.head.yaw = phd.yaw or 0
    out.head.roll = phd.roll or 0
    out.chestLift = base.chestLift or 0
    out.shoulderBreath = base.shoulderBreath or 0
    out.wristLocked = bool(base.wristLocked)
    out.gripTargets = default(base.gripTargets, None)
    out.shoulders = None
    if base.spineDistribution:
        sd = base.spineDistribution
        dst = pool.spineDistribution if pool else out.spineDistribution
        if dst:
            dst.lumbar.pitch = sd.lumbar.pitch or 0
            dst.lumbar.yaw = sd.lumbar.yaw or 0
            dst.lumbar.roll = sd.lumbar.roll or 0
            dst.thoracic.pitch = sd.thoracic.pitch or 0
            dst.thoracic.yaw = sd.thoracic.yaw or 0
            dst.thoracic.roll = sd.thoracic.roll or 0
            dst.cervical.pitch = sd.cervical.pitch or 0
            dst.cervical.yaw = sd.cervical.yaw or 0
            dst.cervical.roll = sd.cervical.roll or 0
            out.spineDistribution = dst
        else:
            out.spineDistribution = None
    else:
        out.spineDistribution = None
    out.garmentLag = None
    for i in range(2):
        sf = base.feet[i]
        df = out.feet[i]
        put(df.pos, 0, sf.pos[0])
        put(df.pos, 1, sf.pos[1])
        put(df.pos, 2, sf.pos[2])
        df.yaw = sf.yaw or 0
        df.pitch = sf.pitch or 0
        df.planted = sf.planted is not False
        df.rocker = default(sf.rocker, 2)
        if truthy(sf.anklePos):
            da = (pool.anklePos if truthy(pool.anklePos)
                else pool.feetAnklePos)[i] if pool else df.anklePos if truthy(df.anklePos) else [0, 0, 0]
            da[0] = sf.anklePos[0]
            da[1] = sf.anklePos[1]
            da[2] = sf.anklePos[2]
            df.anklePos = da
        else:
            df.anklePos = None
        sh = base.hands[i]
        dh = out.hands[i]
        put(dh.pos, 0, sh.pos[0])
        put(dh.pos, 1, sh.pos[1])
        put(dh.pos, 2, sh.pos[2])
        if truthy(sh.quat):
            dq = dh._qBuf or ((pool.handQuat or pool.handsQuat)[i] if pool else dh.quat if truthy(dh.quat) else [0, 0,
                0, 1])
            dq[0] = sh.quat[0]
            dq[1] = sh.quat[1]
            dq[2] = sh.quat[2]
            dq[3] = sh.quat[3]
            dh.quat = dq
        else:
            dh.quat = None
        dh.hold = sh.hold or 0
        dh.swivel = sh.swivel or 0
        dh.roll = sh.roll or 0
        dh.elbowCarry = sh.elbowCarry or 0
        dh.elbowSpread = sh.elbowSpread or 0
        dh.floor = default(sh.floor, None)
        dh.softZone = default(sh.softZone, None)
        dh.shape = default(sh.shape, None)
        dh.grip = default(sh.grip, None)
    return out

def setPropHeld(prop, held):
    """Marks a prop's `held` collision flag cleanly without allocating."""
    if get(get(get(prop, "userData"), "nx"), "prop"):
        prop.userData.nx.prop.held = bool(held)

def deskElbowFloor(deskTopY, scale):
    """Consistent desk elbow clearance height in stage metres."""
    return None if nil(deskTopY) else deskTopY + 0.034 * scale

def setHandPos(handState, x, y, z):
    """Writes a stage-space point into `pose.hands[hand].pos` without replacing the array."""
    p = handState.pos
    p[0] = x
    p[1] = y
    p[2] = z

def setHandQuat(handState, q, hold=1):
    """Writes a stage-space quaternion into `pose.hands[hand].quat` (reusing `_qBuf` if present)."""
    buf = handState._qBuf
    if not truthy(buf):
        buf = handState.quat if truthy(handState.quat) and length(handState.quat) == 4 else [0, 0, 0, 1]
        handState._qBuf = buf
    buf[0] = q.x
    buf[1] = q.y
    buf[2] = q.z
    buf[3] = q.w
    handState.quat = buf
    handState.hold = hold

# ── Stage / world transforms & contract anchor reading (zero-GC) ─────────────
def worldToStage(stage, worldPos, out=undefined):
    """Transforms a world-space point into `stage` local space (identity if `stage` is null)."""
    if out is undefined:
        out = T.Vector3()
    out.copy(worldPos)
    if not stage:
        return out
    stage.updateWorldMatrix(True, False)
    return out.applyMatrix4(_mStageInv.copy(stage.matrixWorld).invert())

def worldDirToStage(stage, worldDir, out=undefined):
    """Transforms a world-space unit direction into `stage` local space."""
    if out is undefined:
        out = T.Vector3()
    out.copy(worldDir)
    if not stage:
        return out.normalize()
    stage.updateWorldMatrix(True, False)
    return out.transformDirection(_mStageInv.copy(stage.matrixWorld).invert()).normalize()

def nodeToStage(stage, node, out=undefined):
    """Reads an Object3D's world position directly into stage coordinates."""
    if out is undefined:
        out = T.Vector3()
    node.updateWorldMatrix(True, False)
    out.setFromMatrixPosition(node.matrixWorld)
    return worldToStage(stage, out, out)

def createStageFrame():
    """Allocates a reusable stage-frame holder `{ origin, x, y, z }`."""
    return Obj(origin=T.Vector3(), x=T.Vector3(1, 0, 0), y=T.Vector3(0, 1, 0), z=T.Vector3(0, 0, 1))

def anchorStageFrame(frame, stage, out=undefined):
    """Extracts a contract anchor's `{ origin, x, y, z }` in `stage` space with zero allocations.
    Works for `page`, `keyPlane`, `screen`, `grips[i]`, `handle[i]`, etc.
    """
    if out is undefined:
        out = createStageFrame()
    frame.node.updateWorldMatrix(True, False)
    anchorPoint(frame, out.origin)
    anchorAxis(frame, "x", out.x)
    anchorAxis(frame, "y", out.y)
    anchorAxis(frame, "z", out.z)
    if stage:
        stage.updateWorldMatrix(True, False)
        _mStageInv.copy(stage.matrixWorld).invert()
        out.origin.applyMatrix4(_mStageInv)
        out.x.transformDirection(_mStageInv).normalize()
        out.y.transformDirection(_mStageInv).normalize()
        out.z.transformDirection(_mStageInv).normalize()
    return out

def nodeStageFrame(node, stage, out=undefined):
    """Extracts an Object3D node's local origin & unit axes in `stage` space (zero allocations)."""
    if out is undefined:
        out = createStageFrame()
    node.updateWorldMatrix(True, False)
    _mWork.copy(node.matrixWorld)
    if stage:
        stage.updateWorldMatrix(True, False)
        _mWork.premultiply(_mStageInv.copy(stage.matrixWorld).invert())
    out.origin.setFromMatrixPosition(_mWork)
    out.x.setFromMatrixColumn(_mWork, 0).normalize()
    out.y.setFromMatrixColumn(_mWork, 1).normalize()
    out.z.setFromMatrixColumn(_mWork, 2).normalize()
    return out

def localOffsetInProp(prop, anchorNode, out=undefined):
    """Computes the exact local-space offset of a descendant `anchorNode` relative to `prop`
    (including intermediate transforms and `prop.scale`), eliminating any hard-coded heights.
    """
    if out is undefined:
        out = T.Vector3()
    out.set(0, 0, 0)
    if not prop or not anchorNode or anchorNode == prop:
        return out
    o = anchorNode
    while o and o != prop:
        o.updateMatrix()
        out.applyMatrix4(o.matrix)
        o = o.parent
    out.multiply(prop.scale)
    return out

def setPropStageTransform(prop, stage, pos, quat):
    """Places `prop` at a stage-frame position and orientation without allocations."""
    _mWork.compose(pos, quat, prop.scale)
    if stage:
        stage.updateWorldMatrix(True, False)
        _mWork.premultiply(stage.matrixWorld)
    if prop.parent:
        prop.parent.updateWorldMatrix(True, False)
        _mWork.premultiply(_mParentInv.copy(prop.parent.matrixWorld).invert())
    _mWork.decompose(prop.position, prop.quaternion, _vScl)
    prop.updateMatrix()
    prop.updateWorldMatrix(False, True)
    return prop

def alignPropAnchor(prop, anchorNode, stage, stagePoint, stageQuat):
    """Places `prop` so its descendant `anchorNode` lands at exact `stagePoint` with `prop`
    oriented by `stageQuat` (zero-GC, zero hard-coded offsets).
    """
    localOffsetInProp(prop, anchorNode, _vA)
    _vA.applyQuaternion(stageQuat)
    _vB.copy(stagePoint).sub(_vA)
    return setPropStageTransform(prop, stage, _vB, stageQuat)

def handQuatFromAxes(xAxis, yAxis, zAxis, out=undefined):
    """Builds a right-handed quaternion from orthogonal stage-space hand axes (X, Y, Z)."""
    if out is undefined:
        out = T.Quaternion()
    _mWork.makeBasis(xAxis, yAxis, zAxis)
    return out.setFromRotationMatrix(_mWork)

def handQuatFromDorsalAndFingers(dorsal, fingers, out=undefined):
    """Builds a right-handed hand quaternion from desired dorsal normal `dorsal` (+Y of hand)
    and finger direction `fingers` (+Z of hand), orthogonalizing cleanly.
    """
    if out is undefined:
        out = T.Quaternion()
    _vB.copy(dorsal).normalize()
    _vC.copy(fingers).addScaledVector(_vB, -fingers.dot(_vB))
    if _vC.lengthSq() < 1e-9:
        _vC.set(0, 0, 1).addScaledVector(_vB, -_vB.z)
    _vC.normalize()
    _vA.crossVectors(_vB, _vC).normalize()
    _mWork.makeBasis(_vA, _vB, _vC)
    return out.setFromRotationMatrix(_mWork)

# ── Articulated fingertip pad queries & exact pad placement ──────────────────
def shapePadOffsetStage(shape, digit, handQuat, figure, hand, out=undefined):
    """Computes the stage-space offset vector FROM `shape.contact` TO fingertip `digit`'s pad
    (0 = thumb .. 4 = little), accounting for `figure.scale`, left-hand mirroring, wrist angles,
    and `handQuat`. Lets controllers land any exact fingertip pad on a key, button, or screen!
    """
    if out is undefined:
        out = T.Vector3()
    s = figure.dims.scale
    side = 1 if hand else -1
    mirror = -side
    shp = resolveHandShape(shape)
    readHandShape(shp, _handJoints, _handContact)
    form = get(get(get(figure.arms, hand), "rig"), "form") or HAND_FORM
    frame = _handFrame if form == _handFrame.form else createHandFrame(form)
    solveHandFrame(_handJoints, frame)
    fingertipPadTo(frame, digit, _padRaw)
    _vA.set(mirror * (_padRaw[0] - _handContact[0]), _padRaw[1] - _handContact[1], _padRaw[2] - _handContact[2])
    if shp.wristPitch or shp.wristYaw:
        _euler.set(shp.wristPitch or 0, -side * (shp.wristYaw or 0), 0, "XYZ")
        _vA.applyEuler(_euler)
    return out.copy(_vA).multiplyScalar(s).applyQuaternion(handQuat)

def padWorldOf(figure, hand, digit, out=undefined):
    """Returns the actual solved world-space fingertip pad of `digit` (0..4) after `figure.applyPose`,
    or falls back cleanly to the mitt contact point for default mitt figures.
    """
    if out is undefined:
        out = T.Vector3()
    rig = figure.arms[hand].rig
    get(rig, "root").updateWorldMatrix(True, False)
    if get(rig, "articulated") and callable(get(rig, "padPoint")):
        rig.padPoint(digit, out)
        return get(rig, "root").localToWorld(out)
    g = (get(rig, "contact") if truthy(get(rig, "contact")) else get(get(rig, "shape"), "grasp")) or [0, -0.02, 0.066]
    return get(rig, "root").localToWorld(out.set(g[0], g[1], g[2]))

def padStageOf(figure, hand, digit, out=undefined):
    """Returns the actual solved stage-space fingertip pad of `digit` (0..4)."""
    if out is undefined:
        out = T.Vector3()
    padWorldOf(figure, hand, digit, out)
    return worldToStage(figure.root.parent, out, out)

# ── Head, ear clearance & gaze helpers ───────────────────────────────────────
# Exact ear anchor on the skull ellipsoid (matches `figures.js` `K.egg(0,0,0, 0.100, 0.136, 0.110)`).
EAR_LOCAL_X = 0.100
EAR_LOCAL_Y = -0.010
EAR_LOCAL_Z = -0.006

def evalHeadEarFrame(figure, pose, hand, out=None):
    """Computes the figure's ear surface point, outward ear normal, cheek tangent (toward jaw/mouth),
    and head frame in stage coordinates for `hand` (0 = right ear, 1 = left ear).
    """
    headFrame = evalHeadStageFrameInto(figure, pose, _headFrameBuf)
    side = 1 if hand else -1
    res = out or Obj(headFrame=None, earPoint=T.Vector3(), earNormal=T.Vector3(), cheekDown=T.Vector3(),
        headForward=T.Vector3(), headUp=T.Vector3(), scale=1)
    res.headFrame = headFrame
    res.scale = headFrame.scale
    res.earPoint.set(side * EAR_LOCAL_X, EAR_LOCAL_Y, EAR_LOCAL_Z).applyMatrix4(headFrame.headStageMat)
    res.earNormal.set(side, 0, 0).applyQuaternion(headFrame.headQuat).normalize()
    res.headForward.copy(headFrame.headForward)
    res.headUp.copy(headFrame.headUp)
    # Vector along the cheek from ear toward mouth/jaw (~30 deg forward from straight down).
    res.cheekDown.copy(headFrame.headForward).multiplyScalar(0.54).addScaledVector(headFrame.headUp, -0.84).normalize()
    return res

def enforceSkullClearance(stagePos, stageQuat, halfW, halfH, halfT, earFrame, minGap=0.004):
    """Pushes a handheld object's `stagePos` outward along `earNormal` until every corner of its
    local bounding box (`halfW, halfH, halfT` in device space) clears the skull ellipsoid by `minGap`.
    """
    headFrame, earNormal = earFrame.headFrame, earFrame.earNormal
    maxDeficit = 0
    for sx in range(-1, 1 + 1, 2):
        for sy in range(-1, 1 + 1, 2):
            for sz in range(-1, 1 + 1, 2):
                _vA.set(sx * halfW, sy * halfH, sz * halfT).applyQuaternion(stageQuat).add(stagePos)
                c = skullClearanceVec(_vA, headFrame)
                if minGap - c > maxDeficit:
                    maxDeficit = minGap - c
    if maxDeficit > 0:
        stagePos.addScaledVector(earNormal, maxDeficit)
    return maxDeficit

def applyGazeToward(figure, pose, stageTarget, opts=None):
    """Applies smooth coupled cervical-thoracic gaze tracking in-place on `pose` toward `stageTarget`.
    Respects White & Panjabi lumbar yaw cap (+/-8 deg) and stays well inside `MOTION_LIMITS`.
    """
    w = clamp(default(get(opts, "weight"), 1), 0, 1)
    if w <= 0 or not stageTarget:
        return pose
    maxYaw = default(get(opts, "maxYaw"), 0.68)
    maxPitch = default(get(opts, "maxPitch"), 0.62)
    thoraxShare = default(get(opts, "thoraxShare"), 0.20)
    pitchBias = default(get(opts, "pitchBias"), 0)
    yawBias = default(get(opts, "yawBias"), 0)
    rollBias = default(get(opts, "rollBias"), 0)
    headPos = evalHeadPosStage(figure, pose)
    dx = stageTarget.x - headPos[0]
    dy = stageTarget.y - headPos[1]
    dz = stageTarget.z - headPos[2]
    horiz = math.sqrt(dx * dx + dz * dz)
    distSq = dx * dx + dy * dy + dz * dz
    if distSq < 1e-12:
        return pose

    r = pose.root
    bodyYaw = (r.yaw or 0) + (pose.hips.yaw or 0)
    relYaw = wrapAngle(math.atan2(dx, dz) - bodyYaw)
    sn = math.sin(bodyYaw)
    cs = math.cos(bodyYaw)
    localZ = dx * sn + dz * cs
    localX = dx * cs - dz * sn
    # Let go smoothly in 3D between 95 deg and 135 deg from hip forward so targets behind or straight over/under never snap head or ribs.
    coneAngle = math.atan2(math.hypot(localX, dy), localZ)
    ahead = 1 - minJerk(div(coneAngle - GAZE_LETS_GO, GAZE_FADE))
    weight = w * ahead
    if weight <= 0:
        return pose
    dist = math.sqrt(distSq)
    # Keep horizontal azimuth untouched within 95 deg up to 60 deg elevation (horiz/dist >= 0.5); near the vertical pole or behind, blend into the smooth sagittal angle.
    keepAz = minJerk((div(horiz, dist) - 0.25) / 0.25) * (1 - minJerk(div(abs(relYaw) - GAZE_LETS_GO, GAZE_FADE)))
    rawYaw = relYaw + yawBias
    if keepAz < 1:
        smoothYaw = math.atan2(localX, math.hypot(localZ, dy))
        rawYaw = smoothYaw + (relYaw - smoothYaw) * keepAz + yawBias
    rawPitch = math.atan2(-float(dy), max(1e-4, horiz)) - (pose.hips.pitch or 0) + pitchBias

    clampedYaw = softClamp(rawYaw, clamp(maxYaw, 0.05, 1.15))
    clampedPitch = softClamp(rawPitch, clamp(maxPitch, 0.05, 0.78))

    baseSpineYaw = pose.spine.yaw or 0
    baseSpinePitch = pose.spine.pitch or 0
    baseHeadYaw = pose.head.yaw or 0
    baseHeadPitch = pose.head.pitch or 0

    deltaYaw = wrapAngle(clampedYaw - (baseSpineYaw + baseHeadYaw))
    deltaPitch = clampedPitch - (baseSpinePitch + baseHeadPitch)

    tShare = clamp(thoraxShare, 0, 0.45)
    addSpineYaw = clamp(deltaYaw * tShare, -0.35, 0.35)
    addHeadYaw = deltaYaw - addSpineYaw
    addSpinePitch = clamp(deltaPitch * (tShare * 0.38), -0.22, 0.22)
    addHeadPitch = deltaPitch - addSpinePitch

    pose.spine.yaw = baseSpineYaw + addSpineYaw * weight
    pose.spine.pitch = baseSpinePitch + addSpinePitch * weight
    pose.head.yaw = baseHeadYaw + addHeadYaw * weight
    pose.head.pitch = baseHeadPitch + addHeadPitch * weight
    pose.head.roll = (pose.head.roll or 0) + (clamp(addHeadYaw * 0.05, -0.07, 0.07) + rollBias) * weight

    distributeSpineZeroGC(pose.spine.pitch, pose.spine.yaw, pose.spine.roll or 0, _gazeDistOpts.pitchWeights,
        _gazeDistOpts.yawWeights, _gazeDistOpts.rollWeights, _spineOut)
    sd = pose._sdBuf or get(pose._pool, "spineDistribution") or pose.spineDistribution
    if not sd:
        sd = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0, yaw=0, roll=0), cervical=Obj(pitch=0, yaw=0,
            roll=0))
        pose._sdBuf = sd
    if ahead < 1:
        baseSd = pose.spineDistribution or distributeSpineZeroGC(baseSpinePitch, baseSpineYaw, pose.spine.roll or 0,
            _fkSpineLegacy.pitchWeights, _fkSpineLegacy.yawWeights, _fkSpineLegacy.rollWeights, _fkSpineOut)
        sd.lumbar.pitch = baseSd.lumbar.pitch + (_spineOut.lumbar.pitch - baseSd.lumbar.pitch) * ahead
        sd.lumbar.yaw = baseSd.lumbar.yaw + (_spineOut.lumbar.yaw - baseSd.lumbar.yaw) * ahead
        sd.lumbar.roll = baseSd.lumbar.roll + (_spineOut.lumbar.roll - baseSd.lumbar.roll) * ahead
        sd.thoracic.pitch = baseSd.thoracic.pitch + (_spineOut.thoracic.pitch - baseSd.thoracic.pitch) * ahead
        sd.thoracic.yaw = baseSd.thoracic.yaw + (_spineOut.thoracic.yaw - baseSd.thoracic.yaw) * ahead
        sd.thoracic.roll = baseSd.thoracic.roll + (_spineOut.thoracic.roll - baseSd.thoracic.roll) * ahead
        sd.cervical.pitch = baseSd.cervical.pitch + (_spineOut.cervical.pitch - baseSd.cervical.pitch) * ahead
        sd.cervical.yaw = baseSd.cervical.yaw + (_spineOut.cervical.yaw - baseSd.cervical.yaw) * ahead
        sd.cervical.roll = baseSd.cervical.roll + (_spineOut.cervical.roll - baseSd.cervical.roll) * ahead
    else:
        sd.lumbar.pitch = _spineOut.lumbar.pitch
        sd.lumbar.yaw = _spineOut.lumbar.yaw
        sd.lumbar.roll = _spineOut.lumbar.roll
        sd.thoracic.pitch = _spineOut.thoracic.pitch
        sd.thoracic.yaw = _spineOut.thoracic.yaw
        sd.thoracic.roll = _spineOut.thoracic.roll
        sd.cervical.pitch = _spineOut.cervical.pitch
        sd.cervical.yaw = _spineOut.cervical.yaw
        sd.cervical.roll = _spineOut.cervical.roll
    pose.spineDistribution = sd
    return pose

def applyReachLean(figure, pose, hand, targetStage, engage=1, maxLean=0.34):
    """Adds gentle forward trunk pitch if `targetStage` lies close to the figure's arm reach limit
    (keeps 1.55 m figures comfortable at full-size desks with zero IK residual).
    """
    s = figure.dims.scale
    side = 1 if hand else -1
    r = pose.root
    sn = math.sin(r.yaw or 0)
    cs = math.cos(r.yaw or 0)
    sx = side * figure.dims.shoulderX
    sy = (pose.hips.dy or 0) + RIG.shoulderY * s
    sz = pose.hips.dz or 0
    shX = r.x + sx * cs + sz * sn
    shY = (r.y if truthy(r.y) else 0) + sy
    shZ = r.z - sx * sn + sz * cs
    ddx = targetStage.x - shX
    ddy = targetStage.y - shY
    ddz = targetStage.z - shZ
    dist = math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz)
    excess = dist - 0.86 * figure.dims.armReach
    if excess <= 0:
        return 0
    lean = clamp(div(1.35 * excess, 0.46 * s), 0, maxLean) * clamp(engage, 0, 1)
    pose.spine.pitch = (pose.spine.pitch or 0) + lean
    pose.head.pitch = (pose.head.pitch or 0) - 0.45 * lean
    return lean

def applyDeskBreath(figure, pose, t, opts=None):
    """Layers calm desk/activity breathing in-place on `pose` (wrist-locked when grounded).
    Matches `evalBreathCycle` asymmetric respiratory waveform with zero heap allocations.
    """
    rateHz = max(0.05, default(get(opts, "rateHz"), 0.19))
    wristLock = opts.wristLock is not False if opts else True
    weight = default(get(opts, "weight"), 1)
    raw = rateHz * t
    phase = raw - math.floor(raw)
    if phase < 0:
        phase += 1
    sn = math.sin(pi * power(phase, 0.78))
    breath = sn * sn
    s = figure.dims.scale
    pose.chestLift = (pose.chestLift or 0) + 0.0025 * s * breath * weight
    pose.spine.pitch = (pose.spine.pitch or 0) - 0.018 * breath * 0.3 * weight
    if wristLock:
        pose.wristLocked = True
    return breath

def applyStandingSway(figure, pose, t, opts=undefined):
    """Layers subtle natural standing weight shifts with pinned feet (zero foot slip) for standing
    reading or standing phone use.
    """
    amp, period = fields(opts, amp=0.6, period=14)
    s = figure.dims.scale
    w = div(tau, period) * t
    sway = (math.sin(w) * 0.65 + math.sin(w * 0.618 + 1.1) * 0.35) * amp
    lateral = 0.022 * s * sway
    roll = 0.020 * sway
    pose.hips.dx = (pose.hips.dx or 0) + lateral
    pose.hips.dy = (pose.hips.dy or 0) - 0.004 * s * sway * sway
    pose.hips.roll = (pose.hips.roll or 0) + roll
    pose.spine.roll = (pose.spine.roll or 0) - 0.78 * roll
    pose.head.roll = (pose.head.roll or 0) - 0.22 * roll

def findGripAnchor(obj, name=None, fallbackIndex=0):
    """Finds the named grip anchor on `obj`, falling back to `grips[fallbackIndex]`."""
    grips = get(anchorsOf(obj), "grips")
    if not truthy(grips) or not len(grips):
        return None
    if name:
        match = next((g for g in grips if same(g.name, name)), undefined)
        if match:
            return match
    return at(grips, min(fallbackIndex, len(grips) - 1))

def figureBasis(pose, outForward, outRight):
    """Resolves the figure's root-local forward and right unit vectors in stage space."""
    yaw = pose.root.yaw or 0
    sn = math.sin(yaw)
    cs = math.cos(yaw)
    outForward.set(sn, 0, cs)
    # In NEngine figure space, +X_local is LEFT and -X_local is RIGHT!
    outRight.set(-cs, 0, sn)

