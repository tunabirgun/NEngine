# SPDX-License-Identifier: MIT
# Translated from src/characters/lip_contact.js. Do not edit.
"""NEngine Lip Contact — head frame, skull clearance and the rim pivot shared by every sip.

A vessel is drunk from by resting its near rim on the lower lip and turning it about that rim
toward the face. `poseDrinkSequence` and `poseCupSip` both use `pivotRimAtLip`.
"""
import math
from ..js import Obj, div, fields, freeze_data, truthy, undefined
from ..core import three as T
from ..kinematics.index import distributeSpine
from .figures import RIG

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)
_one = V(1, 1, 1)
_zero = V(0, 0, 0)
_xAxis = V(1, 0, 0)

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
_fkPos = V()
_fkScale = V()
_fkSpineOut = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), thoracic=Obj(pitch=0, yaw=0, roll=0,
    phaseOffset=0), cervical=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), lumbarYawClamped=False)
_fkSpineLegacy = Obj(gazeStabilize=0, pitchWeights=[0.42, 0.58, 0.0], yawWeights=[0.14, 0.86, 0.0], rollWeights=[0.35,
    0.65, 0.0], cervicalCoupling=0)

# Skull ellipsoid semi-axes in head-local unscaled body space (matches figures.js `K.egg(head, skin, 0, 0, 0, 0.1, RIG.headR, 0.11)`).
SKULL_RX = 0.100
SKULL_RY = RIG.headR  # 0.136
SKULL_RZ = 0.110
LOWER_LIP_LOCAL = freeze_data([0, -0.055, 0.101])  # (0, -0.055, 0.101) * s in stage metres

def evalHeadStageFrame(figure, pose):
    """Pure side-effect-free FK for the head stage matrix, orientation quaternion, and
    lower-lip anchor, matching `figures.js:applyPose` identically.
    """
    s = figure.dims.scale
    r = pose.root
    h = pose.hips
    sp = pose.spine
    hd = pose.head

    _fkEuler.set(0, r.yaw or 0, 0, "YXZ")
    _fkQ0.setFromEuler(_fkEuler)
    _fkMRoot.compose(_fkPos.set(r.x if truthy(r.x) else 0, r.y if truthy(r.y) else 0, r.z if truthy(r.z) else 0), _fkQ0,
        _one)
    _fkMBody.compose(_zero, _fkQ1.identity(), _fkScale.set(s, s, s))
    _fkMLocal.multiplyMatrices(_fkMRoot, _fkMBody)

    _fkEuler.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ")
    _fkQ0.setFromEuler(_fkEuler)
    _fkMHips.compose(_fkPos.set(div(h.dx or 0, s), div(h.dy or 0, s), div(h.dz or 0, s)), _fkQ0, _one)

    dist = pose.spineDistribution or distributeSpine(sp.pitch or 0, sp.yaw or 0, sp.roll or 0, _fkSpineLegacy,
        _fkSpineOut)
    _fkEuler.set(dist.lumbar.pitch or 0, dist.lumbar.yaw or 0, dist.lumbar.roll or 0, "YXZ")
    _fkQ1.setFromEuler(_fkEuler)
    _fkMLumb.compose(_zero, _fkQ1, _one)

    _fkEuler.set(dist.thoracic.pitch or 0, dist.thoracic.yaw or 0, dist.thoracic.roll or 0, "YXZ")
    _fkQ2.setFromEuler(_fkEuler)
    _fkMThor.compose(_fkPos.set(0, RIG.lumbarY + div(pose.chestLift or 0, s), 0), _fkQ2, _one)

    _fkEuler.set((dist.cervical.pitch or 0) + (hd.pitch or 0) * 0.35, (dist.cervical.yaw or 0) + (hd.yaw or 0) * 0.35,
        (dist.cervical.roll or 0) + (hd.roll or 0) * 0.35, "YXZ")
    _fkQ3.setFromEuler(_fkEuler)
    _fkMCerv.compose(_fkPos.set(0, RIG.cervicalY, 0.004), _fkQ3, _one)

    _fkEuler.set((hd.pitch or 0) * 0.65, (hd.yaw or 0) * 0.65, (hd.roll or 0) * 0.65, "YXZ")
    _fkQ4.setFromEuler(_fkEuler)
    _fkMHead.compose(_fkPos.set(0, RIG.headFromCervicalY, 0.004), _fkQ4, _one)

    _fkMTmp.multiplyMatrices(_fkMHips, _fkMLumb)
    _fkMThor.premultiply(_fkMTmp)
    _fkMCerv.premultiply(_fkMThor)
    _fkMHead.premultiply(_fkMCerv)

    headStageMat = T.Matrix4().multiplyMatrices(_fkMLocal, _fkMHead)
    headStageMatInv = headStageMat.clone().invert()
    headPos = V()
    headQuat = T.Quaternion()
    headScale = V()
    headStageMat.decompose(headPos, headQuat, headScale)
    headQuat.normalize()

    lipStage = V(LOWER_LIP_LOCAL[0], LOWER_LIP_LOCAL[1], LOWER_LIP_LOCAL[2]).applyMatrix4(headStageMat)
    headForward = V(0, 0, 1).applyQuaternion(headQuat).normalize()
    headUp = V(0, 1, 0).applyQuaternion(headQuat).normalize()

    return Obj(headStageMat=headStageMat, headStageMatInv=headStageMatInv, headPos=headPos, headQuat=headQuat,
        lipStage=lipStage, headForward=headForward, headUp=headUp, scale=s)

