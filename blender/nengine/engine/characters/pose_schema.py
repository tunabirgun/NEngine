# SPDX-License-Identifier: MIT
# Translated from src/characters/pose_schema.js. Do not edit.
"""NEngine Canonical Pose Schema, Zero-GC Pose Buffers & Legacy Spine Materialization

Pure ESM module with zero imports from `figures.js` or `motions.js` (breaks any
circular dependency between figures, motions, and smooth transitions).

Exports:
- `POSE_SCALAR_PATHS`, `POSE_ANGLE_PATHS`, `POSE_DISCRETE_PATHS`, `LEGACY_SPINE_WEIGHTS`
- `createPoseBuffer()`
- `clonePoseInto(out, p)`, `clonePoseFull(p)`
- `materializeSpineDistribution(pose, out)`
"""
from ..js import (JsTypeError, Obj, at, default, define_property, freeze_data, get, has, is_object, is_view, length,
    merge, put, remove_key, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, DEG
from .hand_model import ownHandShape
from .cloth_swing import createGarmentLagBuffer, copyGarmentLag

# Touch THREE namespace solely to ensure pure ESM contract compliance when needed by callers.
_THREE_AVAILABLE = bool(T)
_THREE_AVAILABLE

def desc(path, channel, kind, defaultValue=0):
    return freeze_data(Obj(path=path, channel=channel, kind=kind, defaultValue=defaultValue))

# Frozen legacy White & Panjabi spine distribution weights matching `figures.js`'s
# `_spineOptsLegacy` verbatim (pitch 42/58/0, yaw 14/86/0 with +/- 8 deg lumbar cap,
# roll 35/65/0, zero gaze stabilization, zero cervical coupling).
LEGACY_SPINE_WEIGHTS = freeze_data(Obj(lumbar=0.42, thoracic=0.58, cervical=0, yawLumbar=0.14, yawThoracic=0.86,
    yawCervical=0, rollLumbar=0.35, rollThoracic=0.65, rollCervical=0, gazeStabilize=0))

LUMBAR_YAW_CAP = 8 * DEG
THORACIC_YAW_CAP = 35 * DEG
CERVICAL_YAW_CAP = 85 * DEG

# Beyond this angle to the side a gaze begins to let go; it is free 40 degrees later, long before the target is behind.
GAZE_LETS_GO = 95 * DEG
GAZE_FADE = 40 * DEG

# Canonical frozen list of all linear/scalar fields in the NEngine pose contract.
POSE_SCALAR_PATHS = freeze_data([desc("root.x", "root", "scalar", 0), desc("root.y", "root", "scalar", 0),
    desc("root.z", "root", "scalar", 0), desc("hips.dx", "hips", "scalar", 0), desc("hips.dy", "hips", "scalar", 0),
    desc("hips.dz", "hips", "scalar", 0), desc("chestLift", "thoracic", "scalar", 0), desc("shoulderBreath", "thoracic",
    "scalar", 0), desc("shoulders.0.elev", "shoulders", "scalar", 0), desc("shoulders.0.protract", "shoulders",
    "scalar", 0), desc("shoulders.1.elev", "shoulders", "scalar", 0), desc("shoulders.1.protract", "shoulders",
    "scalar", 0), desc("garmentLag.midX", "garment", "scalar", 0), desc("garmentLag.midZ", "garment", "scalar", 0),
    desc("garmentLag.hemX", "garment", "scalar", 0), desc("garmentLag.hemZ", "garment", "scalar", 0),
    desc("garmentLag.twist", "garment", "scalar", 0), desc("garmentLag.flare", "garment", "scalar", 0),
    desc("garmentLag.turnRate", "garment", "scalar", 0), desc("garmentLag.speed", "garment", "scalar", 0),
    desc("garmentLag.length", "garment", "scalar", 0), desc("garmentLag.trailPitch", "garment", "scalar", 0),
    desc("garmentLag.lateralWhip", "garment", "scalar", 0), desc("feet.0.pos.0", "feet", "scalar", 0),
    desc("feet.0.pos.1", "feet", "scalar", 0), desc("feet.0.pos.2", "feet", "scalar", 0), desc("feet.0.toeBend", "feet",
    "scalar", 0), desc("feet.0.anklePos.0", "feet", "scalar", None), desc("feet.0.anklePos.1", "feet", "scalar", None),
    desc("feet.0.anklePos.2", "feet", "scalar", None), desc("feet.0.knee.0", "feet", "scalar", None),
    desc("feet.0.knee.1", "feet", "scalar", None), desc("feet.0.knee.2", "feet", "scalar", None), desc("feet.1.pos.0",
    "feet", "scalar", 0), desc("feet.1.pos.1", "feet", "scalar", 0), desc("feet.1.pos.2", "feet", "scalar", 0),
    desc("feet.1.toeBend", "feet", "scalar", 0), desc("feet.1.anklePos.0", "feet", "scalar", None),
    desc("feet.1.anklePos.1", "feet", "scalar", None), desc("feet.1.anklePos.2", "feet", "scalar", None),
    desc("feet.1.knee.0", "feet", "scalar", None), desc("feet.1.knee.1", "feet", "scalar", None), desc("feet.1.knee.2",
    "feet", "scalar", None), desc("hands.0.pos.0", "hands", "scalar", 0), desc("hands.0.pos.1", "hands", "scalar", 0),
    desc("hands.0.pos.2", "hands", "scalar", 0), desc("hands.0.hold", "hands", "scalar", 0), desc("hands.0.swivel",
    "hands", "scalar", 0), desc("hands.0.elbowCarry", "hands", "scalar", 0), desc("hands.0.elbowSpread", "hands",
    "scalar", 0), desc("hands.0.floor", "hands", "scalar", None), desc("hands.0.softZone", "hands", "scalar", None),
    desc("hands.1.pos.0", "hands", "scalar", 0), desc("hands.1.pos.1", "hands", "scalar", 0), desc("hands.1.pos.2",
    "hands", "scalar", 0), desc("hands.1.hold", "hands", "scalar", 0), desc("hands.1.swivel", "hands", "scalar", 0),
    desc("hands.1.elbowCarry", "hands", "scalar", 0), desc("hands.1.elbowSpread", "hands", "scalar", 0),
    desc("hands.1.floor", "hands", "scalar", None), desc("hands.1.softZone", "hands", "scalar", None)])

# Canonical frozen list of all angular fields in the NEngine pose contract
# (every one must be interpolated/inertialized with shortest-arc wrapping).
POSE_ANGLE_PATHS = freeze_data([desc("root.yaw", "root", "angle", 0), desc("hips.pitch", "hips", "angle", 0),
    desc("hips.yaw", "hips", "angle", 0), desc("hips.roll", "hips", "angle", 0), desc("spine.pitch", "spine", "angle",
    0), desc("spine.yaw", "spine", "angle", 0), desc("spine.roll", "spine", "angle", 0),
    desc("spineDistribution.lumbar.pitch", "lumbar", "angle", 0), desc("spineDistribution.lumbar.yaw", "lumbar",
    "angle", 0), desc("spineDistribution.lumbar.roll", "lumbar", "angle", 0), desc("spineDistribution.thoracic.pitch",
    "thoracic", "angle", 0), desc("spineDistribution.thoracic.yaw", "thoracic", "angle", 0),
    desc("spineDistribution.thoracic.roll", "thoracic", "angle", 0), desc("spineDistribution.cervical.pitch",
    "cervical", "angle", 0), desc("spineDistribution.cervical.yaw", "cervical", "angle", 0),
    desc("spineDistribution.cervical.roll", "cervical", "angle", 0), desc("head.pitch", "head", "angle", 0),
    desc("head.yaw", "head", "angle", 0), desc("head.roll", "head", "angle", 0), desc("feet.0.yaw", "feet", "angle", 0),
    desc("feet.0.pitch", "feet", "angle", 0), desc("feet.1.yaw", "feet", "angle", 0), desc("feet.1.pitch", "feet",
    "angle", 0), desc("hands.0.roll", "hands", "angle", 0), desc("hands.1.roll", "hands", "angle", 0)])

# Canonical frozen list of discrete, boolean, quaternion, and reference fields
# in the NEngine pose contract.
POSE_DISCRETE_PATHS = freeze_data([desc("garmentLag.kind", "garment", "string", None), desc("garmentLag.fabric",
    "garment", "string", None), desc("wristLocked", "hands", "boolean", False), desc("gripTargets", "hands", "array",
    None), desc("feet.0.planted", "feet", "boolean", True), desc("feet.0.rocker", "feet", "integer", 2),
    desc("feet.0.quat", "feet", "quat", None), desc("feet.1.planted", "feet", "boolean", True), desc("feet.1.rocker",
    "feet", "integer", 2), desc("feet.1.quat", "feet", "quat", None), desc("hands.0.quat", "hands", "quat", None),
    desc("hands.0.shape", "hands", "shape", None), desc("hands.0.grip", "hands", "grip", None), desc("hands.1.quat",
    "hands", "quat", None), desc("hands.1.shape", "hands", "shape", None), desc("hands.1.grip", "hands", "grip", None)])

def cloneGripDescriptor(g, *_):
    if not g or not is_object(g):
        return default(g, None)
    copy = merge(g)
    if isinstance(g.offset, list) or is_view(g.offset):
        copy.offset = [g.offset[0], g.offset[1], g.offset[2]]
    if isinstance(g.localPoint, list) or is_view(g.localPoint):
        copy.localPoint = [g.localPoint[0], g.localPoint[1], g.localPoint[2]]
    return copy

def cloneShapeValue(s):
    if not s or not is_object(s):
        return default(s, None)
    copy = merge(ownHandShape(s))
    if isinstance(s.grasp, list) or is_view(s.grasp):
        copy.grasp = [s.grasp[0], s.grasp[1], s.grasp[2]]
    if truthy(s.joints):
        copy.joints = list(s.joints)
    if truthy(s.contact):
        copy.contact = [s.contact[0], s.contact[1], s.contact[2]]
    return copy

def createPoseBuffer():
    """Allocates a reusable pose object with pre-allocated nested arrays/objects
    and non-enumerable internal backing stores so `clonePoseInto` and `blendPoseSmart`
    can run with zero per-frame heap allocations.
    """
    buf = Obj(root=Obj(x=0, y=0, z=0, yaw=0), hips=Obj(dx=0, dy=0, dz=0, pitch=0, yaw=0, roll=0), spine=Obj(pitch=0,
        yaw=0, roll=0), head=Obj(pitch=0, yaw=0, roll=0), chestLift=0, shoulderBreath=0, shoulders=None,
        spineDistribution=None, garmentLag=None, wristLocked=False, gripTargets=None, feet=[Obj(pos=[0, 0, 0], yaw=0,
        pitch=0, toeBend=0, planted=True, rocker=2, anklePos=None), Obj(pos=[0, 0, 0], yaw=0, pitch=0, toeBend=0,
        planted=True, rocker=2, anklePos=None)], hands=[Obj(pos=[0, 0, 0], quat=None, hold=0, swivel=0, elbowCarry=0,
        elbowSpread=0, roll=0, floor=None, shape=None, softZone=None, grip=None), Obj(pos=[0, 0, 0], quat=None, hold=0,
        swivel=0, elbowCarry=0, elbowSpread=0, roll=0, floor=None, shape=None, softZone=None, grip=None)])

    define_property(buf, "_pool", Obj(enumerable=False, writable=False, value=Obj(shoulders=[Obj(elev=0, protract=0),
        Obj(elev=0, protract=0)], spineDistribution=Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0, yaw=0,
        roll=0), cervical=Obj(pitch=0, yaw=0, roll=0)), garmentLag=createGarmentLagBuffer(), anklePos=[[0, 0, 0], [0, 0,
        0]], footKnee=[[0, 0, 0], [0, 0, 0]], footQuat=[[0, 0, 0, 1], [0, 0, 0, 1]], ankleOff=[[0, 0, 0, 0, 0, 0], [0,
        0, 0, 0, 0, 0]], contactPoint=[[0, 0, 0], [0, 0, 0]], handQuat=[[0, 0, 0, 1], [0, 0, 0, 1]])))

    return buf

