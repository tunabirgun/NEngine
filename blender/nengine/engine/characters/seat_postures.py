# SPDX-License-Identifier: MIT
# Translated from src/characters/seat_postures.js. Do not edit.
"""NEngine Seated Posture Controllers & Unexempted Seat-Contact Audits

Pure pose functions of normalised phase `u` (or time `t`) plus `apply*` wrappers for the full
range of historical and everyday seating postures:
  - `seatContextOf`: reads seat anchors, `rest` frames, moving nodes, paired tables and solids
  - `poseSettleBack` / `poseSitAndSettle`: sliding back to rest against a seat's real backrest
    and coming forward before standing
  - `poseLounge`: arm along back or armrest, crossed knee, crossed ankle, ankle on knee,
    slouched, and perched forward with elbows on knees (left/right variants)
  - `poseChaiseRecline`: mounting, reclining with legs up along a chaise/daybed contour, and
    dismounting without legs passing through the pad
  - `poseFloorSeat`: cross-legged and kneeling floor seating with full sit-down / stand-up
    transitions for legless floor chairs and low tables
  - `poseBarStool`: climbing onto a bar stool, resting feet on the foot rail, swivelling with
    the seat, and getting down
  - `poseRocking`: coupled sitter and `setRock` motion at the rocker's physical period
  - `poseBenchShare` / `poseBenchShift`: companions turning toward each other without overlap,
    and shifting sideways along a bench
  - `posePostureIdle`: restrained living motion (breathing, gaze, slow weight shifts, optional
    long-interval leg re-crossing) layered through the existing idle engine
  - `auditSeatContact`: body-to-seat contact verification WITHOUT the self-chair leg exemption
"""
import math
from ..js import (JsTypeError, Map, Obj, RangeError, Regex, assign, at, concat, default, div, fields, find_with, fixed,
    fold, freeze_data, get, has_own, includes, iround, is_finite, join, length as js_length, map_keys, map_with, merge,
    nil, number, power, put, rem, remove_key, same, sign, slice_of, take, text, truthy, u32, undefined)
from . import motions as _motions
from . import seat_fit as _seat_fit
from . import sitting_legs as _sitting_legs
from . import sitting as _sitting
from ..core import three as T
from ..core.math import (clamp, lerp, lerpAngle, wrapAngle, glide, pi)
from ..kinematics.index import solve2BoneSoftIK, distributeSpine, minJerk
from ..library.anchors import anchorsOf, anchorPoint, anchorAxis
from ..library.seating.kit import rockAngle, stanceFor, FIGURE_WIDTH, fitSolids
from ..validation.collision_gates import auditCollisions
from .figures import (RIG, HAND_PRESETS, blendPose, clonePose, legJoints)
from .idle_engine import evalIdleProfile, IDLE_PRESETS

UP = T.Vector3(0, 1, 0)
_v0 = T.Vector3()
_v1 = T.Vector3()
_v2 = T.Vector3()
_v3 = T.Vector3()
_v4 = T.Vector3()
_v5 = T.Vector3()
_v6 = T.Vector3()
_m0 = T.Matrix4()
_m1 = T.Matrix4()
_q0 = T.Quaternion()
_q1 = T.Quaternion()
_q2 = T.Quaternion()
_q3 = T.Quaternion()
_q4 = T.Quaternion()
_q5 = T.Quaternion()
_e0 = T.Euler(0, 0, 0, "YXZ")

# Bounded deterministic caches (keyed by full numeric transforms & figure dimensions).
_liveSolidsCache = Map()
_ctxCache = Map()
_settledCache = Map()
_frontCache = Map()
MAX_CACHE = 96

def cachePut(map, key, value):
    if map.size >= MAX_CACHE:
        map.delete(next(iter(map_keys(map)), undefined))
    map.set(key, value)
    return value

def matKey(m):
    e = m.elements
    return f"{fixed(e[0], 4)},{fixed(e[2], 4)},{fixed(e[4], 4)},{fixed(e[5], 4)},{fixed(e[6], 4)},{fixed(e[8], 4)},{fixed(e[10], 4)},{fixed(e[12], 4)},{fixed(e[13], 4)},{fixed(e[14], 4)}"

def movingSubnodeKey(piece):
    """Signature of any articulated sub-node (`swivel`, `recliner`, rocker child) on `piece`."""
    anchors = get(get(piece, "userData"), "anchors")
    api = get(get(piece, "userData"), "api")
    if not anchors and not api:
        return ""
    key = ""
    if get(anchors, "swivel"):
        key += f"sw:{fixed(anchors.swivel.rotation.y, 5)};"
    if get(anchors, "recliner"):
        key += f"rc:{fixed(anchors.recliner.rotation.z, 5)};"
    if get(api, "setRock") and (not nil(piece.children) and js_length(piece.children)):
        for i in range(js_length(piece.children)):
            ch = piece.children[i]
            if ch.rotation.x != 0 or ch.position.y != 0 or ch.position.z != 0:
                key += f"rk{i}:{fixed(ch.rotation.x, 5)},{fixed(ch.position.y, 5)},{fixed(ch.position.z, 5)};"
    return key

def isPieceArticulated(piece):
    """True when a moving sub-node on `piece` has moved away from its rest (angle = 0) pose."""
    anchors = get(get(piece, "userData"), "anchors")
    if get(anchors, "swivel") and abs(anchors.swivel.rotation.y) > 1e-6:
        return True
    if get(anchors, "recliner") and abs(anchors.recliner.rotation.z) > 1e-6:
        return True
    if get(get(get(piece, "userData"), "api"), "setRock") and (not nil(piece.children) and js_length(piece.children)):
        for i in range(js_length(piece.children)):
            ch = piece.children[i]
            if abs(ch.rotation.x) > 1e-6 or abs(ch.position.y) > 1e-6 or abs(ch.position.z) > 1e-6:
                return True
    return False

def articulatedChildOf(piece):
    """Returns the articulated moving child group (`swivel`, `recliner`, or rocker) if present."""
    anchors = get(get(piece, "userData"), "anchors")
    if get(anchors, "swivel"):
        return anchors.swivel
    if get(anchors, "recliner"):
        return anchors.recliner
    if get(get(get(piece, "userData"), "api"), "setRock") and (not nil(piece.children) and js_length(piece.children)):
        return next((ch for ch in piece.children if get(ch, "isGroup") and js_length(ch.children) > 0),
            undefined) or None
    return None

def splitArticulatedSolids(piece):
    """Splits an articulated piece into `{ sub, baseSolids, subSolids }` where `subSolids` live in
    `sub`-local space (so OBBs rotate rigidly with `sub.matrixWorld` with zero AABB bloat!) and
    `baseSolids` live in `piece`-local space. Cached once per piece.
    """
    entry = _liveSolidsCache.get(piece)
    if entry:
        return entry
    sub = articulatedChildOf(piece)
    if not sub:
        entry = Obj(sub=None, baseSolids=get(get(get(get(piece, "userData"), "nx"), "furniture"), "solids") or [],
            subSolids=[])
        _liveSolidsCache.set(piece, entry)
        return entry
    subSolids = fitSolids(sub, piece.name)
    # Temporarily hide `sub` meshes (`nxNoCollide`) while fitting only the stationary base solids.
    subMeshes = []
    def fn(o, *_):
        if get(o, "isMesh") and not o.userData.nxNoCollide:
            subMeshes.append(o)
            o.userData.nxNoCollide = True
    sub.traverse(fn)
    baseSolids = undefined
    try:
        baseSolids = fitSolids(piece, piece.name)
    finally:
        for i in range(len(subMeshes)):
            subMeshes[i].userData.nxNoCollide = False
    entry = Obj(sub=sub, baseSolids=baseSolids, subSolids=subSolids)
    _liveSolidsCache.set(piece, entry)
    return entry

def placeSolidsOf(piece, worldToPlace, companion=False):
    """Transforms all solids of `piece` into `place`-local space using each moving sub-node's true
    `matrixWorld` (zero AABB bloat on swivels, rockers, and reclining chaises).
    """
    src = splitArticulatedSolids(piece)
    sub, baseSolids, subSolids = src.sub, src.baseSolids, src.subSolids
    out = []
    pToPlace = worldToPlace.clone().multiply(piece.matrixWorld)
    for i in range(len(baseSolids)):
        b = transformSolidToPlace(baseSolids[i], pToPlace)
        if companion:
            b.companion = True
        out.append(b)
    if sub and len(subSolids):
        sub.updateWorldMatrix(True, False)
        sToPlace = worldToPlace.clone().multiply(sub.matrixWorld)
        for i in range(len(subSolids)):
            b = transformSolidToPlace(subSolids[i], sToPlace)
            if companion:
                b.companion = True
            out.append(b)
    return out

_legOut = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0])
_legOpts = Obj(limbType="leg", refVector=T.Vector3(), softZone=0)
_armOut = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0])
_armOpts = Obj(limbType="arm", torsoQuat=T.Quaternion(), softZone=0)
_restDir = T.Vector3(0, -0.6, 0.8)
_restPoleR = T.Vector3(-0.28, -0.8, -0.6).normalize()
_restPoleL = T.Vector3(0.28, -0.8, -0.6).normalize()

def SIDE_SIGN(side):
    return 1 if side == "left" or side == 1 else -1

def SIDE_INDEX(side):
    return 1 if side == "left" or side == 1 else 0

def atPlace(r=undefined, lx=undefined, ly=undefined, lz=undefined):
    """Stage-frame point from place-local coordinates (`+X` left, `+Y` up, `+Z` forward)."""
    return _motions.rootPoint(r, lx, ly, lz)

def stageToLocal(r, p, *_):
    """Place-local coordinates of a stage-frame point `[sx, sy, sz]`."""
    dx = p[0] - r.x
    dy = p[1] - r.y
    dz = p[2] - r.z
    cs = math.cos(r.yaw)
    sn = math.sin(r.yaw)
    return [dx * cs - dz * sn, dy, dx * sn + dz * cs]

def handQuat(rootYaw, pitch=undefined, localYaw=undefined, roll=undefined):
    """Stage-frame hand orientation quaternion (palm `-Y` downward, fingers `+Z` forward)."""
    if pitch is undefined:
        pitch = 0
    if localYaw is undefined:
        localYaw = 0
    if roll is undefined:
        roll = 0
    _e0.set(pitch, rootYaw + localYaw, roll, "YXZ")
    return _q0.setFromEuler(_e0).toArray()

def makeSpineDist(pitch, yaw=undefined, roll=undefined):
    """Build a White & Panjabi 3-bone spine distribution matching `figures.js` legacy weights."""
    if yaw is undefined:
        yaw = 0
    if roll is undefined:
        roll = 0
    return distributeSpine(pitch, yaw, roll, Obj(gazeStabilize=0, pitchWeights=[0.42, 0.58, 0.0], yawWeights=[0.14,
        0.86, 0.0], rollWeights=[0.35, 0.65, 0.0], cervicalCoupling=0))

# ── Exact Segment-vs-AABB Clearance (Place-Local) ────────────────────────────
def pointBoxDistSq(px, py, pz, box, *_):
    """Shortest squared distance from 3D point `(px, py, pz)` to AABB `box`."""
    dx = box.minX - px if px < box.minX else px - box.maxX if px > box.maxX else 0
    dy = box.minY - py if py < box.minY else py - box.maxY if py > box.maxY else 0
    dz = box.minZ - pz if pz < box.minZ else pz - box.maxZ if pz > box.maxZ else 0
    return dx * dx + dy * dy + dz * dz

def segBoxClearance(ax, ay, az, bx, by, bz, r, sol):
    """Signed clearance (`dist - radius`, negative = penetration) between 3D segment `A->B` of radius
    `r` and axis-aligned box `sol` in place-local coordinates. Samples 9 points along `A->B` and
    checks endpoints, matching `distSegmentOBBSq` tightly without allocating.
    """
    # Fast AABB reject.
    pad = r + 0.02
    if max(ax, bx) + pad < sol.minX or min(ax, bx) - pad > sol.maxX:
        return math.inf
    if max(ay, by) + pad < sol.minY or min(ay, by) - pad > sol.maxY:
        return math.inf
    if max(az, bz) + pad < sol.minZ or min(az, bz) - pad > sol.maxZ:
        return math.inf

    # Golden-section / dense 10-step sample along segment A->B.
    minSq = math.inf
    bestT = 0
    for k in range(10 + 1):
        t = k * 0.1
        sq = pointBoxDistSq(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, sol)
        if sq < minSq:
            minSq = sq
            bestT = t
    # Local ternary refinement around bestT.
    lo = max(0, bestT - 0.1)
    hi = min(1, bestT + 0.1)
    for it in range(6):
        t1 = lo + (hi - lo) * 0.3333
        t2 = lo + (hi - lo) * 0.6667
        d1 = pointBoxDistSq(ax + (bx - ax) * t1, ay + (by - ay) * t1, az + (bz - az) * t1, sol)
        d2 = pointBoxDistSq(ax + (bx - ax) * t2, ay + (by - ay) * t2, az + (bz - az) * t2, sol)
        if d1 < minSq:
            minSq = d1
        if d2 < minSq:
            minSq = d2
        if d1 < d2:
            hi = t2
        else:
            lo = t1
    return math.sqrt(minSq) - r

def capsuleClearanceAgainst(ax=undefined, ay=undefined, az=undefined, bx=undefined, by=undefined, bz=undefined,
        r=undefined, solids=undefined, filter=undefined):
    """Worst clearance of capsule `A->B` (radius `r`) against a filtered list of place-local solids."""
    if filter is undefined:
        filter = None
    worst = math.inf
    hit = None
    for i in range(len(solids)):
        sol = solids[i]
        if filter and not filter(sol):
            continue
        c = segBoxClearance(ax, ay, az, bx, by, bz, r, sol)
        if c < worst:
            worst = c
            hit = sol
    return Obj(clearance=worst, hit=hit)

# ── Kinematic Predictors (Mirror `figures.js` Exactly) ───────────────────────
def predictLegLocal(figure, pose, i):
    """Mirror `figures.js` leg IK in place-local coordinates to predict exact hip, knee & ankle."""
    side = 1 if i else -1
    s = figure.dims.scale
    f = pose.feet[i]
    r = pose.root
    h = pose.hips
    yawLocal = (r.yaw if nil(f.yaw) else f.yaw) - r.yaw
    pitch = f.pitch or 0
    toeBend = f.toeBend or 0

    _e0.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ")
    _v0.set(side * RIG.hipX * s, 0, 0).applyEuler(_e0)
    _v0.x += h.dx or 0
    _v0.y += h.dy or 0
    _v0.z += h.dz or 0

    if truthy(f.anklePos):
        lp = stageToLocal(r, f.anklePos)
        _v1.set(lp[0], lp[1], lp[2])
    else:
        pivot = RIG.ball * s if pitch > 0 else -RIG.heel * s if pitch < 0 else 0
        forePitch = max(0, pitch - toeBend)
        toeExtra = 0.073 * s
        along = pivot - pivot * math.cos(pitch) + figure.dims.ankle * math.sin(pitch) + (toeExtra * (1
            - math.cos(forePitch)) if forePitch > 1e-6 else 0)
        up = figure.dims.ankle * math.cos(pitch) + pivot * math.sin(pitch) + (toeExtra * math.sin(forePitch)
            if forePitch > 1e-6 else 0)
        fx = math.sin(r.yaw if nil(f.yaw) else f.yaw)
        fz = math.cos(r.yaw if nil(f.yaw) else f.yaw)
        lp = stageToLocal(r, [f.pos[0] + fx * along, f.pos[1] + up, f.pos[2] + fz * along])
        _v1.set(lp[0], lp[1], lp[2])

    if truthy(f.knee):
        _legOpts.refVector.set(f.knee[0], f.knee[1], f.knee[2])
    else:
        _legOpts.refVector.set(side * 0.08, 0, 1).applyAxisAngle(UP, yawLocal)
    _legOpts.softZone = 0.004 * (RIG.thigh + RIG.shin) * s
    solve2BoneSoftIK(_v0, _v1, RIG.thigh * s, RIG.shin * s, 0, _legOpts, _legOut)
    return Obj(hip=[_v0.x, _v0.y, _v0.z], knee=[_legOut.mid[0], _legOut.mid[1], _legOut.mid[2]], ankle=[_legOut.end[0],
        _legOut.end[1], _legOut.end[2]], upperDir=[_legOut.upperDir[0], _legOut.upperDir[1], _legOut.upperDir[2]],
        lowerDir=[_legOut.lowerDir[0], _legOut.lowerDir[1], _legOut.lowerDir[2]])

def predictTorsoAndShoulder(figure, pose, i):
    """Predict torso orientation quaternion & shoulder socket in place-local coordinates."""
    side = 1 if i else -1
    s = figure.dims.scale
    h = pose.hips
    sd = pose.spineDistribution or makeSpineDist(pose.spine.pitch or 0, pose.spine.yaw or 0, pose.spine.roll or 0)
    qH = _q3.setFromEuler(_e0.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ"))
    qL = _q4.setFromEuler(_e0.set(sd.lumbar.pitch or 0, sd.lumbar.yaw or 0, sd.lumbar.roll or 0, "YXZ"))
    qT = _q5.setFromEuler(_e0.set(sd.thoracic.pitch or 0, sd.thoracic.yaw or 0, sd.thoracic.roll or 0, "YXZ"))
    qLum = qH.clone().multiply(qL)
    qThor = qLum.clone().multiply(qT)

    _v0.set(0, (RIG.lumbarY + div(pose.chestLift or 0, s)) * s, 0).applyQuaternion(qLum)
    _v1.set(side * figure.dims.shoulderX, (RIG.shoulderY - RIG.lumbarY) * s, 0).applyQuaternion(qThor)
    shoulder = [(h.dx or 0) + _v0.x + _v1.x, (h.dy or 0) + _v0.y + _v1.y, (h.dz or 0) + _v0.z + _v1.z]
    return Obj(shoulder=shoulder, qLum=qLum, qThor=qThor)

def predictShoulderLocal(figure, pose, i):
    return predictTorsoAndShoulder(figure, pose, i).shoulder

def predictArmLocal(figure, pose, i, goalLocal, opts=undefined):
    """Mirror `figures.js` arm IK + grasp-to-wrist offset + `resolveElbow` in place-local coordinates
    to predict exact shoulder, elbow, wrist and fingertip capsule endpoints (< 0.5 mm error).
    """
    swivel, floorLocal, carry, pitch, localYaw, roll = fields(opts, swivel=0, floorLocal=None, carry=0, pitch=0,
        localYaw=0, roll=0)
    side = 1 if i else -1
    s = figure.dims.scale
    elbowDrop = 0.035 if figure.dims.articulated else 0
    l1 = (RIG.upperArm + elbowDrop) * s
    l2 = (RIG.forearm - elbowDrop) * s
    src = predictTorsoAndShoulder(figure, pose, i)
    shoulder, qThor = src.shoulder, src.qThor

    # Subtract constant grasp-contact offset (`[0, -0.0205, 0.055] * s`) so prediction is 100% pure
    # and independent of prior-frame mutable rig state (zero frame jumps, exact 3-order seek parity).
    qHand = _q0.setFromEuler(_e0.set(pitch, localYaw, roll, "YXZ"))
    _v4.set(0, -0.0205 * s, 0.055 * s).applyQuaternion(qHand)
    wristTarget = [goalLocal[0] - _v4.x, goalLocal[1] - _v4.y, goalLocal[2] - _v4.z]

    _armOpts.torsoQuat.copy(qThor)
    _armOpts.softZone = 0.004 * (l1 + l2)
    sw = -side * (0.28 + (swivel or 0))
    solve2BoneSoftIK(shoulder, wristTarget, l1, l2, sw, _armOpts, _armOut)

    origin = _v0.set(shoulder[0], shoulder[1], shoulder[2])
    eff = _v1.set(_armOut.end[0], _armOut.end[1], _armOut.end[2])
    mid = _v2.set(_armOut.mid[0], _armOut.mid[1], _armOut.mid[2])
    relaxed = not nil(figure.standingSwivel) and abs(figure.standingSwivel - -0.08) < 0.05

    if relaxed or not nil(floorLocal) or carry > 0:
        dir = _v3.subVectors(eff, origin)
        length = max(1e-5, dir.length())
        dir.divideScalar(length)
        along = (l1 * l1 - l2 * l2 + length * length) / (2 * length)
        radius = math.sqrt(max(0, l1 * l1 - along * along))
        pole = _v4
        if relaxed or carry > 0:
            invT = _q1.copy(qThor).invert()
            localDir = _v5.copy(dir).applyQuaternion(invT)
            trans = _q2.setFromUnitVectors(_restDir, localDir)
            pole.copy(_restPoleL if side > 0 else _restPoleR).applyQuaternion(trans)
            if relaxed and swivel:
                pole.applyAxisAngle(localDir, side * swivel)
            pole.applyQuaternion(qThor).normalize()
            if not relaxed:
                low = _v6.fromArray(_armOut.bendDir)
                across = _v5.crossVectors(low, pole)
                turn = math.atan2(across.dot(dir), low.dot(pole))
                pole.copy(low).applyAxisAngle(dir, min(1, carry) * turn)
            mid.copy(origin).addScaledVector(dir, along).addScaledVector(pole, radius)
        else:
            pole.fromArray(_armOut.bendDir).normalize()
        if not nil(floorLocal) and radius > 1e-4:
            low = _v5.set(0, 1, 0).addScaledVector(dir, -dir.y)
            spanU = low.length()
            if spanU > 0.05:
                low.divideScalar(spanU)
                floorY = min(floorLocal, origin.y - 0.03 * s)
                across = _v6.crossVectors(dir, low)
                c = pole.dot(low)
                lim = min(0.94, (floorY - origin.y - along * dir.y) / (radius * spanU))
                lifted = min(0.94, 0.5 * (c + lim + math.hypot(c - lim, 0.14)))
                if lifted > c:
                    turn = got if truthy(got := sign(across.x * side)) else 1
                    pole.copy(low).multiplyScalar(lifted).addScaledVector(across, turn * math.sqrt(max(0,
                        1 - lifted * lifted)))
                    mid.copy(origin).addScaledVector(dir, along).addScaledVector(pole, radius)

    # Exact hand capsule endpoints matching `collision_gates.js` (including articulated middle finger tip).
    _v5.set(0, -0.005 * s, 0.016 * s).applyQuaternion(qHand)
    _v6.set(0, -0.010 * s, 0.112 * s).applyQuaternion(qHand)
    return Obj(shoulder=shoulder, elbow=[mid.x, mid.y, mid.z], wrist=[eff.x, eff.y, eff.z], handA=[eff.x + _v5.x,
        eff.y + _v5.y, eff.z + _v5.z], handB=[eff.x + _v6.x, eff.y + _v6.y, eff.z + _v6.z])

def predictTorsoCapsulesLocal(figure, pose):
    """Exact torso capsule endpoints matching `collision_gates.js` lines 777-789 in place-local space."""
    s = figure.dims.scale
    h = pose.hips
    src = predictTorsoAndShoulder(figure, pose, 0)
    qLum, qThor = src.qLum, src.qThor
    hx = h.dx or 0
    hy = h.dy or 0
    hz = h.dz or 0

    def pt(lx, ly, lz=undefined, q=undefined, base=undefined):
        _v0.set(lx * s, ly * s, lz * s).applyQuaternion(q)
        return [base[0] + _v0.x, base[1] + _v0.y, base[2] + _v0.z]
    lumBase = [hx, hy, hz]
    thorBase = pt(0, RIG.lumbarY + div(pose.chestLift or 0, s), 0, qLum, lumBase)

    return Obj(lumbarA=pt(0, -0.01, 0, qLum, lumBase), lumbarB=pt(0, 0.18, 0, qLum, lumBase), lumbarR=0.106 * s,
        thoraxA=pt(0, 0.04, 0, qThor, thorBase), thoraxB=pt(0, 0.24, 0, qThor, thorBase), thoraxR=0.122 * s,
        lumbarBack=pt(0, 0.08, -0.106, qLum, lumBase), thoraxBack=pt(0, 0.14, -0.122, qThor, thorBase),
        shoulderBack=pt(0, 0.24, -0.122, qThor, thorBase))

def clampHandTarget(figure, pose, i, targetLocal, maxFrac=0.93):
    """Clamp a place-local wrist/hand target inside comfortable arm reach from the posed shoulder."""
    sh = predictShoulderLocal(figure, pose, i)
    dx = targetLocal[0] - sh[0]
    dy = targetLocal[1] - sh[1]
    dz = targetLocal[2] - sh[2]
    dist = math.hypot(dx, dy, dz)
    lim = figure.dims.armReach * maxFrac
    if dist <= lim or dist < 1e-6:
        return targetLocal
    k = div(lim, dist)
    return [sh[0] + dx * k, sh[1] + dy * k, sh[2] + dz * k]

def placeHandClear(figure, pose, ctx, i, wantedLocal, opts=undefined):
    """Resolve hand placement with exact upperArm + forearm + hand clearance against `ctx.allSolids`,
    automatically rotating swivel/advancing forward/nudging inward if an elbow would clip a
    backrest, chair post, curved plywood shell, side wrap, or companion table/counter.
    """
    floorLocal, swivel, pitch, localYaw, roll, shape, maxFrac, allowSeatTop, allowHighSwivel = fields(opts,
        floorLocal=None, swivel=None, pitch=0, localYaw=0, roll=0, shape=undefined, maxFrac=0.93, allowSeatTop=True,
        allowHighSwivel=False)
    if shape is undefined:
        shape = HAND_PRESETS.rest_flat
    s = figure.dims.scale
    side = 1 if i else -1
    legFill = 0.94 + 0.06 * figure.build
    uR = 0.054 * legFill * s
    fR = 0.044 * legFill * s
    hR = 0.015 * s
    solids = (ctx.allSolids if truthy(ctx.allSolids) else ctx.solids) if ctx else []
    relaxed = not nil(figure.standingSwivel) and abs(figure.standingSwivel - -0.08) < 0.05
    tightEnclosure = ctx and (is_finite(ctx.clearLeftX) and ctx.clearLeftX < 0.28 or is_finite(ctx.clearRightX)
        and ctx.clearRightX > -0.28)
    # In `armPosture: 'relaxed'`, swivel=0 is natural elbows-at-sides; negative swivel pushes elbows
    # inward toward the torso (cap at -0.16 so elbows NEVER cross into the ribcage!).
    baseSwivel = (clamp(swivel, -0.16, 0.65) if relaxed else swivel) if not nil(swivel) else (-0.10 if relaxed
        else 0.35) if tightEnclosure else 0.0
    def isClearSolid(sol=undefined, *_):
        if allowSeatTop and ctx and sol.maxY <= ctx.seatY - 0.02 and not sol.companion:
            return False
        return True

    bestLocal = clampHandTarget(figure, pose, i, wantedLocal, maxFrac)
    bestSwivel = baseSwivel
    bestFloor = floorLocal

    if js_length(solids) > 0:
        def evalCandidate(loc, sw=undefined, fl=undefined):
            clamped = clampHandTarget(figure, pose, i, loc, maxFrac)
            arm = predictArmLocal(figure, pose, i, clamped, Obj(swivel=sw, floorLocal=fl, pitch=pitch,
                localYaw=localYaw, roll=roll))
            cU = capsuleClearanceAgainst(*arm.shoulder, *arm.elbow, uR, solids, isClearSolid).clearance
            cF = capsuleClearanceAgainst(*arm.elbow, *arm.wrist, fR, solids, isClearSolid).clearance
            cH = capsuleClearanceAgainst(*arm.handA, *arm.handB, hR, solids, isClearSolid).clearance
            return Obj(minC=min(cU, cF, cH), clamped=clamped)

        bestRes = evalCandidate(wantedLocal, baseSwivel, floorLocal)
        if bestRes.minC < 0.006 * s:
            # Fast swivel-first search staying inside anatomically natural range first; only tuck tighter
            # inside narrow tub enclosures (`wrap.0/wrap.2`) when neutral swivels cannot clear.
            swivels = ([baseSwivel, 0.0, 0.20, -0.14, 0.42, 0.65, 0.90, -0.35] if allowHighSwivel and not tightEnclosure
                else [baseSwivel, 0.0, -0.14, -0.35, -0.55, 0.20, 0.42]) if relaxed else [baseSwivel, 0.25, 0.55, 0.0,
                -0.20, 0.85, 1.15]
            for sw in swivels:
                r = evalCandidate(wantedLocal, sw, floorLocal)
                if r.minC > bestRes.minC + 0.0005:
                    bestRes = r
                    bestLocal = r.clamped
                    bestSwivel = sw
                    bestFloor = floorLocal
                if bestRes.minC >= 0.007 * s:
                    break

            # If swivel alone still clips a tight wing/backrest/post, try small height/forward/inward nudges.
            if bestRes.minC < 0.006 * s:
                dzList = [0, 0.05 * s, 0.10 * s, 0.16 * s, 0.22 * s, 0.28 * s]
                dxList = [0, -side * 0.04 * s, -side * 0.09 * s, -side * 0.14 * s, -side * 0.18 * s]
                dyList = [0, 0.016 * s, 0.036 * s, -0.025 * s, 0.075 * s]
                fastSw = ([0.0, 0.24, 0.55, 0.90, -0.14, -0.38] if allowHighSwivel and not tightEnclosure else [0.0,
                    -0.14, -0.38, -0.55, 0.24]) if relaxed else [0.25, 0.60, 0.90, -0.18]
                outer_done = False
                for dy in dyList:
                    for dz in dzList:
                        for dx in dxList:
                            cand = [wantedLocal[0] + dx, wantedLocal[1] + dy, wantedLocal[2] + dz]
                            fl = floorLocal + dy if not nil(floorLocal) else None
                            for sw in fastSw:
                                r = evalCandidate(cand, sw, fl)
                                if r.minC > bestRes.minC + 0.001:
                                    bestRes = r
                                    bestLocal = r.clamped
                                    bestSwivel = sw
                                    bestFloor = fl
                                if r.minC >= 0.007 * s:
                                    outer_done = True
                                    break
                            if outer_done:
                                break
                        if outer_done:
                            break
                    if outer_done:
                        break

    hand = pose.hands[i]
    hand.pos = atPlace(pose.root, bestLocal[0], bestLocal[1], bestLocal[2])
    hand.quat = handQuat(pose.root.yaw, pitch, localYaw, roll)
    hand.hold = 1
    hand.swivel = bestSwivel
    hand.roll = 0
    hand.floor = pose.root.y + bestFloor if not nil(bestFloor) else None
    hand.shape = shape
    return bestLocal

def placeHandOnThigh(figure, pose, i, along=0.62, opts=undefined):
    """Place a hand cleanly on the figure's own thigh while clearing chair backs, wraps and posts."""
    if opts is undefined:
        opts = Obj()
    s = figure.dims.scale
    leg = predictLegLocal(figure, pose, i)
    hx, hy, hz = take(leg.hip, 3)
    ux, uy, uz = take(leg.upperDir, 3)
    len_ = RIG.thigh * s
    px = hx + ux * along * len_
    py = hy + uy * along * len_
    pz = hz + uz * along * len_

    thickness = 0.088 * (0.94 + 0.06 * figure.build) * (1.04 - 0.08 * (along - 0.36) / 0.28)
    nx = -ux * uy
    ny = 1 - uy * uy
    nz = -uz * uy
    nLen = got if truthy(got := math.hypot(nx, ny, nz)) else 1
    lift = (thickness + default(opts.clearance, 0.015)) * s
    target = [px + nx / nLen * lift + (opts.dx or 0), py + ny / nLen * lift + (opts.dy or 0),
        pz + nz / nLen * lift + (opts.dz or 0)]
    pitch = -math.asin(clamp(uy, -1, 1))
    localYaw = math.atan2(ux, uz)
    return placeHandClear(figure, pose, opts.ctx or None, i, target, Obj(floorLocal=default(opts.floorLocal, None),
        swivel=default(opts.swivel, None), pitch=pitch, localYaw=localYaw, shape=HAND_PRESETS.rest_flat
        if nil(opts.shape) else opts.shape))

def placeHandOnSupport(figure, pose, ctx, i, localTarget, supportTopY, opts=undefined):
    """Place a hand cleanly on a horizontal rest surface (armrest, sofa back top, counter, table)."""
    if opts is undefined:
        opts = Obj()
    s = figure.dims.scale
    # Palm capsule bottom sits ~5 mm below grasp target, so +14 mm puts palm flush on the surface!
    handLift = default(opts.handLift, 0.014 * s)
    targetY = max(localTarget[1], supportTopY + handLift)
    return placeHandClear(figure, pose, ctx, i, [localTarget[0], targetY, localTarget[2]], Obj(floorLocal=None,
        swivel=default(opts.swivel, 0.05), pitch=default(opts.pitch, 0), localYaw=default(opts.localYaw, 0),
        roll=default(opts.roll, 0), shape=HAND_PRESETS.rest_flat if nil(opts.shape) else opts.shape,
        maxFrac=default(opts.maxFrac, 0.92), allowHighSwivel=True))

def blendPoseSmooth(figure, poseA, poseB, q):
    """Blend two poses smoothly with shortest-arc hand quaternion slerp and consistent `hand.floor`
    handling (zero one-frame `ARM_JUMP` or antipodal quaternion spin).
    """
    out = blendPose(poseA, poseB, q)
    for i in range(2):
        qA = poseA.hands[i].quat
        qB = poseB.hands[i].quat
        if truthy(qA) and truthy(qB):
            _q0.set(qA[0], qA[1], qA[2], qA[3]).normalize()
            _q1.set(qB[0], qB[1], qB[2], qB[3]).normalize()
            if _q0.dot(_q1) < 0:
                _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w)
            _q0.slerp(_q1, clamp(q, 0, 1))
            out.hands[i].quat = [_q0.x, _q0.y, _q0.z, _q0.w]
        fA = poseA.hands[i].floor
        fB = poseB.hands[i].floor
        out.hands[i].floor = lerp(fA, fB, q) if not nil(fA) and not nil(fB) else None
    return out