def skullEllipsoidClearance(stagePoint, headFrame):
    """Signed Euclidean clearance (in metres) of a stage point outside the figure's skull ellipsoid.
    Positive = outside skull, 0 = on surface, negative = penetrating skull.
    """
    lp = V(stagePoint[0], stagePoint[1], stagePoint[2]).applyMatrix4(headFrame.headStageMatInv)
    ux = lp.x / SKULL_RX
    uy = div(lp.y, SKULL_RY)
    uz = lp.z / SKULL_RZ
    q = math.hypot(ux, uy, uz)
    if q < 1e-9:
        return -min(SKULL_RX, SKULL_RY, SKULL_RZ) * headFrame.scale
    gx = lp.x / (SKULL_RX * SKULL_RX)
    gy = div(lp.y, SKULL_RY * SKULL_RY)
    gz = lp.z / (SKULL_RZ * SKULL_RZ)
    gradNorm = math.hypot(gx, gy, gz)
    return q * (q - 1) / max(1e-9, gradNorm) * headFrame.scale

def pivotRimAtLip(headFrame, opts):
    """Pose of an upright-symmetric vessel whose near rim rests on the lower lip.

    @param {object} headFrame - from `evalHeadStageFrame`
    @param {object} opts
    - `qUpright`: upright vessel orientation facing the drinker's way (its -Z rim meets the lip)
    - `follow`: 0 keeps the vessel upright, 1 turns it with the head
    - `tilt`: further turn about the rim toward the face, in radians
    - `rimY`, `rimRadius`: rim height above the base and outer rim radius; `gap`: skin clearance
    Returns `{ basePos, quat, nearRim, farRim }`; the far rim stays at least 6 mm outside the skull.
    """
    qUpright, follow, tilt, rimY, rimRadius, gap = fields(opts, qUpright=undefined, follow=undefined, tilt=undefined,
        rimY=undefined, rimRadius=undefined, gap=0.004)
    near = V(0, rimY, -rimRadius)
    across = V(0, 0, 2 * rimRadius)
    quat = qUpright.clone().slerp(headFrame.headQuat, follow).multiply(T.Quaternion().setFromAxisAngle(_xAxis, -tilt))
    nearRim = headFrame.lipStage.clone().addScaledVector(headFrame.headForward, gap)
    farRim = across.applyQuaternion(quat).add(nearRim)
    for rim, margin in [[farRim, 0.006], [nearRim, 0.001]]:
        push = margin - skullEllipsoidClearance([rim.x, rim.y, rim.z], headFrame)
        if push > 0:
            nearRim.addScaledVector(headFrame.headForward, push)
            farRim.addScaledVector(headFrame.headForward, push)
    return Obj(basePos=nearRim.clone().sub(near.applyQuaternion(quat)), quat=quat, nearRim=nearRim, farRim=farRim)