def clonePoseInto(out, p):
    """Copies EVERY field of pose `p` into pre-allocated target `out` (zero-GC when `out`
    comes from `createPoseBuffer()`), preserving `shoulderBreath`, `shoulders`,
    `wristLocked`, `gripTargets`, `feet.anklePos`, `feet.rocker`, `hands.softZone`,
    and `hands.grip`.
    """
    if not out or not p:
        raise JsTypeError("clonePoseInto requires both out and source pose")
    pool = out._pool or None

    pr = p.root if truthy(p.root) else Obj()
    out.root.x = pr.x if truthy(pr.x) else 0
    out.root.y = pr.y if truthy(pr.y) else 0
    out.root.z = pr.z if truthy(pr.z) else 0
    out.root.yaw = pr.yaw or 0

    ph = p.hips or Obj()
    out.hips.dx = ph.dx or 0
    out.hips.dy = ph.dy or 0
    out.hips.dz = ph.dz or 0
    out.hips.pitch = ph.pitch or 0
    out.hips.yaw = ph.yaw or 0
    out.hips.roll = ph.roll or 0

    ps = p.spine or Obj()
    out.spine.pitch = ps.pitch or 0
    out.spine.yaw = ps.yaw or 0
    out.spine.roll = ps.roll or 0

    phd = p.head or Obj()
    out.head.pitch = phd.pitch or 0
    out.head.yaw = phd.yaw or 0
    out.head.roll = phd.roll or 0

    out.chestLift = p.chestLift or 0
    out.shoulderBreath = p.shoulderBreath or 0

    if isinstance(p.shoulders, list) and length(p.shoulders) >= 2:
        targetSh = pool.shoulders if pool else out.shoulders or [Obj(elev=0, protract=0), Obj(elev=0, protract=0)]
        for i in range(2):
            sh = at(p.shoulders, i) or Obj()
            targetSh[i].elev = sh.elev or 0
            targetSh[i].protract = sh.protract or 0
        out.shoulders = targetSh
    else:
        out.shoulders = None

    if p.spineDistribution and p.spineDistribution.lumbar and p.spineDistribution.thoracic and p.spineDistribution.cervical:
        sd = p.spineDistribution
        dst = pool.spineDistribution if pool else out.spineDistribution or Obj(lumbar=Obj(pitch=0, yaw=0, roll=0),
            thoracic=Obj(pitch=0, yaw=0, roll=0), cervical=Obj(pitch=0, yaw=0, roll=0))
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

    if p.garmentLag:
        dstLag = pool.garmentLag if pool else out.garmentLag or createGarmentLagBuffer()
        out.garmentLag = copyGarmentLag(dstLag, p.garmentLag)
    else:
        out.garmentLag = None

    out.wristLocked = bool(p.wristLocked)

    if isinstance(p.gripTargets, list):
        out.gripTargets = [cloneGripDescriptor(v) for v in p.gripTargets]
    else:
        out.gripTargets = default(p.gripTargets, None)

    for i in range(2):
        sf = p.feet[i]
        df = out.feet[i]
        put(df.pos, 0, sf.pos[0])
        put(df.pos, 1, sf.pos[1])
        put(df.pos, 2, sf.pos[2])
        df.yaw = sf.yaw or 0
        df.pitch = sf.pitch or 0
        df.toeBend = sf.toeBend or 0
        df.planted = bool(sf.planted)
        df.rocker = sf.rocker if sf.rocker is not undefined else 2 if sf.planted else 0

        if truthy(sf.anklePos) and length(sf.anklePos) >= 3:
            dstAnk = pool.anklePos[i] if pool else df.anklePos if truthy(df.anklePos) else [0, 0, 0]
            dstAnk[0] = sf.anklePos[0]
            dstAnk[1] = sf.anklePos[1]
            dstAnk[2] = sf.anklePos[2]
            df.anklePos = dstAnk
        else:
            df.anklePos = None

        if truthy(sf.knee) and length(sf.knee) >= 3:
            dstKnee = pool.footKnee[i] if pool else df.knee if isinstance(df.knee, list) else [0, 0, 0]
            dstKnee[0] = sf.knee[0]
            dstKnee[1] = sf.knee[1]
            dstKnee[2] = sf.knee[2]
            df.knee = dstKnee
        elif has(df, "knee"):
            remove_key(df, "knee")

        if truthy(sf.quat) and length(sf.quat) >= 4:
            dstFq = pool.footQuat[i] if pool else df.quat if isinstance(df.quat, list) else [0, 0, 0, 1]
            dstFq[0] = sf.quat[0]
            dstFq[1] = sf.quat[1]
            dstFq[2] = sf.quat[2]
            dstFq[3] = sf.quat[3]
            df.quat = dstFq
        elif has(df, "quat"):
            remove_key(df, "quat")

        if sf._ankleOff and length(sf._ankleOff) >= 6:
            dstOff = pool.ankleOff[i] if pool else df._ankleOff if isinstance(df._ankleOff, list) else [0, 0, 0, 0, 0,
                0]
            for k in range(6):
                dstOff[k] = sf._ankleOff[k]
            df._ankleOff = dstOff
        elif has(df, "_ankleOff"):
            remove_key(df, "_ankleOff")

        if truthy(sf.contactPoint) and length(sf.contactPoint) >= 3:
            dstCp = pool.contactPoint[i] if pool else df.contactPoint if truthy(df.contactPoint) else [0, 0, 0]
            dstCp[0] = sf.contactPoint[0]
            dstCp[1] = sf.contactPoint[1]
            dstCp[2] = sf.contactPoint[2]
            df.contactPoint = dstCp
        elif has(df, "contactPoint"):
            remove_key(df, "contactPoint")

    for i in range(2):
        sh = p.hands[i]
        dh = out.hands[i]
        put(dh.pos, 0, sh.pos[0])
        put(dh.pos, 1, sh.pos[1])
        put(dh.pos, 2, sh.pos[2])

        if truthy(sh.quat) and length(sh.quat) >= 4:
            dstQ = pool.handQuat[i] if pool else dh.quat if truthy(dh.quat) else [0, 0, 0, 1]
            dstQ[0] = sh.quat[0]
            dstQ[1] = sh.quat[1]
            dstQ[2] = sh.quat[2]
            dstQ[3] = sh.quat[3]
            dh.quat = dstQ
        else:
            dh.quat = None

        dh.hold = default(sh.hold, 0)
        dh.swivel = default(sh.swivel, 0)
        dh.elbowCarry = default(sh.elbowCarry, 0)
        dh.elbowSpread = default(sh.elbowSpread, 0)
        dh.roll = default(sh.roll, 0)
        dh.floor = default(sh.floor, None)
        dh.shape = cloneShapeValue(sh.shape)
        dh.softZone = default(sh.softZone, None)
        dh.grip = cloneGripDescriptor(sh.grip)

    return out