def transformSolidToPlace(solid, pieceToPlace):
    """Transform an axis-aligned box `[min, max]` in `piece` space into place-local AABB."""
    minX = math.inf
    minY = math.inf
    minZ = math.inf
    maxX = -math.inf
    maxY = -math.inf
    maxZ = -math.inf
    min_, max_ = solid.min, solid.max
    for c in range(8):
        _v0.set(max_[0] if u32(c) & 1 else min_[0], max_[1] if u32(c) & 2 else min_[1],
            max_[2] if u32(c) & 4 else min_[2]).applyMatrix4(pieceToPlace)
        if _v0.x < minX:
            minX = _v0.x
        if _v0.x > maxX:
            maxX = _v0.x
        if _v0.y < minY:
            minY = _v0.y
        if _v0.y > maxY:
            maxY = _v0.y
        if _v0.z < minZ:
            minZ = _v0.z
        if _v0.z > maxZ:
            maxZ = _v0.z
    return Obj(name=solid.name, minX=minX, minY=minY, minZ=minZ, maxX=maxX, maxY=maxY, maxZ=maxZ)

# ── 1. Seat Context Extraction ───────────────────────────────────────────────
# Extracts a stage- and place-local geometric description of `piece` for `figure`.
# Reads only public anchors, `userData.info` and tagged `solids`. Works on every catalog seat
# (single, multi-seat, recline, swivel, rocker, bar stool, floor chair) and legacy chairs.
def detectTableForSeat(stage, piece, place, seatY, worldToPlace):
    """Finds a paired or directly-ahead table in `stage` when the caller did not pass one."""
    root = stage or piece.parent
    if not root:
        return None
    pairedId = get(get(get(piece.userData, "nx"), "furniture"), "pairedSurfaceId") or None
    found = None
    bestZ = math.inf
    def visit(o, *_):
        nonlocal found, bestZ
        if o == piece:
            return
        surfs = get(get(o.userData, "nx"), "surfaces")
        if isinstance(surfs, list) and len(surfs):
            s = next((q for q in surfs if same(q.id, pairedId)), undefined) if pairedId else next((q for q in surfs
                if q.type != "floor"), undefined)
            if s and s.type != "floor":
                o.updateWorldMatrix(True, False)
                m = _m1.copy(worldToPlace).multiply(o.matrixWorld)
                pts = s.polygon if truthy(s.polygon) else [[s.rect.minX, s.rect.minZ], [s.rect.maxX, s.rect.minZ],
                    [s.rect.maxX, s.rect.maxZ], [s.rect.minX, s.rect.maxZ]] if s.rect else None
                if pairedId and same(s.id, pairedId):
                    found = o
                    bestZ = -math.inf
                    return
                if truthy(pts):
                    minX = math.inf
                    maxX = -math.inf
                    minZ = math.inf
                    maxZ = -math.inf
                    topY = 0
                    for i in range(len(pts)):
                        _v0.set(pts[i][0], s.topY, pts[i][1]).applyMatrix4(m)
                        if _v0.x < minX:
                            minX = _v0.x
                        if _v0.x > maxX:
                            maxX = _v0.x
                        if _v0.z < minZ:
                            minZ = _v0.z
                        if _v0.z > maxZ:
                            maxZ = _v0.z
                        topY = _v0.y
                    if topY > seatY + 0.14 and topY < seatY + 0.55 and minX < 0.14 and maxX > -0.14 and minZ > 0.04 and minZ < 0.52 and maxZ > minZ and minZ < bestZ:
                        bestZ = minZ
                        found = o
        for i in range(js_length(o.children)):
            visit(o.children[i])
    visit(root)
    return found

def seatContextOf(figure, piece, opts=undefined, *_):
    placeIndex, recline, counter, table = fields(opts, placeIndex=0, recline=False, counter=None, table=None)
    stage = get(get(figure, "root"), "parent") or None
    if not piece:
        raise JsTypeError("seatContextOf: expected a seat object")
    piece.updateWorldMatrix(True, True)

    anchors = get(piece.userData, "anchors") or Obj()
    place = piece
    if recline and anchors.recline:
        place = anchors.recline
    elif isinstance(anchors.places, list) and js_length(anchors.places) > 0:
        idx = clamp(math.floor(placeIndex), 0, js_length(anchors.places) - 1)
        place = anchors.places[idx]
    place.updateWorldMatrix(True, True)

    seat = _motions.seatSpecOf(figure, place)
    placeRoot = Obj(x=seat.x, y=seat.floorY, z=seat.z, yaw=seat.yaw)
    seatY = seat.y - seat.floorY

    placeToStage = _m0.makeRotationY(seat.yaw)
    placeToStage.setPosition(seat.x, seat.floorY, seat.z)
    stageToWorld = stage.matrixWorld if stage else _m1.identity()
    placeToWorld = stageToWorld.clone().multiply(placeToStage)
    worldToPlace = placeToWorld.clone().invert()

    companion = counter or table or (detectTableForSeat(stage, piece, place, seatY,
        worldToPlace) if not recline else None)
    if companion:
        companion.updateWorldMatrix(True, True)

    cacheKey = f"{text(piece.uuid)}|{text(placeIndex)}|{1 if recline else 0}|{matKey(piece.matrixWorld)}|{movingSubnodeKey(piece)}|{text(companion.uuid) + ":" + matKey(companion.matrixWorld) if companion else ""}|{matKey(stage.matrixWorld) if stage else ""}"
    hit = _ctxCache.get(cacheKey)
    if hit:
        return hit

    pieceAnchors = anchorsOf(piece) or Obj()
    placeAnchors = anchorsOf(place) or Obj()
    seatFrame = placeAnchors.seat or pieceAnchors.seat or Obj()
    info = get(piece.userData, "info") or Obj()
    placeInfo = get(place.userData, "info") or Obj()
    solids = placeSolidsOf(piece, worldToPlace, False)

    pitch = default(seatFrame.pitch, 0)
    backPitch = default(seatFrame.backPitch, 0)
    backHeight = default(seatFrame.backHeight, None)
    armHeight = default(seatFrame.armHeight, None)
    legless = bool(seatFrame.legless)
    sink = default(seatFrame.sink, 0)
    seatWidth = default(info.seatWidth if nil(seatFrame.width) else seatFrame.width, 0.5)
    totalWidth = default(info.seatWidth, seatWidth)
    seatDepth = default(info.seatDepth if nil(seatFrame.depth) else seatFrame.depth, 0.45)

    # Measure actual front edge and seat surface top height from place-local solids.
    frontAhead = default(placeInfo.ahead, seatDepth * 0.5)
    frontTopY = seatY
    measuredFrontZ = -math.inf
    for sol in solids:
        if sol.minX > 0.16 or sol.maxX < -0.16:
            continue
        if sol.maxY < seatY - 0.12 or sol.maxY > seatY + (0.28 if recline else 0.08):
            continue
        if sol.maxZ <= 0.02:
            continue
        if Regex("back|roll|wrap|quilt|slat|crest|stile|leg|foot|rail|base", "i").test(sol.name):
            continue
        if sol.maxZ > measuredFrontZ:
            measuredFrontZ = sol.maxZ
    if is_finite(measuredFrontZ) and measuredFrontZ > 0.08 and not recline and not (info.seatDepth > 0.9
            and not recline):
        frontAhead = max(frontAhead, measuredFrontZ)
    for sol in solids:
        if sol.minX <= 0.20 and sol.maxX >= -0.20 and sol.maxZ >= -0.04 and sol.minZ <= frontAhead + 0.04:
            if sol.maxY <= seatY + 0.075 and sol.maxY > frontTopY and not Regex("back|roll|wrap|quilt|bolster|arm|rail",
                    "i").test(sol.name):
                frontTopY = sol.maxY

    # Lateral clear width between side arms/rolls/wraps at hip/thigh height (seatY + 0.04 .. seatY + 0.28).
    clearRightX = -math.inf
    clearLeftX = math.inf
    for sol in solids:
        if sol.maxY < seatY + 0.045 or sol.minY > seatY + 0.30:
            continue
        if sol.maxZ < -0.15 or sol.minZ > frontAhead + 0.05:
            continue
        if sol.maxX < -0.08 and sol.maxX > clearRightX:
            clearRightX = sol.maxX
        if sol.minX > 0.08 and sol.minX < clearLeftX:
            clearLeftX = sol.minX

    def padTopYAt(z, halfW=undefined, *_):
        """Maximum seat/pad surface height at sitter-local `z`."""
        if halfW is undefined:
            halfW = 0.16
        top = seatY
        for sol in solids:
            if sol.minX <= halfW and sol.maxX >= -halfW and sol.minZ <= z + 0.03 and sol.maxZ >= z - 0.03:
                if not Regex("wrap|crest|bolster|roll|back|arm|rail|base",
                        "i").test(sol.name) and sol.maxY <= seatY + 0.25 and sol.maxY > top:
                    top = sol.maxY
        return top

    def fn(f):
        f.node.updateWorldMatrix(True, False)
        wp = anchorPoint(f, _v0.set(0, 0, 0)).clone().applyMatrix4(worldToPlace)
        wn = anchorAxis(f, "y", _v1.set(0, 1, 0)).clone().transformDirection(worldToPlace).normalize()
        wz = anchorAxis(f, "z", _v2.set(0, 0, 1)).clone().transformDirection(worldToPlace).normalize()
        return Obj(kind=f.kind, at=[wp.x, wp.y, wp.z], normal=[wn.x, wn.y, wn.z], z=[wz.x, wz.y, wz.z], width=f.width,
            depth=f.depth, node=f.node, frame=f)
    restFrames = [fn(v) for v in (pieceAnchors.rest if truthy(pieceAnchors.rest) else [])]

    backRest = next((r for r in restFrames if r.kind == "back"), undefined) or None
    headRest = next((r for r in restFrames if r.kind == "head"), undefined) or None

    def backFaceZAt(y, halfW=undefined, *_):
        """Frontmost solid face Z of backrest at height `y` (place-local). Returns `null` if backless."""
        if halfW is undefined:
            halfW = 0.16
        maxZ = -math.inf
        for sol in solids:
            if sol.minX > halfW or sol.maxX < -halfW:
                continue
            if sol.maxY < y - 0.05 or sol.minY > y + 0.05:
                continue
            if sol.maxY <= seatY + 0.035:
                continue
            if sol.maxZ > 0.02:
                continue
            if Regex("cushion|mattress|deck|seat", "i").test(sol.name) and sol.maxY <= seatY + 0.05:
                continue
            if sol.maxZ > maxZ:
                maxZ = sol.maxZ
        if is_finite(maxZ):
            return maxZ
        if backRest:
            return backRest.at[2] - (y - backRest.at[1]) * math.tan(backPitch)
        return None

    # Backrest top rail (for draping an arm along a sofa or bench back).
    backTop = None
    topY = -math.inf
    topZ = -0.25
    for sol in solids:
        if sol.minX > 0.35 or sol.maxX < -0.35:
            continue
        if sol.maxZ > -0.04 or sol.maxY <= seatY + 0.12:
            continue
        if sol.maxY > topY:
            topY = sol.maxY
            topZ = (sol.minZ + sol.maxZ) * 0.5
    if is_finite(topY):
        backTop = Obj(y=topY, z=topZ, width=totalWidth)
    elif not nil(backHeight) and backRest:
        backTop = Obj(y=backHeight, z=backRest.at[2] - (backHeight - backRest.at[1]) * math.tan(backPitch),
            width=backRest.width)

    # Side armrests reachable from this place (`[0]` right `-X`, `[1]` left `+X`).
    armRests = [None, None]
    for r in restFrames:
        if not r.kind in ("forearm", "elbow", "hand",):
            continue
        lx = r.at[0]
        if abs(lx) < 0.14 or abs(lx) > 0.56:
            continue
        idx = 0 if lx < 0 else 1
        solidTopY = r.at[1]
        for sol in solids:
            if sol.minX <= lx + 0.08 and sol.maxX >= lx - 0.08 and sol.minZ <= r.at[2] + 0.15 and sol.maxZ >= r.at[2] - 0.15:
                if sol.maxY > solidTopY and sol.maxY <= r.at[1] + 0.06:
                    solidTopY = sol.maxY
        candidate = Obj(x=lx, y=solidTopY, z=r.at[2], width=r.width, depth=r.depth, kind=r.kind, node=r.node)
        if not at(armRests, idx) or abs(lx) < abs(armRests[idx].x):
            put(armRests, idx, candidate)

    # Foot rail (stool's own `foot` rest anchor or paired counter's rail).
    footRail = None
    footRest = next((r for r in restFrames if r.kind == "foot"), undefined)
    if footRest:
        railTopY = footRest.at[1]
        for sol in solids:
            if Regex("footBar|rail", "i").test(sol.name) and sol.maxY > railTopY and sol.maxY < seatY - 0.15:
                railTopY = sol.maxY
        footRail = Obj(x=footRest.at[0], y=railTopY, z=footRest.at[2], width=footRest.width, depth=footRest.depth,
            node=footRest.node, source="stool")
    elif placeInfo.rail:
        footRail = Obj(x=0, y=placeInfo.rail.y, z=placeInfo.rail.ahead, width=seatWidth * 0.72, depth=0.03, node=place,
            source="place")

    # Paired counter / low table geometry & collision solids in place-local coordinates.
    tableInfo = None
    counterRail = None
    companionSolids = []
    if companion:
        compToPlace = worldToPlace.clone().multiply(companion.matrixWorld)
        compSolids = placeSolidsOf(companion, worldToPlace, True)
        for i in range(len(compSolids)):
            companionSolids.append(compSolids[i])
        surf = get(get(get(companion.userData, "nx"), "surfaces"), 0)
        cInfo = get(companion.userData, "info") or Obj()
        if surf:
            nearZ = math.inf
            poly = surf.polygon if truthy(surf.polygon) else [[surf.rect.minX, surf.rect.minZ], [surf.rect.maxX,
                surf.rect.minZ], [surf.rect.maxX, surf.rect.maxZ], [surf.rect.minX,
                surf.rect.maxZ]] if surf.rect else []
            for px, pz, *_ in poly:
                _v0.set(px, surf.topY, pz).applyMatrix4(compToPlace)
                if _v0.z > 0.02 and _v0.z < nearZ:
                    nearZ = _v0.z
            _v0.set(0, surf.topY, 0).applyMatrix4(compToPlace)
            topYLocal = _v0.y
            _v0.set(0, surf.topY - 0.05 if nil(surf.underApronY) else surf.underApronY, 0).applyMatrix4(compToPlace)
            underYLocal = _v0.y
            tableInfo = Obj(obj=companion, topY=topYLocal, underApronY=underYLocal,
                nearZ=nearZ if is_finite(nearZ) else 0.24)
            if not nil(cInfo.footRailY) and not nil(cInfo.footRailZ):
                _v0.set(0, cInfo.footRailY, cInfo.footRailZ).applyMatrix4(compToPlace)
                counterRail = Obj(x=0, y=_v0.y, z=_v0.z, width=1.4, depth=0.038, source="counter")
    allSolids = concat(solids, companionSolids) if len(companionSolids) else solids

    placePosPiece = place.position.clone()
    rocker = Obj(radius=info.runnerRadius, axisZ=default(info.runnerZ, 0), period=default(info.rockPeriod, 1.8),
        periodSeated=default(info.rockPeriodSeated, 2.45), limit=default(info.rockLimit,
        0.2)) if not nil(info.runnerRadius) else None

    return cachePut(_ctxCache, cacheKey, Obj(cacheKey=cacheKey, piece=piece, place=place, placeIndex=placeIndex,
        seat=seat, root=placeRoot, seatY=seatY, frontAhead=frontAhead, frontTopY=frontTopY, clearRightX=clearRightX,
        clearLeftX=clearLeftX, seatWidth=seatWidth, totalWidth=totalWidth, seatDepth=seatDepth, placeX=placePosPiece.x,
        pitch=pitch, backPitch=backPitch, backHeight=backHeight, armHeight=armHeight, legless=legless, sink=sink,
        backRest=backRest, headRest=headRest, backTop=backTop, armRests=armRests, footRail=footRail,
        counterRail=counterRail, table=tableInfo, rocker=rocker, swivel=bool(get(get(piece.userData, "api"),
        "setSwivel")), reclineApi=bool(get(get(piece.userData, "api"), "setRecline")), solids=solids,
        companionSolids=companionSolids, allSolids=allSolids, worldToPlace=worldToPlace, placeToWorld=placeToWorld,
        backFaceZAt=backFaceZAt, padTopYAt=padTopYAt))

# ── Shared Biomechanical Leg & Backrest Solvers ──────────────────────────────
def evalLegsAgainstSolids(figure, ctx, hipDx, hipDy, hipDz, footZ, pitch, toeBend, stanceWidth, yawSpread=0.07):
    """Evaluates actual 3D capsule clearance of both thighs and shins against `ctx.solids` for a
    candidate `(hipDx, hipDy, hipDz, footZ, pitch, toeBend, stanceWidth)`.
    """
    d = figure.dims
    s = d.scale
    legFill = 0.94 + 0.06 * figure.build
    thighR = 0.076 * legFill * s
    shinR = 0.062 * legFill * s
    thigh = RIG.thigh * s
    shin = RIG.shin * s
    ankleY = d.ankle * math.cos(pitch) + RIG.ball * s * math.sin(pitch)
    ankleAlong = RIG.ball * s * (1 - math.cos(pitch)) + d.ankle * math.sin(pitch)
    solids = ctx.solids

    minThigh = math.inf
    minShin = math.inf
    maxRes = 0

    for i in range(2):
        side = 1 if i else -1
        hx = hipDx + side * RIG.hipX * s
        fx = hipDx + side * stanceWidth
        az = footZ + ankleAlong * math.cos(side * yawSpread)
        ax = fx + ankleAlong * math.sin(side * yawSpread)
        _v0.set(hx, hipDy, hipDz)
        _v1.set(ax, ankleY, az)
        _legOpts.refVector.set(side * 0.08, 0, 1).applyAxisAngle(UP, side * yawSpread)
        _legOpts.softZone = 0.004 * (thigh + shin)
        solve2BoneSoftIK(_v0, _v1, thigh, shin, 0, _legOpts, _legOut)
        res = abs(_legOut.rawDist - _legOut.effDist)
        if res > maxRes:
            maxRes = res
        kx = _legOut.mid[0]
        ky = _legOut.mid[1]
        kz = _legOut.mid[2]
        ex = _legOut.end[0]
        ey = _legOut.end[1]
        ez = _legOut.end[2]

        cT = capsuleClearanceAgainst(hx, hipDy, hipDz, kx, ky, kz, thighR, solids).clearance
        cS = capsuleClearanceAgainst(kx, ky, kz, ex, ey, ez, shinR, solids).clearance
        if cT < minThigh:
            minThigh = cT
        if cS < minShin:
            minShin = cS
    return Obj(minThigh=minThigh, minShin=minShin, worst=min(minThigh, minShin), maxRes=maxRes)

def solveClearedFloorFeet(figure, ctx, hipDx, hipZ, hipYBase, opts=undefined):
    """Computes planted-foot parameters `(footZ, pitch, toeBend, hipLift)` that achieve strictly
    positive capsule clearance (`>= +4 mm`) for BOTH thighs and shins against every solid in `ctx`.
    """
    extraForward, stanceWidth, yawSpread, maxHipLift, allowHeelLift = fields(opts, extraForward=0, stanceWidth=None,
        yawSpread=0.07, maxHipLift=None, allowHeelLift=True)
    d = figure.dims
    s = d.scale
    legFill = 0.94 + 0.06 * figure.build
    shinR = 0.062 * legFill * s
    thighR = 0.076 * legFill * s
    topY = max(ctx.seatY, ctx.frontTopY)
    effMaxLift = max(0.055, topY - ctx.seatY + 0.045) if nil(maxHipLift) else maxHipLift

    widths = [stanceWidth] if not nil(stanceWidth) else [0.112 * s, 0.088 * s]
    pitches = [0] if not allowHeelLift else [0, 0.25, 0.50,
        0.78] if d.ankle + RIG.shin * s >= topY + thighR + 0.015 * s else [0, 0.30, 0.60, 0.85]

    best = None
    targetClear = 0.0055 * s

    # Build progressive hip-lift ladder covering raised/pitched front bolsters (e.g. shell_lounge).
    lifts = [0]
    l = 0.010
    while l <= effMaxLift + 1e-6:
        lifts.append(l * s)
        l += 0.012

    # Try flat soles (`pitch = 0`) across reasonable hip lifts FIRST so sitters plant whole shoes
    # flat on the floor rather than perching on tip-toes whenever a +10 mm cushion adjustment clears!
    for p in pitches:
        for hipLift in lifts:
            hipY = hipYBase + hipLift
            for sw in widths:
                ankleY = d.ankle * math.cos(p) + RIG.ball * s * math.sin(p)
                ankleAlong = RIG.ball * s * (1 - math.cos(p)) + d.ankle * math.sin(p)
                drop = max(0.02, hipY - ankleY)
                maxReachZ = 0.968 * math.sqrt(max(0.005, d.legReach * d.legReach - drop * drop))
                minZ = max(hipZ + 0.20 * s, ctx.frontAhead + shinR + 0.014 * s - ankleAlong) + extraForward
                maxZ = hipZ + maxReachZ - ankleAlong
                if maxZ < hipZ + 0.14 * s:
                    continue

                startZ = min(minZ, maxZ)
                steps = 14
                for k in range(steps + 1):
                    fz = lerp(startZ, maxZ, div(k, steps))
                    ev = evalLegsAgainstSolids(figure, ctx, hipDx, hipY, hipZ, fz, p, p, sw, yawSpread)
                    if ev.maxRes > 0.0005:
                        continue
                    if not best or ev.worst > best.worst + 0.001:
                        best = merge(Obj(footZ=fz, pitch=p, toeBend=p, stanceWidth=sw, yawSpread=yawSpread,
                            hipLift=hipLift), ev)
                    if ev.worst >= targetClear:
                        return merge(Obj(footZ=fz, pitch=p, toeBend=p, stanceWidth=sw, yawSpread=yawSpread,
                            hipLift=hipLift), ev)
    return best or Obj(footZ=ctx.frontAhead + 0.14 * s, pitch=0, toeBend=0, stanceWidth=widths[0], yawSpread=yawSpread,
        hipLift=0, minThigh=-0.01, minShin=-0.01, worst=-0.01)

def cachedFit(cache, figure, ctx, opts):
    """Cached `fitSeat` wrapper keyed by context, figure dimensions, garment state, and goal options."""
    key = f"{text(ctx.cacheKey)}|{text(_seat_fit.seatProfile(ctx).sig)}|{fixed(figure.dims.height, 4)}|{fixed(figure.build, 3)}|{text(default(figure.standingSwivel, ""))}|{text(default(figure.coat, ""))}|{1 if figure.garments else 0}|{1 if figure.dims.articulated else 0}|{text(default(opts.goal, "settled"))}|{text(default(opts.armRest, "both"))}|{text(default(opts.slouch, 0))}|{text(default(opts.extraRecline, 0))}|{text(default(opts.footForward, ""))}"
    hit = cache.get(key)
    if hit:
        _seat_fit.rememberSeat(figure, ctx)  # another person of the same build has to know the seat too
        return merge(hit, pose=clonePose(hit.pose))
    fit = _seat_fit.fitSeat(figure, ctx, opts)
    cachePut(cache, key, merge(fit, pose=clonePose(fit.pose)))
    return fit

def uprightFit(figure, ctx, footForward=undefined):
    """How `figure` sits upright on the front of the seat, ready to rise (kept, so that every frame of a transfer is cheap)."""
    if footForward is undefined:
        footForward = None
    return cachedFit(_frontCache, figure, ctx, Obj(goal="upright", armRest="none", footForward=footForward))

def settledFit(figure, ctx, opts=undefined):
    """How `figure` settles on the seat: `fitSeat()`, kept."""
    if opts is undefined:
        opts = Obj()
    return cachedFit(_settledCache, figure, ctx, merge(Obj(goal="settled"), opts))

def buildSettledPose(figure, ctx, opts):
    return settledFit(figure, ctx, opts).pose

def buildFrontEdgeSpec(figure, ctx, opts=undefined):
    """Computes an upright front-edge fit on the drawn seat for `poseSettleBack(u=0)` and
    `poseSitAndSettle`.
    """
    opts = default(opts, Obj())
    footForward = opts.footForward
    if footForward is undefined:
        footForward = None
    fit = uprightFit(figure, ctx, footForward)
    seat = _motions.seatSpecOf(figure, ctx.place)
    footZ = stageToLocal(ctx.root, fit.pose.feet[0].pos)[2]
    return Obj(seat=seat, fit=fit, hipDx=fit.pose.hips.dx or 0, hipDz=fit.z, frontFF=max(0.32 * figure.dims.scale,
        footZ - fit.z + 0.03 * figure.dims.scale), pose=fit.pose)

def ensureLegsClear(figure, pose, ctx, opts=undefined):
    """Post-adjustment leg clearance guard for lounged/turned seated poses: searches minimal monotone-
    improving adjustments `(dz, pitch, hipLift)` per leg against `ctx.allSolids` and NEVER accepts
    an adjustment that over-stretches `legReach` or reduces clearance.
    """
    allowLift, maxLift = fields(opts, allowLift=True, maxLift=0.036)
    s = figure.dims.scale
    r = pose.root
    legFill = 0.94 + 0.06 * figure.build
    thighR = 0.076 * legFill * s
    shinR = 0.062 * legFill * s
    solids = ctx.allSolids if truthy(ctx.allSolids) else ctx.solids
    targetC = 0.0085 * s

    def evalSingleLeg(i):
        leg = predictLegLocal(figure, pose, i)
        ft = pose.feet[i]
        targetA = undefined
        if truthy(ft.anklePos):
            targetA = stageToLocal(r, ft.anklePos)
        else:
            fp = ft.pitch or 0
            tb = ft.toeBend or 0
            pivot = RIG.ball * s if fp > 0 else -RIG.heel * s if fp < 0 else 0
            forePitch = max(0, fp - tb)
            along = pivot - pivot * math.cos(fp) + figure.dims.ankle * math.sin(fp) + (0.073 * s * (1
                - math.cos(forePitch)) if forePitch > 1e-6 else 0)
            up = figure.dims.ankle * math.cos(fp) + pivot * math.sin(fp) + (0.073 * s * math.sin(forePitch)
                if forePitch > 1e-6 else 0)
            fx = math.sin(r.yaw if nil(ft.yaw) else ft.yaw)
            fz = math.cos(r.yaw if nil(ft.yaw) else ft.yaw)
            targetA = stageToLocal(r, [ft.pos[0] + fx * along, ft.pos[1] + up, ft.pos[2] + fz * along])
        rawDist = math.hypot(targetA[0] - leg.hip[0], targetA[1] - leg.hip[1], targetA[2] - leg.hip[2])
        if rawDist > figure.dims.legReach * 0.985:
            return -1
        cT = capsuleClearanceAgainst(*leg.hip, *leg.knee, thighR, solids).clearance
        cS = capsuleClearanceAgainst(*leg.knee, *leg.ankle, shinR, solids).clearance
        return min(cT, cS)

    for i in range(2):
        bestC = evalSingleLeg(i)
        if bestC >= targetC:
            continue
        ft = pose.feet[i]
        if truthy(ft.anklePos):
            origA = stageToLocal(r, ft.anklePos)
            origHipY = pose.hips.dy
            bestA = origA[:]
            bestHipY = origHipY
            lifts = [0, 0.014 * s, 0.028 * s, min(maxLift * s, 0.042 * s)] if allowLift else [0]
            outerAnk_done = False
            for hl in lifts:
                pose.hips.dy = origHipY + hl
                for dy in [0, 0.015 * s, 0.03 * s, 0.05 * s, 0.08 * s]:
                    for dz in [0, 0.02 * s, 0.04 * s, 0.07 * s, -0.02 * s]:
                        cand = [origA[0], origA[1] + dy + hl, origA[2] + dz]
                        ft.anklePos = atPlace(r, cand[0], cand[1], cand[2])
                        ft.pos = atPlace(r, cand[0], max(0.02 * s, cand[1] - figure.dims.ankle), cand[2])
                        c = evalSingleLeg(i)
                        if c > bestC + 0.0005:
                            bestC = c
                            bestA = cand
                            bestHipY = origHipY + hl
                        if bestC >= targetC:
                            outerAnk_done = True
                            break
                    if outerAnk_done:
                        break
                if outerAnk_done:
                    break
            pose.hips.dy = bestHipY
            ft.anklePos = atPlace(r, bestA[0], bestA[1], bestA[2])
            ft.pos = atPlace(r, bestA[0], max(0.02 * s, bestA[1] - figure.dims.ankle), bestA[2])
        else:
            origLoc = stageToLocal(r, ft.pos)
            origPitch = ft.pitch or 0
            origHipY = pose.hips.dy
            best = Obj(c=bestC, loc=origLoc[:], pitch=origPitch, hipY=origHipY)
            lifts = [0, 0.010 * s, 0.020 * s, 0.032 * s, min(maxLift * s, 0.048 * s)] if allowLift else [0]
            pitches = [origPitch, min(0.75, origPitch + 0.20), min(0.88, origPitch + 0.45), 0]
            dzs = [0, 0.02 * s, 0.04 * s, 0.07 * s, 0.11 * s, -0.02 * s, -0.05 * s, -0.08 * s, -0.11 * s]
            outerFix_done = False
            for hl in lifts:
                pose.hips.dy = origHipY + hl
                for fp in pitches:
                    ft.pitch = fp
                    ft.toeBend = fp
                    for dz in dzs:
                        ft.pos = atPlace(r, origLoc[0], origLoc[1], origLoc[2] + dz)
                        c = evalSingleLeg(i)
                        if c > best.c + 0.0005:
                            best = Obj(c=c, loc=[origLoc[0], origLoc[1], origLoc[2] + dz], pitch=fp, hipY=origHipY + hl)
                        if best.c >= targetC:
                            outerFix_done = True
                            break
                    if outerFix_done:
                        break
                if outerFix_done:
                    break
            pose.hips.dy = best.hipY
            ft.pitch = best.pitch
            ft.toeBend = best.pitch
            ft.pos = atPlace(r, best.loc[0], best.loc[1], best.loc[2])

def blendSeatedStep(figure, poseA, poseB, u, opts=undefined, *_):
    """Blend two seated poses while smoothly fading `hand.floor` and stepping any relocating foot in a
    staggered non-sliding arc (0.000 mm skate while planted; zero elbow pop on frame 1).
    """
    lift, stepLead = fields(opts, lift=0.032, stepLead=0)
    q = minJerk(clamp(u, 0, 1))
    out = blendPoseSmooth(figure, poseA, poseB, q)
    turned = [Obj(knee=it.knee, quat=it.quat) for it in out.feet]
    s = figure.dims.scale
    stepWindows = [[0.06, 0.48], [0.24, 0.68]] if stepLead == 0 else [[0.24, 0.68], [0.06, 0.48]]

    for i in range(2):
        fa = poseA.feet[i]
        fb = poseB.feet[i]
        dist = math.hypot(fb.pos[0] - fa.pos[0], fb.pos[1] - fa.pos[1], fb.pos[2] - fa.pos[2])
        dyaw = abs(wrapAngle((fb.yaw or 0) - (fa.yaw or 0)))
        dpitch = abs((fb.pitch or 0) - (fa.pitch or 0))
        if dist < 0.002 and dyaw < 0.02 and dpitch < 0.01 and not truthy(fa.anklePos) and not truthy(fb.anklePos):
            out.feet[i] = merge(fa, pos=slice_of(fa.pos))
            continue
        if truthy(fa.anklePos) or truthy(fb.anklePos) or not fa.planted or not fb.planted:
            arc = math.sin(pi * q) * lift * s
            if truthy(fa.anklePos) or truthy(fb.anklePos):
                aA = fa.anklePos if truthy(fa.anklePos) else legJoints(figure, poseA, i).ankle
                aB = fb.anklePos if truthy(fb.anklePos) else legJoints(figure, poseB, i).ankle
                out.feet[i] = Obj(pos=[lerp(fa.pos[0], fb.pos[0], q), lerp(fa.pos[1], fb.pos[1], q) + arc,
                    lerp(fa.pos[2], fb.pos[2], q)], yaw=lerpAngle(fa.yaw or 0, fb.yaw or 0, q),
                    pitch=lerp(fa.pitch or 0, fb.pitch or 0, q), toeBend=lerp(fa.toeBend or 0, fb.toeBend or 0, q),
                    planted=bool(fa.planted) if q <= 1e-6 else bool(fb.planted) if q >= 1 - 1e-6 else False, rocker=0,
                    anklePos=(slice_of(fa.anklePos) if truthy(fa.anklePos) else None) if q <= 1e-6
                    else (slice_of(fb.anklePos) if truthy(fb.anklePos) else None) if q >= 1 - 1e-6 else [lerp(aA[0],
                    aB[0], q), lerp(aA[1], aB[1], q) + arc, lerp(aA[2], aB[2], q)])
            else:
                out.feet[i] = Obj(pos=[lerp(fa.pos[0], fb.pos[0], q), lerp(fa.pos[1], fb.pos[1], q) + arc,
                    lerp(fa.pos[2], fb.pos[2], q)], yaw=lerpAngle(fa.yaw or 0, fb.yaw or 0, q),
                    pitch=lerp(fa.pitch or 0, fb.pitch or 0, q), toeBend=lerp(fa.toeBend or 0, fb.toeBend or 0, q),
                    planted=bool(fa.planted) if q <= 1e-6 else bool(fb.planted) if q >= 1 - 1e-6 else False, rocker=0,
                    anklePos=None)
            continue

        w0, w1 = take(stepWindows[i], 2)
        if u <= w0:
            out.feet[i] = merge(fa, pos=slice_of(fa.pos), planted=True, anklePos=None)
        elif u >= w1:
            out.feet[i] = merge(fb, pos=slice_of(fb.pos), planted=True, anklePos=None)
        else:
            su = div(u - w0, w1 - w0)
            sq = minJerk(su)
            arc = math.sin(pi * su) * lift * s
            out.feet[i] = Obj(pos=[lerp(fa.pos[0], fb.pos[0], sq), lerp(fa.pos[1], fb.pos[1], sq) + arc, lerp(fa.pos[2],
                fb.pos[2], sq)], yaw=lerpAngle(fa.yaw or 0, fb.yaw or 0, sq), pitch=lerp(fa.pitch or 0, fb.pitch or 0,
                sq), toeBend=lerp(fa.toeBend or 0, fb.toeBend or 0, sq), planted=False, rocker=0, anklePos=None)
    # Knees and shoes with a direction of their own turn on the way, not at its end.
    if q > 0 and q < 1:
        for i in range(2):
            for c in ["knee", "quat"]:
                if at(turned[i], c):
                    out.feet[i][c] = turned[i][c]
    return out

# ── 2. Settling Back & Sit-and-Settle ────────────────────────────────────────
def poseSettleBack(figure, opts=undefined, *_):
    """Slides a seated figure back from the front-edge sitting posture into the backrest at the seat's
    real back angle (`direction = 'back'`), or scoots forward again ready to stand
    (`direction = 'forward'`). Pure function of `u in [0, 1]`.
    """
    piece, seat, placeIndex, u, direction, armRest, footForward, context = fields(opts, piece=None, seat=None,
        placeIndex=0, u=1, direction="back", armRest="both", footForward=None, context=None)
    if direction != "back" and direction != "forward":
        raise RangeError(f"poseSettleBack: expected direction 'back' or 'forward' (got \"{direction}\")")
    ctx = context or (seatContextOf(figure, piece, Obj(placeIndex=placeIndex)) if piece else None)
    if not ctx:
        raise JsTypeError("poseSettleBack: expected `piece` or `context`")
    front = uprightFit(figure, ctx, footForward)
    settled = settledFit(figure, ctx, Obj(armRest=armRest, footForward=footForward))

    progress = 1 - clamp(u, 0, 1) if direction == "forward" else clamp(u, 0, 1)
    if progress <= 0:
        return front.pose
    if progress >= 1:
        return settled.pose
    return _seat_fit.betweenFits(figure, ctx, front, settled, progress)

def applySettleBack(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseSettleBack(figure, opts))

def poseSitAndSettle(figure, opts=undefined, *_):
    """Full continuous stand-to-sit-and-settle sequence (`direction = 'sit'`) or come-forward-and-rise
    (`direction = 'stand'`). Chains `poseSitStand` onto the cleared front-edge perch and
    `poseSettleBack` with zero velocity at the seam so `auditMotionEnvelope` sees zero discontinuity.
    """
    piece, placeIndex, u, direction, armRest, footForward, context = fields(opts, piece=undefined, placeIndex=0, u=1,
        direction="sit", armRest="both", footForward=None, context=None)
    if direction != "sit" and direction != "stand":
        raise RangeError(f"poseSitAndSettle: expected direction 'sit' or 'stand' (got \"{direction}\")")
    ctx = context or seatContextOf(figure, piece, Obj(placeIndex=placeIndex))
    front = buildFrontEdgeSpec(figure, ctx, Obj(footForward=footForward))
    k = clamp(u, 0, 1)
    split = 0.52

    def sitStandCleared(subU, dir):
        return _motions.poseSitStand(figure, Obj(seat=front.seat, u=subU, direction=dir, footForward=footForward))

    def applySeamDelta(p, subProgress):
        if subProgress >= 0.28:
            return p
        w = 1 - minJerk(clamp(subProgress / 0.28, 0, 1))
        if w <= 1e-6:
            return p
        if not ctx._sitSettleDelta:
            ctx._sitSettleDelta = Map()
        dKey = f"{text(figure.uuid or figure.name)}|{text(default(footForward, "d"))}"
        delta = ctx._sitSettleDelta.get(dKey)
        if not truthy(delta):
            seam = sitStandCleared(1, "sit")
            frontPose = uprightFit(figure, ctx, footForward).pose
            delta = [Obj(dx=seam.hands[i].pos[0] - frontPose.hands[i].pos[0], dy=seam.hands[i].pos[1]
                - frontPose.hands[i].pos[1], dz=seam.hands[i].pos[2] - frontPose.hands[i].pos[2],
                dsw=(seam.hands[i].swivel or 0) - (frontPose.hands[i].swivel or 0)) for i in [0, 1]]
            ctx._sitSettleDelta.set(dKey, delta)
        if abs(delta[0].dx) + abs(delta[0].dy) + abs(delta[0].dz) + abs(delta[0].dsw) + abs(delta[1].dx) + abs(delta[1].dy) + abs(delta[1].dz) + abs(delta[1].dsw) < 1e-9:
            return p
        out = clonePose(p)
        for i in range(2):
            out.hands[i].pos[0] += delta[i].dx * w
            out.hands[i].pos[1] += delta[i].dy * w
            out.hands[i].pos[2] += delta[i].dz * w
            out.hands[i].swivel = (out.hands[i].swivel or 0) + delta[i].dsw * w
        return out

    if direction == "sit":
        if k <= split:
            return sitStandCleared(k / split, "sit")
        sub = div(k - split, 1 - split)
        return applySeamDelta(poseSettleBack(figure, Obj(context=ctx, u=sub, direction="back", armRest=armRest,
            footForward=footForward)), sub)
    riseSplit = 1 - split
    if k <= riseSplit:
        sub = div(k, riseSplit)
        return applySeamDelta(poseSettleBack(figure, Obj(context=ctx, u=sub, direction="forward", armRest=armRest,
            footForward=footForward)), 1 - sub)
    return sitStandCleared(div(k - riseSplit, 1 - riseSplit), "stand")

def applySitAndSettle(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseSitAndSettle(figure, opts))

# ── 3. Lounging Variants ─────────────────────────────────────────────────────
LOUNGE_STYLES = freeze_data(["arm_back", "arm_rest", "crossed_knee", "crossed_ankle", "ankle_on_knee", "slouched",
    "perched"])

def slideForward(figure, from_, to, k, opts, *_):
    """`blendSeatedStep()` with the pelvis ahead: it slides forward first, then the legs stretch, or the thighs would be levered into the edge."""
    out = blendSeatedStep(figure, from_, to, k, opts)
    lead = minJerk(clamp(k / 0.5, 0, 1))
    for c in ["dx", "dy", "dz"]:
        out.hips[c] = lerp(at(from_.hips, c) or 0, at(to.hips, c) or 0, lead)
    return out

def overEdge(figure, ctx, pose, share=1):
    """Lifts the hips, softly, as far as the thighs would press deeper into the seat than flesh and cushion give."""
    pass_ = 0
    while pass_ < 2 and share > 0:
        deep = _seat_fit.legsAt(figure, ctx, pose).deep
        pose.hips.dy += 0.5 * share * (deep + math.hypot(deep, 0.006))
        pass_ += 1
    return pose