def clonePoseFull(p):
    """Full deep clone of a pose preserving ALL NEngine fields (including optional
    `shoulderBreath`, `shoulders`, `wristLocked`, `gripTargets`, `feet.anklePos`,
    `feet.rocker`, `hands.softZone`, and `hands.grip`).
    """
    return clonePoseInto(createPoseBuffer(), p)

def materializeSpineDistribution(pose, out=None):
    """Materializes an explicit 3-bone spine distribution (`lumbar`, `thoracic`, `cervical`)
    for any pose so blending a pose WITH `spineDistribution` and a pose WITHOUT it NEVER
    causes a 1-frame cervical/lumbar snap.

    When `pose.spineDistribution` is null/absent, evaluates the exact legacy White & Panjabi
    weights `{ lumbar: 0.42, thoracic: 0.58, cervical: 0, yawLumbar: 0.14, yawThoracic: 0.86,
    yawCervical: 0, gazeStabilize: 0 }` matching `figures.js`'s `_spineOptsLegacy` verbatim,
    including the +/- 8 deg lumbar facet yaw cap and thoracic overflow redistribution.

    Also attaches the explicit legacy weight descriptor on `weights` when materialized from null.
    """
    res = out or Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0, yaw=0, roll=0), cervical=Obj(pitch=0,
        yaw=0, roll=0))

    if get(pose,
            "spineDistribution") and pose.spineDistribution.lumbar and pose.spineDistribution.thoracic and pose.spineDistribution.cervical:
        sd = pose.spineDistribution
        res.lumbar.pitch = sd.lumbar.pitch or 0
        res.lumbar.yaw = sd.lumbar.yaw or 0
        res.lumbar.roll = sd.lumbar.roll or 0
        res.thoracic.pitch = sd.thoracic.pitch or 0
        res.thoracic.yaw = sd.thoracic.yaw or 0
        res.thoracic.roll = sd.thoracic.roll or 0
        res.cervical.pitch = sd.cervical.pitch or 0
        res.cervical.yaw = sd.cervical.yaw or 0
        res.cervical.roll = sd.cervical.roll or 0
        return res

    sp = get(pose, "spine") or Obj()
    pitch = sp.pitch or 0
    yaw = sp.yaw or 0
    roll = sp.roll or 0

    # Pitch: 42% lumbar / 58% thoracic / 0% cervical (gazeStabilize = 0)
    lumbPitch = clamp(pitch * LEGACY_SPINE_WEIGHTS.lumbar, -35 * DEG, 60 * DEG)
    thorPitch = clamp(pitch * LEGACY_SPINE_WEIGHTS.thoracic, -30 * DEG, 45 * DEG)
    cervPitch = clamp(pitch * LEGACY_SPINE_WEIGHTS.cervical, -75 * DEG, 75 * DEG)

    # Yaw: 14% lumbar (capped +/- 8 deg) / 86% thoracic + overflow redistribution matching distributeSpine
    rawLumbYaw = yaw * LEGACY_SPINE_WEIGHTS.yawLumbar
    lumbYaw = clamp(rawLumbYaw, -LUMBAR_YAW_CAP, LUMBAR_YAW_CAP)
    yawOverflow = rawLumbYaw - lumbYaw
    rawThorYaw = yaw * LEGACY_SPINE_WEIGHTS.yawThoracic + yawOverflow * 0.43
    thorYaw = clamp(rawThorYaw, -THORACIC_YAW_CAP, THORACIC_YAW_CAP)
    thorOverflow = rawThorYaw - thorYaw
    cervYaw = clamp(yaw * LEGACY_SPINE_WEIGHTS.yawCervical + yawOverflow * 0.57 + thorOverflow, -CERVICAL_YAW_CAP,
        CERVICAL_YAW_CAP)

    # Roll: 35% lumbar / 65% thoracic / 0% cervical (cervicalCoupling = 0)
    lumbRoll = clamp(roll * LEGACY_SPINE_WEIGHTS.rollLumbar, -30 * DEG, 30 * DEG)
    thorRoll = clamp(roll * LEGACY_SPINE_WEIGHTS.rollThoracic, -30 * DEG, 30 * DEG)
    cervRoll = clamp(roll * LEGACY_SPINE_WEIGHTS.rollCervical, -45 * DEG, 45 * DEG)

    res.lumbar.pitch = lumbPitch
    res.lumbar.yaw = lumbYaw
    res.lumbar.roll = lumbRoll
    res.thoracic.pitch = thorPitch
    res.thoracic.yaw = thorYaw
    res.thoracic.roll = thorRoll
    res.cervical.pitch = cervPitch
    res.cervical.yaw = cervYaw
    res.cervical.roll = cervRoll
    return res