def poseLounge(figure, opts=undefined, *_):
    """Lounging seated posture variants with left/right symmetry (`side = 'right' | 'left'`),
    pure in `u in [0, 1]` from a settled seated base (`u = 0`) into the variant (`u = 1`).
    """
    piece, placeIndex, style, side, u, base, context = fields(opts, piece=None, placeIndex=0, style="arm_back",
        side="right", u=1, base=None, context=None)
    if not includes(LOUNGE_STYLES, style):
        raise RangeError(f"poseLounge: unknown style \"{style}\" (expected {join(LOUNGE_STYLES, ", ")})")
    ctx = context or (seatContextOf(figure, piece, Obj(placeIndex=placeIndex)) if piece else None)
    if not ctx:
        raise JsTypeError("poseLounge: expected `piece` or `context`")

    s = figure.dims.scale
    r = ctx.root
    legFill = 0.94 + 0.06 * figure.build
    thighR = 0.076 * legFill * s
    sideIdx = SIDE_INDEX(side)
    otherIdx = 1 - sideIdx
    sideSign = SIDE_SIGN(side)
    k = clamp(u, 0, 1)

    settled = clonePose(base) if base else buildSettledPose(figure, ctx, Obj(armRest="both"))
    if k <= 0:
        return settled

    target = clonePose(settled)

    if style == "arm_rest":
        restMode = "both" if side == "both" else side
        withArms = buildSettledPose(figure, ctx, Obj(armRest=restMode))
        if side != "both":
            withArms.spine.yaw = sideSign * 0.06
            withArms.spine.roll = -sideSign * 0.03
            withArms.spineDistribution = makeSpineDist(withArms.spine.pitch, withArms.spine.yaw, withArms.spine.roll)
            withArms.head.yaw = -sideSign * 0.04
            # Re-clear both arms at the slightly turned torso angle.
            for i in range(2):
                _seat_fit.layHand(figure, withArms, ctx, i, Obj(allowArmRest=i == sideIdx, preferNear=i == 1))
        out = blendSeatedStep(figure, settled, withArms, k, Obj(lift=0.02))
        if k > 0 and k < 1:
            arc = math.sin(pi * k)
            q = minJerk(k)
            qY = minJerk(clamp(k * 1.6, 0, 1))
            qX = minJerk(clamp((k - 0.45) / 0.55, 0, 1))
            qSw = minJerk(clamp((k - 0.15) / 0.55, 0, 1))
            swArc = math.sin(pi * clamp((k - 0.20) / 0.80, 0, 1))
            for i in range(2):
                if side == "both" or side == "right" and i == 0 or side == "left" and i == 1:
                    sd = 1 if i else -1
                    a = stageToLocal(r, settled.hands[i].pos)
                    b = stageToLocal(r, withArms.hands[i].pos)
                    out.hands[i].pos = atPlace(r, lerp(a[0], b[0], qX) - sd * 0.18 * s * arc, lerp(a[1], b[1],
                        qY) + 0.20 * s * arc, lerp(a[2], b[2], q))
                    out.hands[i].swivel = lerp(settled.hands[i].swivel or 0, withArms.hands[i].swivel or 0,
                        qSw) + 0.50 * swArc
        return out

    if style == "arm_back":
        if not ctx.backRest and nil(ctx.backHeight) and not ctx.backTop:
            raise RangeError("poseLounge: arm_back requires a seat with a backrest")
        # Turn torso subtly away from the draped arm so shoulder aligns naturally along the backrest top
        # while keeping the shoulder-to-wrist vector strictly out of relaxed-IK's antipodal cone!
        drapeYaw = -sideSign * 0.24
        target.hips.yaw = -sideSign * 0.08
        target.hips.roll = -sideSign * 0.035
        target.spine.yaw = drapeYaw
        target.spine.roll = -sideSign * 0.05
        target.spineDistribution = makeSpineDist(target.spine.pitch, target.spine.yaw, target.spine.roll)
        target.head.yaw = -drapeYaw * 0.68
        target.head.roll = sideSign * 0.035

        bt = ctx.backTop or Obj(y=ctx.seatY + 0.28 * s, z=target.hips.dz - 0.26 * s, width=ctx.totalWidth)
        sh = predictShoulderLocal(figure, target, sideIdx)
        # Drape upper arm & forearm horizontally along the top of the backrest roll (lifted elbow,
        # wrist resting relaxed along the top bolster) rather than letting the elbow sag beneath it.
        relaxedArm = not nil(figure.standingSwivel) and abs(figure.standingSwivel - -0.08) < 0.05
        outDist = clamp(0.42 * s, 0.28 * s, figure.dims.armReach * 0.76)
        handX = sh[0] + sideSign * outDist
        handY = max(bt.y + 0.068 * s, sh[1] - 0.12 * s)
        handZ = max(bt.z + 0.11 * s, sh[2] + 0.01 * s)
        placeHandOnSupport(figure, target, ctx, sideIdx, [handX, handY, handZ], bt.y, Obj(handLift=0.068 * s,
            localYaw=sideSign * 1.15, pitch=0.06, swivel=0.38 if relaxedArm else 0.15, shape=HAND_PRESETS.relaxed,
            maxFrac=0.88))

        otherArm = at(ctx.armRests, otherIdx)
        if otherArm and otherArm.y <= target.hips.dy + 0.34 * s and abs(otherArm.x - target.hips.dx) <= 0.44 * s:
            placeHandOnSupport(figure, target, ctx, otherIdx, [otherArm.x, otherArm.y, clamp(target.hips.dz + 0.26 * s,
                otherArm.z - otherArm.depth * 0.2, otherArm.z + otherArm.depth * 0.45)], otherArm.y,
                Obj(localYaw=sideSign * 0.08, shape=HAND_PRESETS.rest_flat))
        else:
            placeHandOnThigh(figure, target, otherIdx, 0.62, Obj(ctx=ctx, shape=HAND_PRESETS.rest_flat))
        ensureLegsClear(figure, target, ctx)
        out = blendSeatedStep(figure, settled, target, k, Obj(lift=0.02))
        if k > 0 and k < 1:
            # Gently lean forward while swinging the draped arm up & over the backrest bolster.
            qk = minJerk(k)
            arc = math.sin(pi * qk)
            out.hips.dz += 0.065 * s * arc
            out.spine.pitch += 0.22 * arc
            out.spineDistribution = makeSpineDist(out.spine.pitch, out.spine.yaw, out.spine.roll)
            hA = stageToLocal(r, settled.hands[sideIdx].pos)
            hB = stageToLocal(r, target.hands[sideIdx].pos)
            arcH = clampHandTarget(figure, out, sideIdx, [lerp(hA[0], hB[0], qk), lerp(hA[1], hB[1],
                qk) + 0.14 * s * arc, lerp(hA[2], hB[2], qk) + 0.18 * s * arc], 0.92)
            out.hands[sideIdx].pos = atPlace(r, arcH[0], arcH[1], arcH[2])
        return out

    if style == "slouched":
        slouched = buildSettledPose(figure, ctx, Obj(armRest="both", slouch=1))
        for i in range(2):
            sd = 1 if i else -1
            slouched.feet[i].yaw = r.yaw + sd * 0.16
        # On hard chairs `buildSettledPose` can look identical to settled; enforce >= 8 cm forward pelvis and >= 12 deg back lean.
        fwdDiff = slouched.hips.dz - settled.hips.dz
        backDeg = div(-((slouched.hips.pitch + slouched.spine.pitch) * 180), pi)
        hasBack = bool(ctx.backRest or not nil(ctx.backHeight) or ctx.backTop)
        if hasBack and (fwdDiff < 0.08 - 1e-4 or backDeg < 12 - 0.1) and ctx.frontAhead - (settled.hips.dz
                + 0.08) >= 0.05:
            targetDz = min(ctx.frontAhead - 0.055, settled.hips.dz + max(0.085, 0.095 * s))
            if figure.garments and ctx.piece:
                norm = _sitting_legs.normalizeSeat(figure, ctx.piece, Obj(placeIndex=placeIndex))
                solved = _sitting_legs.solveSittingLegs(figure, "slouched", side, norm, Obj(baseDzRig=div(targetDz, s)))
                built = _sitting.buildSittingPose(figure, norm, solved, Obj(lean=-14))
                sl = built.pose
                if sl.hips.dz < settled.hips.dz + 0.08:
                    sl.hips.dz = targetDz
                totBack = -(sl.hips.pitch + sl.spine.pitch)
                if totBack < 12.5 * (pi / 180):
                    sl.hips.pitch = -0.10
                    sl.spine.pitch = -0.14
                    sl.spineDistribution = makeSpineDist(sl.spine.pitch, sl.spine.yaw, sl.spine.roll)
                    sl.head.pitch = clamp(-(sl.hips.pitch + sl.spine.pitch) * 0.72, -0.32, 0.48)
                return sl if k >= 1 else overEdge(figure, ctx, slideForward(figure, settled, sl, k, Obj(lift=0.026)),
                    min(1, 4 * k, 4 * (1 - k)))
            hipYSl = slouched.hips.dy
            footSol = solveClearedFloorFeet(figure, ctx, slouched.hips.dx, targetDz, hipYSl, Obj(extraForward=0.09 * s,
                stanceWidth=0.13 * s, yawSpread=0.16, maxHipLift=0.016))
            slouched.hips.dz = targetDz
            slouched.hips.dy = hipYSl + footSol.hipLift
            slouched.hips.pitch = -0.09
            slouched.spine.pitch = -0.14
            slouched.spineDistribution = makeSpineDist(slouched.spine.pitch, 0, 0)
            for i in range(2):
                sd = 1 if i else -1
                slouched.feet[i] = Obj(pos=atPlace(r, slouched.hips.dx + sd * footSol.stanceWidth, 0, footSol.footZ),
                    yaw=r.yaw + sd * 0.16, pitch=footSol.pitch, toeBend=footSol.toeBend, planted=True, rocker=2,
                    anklePos=None)
        slouched.head.pitch = clamp(-(slouched.hips.pitch + slouched.spine.pitch) * 0.94, -0.35, 0.62)
        ensureLegsClear(figure, slouched, ctx)
        out = slideForward(figure, settled, slouched, k, Obj(lift=0.026))
        if k > 0 and k < 1:
            out.hips.dy += 0.026 * s * power(math.sin(pi * k), 0.55)
        return out

    if style == "perched":
        hipYBase = ctx.seatY + figure.dims.seatDrop
        perchDz = clamp(ctx.frontAhead - 0.22 * s, -0.02 * s, 0.08 * s)
        # Keep elbows/shoulders away from a close side arm roll when perched at an end place.
        armMargin = 0.26 * s
        perchDx = settled.hips.dx
        if is_finite(ctx.clearRightX) and perchDx - armMargin < ctx.clearRightX:
            perchDx = min(0.10 * s, ctx.clearRightX + armMargin)
        if is_finite(ctx.clearLeftX) and perchDx + armMargin > ctx.clearLeftX:
            perchDx = max(-0.10 * s, ctx.clearLeftX - armMargin)

        footSol = solveClearedFloorFeet(figure, ctx, perchDx, perchDz, hipYBase, Obj(stanceWidth=0.145 * s,
            yawSpread=0.12))
        target.hips.dx = perchDx
        target.hips.dy = hipYBase + footSol.hipLift
        target.hips.dz = perchDz
        target.hips.pitch = 0.15
        target.hips.yaw = 0
        target.hips.roll = 0
        target.spine.pitch = 0.42
        target.spine.yaw = 0
        target.spine.roll = 0
        target.spineDistribution = makeSpineDist(target.spine.pitch, 0, 0)
        target.head.pitch = -0.40
        target.head.yaw = 0
        target.head.roll = 0

        for i in range(2):
            sd = 1 if i else -1
            target.feet[i] = Obj(pos=atPlace(r, perchDx + sd * footSol.stanceWidth, 0, footSol.footZ),
                yaw=r.yaw + sd * footSol.yawSpread, pitch=footSol.pitch, toeBend=footSol.toeBend, planted=True,
                rocker=2, anklePos=None)

        kneeR = predictLegLocal(figure, target, 0).knee
        kneeL = predictLegLocal(figure, target, 1).knee
        avgKneeY = (kneeR[1] + kneeL[1]) * 0.5
        avgKneeZ = (kneeR[2] + kneeL[2]) * 0.5
        thighTopY = avgKneeY + 0.074 * legFill * s
        forearmR = 0.044 * legFill * s
        shR = predictShoulderLocal(figure, target, 0)
        elbowFloorY = min(shR[1] - 0.06 * s, thighTopY + forearmR + 0.014 * s)

        for i in range(2):
            sd = 1 if i else -1
            placeHandClear(figure, target, ctx, i, [perchDx + sd * 0.045 * s, max(thighTopY + 0.04 * s,
                elbowFloorY - 0.015 * s), avgKneeZ + 0.17 * s], Obj(floorLocal=None, swivel=0.10, pitch=0.14,
                localYaw=-sd * 0.42, roll=sd * 0.30, shape=HAND_PRESETS.relaxed, maxFrac=0.90))
        out = blendSeatedStep(figure, settled, target, k, Obj(lift=0.026))
        if k > 0 and k < 1:
            out.hips.dy += 0.018 * s * math.sin(pi * k)
        return out

    # On one-piece continuous figures, the three crossed lounge styles take their legs from the sitting search.
    # Simple (`garments: 'panels'`) figures keep the existing pose below.
    if figure.garments and (style == "crossed_knee" or style == "crossed_ankle" or style == "ankle_on_knee"):
        wayName = "ankles_out" if style == "crossed_ankle" else style
        norm = _sitting_legs.normalizeSeat(figure, ctx.piece or ctx.seat, Obj(placeIndex=default(ctx.placeIndex,
            placeIndex)))
        solved = _sitting_legs.solveSittingLegs(figure, wayName, side, norm)
        built = _sitting.clearSittingPose(figure, norm, solved)
        searched = built.pose
        if k >= 1:
            return overEdge(figure, ctx, searched)
        out = (slideForward if style == "crossed_ankle" else blendSeatedStep)(figure, settled, searched, k,
            Obj(lift=0.03, stepLead=otherIdx))
        startA = stageToLocal(r, settled.feet[sideIdx].anklePos if truthy(settled.feet[sideIdx].anklePos)
            else legJoints(figure, settled, sideIdx).ankle)
        endA = stageToLocal(r, searched.feet[sideIdx].anklePos if truthy(searched.feet[sideIdx].anklePos)
            else legJoints(figure, searched, sideIdx).ankle)
        q = minJerk(k)
        arc = math.sin(pi * k)
        ax = lerp(startA[0], endA[0], glide(0.24, 1.0, q))
        ay = lerp(startA[1], endA[1], q) + 0.14 * s * arc
        az = lerp(startA[2], endA[2], q) + 0.08 * s * arc
        out.feet[sideIdx].anklePos = atPlace(r, ax, ay, az)
        out.feet[sideIdx].pos = atPlace(r, ax, max(0.02 * s, ay - figure.dims.ankle), az)
        out.feet[sideIdx].planted = False
        return overEdge(figure, ctx, out, minJerk(clamp(k / 0.25, 0, 1)))

    if style == "crossed_ankle":
        hipY = target.hips.dy
        hipZ = target.hips.dz
        hipDx = target.hips.dx
        baseFt = settled.feet[otherIdx]

        if truthy(baseFt.anklePos):
            # Short sitter whose feet gently float over a deep cushion: cross ankles in the air cleanly!
            bAnk = stageToLocal(r, baseFt.anklePos)
            baseAnkLocal = [hipDx - sideSign * 0.028 * s, bAnk[1], bAnk[2]]
            target.feet[otherIdx] = Obj(pos=atPlace(r, baseAnkLocal[0], max(0.02 * s,
                baseAnkLocal[1] - figure.dims.ankle), baseAnkLocal[2]), yaw=r.yaw - sideSign * 0.10, pitch=0.24,
                toeBend=0, planted=False, rocker=0, anklePos=atPlace(r, baseAnkLocal[0], baseAnkLocal[1],
                baseAnkLocal[2]))
            topAnkLocal = [hipDx - sideSign * 0.032 * s, baseAnkLocal[1] + 0.04 * s, baseAnkLocal[2] + 0.08 * s]
            target.feet[sideIdx] = Obj(pos=atPlace(r, topAnkLocal[0], max(0.04 * s, topAnkLocal[1] - figure.dims.ankle),
                topAnkLocal[2]), yaw=r.yaw - sideSign * 0.30, pitch=0.32, toeBend=0, planted=False, rocker=0,
                anklePos=atPlace(r, topAnkLocal[0], topAnkLocal[1], topAnkLocal[2]))
        else:
            settledFootZ = stageToLocal(r, baseFt.pos)[2]
            footSol = solveClearedFloorFeet(figure, ctx, hipDx, hipZ, ctx.seatY + figure.dims.seatDrop,
                Obj(extraForward=0.04 * s, stanceWidth=0.045 * s))
            target.hips.dy = ctx.seatY + figure.dims.seatDrop + footSol.hipLift
            baseZ = max(settledFootZ, footSol.footZ)

            target.feet[otherIdx] = Obj(pos=atPlace(r, hipDx - sideSign * 0.028 * s, 0, baseZ),
                yaw=r.yaw - sideSign * 0.10, pitch=footSol.pitch, toeBend=footSol.toeBend, planted=True, rocker=2,
                anklePos=None)
            topAnkleY = max(0.165 * s, 0.21 * s if footSol.pitch > 0 else 0.165 * s)
            maxTopZ = hipZ + 0.955 * math.sqrt(max(0.01, figure.dims.legReach ** 2 - (target.hips.dy - topAnkleY) ** 2))
            topAnkleZ = min(baseZ + 0.085 * s, maxTopZ)
            topAnkleLocal = [hipDx - sideSign * 0.032 * s, topAnkleY, topAnkleZ]
            target.feet[sideIdx] = Obj(pos=atPlace(r, topAnkleLocal[0], 0.06 * s, topAnkleLocal[2]),
                yaw=r.yaw - sideSign * 0.30, pitch=0.32, toeBend=0, planted=False, rocker=0, anklePos=atPlace(r,
                topAnkleLocal[0], topAnkleLocal[1], topAnkleLocal[2]))
        ensureLegsClear(figure, target, ctx)
        clearedTopAnkle = stageToLocal(r, target.feet[sideIdx].anklePos)

        out = blendSeatedStep(figure, settled, target, k, Obj(lift=0.032, stepLead=otherIdx))
        if k > 0 and k < 1:
            q = minJerk(k)
            startA = stageToLocal(r, settled.feet[sideIdx].anklePos if truthy(settled.feet[sideIdx].anklePos)
                else [settled.feet[sideIdx].pos[0], settled.feet[sideIdx].pos[1] + figure.dims.ankle,
                settled.feet[sideIdx].pos[2]])
            arc = math.sin(pi * k)
            ax = lerp(startA[0], clearedTopAnkle[0], q) + sideSign * 0.04 * s * arc
            ay = lerp(startA[1], clearedTopAnkle[1], q) + 0.10 * s * arc
            az = lerp(startA[2], clearedTopAnkle[2], q) + 0.06 * s * arc
            out.feet[sideIdx].anklePos = atPlace(r, ax, ay, az)
            out.feet[sideIdx].pos = atPlace(r, ax, max(0.02 * s, ay - figure.dims.ankle), az)
            out.feet[sideIdx].planted = False
        return out

    if style == "crossed_knee":
        hipY = target.hips.dy
        hipZ = target.hips.dz
        hipDx = target.hips.dx
        baseFt = settled.feet[otherIdx]
        if truthy(baseFt.anklePos):
            bAnk = stageToLocal(r, baseFt.anklePos)
            target.feet[otherIdx] = Obj(pos=atPlace(r, hipDx - sideSign * 0.032 * s, max(0.02 * s,
                bAnk[1] - figure.dims.ankle), bAnk[2]), yaw=r.yaw - sideSign * 0.05, pitch=0.24, toeBend=0,
                planted=False, rocker=0, anklePos=atPlace(r, hipDx - sideSign * 0.032 * s, bAnk[1], bAnk[2]))
        else:
            settledFootZ = stageToLocal(r, baseFt.pos)[2]
            target.feet[otherIdx] = Obj(pos=atPlace(r, hipDx - sideSign * 0.032 * s, 0, settledFootZ),
                yaw=r.yaw - sideSign * 0.05, pitch=baseFt.pitch or 0, toeBend=baseFt.toeBend or 0, planted=True,
                rocker=2, anklePos=None)

        baseLeg = predictLegLocal(figure, target, otherIdx)
        crossAnkleZ = max(ctx.frontAhead + 0.155 * s, baseLeg.knee[2] + 0.06 * s)
        crossAnkleY = max(stageToLocal(r, baseFt.anklePos)[1] + 0.03 * s if truthy(baseFt.anklePos) else 0.20 * s,
            baseLeg.knee[1] - 0.22 * s)
        crossAnkleX = hipDx - sideSign * 0.165 * s
        topHipX = hipDx + sideSign * RIG.hipX * s
        dx = crossAnkleX - topHipX
        dy = crossAnkleY - hipY
        dz = crossAnkleZ - hipZ
        rawD = math.hypot(dx, dy, dz)
        maxD = figure.dims.legReach * 0.92
        kLim = div(maxD, rawD) if rawD > maxD else 1
        finalAnkle = [topHipX + dx * kLim, hipY + dy * kLim, hipZ + dz * kLim]

        target.feet[sideIdx] = Obj(pos=atPlace(r, finalAnkle[0], max(0.04 * s, finalAnkle[1] - figure.dims.ankle),
            finalAnkle[2]), yaw=r.yaw - sideSign * 0.34, pitch=0.38, toeBend=0, planted=False, rocker=0,
            anklePos=atPlace(r, finalAnkle[0], finalAnkle[1], finalAnkle[2]))

        target.hips.roll = -sideSign * 0.03
        target.spine.roll = sideSign * 0.025
        target.spineDistribution = makeSpineDist(target.spine.pitch, target.spine.yaw, target.spine.roll)
        ensureLegsClear(figure, target, ctx)
        clearedFinalAnkle = stageToLocal(r, target.feet[sideIdx].anklePos)
        if not at(ctx.armRests, sideIdx):
            placeHandOnThigh(figure, target, sideIdx, 0.66, Obj(ctx=ctx, shape=HAND_PRESETS.rest_flat))

        out = blendSeatedStep(figure, settled, target, k, Obj(lift=0.03, stepLead=otherIdx))
        if k > 0 and k < 1:
            q = minJerk(k)
            startA = stageToLocal(r, settled.feet[sideIdx].anklePos if truthy(settled.feet[sideIdx].anklePos)
                else [settled.feet[sideIdx].pos[0], settled.feet[sideIdx].pos[1] + figure.dims.ankle,
                settled.feet[sideIdx].pos[2]])
            liftArc = math.sin(pi * k)
            ax = lerp(startA[0], clearedFinalAnkle[0], glide(0.28, 1.0, q))
            ay = lerp(startA[1], clearedFinalAnkle[1], q) + 0.15 * s * liftArc
            az = lerp(startA[2], clearedFinalAnkle[2], q) + 0.07 * s * liftArc
            out.feet[sideIdx].anklePos = atPlace(r, ax, ay, az)
            out.feet[sideIdx].pos = atPlace(r, ax, max(0.02 * s, ay - figure.dims.ankle), az)
            out.feet[sideIdx].planted = False
        return out

    # style === 'ankle_on_knee' (figure-4 sit)
    kneeNeed = 0.31 * s + thighR
    hipDx = target.hips.dx
    if sideSign < 0 and is_finite(ctx.clearRightX) and hipDx - kneeNeed < ctx.clearRightX:
        hipDx = min(hipDx + 0.16 * s, ctx.clearRightX + kneeNeed)
    elif sideSign > 0 and is_finite(ctx.clearLeftX) and hipDx + kneeNeed > ctx.clearLeftX:
        hipDx = max(hipDx - 0.16 * s, ctx.clearLeftX - kneeNeed)
    target.hips.dx = hipDx

    baseFt = settled.feet[otherIdx]
    if truthy(baseFt.anklePos):
        bAnk = stageToLocal(r, baseFt.anklePos)
        target.feet[otherIdx] = Obj(pos=atPlace(r, hipDx - sideSign * 0.10 * s, max(0.02 * s,
            bAnk[1] - figure.dims.ankle), bAnk[2]), yaw=r.yaw - sideSign * 0.08, pitch=0.24, toeBend=0, planted=False,
            rocker=0, anklePos=atPlace(r, hipDx - sideSign * 0.10 * s, bAnk[1], bAnk[2]))
    else:
        settledFootZ = stageToLocal(r, baseFt.pos)[2]
        target.feet[otherIdx] = Obj(pos=atPlace(r, hipDx - sideSign * 0.10 * s, 0, settledFootZ),
            yaw=r.yaw - sideSign * 0.08, pitch=baseFt.pitch or 0, toeBend=baseFt.toeBend or 0, planted=True, rocker=2,
            anklePos=None)

    baseLeg = predictLegLocal(figure, target, otherIdx)
    armLimit = (hipDx - ctx.clearRightX if is_finite(ctx.clearRightX)
        else 0.6) if sideSign < 0 else ctx.clearLeftX - hipDx if is_finite(ctx.clearLeftX) else 0.6
    tightSide = armLimit < 0.38 * s

    restAnkle = [baseLeg.knee[0] + sideSign * (0.02 * s if tightSide else 0.0), max(ctx.frontTopY + thighR + 0.06 * s,
        baseLeg.knee[1] + 0.118 * legFill * s), max(ctx.frontAhead + 0.02 * s, baseLeg.knee[2] - 0.04 * s)]
    fig4Yaw = r.yaw + sideSign * (-0.18 if tightSide else 0.14)
    for dyaw in [0.14, 0.04, -0.06, -0.18, -0.32]:
        target.feet[sideIdx] = Obj(pos=atPlace(r, restAnkle[0], max(0.05 * s, restAnkle[1] - figure.dims.ankle),
            restAnkle[2]), yaw=r.yaw + sideSign * dyaw, pitch=-0.18, toeBend=0, planted=False, rocker=0,
            anklePos=atPlace(r, restAnkle[0], restAnkle[1], restAnkle[2]))
        legCheck = predictLegLocal(figure, target, sideIdx)
        cT = capsuleClearanceAgainst(*legCheck.hip, *legCheck.knee, thighR, ctx.solids).clearance
        if cT >= 0.005 * s:
            fig4Yaw = r.yaw + sideSign * dyaw
            break
    target.feet[sideIdx].yaw = fig4Yaw
    ensureLegsClear(figure, target, ctx, Obj(maxLift=0.036))
    clearedRestAnkle = stageToLocal(r, target.feet[sideIdx].anklePos)

    fig4Leg = predictLegLocal(figure, target, sideIdx)
    if not at(ctx.armRests, sideIdx):
        placeHandClear(figure, target, ctx, sideIdx, [fig4Leg.knee[0] - sideSign * 0.03 * s,
            fig4Leg.knee[1] + 0.088 * legFill * s, fig4Leg.knee[2]], Obj(floorLocal=None, pitch=0.10,
            localYaw=-sideSign * 0.25, shape=HAND_PRESETS.rest_flat))
    if not at(ctx.armRests, otherIdx):
        placeHandClear(figure, target, ctx, otherIdx, [clearedRestAnkle[0], clearedRestAnkle[1] + 0.072 * s,
            clearedRestAnkle[2] + 0.01 * s], Obj(floorLocal=None, pitch=0.08, localYaw=sideSign * 0.32,
            shape=HAND_PRESETS.relaxed))

    out = blendSeatedStep(figure, settled, target, k, Obj(lift=0.03, stepLead=otherIdx))
    if k > 0 and k < 1:
        q = minJerk(k)
        startA = stageToLocal(r, settled.feet[sideIdx].anklePos if truthy(settled.feet[sideIdx].anklePos)
            else [settled.feet[sideIdx].pos[0], settled.feet[sideIdx].pos[1] + figure.dims.ankle,
            settled.feet[sideIdx].pos[2]])
        arc = math.sin(pi * k)
        out.hips.dy += 0.030 * s * arc
        ax = lerp(startA[0], clearedRestAnkle[0], glide(0.24, 1.0, q))
        # Keep ankle strictly below `out.hips.dy - 0.045*s` so the knee never flips downward into the cushion!
        ay = min(out.hips.dy - 0.045 * s, lerp(startA[1], clearedRestAnkle[1], q) + 0.07 * s * arc)
        az = lerp(startA[2], clearedRestAnkle[2], q) + 0.12 * s * arc
        out.feet[sideIdx].anklePos = atPlace(r, ax, ay, az)
        out.feet[sideIdx].pos = atPlace(r, ax, max(0.02 * s, ay - figure.dims.ankle), az)
        out.feet[sideIdx].planted = False
    return out

def applyLounge(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseLounge(figure, opts))

# ── 4. Reclining on a Chaise or Daybed ───────────────────────────────────────
def poseChaiseRecline(figure, opts=undefined, *_):
    """Mount (`phase = 'mount'`), recline with legs up (`phase = 'reclined'`), or dismount
    (`phase = 'dismount'`) on a chaise longue, tubular reclining chaise, or daybed.
    Enters at the open side section, sits down cleanly, lifts both legs strictly above the pad
    before swinging them over the rim, and settles onto the chaise contour with zero penetration.
    """
    piece, u, phase, side, reclineAngle, context = fields(opts, piece=undefined, u=1, phase="mount", side="right",
        reclineAngle=None, context=None)
    if not phase in ("mount", "dismount", "reclined",):
        raise RangeError(f"poseChaiseRecline: expected phase 'mount', 'dismount' or 'reclined' (got \"{phase}\")")
    if not nil(reclineAngle) and get(get(get(piece, "userData"), "api"), "setRecline"):
        piece.userData.api.setRecline(reclineAngle)
        piece.updateWorldMatrix(True, True)
    useReclineAnchor = bool(get(get(get(piece, "userData"), "anchors"), "recline"))
    ctx = context or seatContextOf(figure, piece, Obj(recline=useReclineAnchor))
    d = figure.dims
    s = d.scale
    legFill = 0.94 + 0.06 * figure.build
    thighR = 0.076 * legFill * s
    shinR = 0.062 * legFill * s
    r = ctx.root

    # Approach side: -X in lengthwise frame = +Z (front) of piece; +X = -Z (back) of piece.
    appSign = 1 if side == "left" else -1
    sideYaw = r.yaw + appSign * (pi / 2)

    hipPadY = ctx.padTopYAt(0)
    maxLegPadY = hipPadY
    z = 0.04
    while z <= 1.10:
        maxLegPadY = max(maxLegPadY, ctx.padTopYAt(z))
        z += 0.06
    footPadY = ctx.padTopYAt(0.70 * s)
    kneePadY = ctx.padTopYAt(0.38 * s)
    isContoured = kneePadY > hipPadY + 0.06

    # Find the open side entry Z strictly ahead of any high side wrap/arm wing/bolster on `appSign`,
    # plus the maximum chaise cushion Z and outer side edge X.
    blockedSideMaxZ = -math.inf
    outerEdgeX = ctx.seatWidth * 0.5
    maxCushionZ = 0.90
    for sol in ctx.solids:
        if sol.maxY > hipPadY - 0.12 and sol.maxZ > maxCushionZ and not Regex("leg|foot|base", "i").test(sol.name):
            maxCushionZ = sol.maxZ
        onSide = sol.minX < -0.15 if appSign < 0 else sol.maxX > 0.15
        if onSide and sol.maxY > hipPadY - 0.10:
            ext = -sol.minX if appSign < 0 else sol.maxX
            if ext > outerEdgeX:
                outerEdgeX = ext
        # Any high wrap, crest, or head bolster extending above seat surface + 6 cm blocks sitting sideways there.
        if sol.maxY > hipPadY + 0.06 and sol.maxZ > blockedSideMaxZ and sol.maxZ < 0.70 and not Regex("mattress|cushion|pad|tube",
                "i").test(sol.name):
            blockedSideMaxZ = sol.maxZ
    entryZ = clamp(blockedSideMaxZ + 0.30 * s, 0.28 * s, max(0.45 * s, maxCushionZ - 0.24
        * s)) if is_finite(blockedSideMaxZ) else 0.12 * s if isContoured else 0.28 * s
    localEntryMaxY = ctx.padTopYAt(entryZ)
    for sol in ctx.solids:
        if sol.maxZ >= entryZ - 0.18 and sol.minZ <= entryZ + 0.18 and sol.maxY > localEntryMaxY:
            localEntryMaxY = sol.maxY
    entryPadY = max(localEntryMaxY, maxLegPadY if isContoured else hipPadY)
    # Sit right on the outer rim clear of tubular side frames (`tube_chaise` side tube sits at `0.275`).
    sitEdgeX = appSign * (outerEdgeX + (0.11 * s if isContoured else -0.02 * s))
    sideSeatPos = atPlace(r, sitEdgeX, 0, entryZ)
    sideSeatSpec = Obj(x=sideSeatPos[0], y=r.y + entryPadY, z=sideSeatPos[2], yaw=sideYaw, floorY=r.y)
    sideFF = 0.36 * s

    poseStand = _motions.poseSitStand(figure, Obj(seat=sideSeatSpec, u=0, direction="sit", footForward=sideFF))
    poseEdgeSit = _motions.poseSitStand(figure, Obj(seat=sideSeatSpec, u=1, direction="sit", footForward=sideFF))
    edgeHipLift = max(0.018 * s, entryPadY + thighR + 0.024 * s - (entryPadY + d.seatDrop))
    poseEdgeSit.hips.dy += edgeHipLift

    # ── Final reclined pose (K3) along the chaise contour ──
    reclined = figure.restPose(r, Obj(posture="seated", seatHeight=hipPadY, footForward=0.72 * s))
    # On deeply contoured S-cradles (LC4 `tube_chaise`), recline smoothly along the cradle slope
    # and reach the heels down onto the lower foot-end slope past the knee hump so hips settle low
    # in the leather bowl while knees still arch cleanly upward over the hump.
    targetBackPitch = clamp(ctx.backPitch if ctx.backPitch > 0.25 else 0.78, 0.72,
        0.84) if isContoured else clamp(ctx.backPitch if ctx.backPitch > 0.15 else 0.48, 0.26, 0.60)
    footSlopeZ = min(maxCushionZ - 0.04, 0.84) if isContoured else 0
    minContouredHipZ = clamp(footSlopeZ - d.legReach * 0.93, 0.0, 0.14) if isContoured else -0.22 * s
    recHipDz = max(0.05 * s, minContouredHipZ) if isContoured else 0.08 * s
    recHipDy = max(hipPadY + d.seatDrop + 0.018 * s, hipPadY + thighR + 0.020 * s)
    recHipPitch = -clamp(targetBackPitch * 0.42, 0.12, 0.36)
    recSpinePitch = -(targetBackPitch + recHipPitch)

    reclined.hips.dx = 0
    reclined.hips.dy = recHipDy
    reclined.hips.dz = recHipDz
    reclined.hips.pitch = recHipPitch
    reclined.spine.pitch = recSpinePitch
    reclined.spineDistribution = makeSpineDist(recSpinePitch, 0, 0)

    def isBackSolid(sol=undefined, *_):
        return sol.maxY > hipPadY + 0.04 * s and sol.maxZ < (-0.10 if isContoured else 0.06)
    for iter_ in range(10):
        reclined.hips.dz = recHipDz
        tc = predictTorsoCapsulesLocal(figure, reclined)
        cLum = capsuleClearanceAgainst(*tc.lumbarA, *tc.lumbarB, tc.lumbarR, ctx.solids, isBackSolid).clearance
        cThor = capsuleClearanceAgainst(*tc.thoraxA, *tc.thoraxB, tc.thoraxR, ctx.solids, isBackSolid).clearance
        minC = min(cLum, cThor)
        if not is_finite(minC) or minC > 0.35:
            break
        err = minC - 0.008 * s
        if abs(err) < 0.002:
            break
        recHipDz = clamp(recHipDz - err * 0.85, minContouredHipZ, 0.25 * s)
    reclined.hips.dz = recHipDz
    reclined.head.pitch = clamp(-(recHipPitch + recSpinePitch) * (0.56 if isContoured else 0.68), -0.25, 0.58)

    # Legs extended cleanly along the chaise pad contour.
    # Because `foot.yaw = r.yaw - sd * 0.078` cancels `leg.side * 0.08`, keeping `hipY >= ankleY + 0.016*s`
    # guarantees a straight, parallel upward knee arch over the pad/hump WITHOUT floating high above the bowl!
    legSpread = 0.095 * s
    maxExt = d.legReach * 0.93
    solvedAnkleZ = clamp(recHipDz + maxExt * 0.95, footSlopeZ - 0.02,
        footSlopeZ) if isContoured else recHipDz + maxExt * 0.91
    localAnklePadY = ctx.padTopYAt(solvedAnkleZ) if isContoured else max(footPadY, ctx.padTopYAt(solvedAnkleZ))
    hipAnkMargin = 0.018 * s if isContoured else 0.045 * s
    solvedAnkleY = max(localAnklePadY + shinR + 0.018 * s, localAnklePadY + (0.068 if isContoured else 0.088) * s)
    recHipDy = max(recHipDy, solvedAnkleY + hipAnkMargin)
    maxRecHipY = max(maxLegPadY + thighR + 0.15 * s, hipPadY + thighR + 0.18 * s)

    for pass_ in range(24):
        if recHipDy < solvedAnkleY + hipAnkMargin:
            recHipDy = min(maxRecHipY, solvedAnkleY + hipAnkMargin)
        reclined.hips.dy = recHipDy
        for i in range(2):
            sd = 1 if i else -1
            reclined.feet[i] = Obj(pos=atPlace(r, sd * legSpread, localAnklePadY, solvedAnkleZ), 
# Cancel `leg.side * 0.08` knee pole offset in `figures.js` so extended legs rest
# straight and parallel along the chaise pad instead of splaying sideways!
yaw=r.yaw - sd * 0.078, pitch=-1.18, toeBend=0, planted=False, rocker=0, anklePos=atPlace(r, sd * legSpread,
    solvedAnkleY, solvedAnkleZ))
        legCheck = predictLegLocal(figure, reclined, 0)
        cT = capsuleClearanceAgainst(*legCheck.hip, *legCheck.knee, thighR, ctx.solids).clearance
        cS = capsuleClearanceAgainst(*legCheck.knee, *legCheck.ankle, shinR, ctx.solids).clearance
        # Foot capsule check matching collision_gates.js so tilted foot pads never graze the heel/sole!
        _q0.setFromEuler(_e0.set(-1.18, 0.078, 0, "YXZ"))
        _v4.set(0, (-RIG.ankleY + 0.026) * s, -0.024 * s).applyQuaternion(_q0)
        _v5.set(0, (-RIG.ankleY + 0.026) * s, (RIG.ball + 0.044) * s).applyQuaternion(_q0)
        cF = capsuleClearanceAgainst(legCheck.ankle[0] + _v4.x, legCheck.ankle[1] + _v4.y, legCheck.ankle[2] + _v4.z,
            legCheck.ankle[0] + _v5.x, legCheck.ankle[1] + _v5.y, legCheck.ankle[2] + _v5.z, 0.024 * s,
            ctx.solids).clearance
        if cT >= 0.006 * s and cS >= 0.006 * s and cF >= 0.006 * s:
            break
        if cT < 0.006 * s:
            need = 0.009 * s - cT
            solvedAnkleZ = max(footSlopeZ - 0.04 if isContoured else recHipDz + 0.42 * s, solvedAnkleZ - need * 0.65)
            recHipDy = min(maxRecHipY, recHipDy + need * 0.55)
        if cS < 0.006 * s or cF < 0.006 * s:
            need = 0.009 * s - min(cS, cF)
            solvedAnkleY += need * 0.65
            recHipDy = min(maxRecHipY, max(recHipDy, solvedAnkleY + hipAnkMargin))
    # Clamp hip-to-ankle inside legReach while preserving upward knee arch.
    dz = solvedAnkleZ - recHipDz
    dy = solvedAnkleY - recHipDy
    dist = math.hypot(dz, dy)
    if dist > d.legReach * 0.94:
        kScale = div(d.legReach * 0.94, dist)
        solvedAnkleZ = recHipDz + dz * kScale
        solvedAnkleY = recHipDy + dy * kScale
        for i in range(2):
            sd = 1 if i else -1
            reclined.feet[i].anklePos = atPlace(r, sd * legSpread, solvedAnkleY, solvedAnkleZ)
            reclined.feet[i].pos = atPlace(r, sd * legSpread, localAnklePadY, solvedAnkleZ)

    for i in range(2):
        placeHandOnThigh(figure, reclined, i, 0.56, Obj(ctx=ctx, swivel=0.0, clearance=0.022,
            shape=HAND_PRESETS.relaxed))

    if phase == "reclined":
        return reclined

    progress = 1 - clamp(u, 0, 1) if phase == "dismount" else clamp(u, 0, 1)
    if progress <= 0:
        return poseStand
    if progress >= 1:
        return reclined

    t1 = 0.34
    if progress <= t1:
        p1 = progress / t1
        sit = _motions.poseSitStand(figure, Obj(seat=sideSeatSpec, u=p1, direction="sit", footForward=sideFF))
        sit.hips.dy += edgeHipLift * minJerk(p1)
        return sit

    # K2 (midMount): root sits at `(x=0, z=entryZ)` facing lengthwise (`r.yaw`) with `clearHipY > clearAnkleY + 0.08*s`
    # so knees ALWAYS arch UPWARD strictly above the pad/bolster throughout stages 2 AND 3!
    t2 = 0.72
    midMount = clonePose(reclined)
    midRootPos = atPlace(r, 0, 0, entryZ)
    clearAnkleY = maxLegPadY + shinR + 0.12 * s
    clearHipY = max(recHipDy + 0.06 * s, clearAnkleY + 0.10 * s, maxLegPadY + thighR + 0.12 * s)
    midMount.root = Obj(x=midRootPos[0], y=r.y, z=midRootPos[2], yaw=r.yaw)
    midMount.hips.dx = 0
    midMount.hips.dy = clearHipY
    midMount.hips.dz = 0
    midMount.hips.pitch = recHipPitch * 0.25
    midMount.spine.pitch = recSpinePitch * 0.18
    midMount.spineDistribution = makeSpineDist(midMount.spine.pitch, 0, 0)
    midMount.head.pitch = 0.04
    midAnkleZ = entryZ + 0.42 * s
    for i in range(2):
        sd = 1 if i else -1
        midMount.feet[i] = Obj(pos=atPlace(r, sd * legSpread, maxLegPadY + 0.05 * s, midAnkleZ), yaw=r.yaw - sd * 0.078,
            pitch=-0.60, toeBend=0, planted=False, rocker=0, anklePos=atPlace(r, sd * legSpread, clearAnkleY,
            midAnkleZ))
        placeHandOnThigh(figure, midMount, i, 0.52, Obj(ctx=ctx, swivel=0.0, clearance=0.028,
            shape=HAND_PRESETS.rest_flat))

    if progress <= t2:
        p2 = div(progress - t1, t2 - t1)
        uLiftHips = minJerk(clamp(p2 / 0.30, 0, 1))
        uRoot = minJerk(clamp((p2 - 0.26) / 0.74, 0, 1))
        uYaw = minJerk(clamp((p2 - 0.22) / 0.78, 0, 1))
        out_2 = blendPoseSmooth(figure, poseEdgeSit, midMount, uRoot)
        out_2.root.yaw = lerpAngle(poseEdgeSit.root.yaw, midMount.root.yaw, uYaw)
        out_2.hips.dy = lerp(poseEdgeSit.hips.dy, clearHipY, uLiftHips)

        leadIdx = 1 if appSign < 0 else 0
        windows = [[0.00, 0.56] if leadIdx == 0 else [0.08, 0.72], [0.00, 0.56] if leadIdx == 1 else [0.08, 0.72]]
        # Keep peakY STRICTLY below `out.hips.dy - 0.05*s` while strictly above `maxLegPadY + shinR + 0.08*s`
        # so knees NEVER invert downward into the chaise pad!
        for i in range(2):
            w0, w1 = take(windows[i], 2)
            fa = poseEdgeSit.feet[i]
            fb = midMount.feet[i]
            if p2 <= w0:
                out_2.feet[i] = merge(fa, pos=slice_of(fa.pos), planted=True, anklePos=None)
            elif p2 >= w1:
                out_2.feet[i] = merge(fb, pos=slice_of(fb.pos), planted=False, anklePos=slice_of(fb.anklePos))
            else:
                su = div(p2 - w0, w1 - w0)
                aStart = stageToLocal(r, [fa.pos[0], fa.pos[1] + d.ankle, fa.pos[2]])
                aEnd = stageToLocal(r, fb.anklePos)
                uUp = minJerk(clamp(su / 0.34, 0, 1))
                uAcross = minJerk(clamp((su - 0.34) / 0.66, 0, 1))
                uFwd = minJerk(clamp(su / 0.70, 0, 1))
                safePeakY = min(out_2.hips.dy - 0.06 * s, max(aEnd[1] + 0.03 * s, maxLegPadY + shinR + 0.14 * s))
                ax = lerp(aStart[0], aEnd[0], uAcross)
                ay = lerp(aStart[1], safePeakY, uUp) if su < 0.34 else lerp(safePeakY, aEnd[1],
                    minJerk((su - 0.34) / 0.66))
                az = lerp(aStart[2], aEnd[2], uFwd)
                out_2.feet[i] = Obj(pos=atPlace(r, ax, max(0, ay - d.ankle), az), yaw=lerpAngle(fa.yaw, fb.yaw,
                    minJerk(su)), pitch=lerp(fa.pitch or 0, fb.pitch or 0, minJerk(su)), toeBend=0, planted=False,
                    rocker=0, anklePos=atPlace(r, ax, ay, az))
        return out_2

    # Stage 3 (`t2 -> 1`): already lengthwise & centered (`|x| < 0.10`), smoothly scoot back onto
    # backrest/bolster while keeping `hips.dy > ankleY + 0.06*s` (upward knee arch!).
    p3 = div(progress - t2, 1 - t2)
    q3 = minJerk(p3)
    out = blendPoseSmooth(figure, midMount, reclined, q3)
    archBoost = math.sin(pi * q3) * 0.05 * s
    out.hips.dy += archBoost
    for i in range(2):
        aA = midMount.feet[i].anklePos
        aB = reclined.feet[i].anklePos
        ay = min(r.y + out.hips.dy - hipAnkMargin, lerp(aA[1], aB[1], q3) + archBoost * 0.4)
        out.feet[i].anklePos = [lerp(aA[0], aB[0], q3), ay, lerp(aA[2], aB[2], q3)]
        out.feet[i].planted = False
    return out

def applyChaiseRecline(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseChaiseRecline(figure, opts))

# ── 5. Floor Seating (Cross-Legged & Kneeling) ───────────────────────────────
FLOOR_STYLES = freeze_data(["cross_legged", "kneeling"])

def poseFloorSeat(figure, opts=undefined, *_):
    """Floor seating postures (`style = 'cross_legged' | 'kneeling'`) for legless floor chairs
    (`chair.zaisu`), low tables (`table.kang`) or bare floors, with realistic sit-down and stand-up
    transitions (`direction = 'sit' | 'stand'`, `u in [0, 1]`) and left/right variants.
    """
    piece, seat, table, style, side, u, direction, handsOnTable, context = fields(opts, piece=None, seat=None,
        table=None, style="cross_legged", side="right", u=1, direction="sit", handsOnTable=False, context=None)
    if not includes(FLOOR_STYLES, style):
        raise RangeError(f"poseFloorSeat: unknown style \"{style}\" (expected {join(FLOOR_STYLES, ", ")})")
    if direction != "sit" and direction != "stand":
        raise RangeError(f"poseFloorSeat: expected direction 'sit' or 'stand' (got \"{direction}\")")

    ctx = context or (seatContextOf(figure, piece, Obj(table=table)) if piece else None)
    d = figure.dims
    s = d.scale
    legFill = 0.94 + 0.06 * figure.build
    thighR = 0.076 * legFill * s
    shinR = 0.062 * legFill * s
    r = ctx.root if ctx else Obj(x=default(get(seat, "x"), 0), y=default(get(seat, "floorY"), 0), z=default(get(seat,
        "z"), 0), yaw=default(get(seat, "yaw"), 0))
    seatY = ctx.seatY if ctx else max(0, default(get(seat, "y"), 0) - r.y)
    sideIdx = SIDE_INDEX(side)
    otherIdx = 1 - sideIdx
    sideSign = SIDE_SIGN(side)
    tbl = get(ctx, "table") or None

    # Standing stance: NEVER stand on top of the floor chair or clip a paired low table!
    standLocalX = 0
    standLocalZ = 0.14 * s
    standYaw = r.yaw
    pieceFront = ctx.frontAhead if ctx else 0.22
    if ctx and ctx.piece:
        pieceHalfW = 0.17
        for sol in ctx.solids:
            pieceHalfW = max(pieceHalfW, abs(sol.minX), abs(sol.maxX))
            pieceFront = max(pieceFront, sol.maxZ)
        if tbl:
            # Stand beside zaisu facing inward along X parallel to `kang`, fold into compact low seiza,
            # glide cleanly through the open corridor onto `zaisu` and turn into `kang`'s center arch
            # (and for `cross_legged`, sweep ankles forward into cross-legged once centered between `kang`'s legs!).
            standLocalX = sideSign * (pieceHalfW + d.stance + 0.48 * s)
            standLocalZ = -0.02 * s
            standYaw = r.yaw - sideSign * (pi * 0.5)
        else:
            # Stand cleanly in front of the zaisu (heels clear of zaisu front lip!).
            standLocalZ = pieceFront + RIG.heel * s + 0.12 * s
    standStage = atPlace(r, standLocalX, 0, standLocalZ)
    standPose = figure.restPose(Obj(x=standStage[0], y=r.y, z=standStage[2], yaw=standYaw))

    # Build final floor-seated pose solving exact thigh + shin + foot clearance against `allSolids`!
    allSolids = ctx.allSolids if ctx else []
    seated = figure.restPose(r, Obj(posture="seated", seatHeight=seatY, footForward=0.25 * s))
    backFaceZ = ctx.backFaceZAt(seatY + 0.16 * s) if ctx else None
    backPitch = default(get(ctx, "backPitch"), 0.08)
    footR = 0.024 * s

    def evalFloorLegs(poseObj):
        worst = math.inf
        # Also check `torsoLower` & `torsoUpper` against zaisu backrest/base (`ply.0`, `ply.4`, `ply.5`)!
        tc = predictTorsoCapsulesLocal(figure, poseObj)
        def isBackZaisu(sol=undefined, *_):
            return not sol.companion and (sol.maxY > seatY + 0.03 * s or Regex("ply\\.0", "i").test(sol.name))
        cLum = capsuleClearanceAgainst(*tc.lumbarA, *tc.lumbarB, tc.lumbarR, allSolids, isBackZaisu).clearance
        cThor = capsuleClearanceAgainst(*tc.thoraxA, *tc.thoraxB, tc.thoraxR, allSolids, isBackZaisu).clearance
        worst = min(worst, cLum, cThor)

        for i in range(2):
            leg = predictLegLocal(figure, poseObj, i)
            cT = capsuleClearanceAgainst(*leg.hip, *leg.knee, thighR, allSolids).clearance
            cS = capsuleClearanceAgainst(*leg.knee, *leg.ankle, shinR, allSolids).clearance
            # Foot capsule matching `collision_gates.js` (`y = -RIG.ankleY + 0.026`, `z = -0.024..0.194` in `leg.end`).
            ft = poseObj.feet[i]
            yawLoc = (r.yaw if nil(ft.yaw) else ft.yaw) - r.yaw
            _q0.setFromEuler(_e0.set(ft.pitch or 0, yawLoc, 0, "YXZ"))
            _v4.set(0, (-RIG.ankleY + 0.026) * s, -0.024 * s).applyQuaternion(_q0)
            _v5.set(0, (-RIG.ankleY + 0.026) * s, (RIG.ball + 0.044) * s).applyQuaternion(_q0)
            cF = capsuleClearanceAgainst(leg.ankle[0] + _v4.x, leg.ankle[1] + _v4.y, leg.ankle[2] + _v4.z,
                leg.ankle[0] + _v5.x, leg.ankle[1] + _v5.y, leg.ankle[2] + _v5.z, footR, allSolids).clearance
            worst = min(worst, cT, cS, cF)
        return worst

    # One-piece figures take cross-legged legs from the sitting search (zero leg/shoe overlap). At a low table the
    # trunk stays upright and the pelvis as far back as the legs need; where the search finds no room, the plain pose stays.
    norm = _sitting_legs.normalizeSeat(figure, piece or seat,
        Obj(table=table)) if style == "cross_legged" and figure.garments else None
    solved = None
    if norm:
        for fwd in [0, -0.06, -0.12] if tbl else [None]:
            solved = _sitting_legs.solveSittingLegs(figure, "cross_legged", side, norm,
                Obj() if fwd is None else Obj(form=f"at_table{text(fwd)}", startOverride=Obj(fwd=[fwd, 0.03])))
            if solved.ok:
                break
    if solved and (solved.ok or not tbl):
        built = _sitting.buildSittingPose(figure, norm, solved,
            Obj(lean=0)) if tbl else _sitting.clearSittingPose(figure, norm, solved)
        assign(seated, built.pose)
        if handsOnTable and tbl:
            for i in range(2):
                sd = 1 if i else -1
                tz = tbl.nearZ + 0.11 * s
                placeHandOnSupport(figure, seated, ctx, i, [sd * 0.18 * s, tbl.topY, tz], tbl.topY,
                    Obj(localYaw=-sd * 0.15, shape=HAND_PRESETS.rest_flat))
    elif style == "cross_legged":
        hipY = max(seatY + d.seatDrop, seatY + thighR + 0.008 * s)
        # Keep pelvis cleanly in front of `zaisu.ply.0` (`maxZ = -0.125`) so `torsoLower` (r=0.106*s) never clips!
        minHipZ = max(-0.015 * s, backFaceZ + 0.135 * s) if not nil(backFaceZ) else 0
        backLean = -clamp(backPitch * 0.55, 0.04, 0.12) if not nil(backFaceZ) else 0.02
        seated.hips.dx = 0
        seated.hips.dy = hipY
        seated.hips.dz = minHipZ
        seated.hips.pitch = backLean * 0.4
        seated.spine.pitch = backLean * 0.6
        seated.spineDistribution = makeSpineDist(seated.spine.pitch, 0, 0)
        seated.head.pitch = -backLean * 0.55

        # Search `(hipZ, ankX, ankZOff, ankY, kneeYaw)` for >= +6 mm clearance against zaisu AND kang!
        # Tucking ankles under opposite thighs (`ankX = 0.16..0.26*s`) creates a true sukhasana cross
        # whose knees stay cleanly inside `kang`'s center arch (`|x|<=0.205, y<0.15`) at all heights!
        zCands = [minHipZ, minHipZ - 0.015 * s, minHipZ + 0.020 * s]
        ankXs = [0.22 * s, 0.26 * s, 0.18 * s, 0.14 * s] if tbl else [0.16 * s, 0.20 * s, 0.12 * s, 0.24 * s]
        ankZOffs = [0.20 * s, 0.16 * s, 0.24 * s, 0.12 * s, 0.30 * s]
        ankYs = [max(seatY + shinR + 0.020 * s, 0.092 * s), max(seatY + shinR + 0.032 * s, 0.106 * s)]
        yaws = [1.05, 1.25, 0.85, 1.45, 0.70]
        bestCfg = None
        outerCross_done = False
        for hz in zCands:
            seated.hips.dz = hz
            for ax in ankXs:
                for aOff in ankZOffs:
                    for ay in ankYs:
                        for fy in yaws:
                            frontAnk = [-sideSign * ax, ay + 0.008 * s, hz + aOff + 0.055 * s]
                            backAnk = [sideSign * ax, ay, hz + aOff]
                            seated.feet[sideIdx] = Obj(pos=atPlace(r, frontAnk[0], 0.012 * s, frontAnk[2]),
                                yaw=r.yaw + sideSign * fy, pitch=-0.15, toeBend=0, planted=False, rocker=0,
                                anklePos=atPlace(r, frontAnk[0], frontAnk[1], frontAnk[2]))
                            seated.feet[otherIdx] = Obj(pos=atPlace(r, backAnk[0], 0.010 * s, backAnk[2]),
                                yaw=r.yaw - sideSign * fy, pitch=-0.15, toeBend=0, planted=False, rocker=0,
                                anklePos=atPlace(r, backAnk[0], backAnk[1], backAnk[2]))
                            c = evalFloorLegs(seated)
                            if not bestCfg or c > bestCfg.c:
                                bestCfg = Obj(c=c, hz=hz, frontAnk=frontAnk, backAnk=backAnk, fy=fy)
                            if c >= 0.006 * s:
                                outerCross_done = True
                                break
                        if outerCross_done:
                            break
                    if outerCross_done:
                        break
                if outerCross_done:
                    break
            if outerCross_done:
                break
        if bestCfg:
            seated.hips.dz = bestCfg.hz
            seated.feet[sideIdx].anklePos = atPlace(r, *bestCfg.frontAnk)
            seated.feet[sideIdx].pos = atPlace(r, bestCfg.frontAnk[0], 0.012 * s, bestCfg.frontAnk[2])
            seated.feet[sideIdx].yaw = r.yaw + sideSign * bestCfg.fy
            seated.feet[otherIdx].anklePos = atPlace(r, *bestCfg.backAnk)
            seated.feet[otherIdx].pos = atPlace(r, bestCfg.backAnk[0], 0.010 * s, bestCfg.backAnk[2])
            seated.feet[otherIdx].yaw = r.yaw - sideSign * bestCfg.fy

        for i in range(2):
            sd = 1 if i else -1
            if handsOnTable and tbl:
                tz = tbl.nearZ + 0.11 * s
                placeHandOnSupport(figure, seated, ctx, i, [sd * 0.18 * s, tbl.topY, tz], tbl.topY,
                    Obj(localYaw=-sd * 0.15, shape=HAND_PRESETS.rest_flat))
            else:
                leg = predictLegLocal(figure, seated, i)
                placeHandClear(figure, seated, ctx, i, [lerp(leg.hip[0], leg.knee[0], 0.72),
                    leg.knee[1] + 0.090 * legFill * s, lerp(leg.hip[2], leg.knee[2], 0.72)], Obj(floorLocal=None,
                    swivel=0.10, pitch=0.08, localYaw=sd * 0.45, shape=HAND_PRESETS.rest_flat))
    else:
        # style === 'kneeling' (seiza): search `(hipZ, hipY, ankY, ankX)` so thighs stay cleanly
        # inside `kang`'s center arch (`|x| < 0.205, y < 0.240`) AND backward toes clear `zaisu.ply.4/5`!
        kneeFloorY = 0.084 * s
        baseHipZ = max(0.05 * s, backFaceZ + 0.18 * s) if not nil(backFaceZ) else 0.02 * s
        baseHipY = max(seatY + 0.20 * s, 0.23 * s)
        seated.hips.dx = 0
        seated.hips.pitch = 0.03
        seated.spine.pitch = 0.02
        seated.spineDistribution = makeSpineDist(seated.spine.pitch, 0, 0)
        seated.head.pitch = -0.02

        hzList = [baseHipZ, baseHipZ + 0.04 * s, baseHipZ + 0.08 * s, baseHipZ - 0.03 * s, baseHipZ + 0.12 * s]
        hyList = [baseHipY, baseHipY - 0.035 * s, baseHipY - 0.06 * s, baseHipY + 0.03 * s]
        ayList = [max(seatY + shinR + 0.024 * s, 0.095 * s), max(seatY + shinR + 0.045 * s, 0.115 * s)]
        spreadList = [0.075 * s, 0.095 * s] if tbl else [0.098 * s, 0.082 * s]
        bestK = None
        outerKneel_done = False
        for hz in hzList:
            for hy in hyList:
                for ay in ayList:
                    for spX in spreadList:
                        seated.hips.dz = hz
                        seated.hips.dy = hy
                        az = hz - 0.010 * s
                        for i in range(2):
                            sd = 1 if i else -1
                            aLoc = [sd * spX, ay, az]
                            seated.feet[i] = Obj(pos=atPlace(r, aLoc[0], max(0, kneeFloorY - d.ankle), aLoc[2]),
                                yaw=r.yaw + sd * (-0.04 if tbl else 0.04), pitch=2.88, toeBend=0, planted=False,
                                rocker=0, anklePos=atPlace(r, aLoc[0], aLoc[1], aLoc[2]))
                        c = evalFloorLegs(seated)
                        if not bestK or c > bestK.c:
                            bestK = Obj(c=c, hz=hz, hy=hy, ay=ay, az=az, spX=spX)
                        if c >= 0.006 * s:
                            outerKneel_done = True
                            break
                    if outerKneel_done:
                        break
                if outerKneel_done:
                    break
            if outerKneel_done:
                break
        if bestK:
            seated.hips.dz = bestK.hz
            seated.hips.dy = bestK.hy
            for i in range(2):
                sd = 1 if i else -1
                aLoc = [sd * bestK.spX, bestK.ay, bestK.az]
                seated.feet[i].pos = atPlace(r, aLoc[0], max(0, kneeFloorY - d.ankle), aLoc[2])
                seated.feet[i].yaw = r.yaw + sd * (-0.04 if tbl else 0.04)
                seated.feet[i].anklePos = atPlace(r, aLoc[0], aLoc[1], aLoc[2])

        for i in range(2):
            sd = 1 if i else -1
            if handsOnTable and tbl:
                tz = tbl.nearZ + 0.11 * s
                placeHandOnSupport(figure, seated, ctx, i, [sd * 0.17 * s, tbl.topY, tz], tbl.topY,
                    Obj(localYaw=-sd * 0.12, shape=HAND_PRESETS.rest_flat))
            else:
                placeHandOnThigh(figure, seated, i, 0.56, Obj(ctx=ctx, clearance=0.016, shape=HAND_PRESETS.rest_flat))

    progress = 1 - clamp(u, 0, 1) if direction == "stand" else clamp(u, 0, 1)
    if progress <= 0:
        return standPose
    if progress >= 1:
        return seated

    if style == "cross_legged":
        t1_2 = 0.25
        t2_2 = 0.68

        squat = clonePose(standPose)
        squatX = standLocalX if tbl else standLocalX * 0.60
        squatHipZ = standLocalZ if tbl else lerp(standLocalZ, seated.hips.dz, 0.42)
        squatHipY = 0.44 * s if tbl else max(0.42 * s, seatY + 0.40 * s)
        squat.root = Obj(x=standStage[0], y=r.y, z=standStage[2], yaw=standYaw) if tbl else merge(r,
            yaw=lerpAngle(standYaw, r.yaw, 0.35))
        squat.hips.dx = 0 if tbl else squatX
        squat.hips.dy = squatHipY
        squat.hips.dz = 0 if tbl else squatHipZ
        squat.hips.pitch = 0.08 if tbl else 0.14
        squat.spine.pitch = 0.12 if tbl else 0.26
        squat.spineDistribution = makeSpineDist(squat.spine.pitch, 0, 0)
        squat.head.pitch = -0.10 if tbl else -0.22

        if tbl:
            for i in range(2):
                squat.feet[i] = merge(standPose.feet[i], pos=slice_of(standPose.feet[i].pos), pitch=0.22, toeBend=0.22,
                    planted=True, rocker=2, anklePos=None)
                placeHandOnThigh(figure, squat, i, 0.52, Obj(ctx=None, swivel=0.10, clearance=0.022,
                    shape=HAND_PRESETS.rest_flat))
        else:
            fBaseX = standLocalX - sideSign * 0.10 * s
            fSideX = standLocalX + sideSign * 0.12 * s
            squat.feet[otherIdx] = Obj(pos=atPlace(r, fBaseX, 0, standLocalZ), yaw=squat.root.yaw - sideSign * 0.10,
                pitch=0.16, toeBend=0.16, planted=True, rocker=2, anklePos=None)
            squat.feet[sideIdx] = Obj(pos=atPlace(r, fSideX, 0, standLocalZ - 0.04 * s),
                yaw=squat.root.yaw + sideSign * 0.18, pitch=0.28, toeBend=0.28, planted=True, rocker=2, anklePos=None)
            placeHandOnThigh(figure, squat, otherIdx, 0.54, Obj(ctx=ctx, swivel=0.10, clearance=0.024,
                shape=HAND_PRESETS.relaxed))
            placeHandOnThigh(figure, squat, sideIdx, 0.54, Obj(ctx=ctx, swivel=0.10, clearance=0.024,
                shape=HAND_PRESETS.relaxed))

        touchDown = clonePose(seated)
        if tbl:
            # Compact centered seiza on zaisu (fits cleanly through the corridor between `zaisu` & `kang`!),
            # then stage 3 sweeps the shins forward into `cross_legged` inside `kang`'s 77 cm leg span!
            seizaHipZ = max(0.056 * s, backFaceZ + 0.186 * s) if not nil(backFaceZ) else 0.056 * s
            seizaHipY = max(seatY + 0.172 * s, 0.195 * s)
            seizaAnkY = max(seatY + shinR + 0.025 * s, 0.099 * s)
            touchDown.hips.dx = 0
            touchDown.hips.dy = seizaHipY
            touchDown.hips.dz = seizaHipZ
            touchDown.hips.pitch = 0.04
            touchDown.spine.pitch = 0.05
            touchDown.spineDistribution = makeSpineDist(touchDown.spine.pitch, 0, 0)
            touchDown.head.pitch = -0.04
            for i in range(2):
                sd = 1 if i else -1
                aLoc = [sd * 0.075 * s, seizaAnkY, seizaHipZ - 0.010 * s]
                touchDown.feet[i] = Obj(pos=atPlace(r, aLoc[0], seatY + 0.04 * s, aLoc[2]), yaw=r.yaw - sd * 0.04,
                    pitch=2.88, toeBend=0, planted=False, rocker=0, anklePos=atPlace(r, aLoc[0], aLoc[1], aLoc[2]))
                placeHandOnThigh(figure, touchDown, i, 0.48, Obj(ctx=ctx, swivel=0.10, clearance=0.024,
                    shape=HAND_PRESETS.rest_flat))
        else:
            touchDown.hips.pitch = 0.06
            touchDown.spine.pitch = 0.14
            touchDown.spineDistribution = makeSpineDist(touchDown.spine.pitch, 0, 0)
            touchDown.head.pitch = -0.12
            for i in range(2):
                sd = 1 if i else -1
                # Match seated hand orientation closely so stage 3 avoids any wrist/forearm twist spike.
                leg = predictLegLocal(figure, touchDown, i)
                placeHandClear(figure, touchDown, ctx, i, [lerp(leg.hip[0], leg.knee[0], 0.64),
                    leg.knee[1] + 0.095 * legFill * s, lerp(leg.hip[2], leg.knee[2], 0.64)], Obj(floorLocal=None,
                    swivel=0.10, pitch=0.08, localYaw=sd * 0.45, shape=HAND_PRESETS.rest_flat))

        if progress <= t1_2:
            return blendSeatedStep(figure, standPose, squat, progress / t1_2, Obj(lift=0.04, stepLead=sideIdx))
        if progress <= t2_2:
            p2 = div(progress - t1_2, t2_2 - t1_2)
            q = minJerk(p2)
            if tbl:
                uFold = minJerk(clamp(p2 / 0.42, 0, 1))
                uSlide = minJerk(clamp((p2 - 0.32) / 0.68, 0, 1))
                uTurn = minJerk(clamp((p2 - 0.50) / 0.50, 0, 1))
                out_4 = blendPoseSmooth(figure, squat, touchDown, uSlide)
                curYaw = lerpAngle(standYaw, r.yaw, uTurn)
                padLift = math.sin(pi * uSlide) * 0.034 * s
                out_4.root.yaw = curYaw
                out_4.hips.dy = lerp(squat.hips.dy, touchDown.hips.dy, uFold) + padLift
                curHipX = lerp(standLocalX, 0, uSlide)
                curHipZ = lerp(standLocalZ, touchDown.hips.dz, uSlide) + math.sin(pi * uSlide) * 0.040 * s
                dYaw = curYaw - r.yaw
                cY = math.cos(dYaw)
                sY = math.sin(dYaw)
                rootLocX = curHipX - (out_4.hips.dx * cY + out_4.hips.dz * sY)
                rootLocZ = curHipZ - (-out_4.hips.dx * sY + out_4.hips.dz * cY)
                rootStage = atPlace(r, rootLocX, 0, rootLocZ)
                out_4.root.x = rootStage[0]
                out_4.root.z = rootStage[2]
                for i in range(2):
                    fa = squat.feet[i]
                    fb = touchDown.feet[i]
                    aA = stageToLocal(r, [fa.pos[0], fa.pos[1] + d.ankle * math.cos(fa.pitch) + RIG.ball * s
                        * math.sin(fa.pitch), fa.pos[2]])
                    aB = stageToLocal(r, fb.anklePos)
                    relX = aB[0]
                    relZ = aB[2] - touchDown.hips.dz
                    rotX = curHipX + relX * cY + relZ * sY
                    rotZ = curHipZ - relX * sY + relZ * cY
                    ax = lerp(aA[0], rotX, uFold)
                    ay = lerp(aA[1], aB[1], uFold) + math.sin(pi * uSlide) * 0.042 * s
                    az = lerp(aA[2], rotZ, uFold)
                    out_4.feet[i] = Obj(pos=atPlace(r, ax, max(0.04 * s, ay - d.ankle), az), yaw=lerpAngle(fa.yaw,
                        curYaw + (fb.yaw - r.yaw), uFold), pitch=lerp(fa.pitch, fb.pitch, uFold),
                        toeBend=lerp(fa.toeBend, 0, uFold), planted=False, rocker=0, anklePos=atPlace(r, ax, ay, az))
                    haL = stageToLocal(r, squat.hands[i].pos)
                    hbL = stageToLocal(r, touchDown.hands[i].pos)
                    hRelX = hbL[0]
                    hRelZ = hbL[2] - touchDown.hips.dz
                    hRotX = curHipX + hRelX * cY + hRelZ * sY
                    hRotZ = curHipZ - hRelX * sY + hRelZ * cY
                    out_4.hands[i].pos = atPlace(r, lerp(haL[0], hRotX, uFold), lerp(haL[1], hbL[1], uFold) + padLift,
                        lerp(haL[2], hRotZ, uFold))
                return out_4
            out_3 = blendPoseSmooth(figure, squat, touchDown, q)
            for i in range(2):
                fa = squat.feet[i]
                fb = touchDown.feet[i]
                aA = stageToLocal(r, [fa.pos[0], fa.pos[1] + d.ankle * math.cos(fa.pitch) + RIG.ball * s
                    * math.sin(fa.pitch), fa.pos[2]])
                aB = stageToLocal(r, fb.anklePos)
                arc = math.sin(pi * q) * (0.08 if i == sideIdx else 0.06) * s
                ax = lerp(aA[0], aB[0], q)
                ay = lerp(aA[1], aB[1], q) + arc
                az = lerp(aA[2], aB[2], q)
                out_3.feet[i] = Obj(pos=atPlace(r, ax, max(0.025 * s, ay - d.ankle), az), yaw=lerpAngle(fa.yaw, fb.yaw,
                    q), pitch=lerp(fa.pitch, fb.pitch, q), toeBend=lerp(fa.toeBend, 0, q), planted=False, rocker=0,
                    anklePos=atPlace(r, ax, ay, az))
            return out_3
        q3_2 = minJerk(div(progress - t2_2, 1 - t2_2))
        out_2 = blendPoseSmooth(figure, touchDown, seated, q3_2)
        if handsOnTable and tbl:
            liftOver = math.sin(pi * q3_2) * 0.095 * s
            for i in range(2):
                out_2.hands[i].pos[1] += liftOver
        if tbl:
            # Cross ankles laterally (`uX`) slightly ahead of `yaw` & `az` (`uAnk`) so both knees stay
            # strictly inside `kang`'s high center arch (`|x|<=0.18, y<0.15`) rather than grazing `apron.0/2`!
            p3 = div(progress - t2_2, 1 - t2_2)
            uX = minJerk(clamp(p3 / 0.58, 0, 1))
            uAnk = minJerk(p3)
            out_2.hips.dy = lerp(touchDown.hips.dy, seated.hips.dy, uAnk)
            out_2.hips.dz = lerp(touchDown.hips.dz, seated.hips.dz, uAnk)
            for i in range(2):
                aA = stageToLocal(r, touchDown.feet[i].anklePos)
                aB = stageToLocal(r, seated.feet[i].anklePos)
                ax = lerp(aA[0], aB[0], uX)
                ay = lerp(aA[1], aB[1], uAnk)
                az = lerp(aA[2], aB[2], uAnk)
                yawA = touchDown.feet[i].yaw - r.yaw
                yawB = seated.feet[i].yaw - r.yaw
                yawCur = r.yaw + lerp(yawA, yawB, uAnk)
                # Sweep ankle pitch upward through -pi/2 BEFORE toes advance under `kang.top` (`z>=0.24`)!
                uPitch = minJerk(clamp(p3 / 0.72, 0, 1))
                pitchA = touchDown.feet[i].pitch
                pitchB = seated.feet[i].pitch + 2 * pi
                out_2.feet[i] = Obj(pos=atPlace(r, ax, max(0.012 * s, ay - d.ankle), az), yaw=yawCur,
                    pitch=seated.feet[i].pitch if uPitch >= 1 - 1e-6 else lerp(pitchA, pitchB, uPitch), toeBend=0,
                    planted=False, rocker=0, anklePos=atPlace(r, ax, ay, az))
        else:
            for i in range(2):
                out_2.feet[i] = merge(seated.feet[i], pos=slice_of(seated.feet[i].pos),
                    anklePos=slice_of(seated.feet[i].anklePos))
        return out_2

    # style === 'kneeling' 3-stage transition
    t1 = 0.25
    t2 = 0.68
    hipZ = seated.hips.dz

    halfKneel = clonePose(seated)
    if tbl:
        # Lower into a side crouch at `(standLocalX, standLocalZ)` facing INWARD parallel to `kang`,
        # fold into low seiza, then glide sideways onto `zaisu` and turn into `kang`'s center arch!
        halfKneel.root = Obj(x=standStage[0], y=r.y, z=standStage[2], yaw=standYaw)
        halfKneel.hips.dx = 0
        halfKneel.hips.dy = 0.44 * s
        halfKneel.hips.dz = 0
        halfKneel.hips.pitch = 0.08
        halfKneel.spine.pitch = 0.12
        halfKneel.spineDistribution = makeSpineDist(halfKneel.spine.pitch, 0, 0)
        halfKneel.head.pitch = -0.10
        for i in range(2):
            halfKneel.feet[i] = merge(standPose.feet[i], pos=slice_of(standPose.feet[i].pos), pitch=0.22, toeBend=0.22,
                planted=True, rocker=2, anklePos=None)
            placeHandOnThigh(figure, halfKneel, i, 0.52, Obj(ctx=None, swivel=0.10, clearance=0.022,
                shape=HAND_PRESETS.rest_flat))
    else:
        halfKneel.root = merge(r, yaw=lerpAngle(standYaw, r.yaw, 0.40))
        halfKneel.hips.dx = standLocalX * 0.50
        halfKneel.hips.dy = 0.48 * s
        halfKneel.hips.dz = max(pieceFront + 0.06 * s, standLocalZ - 0.06 * s)
        halfKneel.hips.pitch = 0.08
        halfKneel.spine.pitch = 0.12
        halfKneel.spineDistribution = makeSpineDist(halfKneel.spine.pitch, 0, 0)
        halfKneel.head.pitch = -0.10
        hkFrontZ = standLocalZ + 0.04 * s
        hkBackZ = max(pieceFront + 0.05 * s, standLocalZ - 0.14 * s)
        halfKneel.feet[otherIdx] = Obj(pos=atPlace(r, standLocalX - sideSign * 0.10 * s, 0, hkFrontZ),
            yaw=halfKneel.root.yaw - sideSign * 0.06, pitch=0, toeBend=0, planted=True, rocker=2, anklePos=None)
        halfKneel.feet[sideIdx] = Obj(pos=atPlace(r, standLocalX + sideSign * 0.10 * s, 0, hkBackZ),
            yaw=halfKneel.root.yaw + sideSign * 0.04, pitch=0.75, toeBend=0.75, planted=True, rocker=3, anklePos=None)
        placeHandOnThigh(figure, halfKneel, otherIdx, 0.56, Obj(ctx=ctx, swivel=0.10, clearance=0.022,
            shape=HAND_PRESETS.rest_flat))
        placeHandOnThigh(figure, halfKneel, sideIdx, 0.46, Obj(ctx=ctx, swivel=0.10, clearance=0.022,
            shape=HAND_PRESETS.relaxed))

    tallKneel = clonePose(seated)
    tallKneel.hips.dx = 0
    tallKneel.hips.dy = seated.hips.dy + 0.015 * s if tbl else min(0.42 * s, seated.hips.dy + 0.14 * s)
    tallKneel.hips.dz = hipZ
    tallKneel.hips.pitch = 0.04
    tallKneel.spine.pitch = 0.05
    tallKneel.spineDistribution = makeSpineDist(tallKneel.spine.pitch, 0, 0)
    tallKneel.head.pitch = -0.04
    tkAnkY = stageToLocal(r, seated.feet[0].anklePos)[1] + 0.01 * s if tbl else max(seatY + shinR + 0.065 * s,
        0.145 * s)
    for i in range(2):
        sAnk = stageToLocal(r, seated.feet[i].anklePos)
        tkAnk = [sAnk[0], tkAnkY, sAnk[2]]
        tallKneel.feet[i] = Obj(pos=atPlace(r, tkAnk[0], seatY + 0.04 * s, tkAnk[2]), yaw=seated.feet[i].yaw,
            pitch=2.88, toeBend=0, planted=False, rocker=0, anklePos=atPlace(r, tkAnk[0], tkAnk[1], tkAnk[2]))
        placeHandOnThigh(figure, tallKneel, i, 0.48, Obj(ctx=ctx, swivel=0.10, clearance=0.024,
            shape=HAND_PRESETS.rest_flat))

    if progress <= t1:
        return blendSeatedStep(figure, standPose, halfKneel, progress / t1, Obj(lift=0.045, stepLead=sideIdx))
    if progress <= t2:
        p2 = div(progress - t1, t2 - t1)
        q = minJerk(p2)
        if tbl:
            uFold = minJerk(clamp(p2 / 0.42, 0, 1))
            uSlide = minJerk(clamp((p2 - 0.32) / 0.68, 0, 1))
            uTurn = minJerk(clamp((p2 - 0.50) / 0.50, 0, 1))
            out_3 = blendPoseSmooth(figure, halfKneel, tallKneel, uSlide)
            curYaw = lerpAngle(standYaw, r.yaw, uTurn)
            padLift = math.sin(pi * uSlide) * 0.024 * s
            out_3.root.yaw = curYaw
            out_3.hips.dy = lerp(halfKneel.hips.dy, tallKneel.hips.dy, uFold) + padLift
            curHipX = lerp(standLocalX, 0, uSlide)
            curHipZ = lerp(standLocalZ, tallKneel.hips.dz, uSlide) + math.sin(pi * uSlide) * 0.040 * s
            dYaw = curYaw - r.yaw
            cY = math.cos(dYaw)
            sY = math.sin(dYaw)
            rootLocX = curHipX - (out_3.hips.dx * cY + out_3.hips.dz * sY)
            rootLocZ = curHipZ - (-out_3.hips.dx * sY + out_3.hips.dz * cY)
            rootStage = atPlace(r, rootLocX, 0, rootLocZ)
            out_3.root.x = rootStage[0]
            out_3.root.z = rootStage[2]
            for i in range(2):
                fa = halfKneel.feet[i]
                fb = tallKneel.feet[i]
                aA = stageToLocal(r, [fa.pos[0], fa.pos[1] + d.ankle * math.cos(fa.pitch) + RIG.ball * s
                    * math.sin(fa.pitch), fa.pos[2]])
                aB = stageToLocal(r, fb.anklePos)
                relX = aB[0]
                relZ = aB[2] - tallKneel.hips.dz
                rotX = curHipX + relX * cY + relZ * sY
                rotZ = curHipZ - relX * sY + relZ * cY
                ax = lerp(aA[0], rotX, uFold)
                ay = lerp(aA[1], aB[1], uFold) + math.sin(pi * uSlide) * 0.042 * s
                az = lerp(aA[2], rotZ, uFold)
                out_3.feet[i] = Obj(pos=atPlace(r, ax, max(0.04 * s, ay - d.ankle), az), yaw=lerpAngle(fa.yaw,
                    curYaw + (fb.yaw - r.yaw), uFold), pitch=lerp(fa.pitch, fb.pitch, uFold), toeBend=lerp(fa.toeBend,
                    0, uFold), planted=False, rocker=0, anklePos=atPlace(r, ax, ay, az))
                haL = stageToLocal(r, halfKneel.hands[i].pos)
                hbL = stageToLocal(r, tallKneel.hands[i].pos)
                hRelX = hbL[0]
                hRelZ = hbL[2] - tallKneel.hips.dz
                hRotX = curHipX + hRelX * cY + hRelZ * sY
                hRotZ = curHipZ - hRelX * sY + hRelZ * cY
                out_3.hands[i].pos = atPlace(r, lerp(haL[0], hRotX, uFold), lerp(haL[1], hbL[1], uFold) + padLift,
                    lerp(haL[2], hRotZ, uFold))
            return out_3
        out_2 = blendPoseSmooth(figure, halfKneel, tallKneel, q)
        for i in range(2):
            fa = halfKneel.feet[i]
            fb = tallKneel.feet[i]
            aA = stageToLocal(r, [fa.pos[0], fa.pos[1] + d.ankle * math.cos(fa.pitch) + RIG.ball * s
                * math.sin(fa.pitch), fa.pos[2]])
            aB = stageToLocal(r, fb.anklePos)
            liftArc = math.sin(pi * q) * 0.15 * s
            ax = lerp(aA[0], aB[0], q)
            ay = max(lerp(aA[1], aB[1], q) + liftArc, seatY + 0.175 * s * math.sin(pi * q))
            az = lerp(aA[2], aB[2], q)
            out_2.feet[i] = Obj(pos=atPlace(r, ax, max(0.04 * s, ay - d.ankle), az), yaw=lerpAngle(fa.yaw, fb.yaw, q),
                pitch=lerp(fa.pitch, fb.pitch, q), toeBend=lerp(fa.toeBend, 0, q), planted=False, rocker=0,
                anklePos=atPlace(r, ax, ay, az))
        return out_2
    q3 = minJerk(div(progress - t2, 1 - t2))
    out = blendPoseSmooth(figure, tallKneel, seated, q3)
    if handsOnTable and tbl:
        liftOver = math.sin(pi * q3) * 0.10 * s
        for i in range(2):
            out.hands[i].pos[1] += liftOver
    for i in range(2):
        aA = tallKneel.feet[i].anklePos
        aB = seated.feet[i].anklePos
        out.feet[i] = Obj(pos=[lerp(tallKneel.feet[i].pos[0], seated.feet[i].pos[0], q3), lerp(tallKneel.feet[i].pos[1],
            seated.feet[i].pos[1], q3), lerp(tallKneel.feet[i].pos[2], seated.feet[i].pos[2], q3)],
            yaw=lerpAngle(tallKneel.feet[i].yaw, seated.feet[i].yaw, q3), pitch=lerp(tallKneel.feet[i].pitch,
            seated.feet[i].pitch, q3), toeBend=lerp(tallKneel.feet[i].toeBend, 0, q3), planted=False, rocker=0,
            anklePos=[lerp(aA[0], aB[0], q3), lerp(aA[1], aB[1], q3), lerp(aA[2], aB[2], q3)])
    return out

def applyFloorSeat(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseFloorSeat(figure, opts))

# ── 6. Bar Stool (Climb On, Feet on Foot Rail, Swivel, Get Down) ─────────────
def poseBarStool(figure, opts=undefined, *_):
    """Bar stool controller (`phase = 'seated' | 'mount' | 'dismount' | 'swivel'`).
    Resolves feet squarely onto the stool's `foot` rest rail (or paired counter rail), supports
    climbing on/off from either side, and couples swivel turns directly to `setSwivel`.
    """
    piece, counter, phase, u, side, swivelFrom, swivelTo, useCounterRail, handsOnCounter, context = fields(opts,
        piece=undefined, counter=None, phase="seated", u=1, side="right", swivelFrom=0, swivelTo=0,
        useCounterRail=False, handsOnCounter=False, context=None)
    if not phase in ("seated", "mount", "dismount", "swivel",):
        raise RangeError(f"poseBarStool: expected phase 'seated', 'mount', 'dismount' or 'swivel' (got \"{phase}\")")
    k = clamp(u, 0, 1)

    if phase == "swivel" and get(get(get(piece, "userData"), "api"), "setSwivel"):
        angle = lerp(swivelFrom, swivelTo, minJerk(k))
        piece.userData.api.setSwivel(angle)
        piece.updateWorldMatrix(True, True)

    ctx = (None if phase == "swivel" else context) or seatContextOf(figure, piece, Obj(counter=counter))
    d = figure.dims
    s = d.scale
    legFill = 0.94 + 0.06 * figure.build
    thighR = 0.076 * legFill * s
    shinR = 0.062 * legFill * s
    r = ctx.root
    sideIdx = SIDE_INDEX(side)
    otherIdx = 1 - sideIdx
    sideSign = SIDE_SIGN(side)

    rail = ctx.counterRail if useCounterRail and ctx.counterRail else ctx.footRail or ctx.counterRail or Obj(x=0,
        y=max(0.20, ctx.seatY - 0.40 * s), z=ctx.frontAhead, width=0.24, depth=0.03, source="fallback")

    # Measure the curved outer lip of the stool seat (`seat.2/3` rises to ~seatY + 0.012 on loop_bar_stool).
    seatLipY = max(ctx.seatY, ctx.frontTopY)
    railSpread = min(0.088 * s, rail.width * 0.35)

    # Solve one consistent cleared `(hipY, hipZ, footZ, footPitch)` across the active stool state
    # (or across `[swivelFrom, swivelTo]` for `phase === 'swivel'` so swivelling has ZERO per-frame
    # discrete jumps in hips or arms!).
    hipY = max(seatLipY + thighR + 0.014 * s, ctx.seatY + d.seatDrop + 0.014 * s)
    hipZ = 0.01 * s
    footZ = rail.z - 0.01 * s
    footPitch = 0

    def evalBarSolids(checkCtx=undefined, *_):
        return [sol for sol in checkCtx.allSolids if not Regex("footBar", "i").test(sol.name)]
    # Because `swivel` carries the stool seat + `band.1` + `footBar` rigidly in `place`-local space,
    # solve against `stoolSolids` first (invariant across all swivel angles!) and paired `counter`
    # at the active angles — preventing any counter overhang from forcing a `band.1`-clipping fallback.
    stoolSolids = [sol for sol in ctx.solids if not Regex("footBar", "i").test(sol.name)]
    sweepCtxs = [ctx]
    if phase == "swivel" and get(get(get(piece, "userData"), "api"), "setSwivel"):
        savedAngle = lerp(swivelFrom, swivelTo, minJerk(k))
        sweepCtxs = []
        for frac in [0, 0.5, 1]:
            piece.userData.api.setSwivel(lerp(swivelFrom, swivelTo, frac))
            piece.updateWorldMatrix(True, True)
            sweepCtxs.append(seatContextOf(figure, piece, Obj(counter=counter)))
        piece.userData.api.setSwivel(savedAngle)
        piece.updateWorldMatrix(True, True)
    sweepSolidSets = [evalBarSolids(v) for v in sweepCtxs]
    def isBackLip(sol=undefined, *_):
        return not sol.companion and (sol.maxY > ctx.seatY + 0.025 * s or Regex("seat\\.0|seat\\.4",
            "i").test(sol.name))

    bestBar = None
    outerBar_done = False
    for hz in [0.02 * s, 0.0, -0.02 * s, 0.04 * s]:
        for lift in [0, 0.014 * s, 0.028 * s, 0.042 * s]:
            testHipY = hipY + lift
            for p in [0.25, 0.45, 0, 0.60]:
                ankY = rail.y + d.ankle * math.cos(p) + RIG.ball * s * math.sin(p)
                ankAlong = RIG.ball * s * (1 - math.cos(p)) + d.ankle * math.sin(p)
                for fz in [rail.z - 0.01 * s, rail.z + 0.01 * s, rail.z + 0.03 * s, rail.z + 0.05 * s]:
                    az = fz + ankAlong
                    worstStool = math.inf
                    worstAll = math.inf
                    maxRes = 0
                    tPose = Obj(root=r, hips=Obj(dx=0, dy=testHipY, dz=hz, pitch=-0.04, yaw=0, roll=0),
                        spine=Obj(pitch=-0.05, yaw=0, roll=0), head=Obj(pitch=0.06, yaw=0, roll=0), chestLift=0,
                        spineDistribution=makeSpineDist(-0.05, 0, 0))
                    tc = predictTorsoCapsulesLocal(figure, tPose)
                    cLumS = capsuleClearanceAgainst(*tc.lumbarA, *tc.lumbarB, tc.lumbarR, stoolSolids,
                        isBackLip).clearance
                    worstStool = min(worstStool, cLumS)
                    worstAll = min(worstAll, cLumS)
                    for i in range(2):
                        sd = 1 if i else -1
                        _v0.set(sd * RIG.hipX * s, testHipY, hz)
                        _v1.set(sd * railSpread, ankY, az)
                        _legOpts.refVector.set(sd * 0.08, 0, 1).applyAxisAngle(UP, sd * 0.05)
                        _legOpts.softZone = 0.004 * (RIG.thigh + RIG.shin) * s
                        solve2BoneSoftIK(_v0, _v1, RIG.thigh * s, RIG.shin * s, 0, _legOpts, _legOut)
                        maxRes = max(maxRes, abs(_legOut.rawDist - _legOut.effDist))
                        cTS = capsuleClearanceAgainst(sd * RIG.hipX * s, testHipY, hz, *_legOut.mid, thighR,
                            stoolSolids).clearance
                        cSS = capsuleClearanceAgainst(*_legOut.mid, *_legOut.end, shinR, stoolSolids).clearance
                        worstStool = min(worstStool, cTS, cSS)
                        for ci in range(len(sweepSolidSets)):
                            solids = sweepSolidSets[ci]
                            cT = capsuleClearanceAgainst(sd * RIG.hipX * s, testHipY, hz, *_legOut.mid, thighR,
                                solids).clearance
                            cS = capsuleClearanceAgainst(*_legOut.mid, *_legOut.end, shinR, solids).clearance
                            worstAll = min(worstAll, cT, cS)
                    if maxRes > 0.0005:
                        continue
                    score = 1 + worstAll if worstStool >= 0.005 * s else worstStool
                    if not bestBar or score > bestBar.score:
                        bestBar = Obj(score=score, worstAll=worstAll, worstStool=worstStool, hipY=testHipY, hipZ=hz,
                            footZ=fz, footPitch=p)
                    if worstAll >= 0.005 * s:
                        outerBar_done = True
                        break
                if outerBar_done:
                    break
            if outerBar_done:
                break
        if outerBar_done:
            break
    if bestBar:
        hipY = bestBar.hipY
        hipZ = bestBar.hipZ
        footZ = bestBar.footZ
        footPitch = bestBar.footPitch

    seated = figure.restPose(r, Obj(posture="seated", seatHeight=ctx.seatY, footForward=footZ))
    seated.hips.dx = 0
    seated.hips.dy = hipY
    seated.hips.dz = hipZ
    seated.hips.pitch = -0.04
    seated.spine.pitch = -0.05
    seated.spineDistribution = makeSpineDist(seated.spine.pitch, 0, 0)
    seated.head.pitch = 0.06

    # During active swivel (`u` in interior), feet ride the rotating footBar (moving in world space,
    # so `planted: false` avoids world-space floor-skate false positives while rail slip stays 0.000 mm!).
    feetPlanted = phase != "swivel" or k <= 1e-6 or k >= 1 - 1e-6
    for i in range(2):
        sd = 1 if i else -1
        seated.feet[i] = Obj(pos=atPlace(r, sd * railSpread, rail.y, footZ), yaw=r.yaw + sd * 0.05, pitch=footPitch,
            toeBend=footPitch, planted=feetPlanted, rocker=2 if feetPlanted else 0, anklePos=None)

    useCounterHands = handsOnCounter and ctx.table and phase != "swivel"
    if phase == "swivel":
        delta = wrapAngle(swivelTo - swivelFrom)
        lead = math.sin(pi * k) * clamp(delta * 0.22, -0.28, 0.28)
        seated.head.yaw += lead
        seated.spine.yaw += lead * 0.25
        seated.spineDistribution = makeSpineDist(seated.spine.pitch, seated.spine.yaw, seated.spine.roll)
        # Fixed continuous thigh hands with neutral swivel (natural arms at sides, zero torso clip!).
        relaxedBar = not nil(figure.standingSwivel) and abs(figure.standingSwivel - -0.08) < 0.05
        for i in range(2):
            placeHandOnThigh(figure, seated, i, 0.50, Obj(ctx=None, swivel=0.0 if relaxedBar else 0.25, clearance=0.018,
                shape=HAND_PRESETS.rest_flat))
        return seated

    for i in range(2):
        sd = 1 if i else -1
        if useCounterHands:
            tz = ctx.table.nearZ + (0.075 if s < 0.94 else 0.11) * s
            placeHandOnSupport(figure, seated, ctx, i, [sd * 0.21 * s, ctx.table.topY, tz], ctx.table.topY,
                Obj(swivel=0.25, localYaw=-sd * 0.14, shape=HAND_PRESETS.rest_flat))
        else:
            placeHandOnThigh(figure, seated, i, 0.50, Obj(ctx=ctx, swivel=0.25, clearance=0.018,
                shape=HAND_PRESETS.rest_flat))

    if phase == "seated":
        return seated

    progress = 1 - k if phase == "dismount" else k

    # Standing cleanly outside the stool's seat, `band.1` loop & counter footprint!
    standX = sideSign * 0.56 * s
    standZ = min(-0.08 * s, ctx.table.nearZ - 0.36 * s) if ctx.table else 0.10 * s
    standPos = atPlace(r, standX, 0, standZ)
    standYaw = r.yaw - sideSign * 0.35
    standPose = figure.restPose(Obj(x=standPos[0], y=r.y, z=standPos[2], yaw=standYaw))
    if progress <= 0:
        return standPose
    if progress >= 1:
        return seated

    t1 = 0.44
    t2 = 0.72

    # K1: stepped beside the stool, hips raised strictly clear of curved seat edges (`seat.2/3`),
    # inner foot (`otherIdx`) placed on `footBar`, outer foot (`sideIdx`) planted IN FRONT of `seat.3`/`band.1`!
    perchMount = clonePose(seated)
    perchMount.root = Obj(x=lerp(standPos[0], r.x, 0.50), y=r.y, z=lerp(standPos[2], r.z, 0.50), yaw=lerpAngle(standYaw,
        r.yaw, 0.50))
    mountHipY = max(hipY + 0.072 * s, d.hipStand * 0.87)
    perchMount.hips.dy = mountHipY
    perchMount.hips.dz = 0.03 * s
    perchMount.hips.pitch = 0.05
    perchMount.spine.pitch = 0.10
    perchMount.spineDistribution = makeSpineDist(perchMount.spine.pitch, 0, 0)
    perchMount.head.pitch = -0.06
    perchMount.feet[otherIdx] = merge(seated.feet[otherIdx], pos=slice_of(seated.feet[otherIdx].pos), planted=True)
    # Place outer floor foot cleanly within floor reach & clear of `seat.3`/`band.1`/`counter.rail`!
    outerFloorPos = atPlace(r, sideSign * 0.36 * s, 0, 0.16 * s)
    outerDrop = mountHipY - d.ankle
    outerPitch = 0.50 if outerDrop > d.legReach * 0.84 else 0.18
    perchMount.feet[sideIdx] = Obj(pos=outerFloorPos, yaw=lerpAngle(standYaw, r.yaw, 0.55), pitch=outerPitch,
        toeBend=outerPitch, planted=True, rocker=3, anklePos=None)
    oneFootUp = clonePose(seated)
    oneFootUp.hips.dx = sideSign * 0.15 * s
    oneFootUp.hips.dy = mountHipY
    oneFootUp.hips.dz = 0.04 * s
    oneFootUp.feet[sideIdx] = merge(perchMount.feet[sideIdx], pos=outerFloorPos[:], planted=True)
    if useCounterHands:
        for i in range(2):
            sd = 1 if i else -1
            tz = ctx.table.nearZ + (0.065 if s < 0.94 else 0.09) * s
            placeHandOnSupport(figure, oneFootUp, ctx, i, [oneFootUp.hips.dx + sd * 0.21 * s, ctx.table.topY, tz],
                ctx.table.topY, Obj(swivel=0.25, localYaw=-sd * 0.14, shape=HAND_PRESETS.rest_flat))
        # Now set `perchMount` hands directly to a smooth pre-landing hover matching `oneFootUp`'s exact swivel.
        for i in range(2):
            sd = 1 if i else -1
            tgtL = stageToLocal(r, oneFootUp.hands[i].pos)
            preTarget = clampHandTarget(figure, perchMount, i, [tgtL[0] + sideSign * 0.12 * s,
                ctx.table.topY + 0.055 * s, ctx.table.nearZ - 0.10 * s], 0.90)
            perchMount.hands[i] = Obj(pos=atPlace(r, preTarget[0], preTarget[1], preTarget[2]),
                quat=handQuat(perchMount.root.yaw, 0.06, -sd * 0.14, 0), hold=1, swivel=clamp(oneFootUp.hands[i].swivel,
                -0.45, 0.55), roll=0, floor=None, shape=HAND_PRESETS.relaxed)
    else:
        placeHandOnThigh(figure, perchMount, otherIdx, 0.46, Obj(ctx=ctx, swivel=0.25, clearance=0.026,
            shape=HAND_PRESETS.relaxed))
        placeHandOnThigh(figure, perchMount, sideIdx, 0.42, Obj(ctx=ctx, swivel=0.25, clearance=0.026,
            shape=HAND_PRESETS.relaxed))
        placeHandOnThigh(figure, oneFootUp, otherIdx, 0.44, Obj(ctx=ctx, swivel=0.25, clearance=0.016,
            shape=HAND_PRESETS.rest_flat))
        placeHandOnThigh(figure, oneFootUp, sideIdx, 0.42, Obj(ctx=ctx, swivel=0.25, clearance=0.016,
            shape=HAND_PRESETS.rest_flat))

    if progress <= t1:
        p1 = progress / t1
        q = minJerk(p1)
        out_2 = blendPoseSmooth(figure, standPose, perchMount, q)
        # Lift inner foot strictly OUTSIDE `band.1` (`+0.24*s`) and UP (`+0.18*s`) before landing on `footBar`!
        fa_2 = standPose.feet[otherIdx]
        fb_2 = perchMount.feet[otherIdx]
        aLoc_2 = stageToLocal(r, fa_2.pos)
        bLoc_2 = stageToLocal(r, fb_2.pos)
        arcEnv_2 = math.sin(pi * p1)
        maxClearZ_2 = max(bLoc_2[2], ctx.table.nearZ - 0.01 * s if ctx.table else 0.27 * s)
        lx = lerp(aLoc_2[0], bLoc_2[0], q) + sideSign * 0.24 * s * arcEnv_2
        ly = lerp(aLoc_2[1], bLoc_2[1], q) + 0.18 * s * arcEnv_2
        lz = min(maxClearZ_2, lerp(aLoc_2[2], bLoc_2[2], q) + 0.10 * s * arcEnv_2)
        out_2.feet[otherIdx] = Obj(pos=atPlace(r, lx, ly, lz), yaw=lerpAngle(fa_2.yaw, fb_2.yaw, q),
            pitch=lerp(fa_2.pitch or 0, fb_2.pitch or 0, q), toeBend=lerp(fa_2.toeBend or 0, fb_2.toeBend or 0, q),
            planted=False, rocker=0, anklePos=None)
        foA = standPose.feet[sideIdx]
        foB = perchMount.feet[sideIdx]
        if p1 <= 0.06:
            out_2.feet[sideIdx] = merge(foA, pos=slice_of(foA.pos), planted=True)
        elif p1 >= 0.72:
            out_2.feet[sideIdx] = merge(foB, pos=slice_of(foB.pos), planted=True)
        else:
            fsu = (p1 - 0.06) / 0.66
            fsq = minJerk(fsu)
            out_2.feet[sideIdx] = Obj(pos=[lerp(foA.pos[0], foB.pos[0], fsq), math.sin(pi * fsu) * 0.038 * s,
                lerp(foA.pos[2], foB.pos[2], fsq)], yaw=lerpAngle(foA.yaw, foB.yaw, fsq), pitch=lerp(0, foB.pitch, fsq),
                toeBend=lerp(0, foB.toeBend, fsq), planted=False, rocker=0, anklePos=None)
        return out_2

    if progress <= t2:
        p2 = div(progress - t1, t2 - t1)
        q = minJerk(p2)
        out_2 = blendPoseSmooth(figure, perchMount, oneFootUp, q)
        if useCounterHands:
            liftArc = math.sin(pi * p2) * 0.045 * s
            for i in range(2):
                out_2.hands[i].pos[1] += liftArc
        out_2.feet[otherIdx] = merge(seated.feet[otherIdx], pos=slice_of(seated.feet[otherIdx].pos), planted=True)
        out_2.feet[sideIdx] = merge(perchMount.feet[sideIdx], pos=outerFloorPos[:], planted=True)
        return out_2

    p3 = div(progress - t2, 1 - t2)
    q3 = minJerk(p3)
    out = blendPoseSmooth(figure, oneFootUp, seated, q3)
    out.feet[otherIdx] = merge(seated.feet[otherIdx], pos=slice_of(seated.feet[otherIdx].pos), planted=True)
    fa = oneFootUp.feet[sideIdx]
    fb = seated.feet[sideIdx]
    aLoc = stageToLocal(r, fa.pos)
    bLoc = stageToLocal(r, fb.pos)
    arcEnv = math.sin(pi * p3)
    maxClearZ = max(bLoc[2], ctx.table.nearZ - 0.02 * s if ctx.table else 0.26 * s)
    out.feet[sideIdx] = Obj(pos=atPlace(r, lerp(aLoc[0], bLoc[0], q3) + sideSign * 0.12 * s * arcEnv, lerp(aLoc[1],
        bLoc[1], q3) + 0.12 * s * arcEnv, min(maxClearZ, lerp(aLoc[2], bLoc[2], q3) + 0.04 * s * arcEnv)),
        yaw=lerpAngle(fa.yaw, fb.yaw, q3), pitch=lerp(fa.pitch, fb.pitch, q3), toeBend=lerp(fa.toeBend, fb.toeBend, q3),
        planted=False, rocker=0, anklePos=None)
    return out

def applyBarStool(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseBarStool(figure, opts))

# ── 7. Rocking Chair (Coupled Sitter + `setRock` at Real Period) ─────────────
def poseRocking(figure, opts=undefined, *_):
    """Couples the sitter physically to a rocking chair's `setRock(angle)` at its real seated period.
    Pelvis, back and forearms ride the moving chair; feet stay planted on the floor with subtle
    ankle push-off and trunk drive; head counter-stabilises smoothly.
    """
    piece, t, amplitude, period, damping, phase, armRest, u, explicitAngle = fields(opts, piece=undefined, t=0,
        amplitude=0.10, period=None, damping=0, phase=0, armRest="both", u=1, angle=None)
    if not get(get(get(piece, "userData"), "api"), "setRock"):
        raise JsTypeError("poseRocking: expected a rocking chair with `userData.api.setRock`")
    info = piece.userData.info or Obj()
    Tperiod = default(info.rockPeriod if nil(got := info.rockPeriodSeated if nil(period) else period) else got, 2.45)
    limit = default(info.rockLimit, 0.2)
    env = minJerk(clamp(u, 0, 1))

    angle = undefined
    if not nil(explicitAngle):
        angle = clamp(explicitAngle, -limit, limit)
    elif damping > 0:
        angle = clamp(rockAngle(t, Obj(amplitude=amplitude, period=Tperiod, zeta=damping, phase=phase)) * env, -limit,
            limit)
    else:
        angle = clamp(amplitude * math.sin(div(2 * pi * t, Tperiod) + phase) * env, -limit, limit)

    piece.userData.api.setRock(0)
    piece.updateWorldMatrix(True, True)
    ctx0 = seatContextOf(figure, piece)
    baseSettled = buildSettledPose(figure, ctx0, Obj(armRest=armRest))
    r0 = ctx0.root
    s = figure.dims.scale
    d = figure.dims
    legFill = 0.94 + 0.06 * figure.build
    thighR = 0.076 * legFill * s
    shinR = 0.062 * legFill * s

    baseFootLocalZ = stageToLocal(r0, baseSettled.feet[0].pos)[2]
    # For shorter sitters (`s < 0.92`), keep balls of feet closer beneath knees so shins stay nearly
    # vertical and knees ride cleanly ABOVE the rising front lip of the seat at peak backward rock!
    fixedFootZ = max(ctx0.frontAhead + 0.04 * s, min(baseFootLocalZ, ctx0.frontAhead + 0.055
        * s)) if s < 0.92 else max(baseFootLocalZ, ctx0.frontAhead + 0.10 * s)
    footStanceW = abs(stageToLocal(r0, baseSettled.feet[0].pos)[0])
    fixedFeetPos = [atPlace(r0, -footStanceW, 0, fixedFootZ), atPlace(r0, footStanceW, 0, fixedFootZ)]

    # Smooth C-infinity coupling parameters clearing peak backward rock `-amplitude` across all heights.
    hipRecline = baseSettled.hips.pitch or 0
    spineRecline = baseSettled.spine.pitch or 0
    shortBoost = 0.058 * s if s < 0.92 else 0.018 * s
    extraDrop = max(shortBoost, ctx0.frontTopY + thighR + 0.026 * s - (ctx0.seatY + d.seatDrop))
    drop = d.seatDrop + max(extraDrop, baseSettled.hips.dy - (ctx0.seatY + d.seatDrop))
    localDz = baseSettled.hips.dz + (0.052 * s if s < 0.92 else 0.024 * s)

    piece.userData.api.setRock(angle)
    piece.updateWorldMatrix(True, True)
    place = piece.userData.anchors.places[0]
    seatAnchor = at(place.children, 0) or place
    stage = figure.root.parent
    liveSeat = _motions.stagePointOf(stage, seatAnchor)
    liveSeatLocal = stageToLocal(r0, [liveSeat.x, liveSeat.y, liveSeat.z])

    drive = 0 if damping > 0 else 0.028 * env * math.cos(div(2 * pi * t, Tperiod) + phase)

    pose = clonePose(baseSettled)
    pose.root = merge(r0)
    pose.hips.dx = 0
    pose.hips.dy = liveSeatLocal[1] + drop * math.cos(angle) - localDz * math.sin(angle)
    pose.hips.dz = liveSeatLocal[2] + drop * math.sin(angle) + localDz * math.cos(angle)
    pose.hips.pitch = hipRecline + angle
    pose.spine.pitch = spineRecline + drive
    pose.spineDistribution = makeSpineDist(pose.spine.pitch, 0, 0)
    pose.head.pitch = clamp(-(pose.hips.pitch + pose.spine.pitch) * 0.94, -0.35, 0.58)

    # Subtle ankle push-off lifts knees cleanly with the rising front seat lip on backward rock!
    basePitch = baseSettled.feet[0].pitch or 0
    heelLift = clamp(basePitch + max(0, -angle * (2.2 if s < 0.92 else 3.8)), 0, 0.86)
    for i in range(2):
        sd = 1 if i else -1
        pose.feet[i] = Obj(pos=slice_of(fixedFeetPos[i]), yaw=r0.yaw + sd * 0.07, pitch=heelLift, toeBend=heelLift,
            planted=True, rocker=3 if heelLift > 0.02 else 2, anklePos=None)

    # Forearms & hands ride smoothly on the moving wooden armrests with FIXED C-infinity swivel &
    # forward offset ahead of the rear posts (zero per-frame discrete search -> zero ARM_SPEED spikes!).
    rests = [f for f in get(anchorsOf(piece), "rest") or [] if f.kind == "forearm" or f.kind == "elbow"]
    for i in range(2):
        sd_2 = 1 if i else -1
        wantArm = armRest == "both" or armRest == "right" and i == 0 or armRest == "left" and i == 1
        def fn(f):
            wp = anchorPoint(f, _v0.set(0, 0, 0)).clone()
            if stage:
                stage.worldToLocal(wp)
            return sd_2 * stageToLocal(r0, [wp.x, wp.y, wp.z])[0] > 0.1
        frame = find_with(rests, fn) if wantArm else None
        if frame:
            wp = anchorPoint(frame, _v0.set(0, 0, 0)).clone()
            if stage:
                stage.worldToLocal(wp)
            loc = stageToLocal(r0, [wp.x, wp.y, wp.z])
            hTarget = clampHandTarget(figure, pose, i, [loc[0], loc[1] + 0.059 * s, loc[2] + 0.21 * s], 0.92)
            hand = pose.hands[i]
            hand.pos = atPlace(r0, hTarget[0], hTarget[1], hTarget[2])
            hand.quat = handQuat(r0.yaw, angle * 0.85, -sd_2 * 0.06, 0)
            hand.hold = 1
            hand.swivel = 0.42 if not nil(figure.standingSwivel) and abs(figure.standingSwivel - -0.08) < 0.05 else 0.22
            hand.roll = 0
            hand.floor = None
            hand.shape = HAND_PRESETS.rest_flat
        else:
            placeHandOnThigh(figure, pose, i, 0.64, Obj(ctx=None, swivel=0.20, shape=HAND_PRESETS.rest_flat))

    pose.rockState = Obj(angle=angle, period=Tperiod)
    return pose

def applyRocking(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseRocking(figure, opts))

# ── 8. Sharing a Multi-Seat Piece & Shifting Along a Bench ───────────────────
def poseBenchShare(figures, opts=undefined, *_):
    """Seats two (or more) companions on a multi-seat bench, pew, divan or sofa, turned slightly
    toward each other without shoulder, arm, or knee overlap (`FIGURE_FIGURE_COLLISION` clean).
    Returns an array of poses aligned with `figures`.
    """
    piece, places, turn, u, armRest = fields(opts, piece=undefined, places=None, turn=0.20, u=1, armRest="outer")
    list_ = figures if isinstance(figures, list) else [figures]
    allPlaces = get(get(get(piece, "userData"), "anchors"), "places") or []
    if len(list_) < 2:
        raise RangeError("poseBenchShare: expected at least two figures")
    if len(allPlaces) < 2:
        raise RangeError("poseBenchShare: piece needs at least two sitter places")

    chosen = places
    if not chosen:
        maxScale = max([f.dims.scale for f in list_], default=-math.inf)
        minSep = max(FIGURE_WIDTH + 0.14, 0.72 * maxScale)
        if len(list_) == 2:
            best = [0, len(allPlaces) - 1]
            bestSpan = math.inf
            for a in range(len(allPlaces)):
                for b in range(a + 1, len(allPlaces)):
                    sep = allPlaces[a].position.distanceTo(allPlaces[b].position)
                    if sep >= minSep and sep < bestSpan:
                        bestSpan = sep
                        best = [a, b]
            chosen = best
        else:
            chosen = [min(len(allPlaces) - 1, i) for i, _ in enumerate(list_)]

    k = clamp(u, 0, 1)
    ctxs = [seatContextOf(fig, piece, Obj(placeIndex=chosen[idx])) for idx, fig in enumerate(list_)]
    meanX = div(fold(ctxs, lambda acc, c: acc + c.placeX, 0), len(ctxs))

    def fn(fig, idx):
        ctx = ctxs[idx]
        isRightSide = ctx.placeX < meanX
        turnDir = 1 if isRightSide else -1
        outerArm = ("right" if isRightSide else "left") if armRest == "outer" else armRest
        base = buildSettledPose(fig, ctx, Obj(armRest=outerArm))
        if k <= 0:
            return base

        target = clonePose(base)
        s = fig.dims.scale
        r = ctx.root
        effTurn = clamp(turn, 0, 0.36)

        # Shift slightly away from close pew ends/side arms so outer arm clears solid end boards cleanly.
        outerLimit = ctx.clearRightX if isRightSide else ctx.clearLeftX
        tightEnd = is_finite(outerLimit) and abs(outerLimit) < 0.34 * s
        wantDx = base.hips.dx + turnDir * 0.055 * s if tightEnd else base.hips.dx - turnDir * 0.012 * s
        target.hips.dx = wantDx
        target.hips.yaw = turnDir * effTurn * 0.28
        target.spine.yaw = turnDir * effTurn * 0.38
        target.spineDistribution = makeSpineDist(target.spine.pitch, target.spine.yaw, target.spine.roll)
        target.head.yaw = turnDir * effTurn * 0.65
        target.head.roll = -turnDir * 0.03

        def isBackSolid(sol=undefined, *_):
            return sol.maxY > max(ctx.seatY, ctx.frontTopY) + 0.03 * s and sol.maxZ < 0.05 and not Regex("deck",
                "i").test(sol.name)
        tc = predictTorsoCapsulesLocal(fig, target)
        cThor = capsuleClearanceAgainst(*tc.thoraxA, *tc.thoraxB, tc.thoraxR, ctx.solids, isBackSolid).clearance
        if cThor < 0.005 * s:
            target.hips.dz += 0.006 * s - cThor

        # Re-place BOTH hands on the final turned pose once, then C2-blend cleanly from `base -> target`.
        innerIdx = 1 if isRightSide else 0
        outerIdx = 1 - innerIdx
        relaxedBench = not nil(fig.standingSwivel) and abs(fig.standingSwivel - -0.08) < 0.05
        placeHandOnThigh(fig, target, innerIdx, 0.64, Obj(ctx=ctx, swivel=0.0 if relaxedBench else 0.20,
            shape=HAND_PRESETS.rest_flat))
        outerRest = ctx.armRests[outerIdx] if not tightEnd and (outerArm == "both" or outerArm == ("right"
            if outerIdx == 0 else "left")) else None
        if outerRest and outerRest.y <= target.hips.dy + 0.34 * s and abs(outerRest.x - target.hips.dx) <= 0.44 * s:
            placeHandOnSupport(fig, target, ctx, outerIdx, [outerRest.x, outerRest.y, clamp(target.hips.dz + 0.26 * s,
                outerRest.z - outerRest.depth * 0.2, outerRest.z + outerRest.depth * 0.45)], outerRest.y,
                Obj(localYaw=turnDir * 0.06, shape=HAND_PRESETS.rest_flat))
        else:
            placeHandOnThigh(fig, target, outerIdx, 0.64, Obj(ctx=ctx, swivel=0.0 if relaxedBench else 0.35,
                shape=HAND_PRESETS.rest_flat))

        for i in range(2):
            sd = 1 if i else -1
            target.feet[i].yaw = r.yaw + sd * 0.06 + turnDir * effTurn * 0.22
        ensureLegsClear(fig, target, ctx)
        if k >= 1:
            return target
        return blendSeatedStep(fig, base, target, k, Obj(lift=0.016))
    return map_with(list_, fn)

def applyBenchShare(figures=undefined, opts=undefined, *_):
    poses = poseBenchShare(figures, opts)
    for i in range(len(figures)):
        figures[i].applyPose(poses[i])
    return poses

def poseBenchShift(figure, opts=undefined, *_):
    """Smoothly shifts one seated figure sideways along a bench, pew, divan or sofa from `fromPlace`
    to `toPlace`. Glides the pelvis smoothly on one continuous minimum-jerk curve while alternating
    small front-cleared foot steps directly beneath the moving hips (zero skate, zero seat clip!).
    """
    piece, fromPlace, toPlace, u, armRest = fields(opts, piece=undefined, fromPlace=0, toPlace=1, u=1, armRest="none")
    ctxA = seatContextOf(figure, piece, Obj(placeIndex=fromPlace))
    ctxB = seatContextOf(figure, piece, Obj(placeIndex=toPlace))
    poseA = buildSettledPose(figure, ctxA, Obj(armRest=armRest))
    poseB = buildSettledPose(figure, ctxB, Obj(armRest=armRest))

    k = clamp(u, 0, 1)
    if k <= 0:
        return poseA
    if k >= 1:
        return poseB

    s = figure.dims.scale
    rA = ctxA.root
    deltaLocal = stageToLocal(rA, [ctxB.seat.x, ctxB.seat.floorY, ctxB.seat.z])
    distX = abs(deltaLocal[0])
    movingLeft = deltaLocal[0] >= 0
    leadFoot = 1 if movingLeft else 0
    trailFoot = 1 - leadFoot

    # Single continuous C2 hip glide across `[0.06..0.94]` keeps peak `ROOT_SPEED` < 1.0 m/s and
    # `ROOT_ACCEL` < 3.0 m/s^2 across even wide 1.2 m shifts!
    uRoot = minJerk(clamp((k - 0.06) / 0.88, 0, 1))
    out = blendPoseSmooth(figure, poseA, poseB, uRoot)

    globalEnv = math.sin(pi * k)
    earlyLift = math.sin(pi * clamp(k, 0, 1))
    dyBoost = 0.068 * s * power(earlyLift, 0.65)
    dzBoost = 0.105 * s * globalEnv
    out.hips.dy += dyBoost
    out.hips.dz += dzBoost
    out.spine.pitch += 0.12 * globalEnv
    out.spineDistribution = makeSpineDist(out.spine.pitch, out.spine.yaw or 0, out.spine.roll or 0)
    out.head.pitch -= 0.07 * globalEnv
    # Carry hands forward & up with the scooting thighs so elbows never trail back into the bench rail!
    fx = math.sin(rA.yaw)
    fz = math.cos(rA.yaw)
    for i in range(2):
        out.hands[i].pos[0] += fx * dzBoost
        out.hands[i].pos[1] += dyBoost
        out.hands[i].pos[2] += fz * dzBoost

    # Compute N alternating foot-step cycles staying tightly synced with `uRoot` and strictly ahead of seat lip!
    numSteps = max(2, math.ceil(div(distX, 0.26 * s)))
    def footAt(i, frac, *_):
        fa = poseA.feet[i]
        fb = poseB.feet[i]
        aLoc = stageToLocal(rA, fa.pos)
        bLoc = stageToLocal(rA, fb.pos)
        midZBoost = 0.095 * s if frac > 1e-4 and frac < 1 - 1e-4 else 0
        return Obj(pos=atPlace(rA, lerp(aLoc[0], bLoc[0], frac), lerp(aLoc[1], bLoc[1], frac), lerp(aLoc[2], bLoc[2],
            frac) + midZBoost), yaw=lerpAngle(fa.yaw, fb.yaw, frac), pitch=lerp(fa.pitch, fb.pitch, frac),
            toeBend=lerp(fa.toeBend, fb.toeBend, frac), planted=True, rocker=2, anklePos=None)

    # Sync foot steps tightly to `uRoot` inside `[0.06..0.94]` so lead foot NEVER runs 30 cm ahead of stationary hips!
    def evalSteppingFoot(footIdx, isLead):
        span = 0.88 / numSteps
        for c in range(numSteps):
            cStart = 0.06 + c * span
            w0 = cStart if isLead else cStart + span * 0.46
            w1 = cStart + span * 0.46 if isLead else cStart + span * 0.94
            f0 = minJerk(div(c, numSteps))
            f1 = minJerk(div(c + 1, numSteps))
            if k <= w0:
                return footAt(footIdx, f0)
            if k < w1:
                su = div(k - w0, w1 - w0)
                sq = minJerk(su)
                fa = footAt(footIdx, f0)
                fb = footAt(footIdx, f1)
                aLoc = stageToLocal(rA, fa.pos)
                bLoc = stageToLocal(rA, fb.pos)
                arc = math.sin(pi * su)
                return Obj(pos=atPlace(rA, lerp(aLoc[0], bLoc[0], sq), arc * 0.055 * s, lerp(aLoc[2], bLoc[2],
                    sq) + arc * 0.075 * s), yaw=lerpAngle(fa.yaw, fb.yaw, sq), pitch=lerp(fa.pitch, fb.pitch, sq),
                    toeBend=lerp(fa.toeBend, fb.toeBend, sq), planted=False, rocker=0, anklePos=None)
        return footAt(footIdx, 1)

    out.feet[leadFoot] = evalSteppingFoot(leadFoot, True)
    out.feet[trailFoot] = evalSteppingFoot(trailFoot, False)

    for i in range(2):
        out.hands[i].pos[1] += 0.018 * s * globalEnv * globalEnv
    return out

def applyBenchShift(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseBenchShift(figure, opts))

# ── 9. Living Seated Idle Across All Postures ────────────────────────────────
def posePostureIdle(figure, base, t, options=undefined, *_):
    """Layers restrained living motion (asymmetric breathing, dwell gaze, infrequent slow weight
    shifts, and optional long-interval leg re-crossing) onto any seated posture through the
    existing `idle_engine.js` system. Rested hands and planted feet stay pinned without slip.
    """
    if options is undefined:
        options = Obj()
    preset, amp, backSupported, recross, loopPeriod, seed = fields(options, preset="seated_solitude", amp=0.72,
        backSupported=True, recross=None, loopPeriod=None, seed=undefined)
    if seed is undefined:
        seed = figure.name
    if not has_own(IDLE_PRESETS, preset) or IDLE_PRESETS[preset].posture == "standing":
        raise RangeError(f"posePostureIdle: expected a seated or shared idle preset (got \"{text(preset)}\")")

    activeBase = base
    if recross and recross.piece and recross.style in ("crossed_knee", "crossed_ankle", "ankle_on_knee",):
        rawPeriod = max(16, default(recross.period, 32))
        period = loopPeriod / max(2, 2 * iround(loopPeriod / (2 * rawPeriod))) if number(loopPeriod) > 0 else rawPeriod
        swapDur = min(period * 0.45, max(2.8, default(recross.swapSeconds, 3.4)))
        tv = rem(rem(t, loopPeriod) + loopPeriod, loopPeriod) if number(loopPeriod) > 0 else t
        cell = math.floor(div(tv, period))
        age = tv - cell * period
        startSwap = period - swapDur
        curSide = "right" if rem(rem(cell, 2) + 2, 2) == 0 else "left"
        nextSide = "left" if curSide == "right" else "right"
        rcCtx = recross.context or seatContextOf(figure, recross.piece, Obj(placeIndex=default(recross.placeIndex, 0)))
        if age <= startSwap:
            activeBase = poseLounge(figure, Obj(context=rcCtx, style=recross.style, side=curSide, u=1))
        else:
            w = clamp(div(age - startSwap, swapDur), 0, 1)
            if w < 0.5:
                activeBase = poseLounge(figure, Obj(context=rcCtx, style=recross.style, side=curSide, u=1 - 2 * w))
            else:
                activeBase = poseLounge(figure, Obj(context=rcCtx, style=recross.style, side=nextSide, u=2 * w - 1))

    profile = evalIdleProfile(preset, t, merge(Obj(seed=seed, loopPeriod=loopPeriod, amp=amp), options,
        scale=figure.scale))
    if backSupported and profile.torso.pitch < 0:
        profile.torso.pitch = 0
        if profile.spineDistribution:
            profile.spineDistribution.lumbar.pitch = max(0, profile.spineDistribution.lumbar.pitch)
            profile.spineDistribution.thoracic.pitch = max(0, profile.spineDistribution.thoracic.pitch)
    pose = _motions.withIdle(activeBase, profile)
    s = figure.scale

    src = profile.habits
    primary, primaryVariant, secondary = src.primary, src.primaryVariant, src.secondary
    shift = primary * (2 * primaryVariant - 1) * clamp(amp, 0, 1)
    pose.hips.dx = (activeBase.hips.dx or 0) + 0.010 * s * shift
    pose.hips.roll = (activeBase.hips.roll or 0) + 0.014 * shift
    fwdShift = max(0, secondary) * 0.008 * s if backSupported else secondary * 0.009 * s
    pose.hips.dz = (activeBase.hips.dz or 0) + fwdShift
    pose.spine.roll -= 0.010 * shift
    if pose.spineDistribution:
        pose.spineDistribution.thoracic.roll -= 0.010 * shift
    pose.head.roll -= 0.009 * shift
    pose.head.pitch -= 0.012 * secondary * clamp(amp, 0, 1)

    return pose

def applyPostureIdle(figure=undefined, base=undefined, t=undefined, options=undefined, *_):
    if options is undefined:
        options = Obj()
    return figure.applyPose(posePostureIdle(figure, base, t, options))

# ── 10. Unexempted Body-to-Seat Contact & Posture Audit ──────────────────────
def auditSeatContact(root=undefined, figure=undefined, piece=undefined, opts=undefined, *_):
    """Audits body-to-seat contact WITHOUT the self-chair leg/arm exemption in `collision_gates.js`.
    Temporarily neutralises `furniture.kind = 'chair'` on `piece` (restored in `finally`) so EVERY
    capsule (`head`, `torsoUpper`, `upperArm`, `forearm`, `hand`, `thigh`, `shin`, `foot`) is
    checked against EVERY solid of `piece` and any paired furniture in `root`.

    `torsoLower` is allowed ONLY on the horizontal seat support surface directly below the pelvis
    (`sol.maxY <= seatY + 0.045 * s`, reflecting `RIG.seatDrop = 0.082 < torsoLower.r = 0.106`);
    any `torsoLower` hit into a backrest, arm or wrap solid is reported as a violation.
    """
    placeIndex, recline, requireBackContact, maxBackGap, expectedFootY, checkPelvisGround, meshNarrowphase = fields(opts,
        placeIndex=0, recline=False, requireBackContact=False, maxBackGap=0.085, expectedFootY=None,
        checkPelvisGround=False, meshNarrowphase=False)
    root.updateMatrixWorld(True)
    tag = get(get(get(piece, "userData"), "nx"), "furniture")
    if not tag:
        raise JsTypeError("auditSeatContact: piece has no tagged furniture metadata")

    savedKind = tag.kind
    savedSolids = tag.solids
    articulated = isPieceArticulated(piece)
    split = splitArticulatedSolids(piece) if articulated else None
    sub = get(split, "sub") or None
    savedSubNx = sub.userData.nx if sub else undefined
    colReport = undefined
    try:
        tag.kind = "furniture"
        if sub and js_length(split.subSolids):
            # Tag the moving child node with its own tight sub-local OBBs so `auditCollisions` transforms
            # every rotating seat/slat/band/recliner rigidly via `sub.matrixWorld` with ZERO AABB bloat!
            tag.solids = split.baseSolids
            sub.userData.nx = merge(savedSubNx or Obj(), furniture=Obj(id=tag.id, kind="furniture",
                solids=split.subSolids))
        colReport = auditCollisions(root, Obj(figureMeshNarrowphase=meshNarrowphase))
    finally:
        tag.kind = savedKind
        tag.solids = savedSolids
        if sub:
            if savedSubNx is undefined:
                remove_key(sub.userData, "nx")
            else:
                sub.userData.nx = savedSubNx

    ctx = seatContextOf(figure, piece, Obj(placeIndex=placeIndex, recline=recline))
    prof = _seat_fit.seatProfile(ctx)
    s = figure.dims.scale
    seatTopWorldY = ctx.root.y + max(ctx.seatY, ctx.frontTopY)
    solidsByName = Map()
    for sol in ctx.solids:
        arr = solidsByName.get(sol.name) or []
        arr.append(sol)
        solidsByName.set(sol.name, arr)

    violations = []
    capsuleHits = []
    thorMidW = _v1.set(0, 0.14, -0.122).applyMatrix4(figure.thoracic.matrixWorld).applyMatrix4(ctx.worldToPlace)
    thorHighW = _v2.set(0, 0.24, -0.122).applyMatrix4(figure.thoracic.matrixWorld).applyMatrix4(ctx.worldToPlace)
    lumW = _v3.set(0, 0.08, -0.106).applyMatrix4(figure.lumbar.matrixWorld).applyMatrix4(ctx.worldToPlace)
    drawnBackGap = math.inf
    for pt in [thorMidW, thorHighW, lumW]:
        if pt.y <= prof.low:
            continue
        bz = prof.back(0 if abs(pt.x) > 0.38 else pt.x, pt.y)
        if bz > -math.inf:
            drawnBackGap = min(drawnBackGap, pt.z - bz)
    drawnBackLim = (0.010 if prof.soft else 0.004) * s

    for v in colReport.violations:
        if v.code != "FIGURE_SOLID_COLLISION":
            violations.append(v)
            continue
        if not same(get(v.ids, 0), figure.name):
            continue
        if same(get(v.ids, 1), tag.id):
            candidates = solidsByName.get(v.solid) or []
            isSeatDeck = any(sol.maxY <= max(ctx.seatY, ctx.frontTopY) + 0.045 * s and sol.maxZ > prof.rear - 0.04
                and not Regex("back|roll|wrap|quilt|slat|crest|arm|bolster|tube", "i").test(v.solid)
                for sol in candidates)
            if v.part == "torsoLower" and isSeatDeck:
                continue
            # Coarse solid boxes miss curved drawn seats and backs by up to 193 mm; verify torso and
            # seated thighs against the drawn seat profile instead of rejecting solid-box bloat.
            if not recline and isSeatDeck and figure.pose and Regex("^(thigh|shin)").test(v.part or ""):
                legs = _seat_fit.legsAt(figure, ctx, figure.pose)
                if legs.deep <= 0.002 if Regex("^thigh").test(v.part) else prof.soft and legs.shin >= 0:
                    continue  # the hollow of the knee sinks into a cushion with the thigh
            if not recline and (v.part == "torsoUpper" or v.part == "torsoLower"):
                isBack = any(sol.maxZ < 0.05 and sol.maxY > ctx.seatY + 0.04 for sol in candidates)
                if isBack and is_finite(drawnBackGap) and drawnBackGap >= -drawnBackLim - 0.006:
                    continue
            if not recline and Regex("^(upperArm|forearm)[RL]$").test(v.part or "") and truthy(figure.arms):
                arm = figure.arms[1 if v.part.endswith("L") else 0]
                isUp = v.part.startswith("upper")
                paV = (arm.start if isUp else arm.joint).getWorldPosition(_v0).applyMatrix4(ctx.worldToPlace)
                pbV = (arm.joint if isUp else arm.end).getWorldPosition(_v1).applyMatrix4(ctx.worldToPlace)
                if isUp:
                    paV.lerp(pbV, 0.25)
                rArm = (0.048 if isUp else 0.038) * (0.94 + 0.06 * figure.build) * s
                if not prof.hitsCapsule(paV.toArray(), pbV.toArray(), rArm):
                    continue
            if not recline and Regex("^hand[RL]$").test(v.part or "") and get(figure.state, "hands"):
                hi = 1 if v.part.endswith("L") else 0
                g = figure.state.hands[hi].grasp.clone().applyMatrix4(ctx.worldToPlace)
                rest = at(ctx.armRests, hi)
                ay = prof.armTopAt(g.x, g.z, rest.y) if rest else None
                if not nil(ay) and g.y >= ay + 0.008 * s and not prof.hitsCapsule([g.x, g.y, g.z], [g.x, g.y,
                        g.z + 0.05 * s], 0.010 * s, ay + 0.006):
                    continue
        capsuleHits.append(v)
        violations.append(v)

    backGap = None
    if figure.pose and prof.hasBack:
        if is_finite(drawnBackGap):
            backGap = drawnBackGap
            solverExpectsBack = requireBackContact and settledFit(figure, ctx).back
            if solverExpectsBack and drawnBackGap > maxBackGap * s:
                violations.append(Obj(code="MISSING_BACK_CONTACT", ids=[figure.name, tag.id], measured=drawnBackGap,
                    required=maxBackGap * s,
                    message=f"{text(figure.name)} back stands {fixed(drawnBackGap * 1000, 1)} mm in front of {text(tag.id)} backrest (limit {fixed(maxBackGap * s * 1000, 1)} mm)"))

    hipWorldY = figure.hips.getWorldPosition(_v0.set(0, 0, 0)).y
    pelvisGap = hipWorldY - 0.106 * s - seatTopWorldY
    if checkPelvisGround and (pelvisGap > 0.045 * s or pelvisGap < -0.055 * s):
        violations.append(Obj(code="PELVIS_SEAT_GAP", ids=[figure.name, tag.id], measured=pelvisGap, required=0,
            message=f"{text(figure.name)} pelvis vertical offset is {fixed(pelvisGap * 1000, 1)} mm from {text(tag.id)} seat surface"))

    footErrors = []
    if not nil(expectedFootY):
        for i in range(2):
            ft = figure.state.feet[i]
            if not ft.planted:
                continue
            err = abs(ft.soleY - expectedFootY)
            footErrors.append(err)
            if err > 0.0025:
                violations.append(Obj(code="FOOT_SUPPORT_GAP", ids=[figure.name, tag.id],
                    part="footL" if i else "footR", measured=err, required=0.002,
                    message=f"{text(figure.name)} foot {i} sole sits {fixed(err * 1000, 1)} mm off expected support y={fixed(expectedFootY, 3)}"))

    return Obj(ok=len(violations) == 0, violations=violations, capsuleHits=capsuleHits, backGap=backGap,
        pelvisGap=pelvisGap, footErrors=footErrors)

SEAT_POSTURE_CATALOG = freeze_data(Obj(seatContextOf=seatContextOf, poseSettleBack=poseSettleBack,
    applySettleBack=applySettleBack, poseSitAndSettle=poseSitAndSettle, applySitAndSettle=applySitAndSettle,
    poseLounge=poseLounge, applyLounge=applyLounge, poseChaiseRecline=poseChaiseRecline,
    applyChaiseRecline=applyChaiseRecline, poseFloorSeat=poseFloorSeat, applyFloorSeat=applyFloorSeat,
    poseBarStool=poseBarStool, applyBarStool=applyBarStool, poseRocking=poseRocking, applyRocking=applyRocking,
    poseBenchShare=poseBenchShare, applyBenchShare=applyBenchShare, poseBenchShift=poseBenchShift,
    applyBenchShift=applyBenchShift, posePostureIdle=posePostureIdle, applyPostureIdle=applyPostureIdle,
    auditSeatContact=auditSeatContact))
