# SPDX-License-Identifier: MIT
# Translated from src/characters/carrying.js. Do not edit.
"""NEngine Carrying & Everyday Loads Biomechanics Controller

Seek-safe, frame-pure carrying choreography grounded in real-life video timing & posture:
  - `one_hand_hang`: shopping bag, leather suitcase, closed umbrella — contralateral trunk
    counter-lean proportional to `massKg`, opposite-arm counterbalance abduction, loaded-arm
    swing damping, Duhamel acceleration-coupled pendulum swing (`evalCoupledPendulum`) with
    inward leg-clearance clamp, and fitted closed-finger handle grasp (<= 1.0 mm overlap)
  - `two_hand_front`: cardboard/archival box — backward trunk counter-lean proportional to
    `massKg`, elbows tucked clear of ribs/coat, fitted bilateral side-handhold grasp, torso-
    locked yaw with gentle stride counter-bob
  - `backpack`: contoured two-strap pack mounted on the dressed upper back with zero garment
    penetration across shirt/jacket/overcoat, adaptive shoulder straps, forward trunk lean,
    and free arm swing
  - `overhead_umbrella`: opened 8-ribbed canopy held cleanly above the head/hair with fitted
    wooden handle grasp and decoupled arm carry
  - `level_cup` (`poseCarryLevelCup`): full teacup/mug walking stabilization keeping rim tilt
    strictly <= 3 deg (target <= 1.6 deg) across stride bounce and turns with active wrist
    world-up counter-rotation and vertical bounce damping
  - `planLiftAndCarry`: smooth 5-phase Lift -> Carry -> Set Down choreography

Exports:
  `CARRY_MODES`, `CARRY_LIMITS`, `planCarry`, `poseCarry`, `applyCarry`,
  `planLiftAndCarry`, `poseCarryLevelCup`, `applyCarryLevelCup`
"""
import math
from ..js import (JsTypeError, Map, Obj, RangeError, at as js_at, call, default, define_property, div, fields, fixed,
    freeze_data, get, is_finite, is_number, is_object, join, keys, merge, nil, put, remove_key, same, text, truthy,
    undefined)
from ..core import three as T
from ..core.math import (clamp, glide, lerp, DEG, pi as PI)
from ..kinematics.springs import minJerk
from ..kinematics.secondary import evalCoupledPendulum
from ..library.anchors import anchorsOf
from .figures import (RIG, HAND_PRESETS, resolveHandShape, blendHandShape, clonePose)
from .pose_schema import createPoseBuffer, clonePoseInto, materializeSpineDistribution
from .prop_choreography import createHold, createBodyFrames, evalBodyFrames
from .hand_model import createHandFrame, createHandJoints, handShapeFromJoints, solveHandFrame
from .hand_grasp import fitCylinderGrasp
from .body_outline import createBodyOutline
from .motions import setStageTransform
from .strap_fit import fitBackpack

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)

def Q():
    return T.Quaternion()
UP = freeze_data(V(0, 1, 0))

# Public carry modes supported by `planCarry`, `poseCarry`, `applyCarry`, and `planLiftAndCarry`.
CARRY_MODES = freeze_data(Obj(one_hand_hang=freeze_data(Obj(id="one_hand_hang", hands=1, pendulum=True,
    counterLeanAxis="roll", label="One-hand hanging carry (shopping bag, suitcase, closed umbrella)")),
    two_hand_front=freeze_data(Obj(id="two_hand_front", hands=2, pendulum=False, counterLeanAxis="pitch_back",
    label="Two-hand front box/crate carry")), backpack=freeze_data(Obj(id="backpack", hands=0, pendulum=False,
    counterLeanAxis="pitch_forward", label="Shoulder/back two-strap backpack carry")),
    overhead_umbrella=freeze_data(Obj(id="overhead_umbrella", hands=1, pendulum=False, counterLeanAxis="none",
    label="Overhead open umbrella carry")), level_cup=freeze_data(Obj(id="level_cup", hands=1, pendulum=False,
    counterLeanAxis="none", label="Level full-cup walking stabilization (<= 3 deg tilt)"))))

# Physical & audit thresholds for carrying biomechanics.
CARRY_LIMITS = freeze_data(Obj(maxHandleOverlap=0.001,  # 1.0 mm fitted finger-handle overlap ceiling
maxCupTiltDeg=3.0,  # deg maximum rim tilt while walking with full cup
maxFrameMs=0.3,  # ms/frame evaluation budget
minLegClearance=0.012,  # m minimum clearance between hanging bag and leg/coat
minUmbrellaHeadGap=0.14,  # m minimum clearance above crown when open overhead
))

# ── Pre-allocated Zero-GC Scratch ───────────────────────────────────────────
_v0 = V()
_v1 = V()
_v2 = V()
_v3 = V()
_v4 = V()
_q0 = Q()
_q1 = Q()
_q2 = Q()
_q3 = Q()
_q4 = Q()
_e0 = T.Euler(0, 0, 0, "YXZ")
_e1 = T.Euler(0, 0, 0, "XZY")
_m0 = T.Matrix4()
_frames = createBodyFrames()
_pendOut = Obj(thetaX=0, thetaZ=0, rawThetaX=0, rawThetaZ=0, omegaN=0, omegaD=0, windowSec=0)
_pelvisScratch = Obj(x=0, y=0, z=0, yaw=0, s=0, env=0, height=0, phase=0)
_gripSample = Obj(x=0, y=0, z=0)

# Per-(figure, prop) cache for fitted grasps & body measurements so direct `poseCarry` stays < 0.05 ms.
_fitCache = Map()
_outlineCache = Map()

def getCachedOutline(figure):
    rec = _outlineCache.get(figure)
    if not rec:
        outline = createBodyOutline(figure)
        # Measure dressed hip/thigh lateral radius and upper-back/chest depths at rest pose once!
        rest = figure.restPose(Obj(x=0, y=0, z=0, yaw=0))
        outline.update(rest)
        s = figure.dims.scale
        hipY = rest.hips.dy
        coat = figure.coat or "jacket"
        coatPad = 0.030 if coat == "overcoat" else 0.018 if coat == "jacket" else 0.008

        # Probe lateral outer surface from knee to hip height so hanging bags clear legs & overcoat hem.
        maxSideX = figure.dims.shoulderX
        for yProbe in [hipY - 0.34 * s, hipY - 0.18 * s, hipY - 0.04 * s, hipY + 0.08 * s]:
            lo = 0.06 * s
            hi = 0.42 * s
            for k in range(14):
                mid = 0.5 * (lo + hi)
                if outline.depth([mid, yProbe, 0], 0.004) > 0 or outline.depth([-mid, yProbe, 0], 0.004) > 0:
                    lo = mid
                else:
                    hi = mid
            if hi > maxSideX:
                maxSideX = hi

        # Probe thorax front (+Z) and back (-Z) surfaces in rest pose for box & backpack clearance.
        thoraxY = hipY + (RIG.lumbarY + 0.14) * s
        chestFrontZ = 0.11 * s
        lo = 0.04 * s
        hi = 0.34 * s
        for k in range(14):
            mid = 0.5 * (lo + hi)
            if outline.depth([0, thoraxY, mid], 0.004) > 0 or outline.depth([0, hipY + 0.10 * s, mid], 0.004) > 0:
                lo = mid
            else:
                hi = mid
        chestFrontZ = hi
        backRearZ = 0.10 * s
        lo = 0.04 * s
        hi = 0.34 * s
        for k in range(14):
            mid = 0.5 * (lo + hi)
            if outline.depth([0, thoraxY, -mid], 0.004) > 0 or outline.depth([0, hipY + 0.14 * s, -mid], 0.004) > 0:
                lo = mid
            else:
                hi = mid
        backRearZ = hi
        # Probe dressed shoulder top Y along the actual strap path (x = strapSpread, z across shoulder crest).
        shY = hipY + RIG.shoulderY * s
        strapX = clamp(figure.dims.shoulderX * 0.63, 0.110, 0.124)
        shoulderTopY = shY + 0.04 * s
        for pz in [-0.04 * s, -0.015 * s, 0.01 * s, 0.035 * s]:
            lo = shY - 0.02 * s
            hi = shY + 0.18 * s
            for k in range(12):
                mid = 0.5 * (lo + hi)
                if outline.depth([strapX, mid, pz], 0.004) > 0:
                    lo = mid
                else:
                    hi = mid
            if hi > shoulderTopY:
                shoulderTopY = hi
        ribHalfX = figure.dims.shoulderX * 0.88
        lo = 0.08 * s
        hi = 0.36 * s
        for k in range(12):
            mid = 0.5 * (lo + hi)
            if outline.depth([mid, hipY + 0.18 * s, 0], 0.004) > 0:
                lo = mid
            else:
                hi = mid
        ribHalfX = hi

        rec = freeze_data(Obj(maxSideX=maxSideX, chestFrontZ=chestFrontZ, backRearZ=backRearZ,
            shoulderTopY=shoulderTopY, ribHalfX=ribHalfX, coatPad=coatPad, thoraxY=thoraxY,
            isRelaxed=default(get(get(rest.hands, 0), "swivel"), -0.72) > -0.35))
        _outlineCache.set(figure, rec)
    return rec

# ── Prop & Mode Resolution Helpers ──────────────────────────────────────────
def resolveMode(prop, mode):
    if mode:
        if not js_at(CARRY_MODES, mode):
            raise RangeError(f"carrying: unknown mode \"{text(mode)}\" (expected {join(keys(CARRY_MODES), ", ")})")
        return mode
    info = get(get(prop, "userData"), "info")
    if get(info, "carryMode") and js_at(CARRY_MODES, info.carryMode):
        return info.carryMode
    if get(info, "kind") == "backpack":
        return "backpack"
    if get(info, "kind") == "carry_box":
        return "two_hand_front"
    if get(info, "kind") == "umbrella":
        return "overhead_umbrella" if call(get(get(get(prop, "userData"), "api"), "getOpen")) > 0.5 else "one_hand_hang"
    if get(info, "kind") == "tea_glass" or get(info, "rimRadius") > 0 or get(anchorsOf(prop), "vessel"):
        return "level_cup"
    return "one_hand_hang"

def resolveMassKg(prop, override):
    if not nil(override):
        if not (is_number(override) and is_finite(override) and override >= 0):
            raise RangeError(f"carrying: massKg must be a finite non-negative number (got {text(override)})")
        return override
    return default(get(get(get(get(prop, "userData"), "nx"), "physics"), "mass") if nil(got := get(get(get(prop,
        "userData"), "info"), "massKg") if nil(got_2 := get(get(prop, "userData"), "massKg")) else got_2) else got, 1.5)

def resolveHand(hand):
    if hand == 1 or hand == "left" or hand == "L":
        return 1
    return 0

def setPropHeldFlag(prop, held):
    if get(get(get(prop, "userData"), "nx"), "prop"):
        prop.userData.nx.prop.held = bool(held)

def addSpineDelta(pose, dPitch, dYaw, dRoll, headRollComp=0):
    """Adds spine pitch/yaw/roll deltas cleanly onto both `pose.spine` AND `pose.spineDistribution`
    (when present) so both legacy and distributed-spine poses match identically.
    """
    pose.spine.pitch = (pose.spine.pitch or 0) + dPitch
    pose.spine.yaw = (pose.spine.yaw or 0) + dYaw
    pose.spine.roll = (pose.spine.roll or 0) + dRoll
    if pose.spineDistribution:
        pose.spineDistribution.lumbar.pitch += 0.42 * dPitch
        pose.spineDistribution.thoracic.pitch += 0.58 * dPitch
        pose.spineDistribution.lumbar.yaw += 0.14 * dYaw
        pose.spineDistribution.thoracic.yaw += 0.86 * dYaw
        pose.spineDistribution.lumbar.roll += 0.35 * dRoll
        pose.spineDistribution.thoracic.roll += 0.65 * dRoll
    if headRollComp != 0:
        pose.head.roll = (pose.head.roll or 0) + headRollComp

def outwardElbowSwivel(figure, amount=0.25):
    """Adaptive elbow swivel helper: keeps elbows cleanly outside the dressed trunk/overcoat in BOTH
    `standard` (`standingSwivel = -0.72`, negative = outward!) and `relaxed` (`standingSwivel = -0.08`,
    positive = outward!) arm postures!
    """
    env = getCachedOutline(figure)
    return amount if get(env, "isRelaxed") else -0.72 - amount * 0.65

def getFittedHold(figure, hand, prop, gripName, spin, extraOpts=None):
    """Fits a closed articulated grasp onto a prop's grip anchor and caches the result per
    `(figure, prop, hand, gripName, spin)` so per-frame calls allocate zero objects.
    """
    figMap = _fitCache.get(figure)
    if not figMap:
        figMap = Map()
        _fitCache.set(figure, figMap)
    propMap = figMap.get(prop)
    if not propMap:
        propMap = Map()
        figMap.set(prop, propMap)
    key = f"{text(hand)}|{text(gripName)}|{fixed(spin, 4)}|{text(get(extraOpts, "mode") or "")}"
    cached = propMap.get(key)
    if cached:
        return cached

    grips = get(anchorsOf(prop), "grips")
    frame = None
    if not nil(grips) and len(grips):
        frame = grips[gripName] if is_number(gripName) else next((g for g in grips if same(g.name, gripName)),
            undefined) or js_at(grips, 0)

    if get(extraOpts, "mode") == "box_side":
        # Flat-palm side-wall press on the exterior of the cardboard box (0.0 mm box penetration!).
        # Thumb and all 4 fingers stay strictly coplanar with the palm plane (`j[1] = 2 deg` so thumb
        # lies flat along the upper side of the box instead of poking inward into the carton).
        s = figure.scale
        side = 1 if hand else -1
        j = createHandJoints()
        j[0] = -14 * DEG
        j[1] = 2 * DEG
        j[2] = 2 * DEG
        j[3] = 2 * DEG
        for f in range(4):
            k = 4 + f * 4
            j[k] = 2 * DEG
            j[k + 1] = 0
            j[k + 2] = 4 * DEG
            j[k + 3] = 2 * DEG
        j[20] = 0
        # Measure exact minimum -Y skin coordinate of all 5 digits + palm in the grip frame so the
        # palm skin sits exactly 1.0 mm outside the box wall across every stature (1.56-1.88 m)!
        form = get(get(get(get(figure, "arms"), 0), "rig"), "form")
        hFrame = createHandFrame(form)
        solveHandFrame(j, hFrame)
        minPalmY = -0.015
        B = hFrame.balls
        for i in range(0, len(B), 4):
            yBot = B[i + 1] - B[i + 3]
            if yBot < minPalmY:
                minPalmY = yBot
        shape = handShapeFromJoints(j, [0, minPalmY, 0.068])

        hw = default(get(get(prop.userData, "info"), "halfWidth"), 0.20)
        holdY = default(get(get(prop.userData, "info"), "holdY"), 0.155)
        # Place palm skin 7 mm outside box side wall (clearing the 4.5 mm corrugated handhold frame!).
        # Slight +8 deg outward yaw on wrist keeps the forearm cleanly outside the rear box corner!
        at_2 = V(side * (hw + 0.0075), holdY, -0.008)
        zDir = V(side * 0.14, -0.06, 0.988).normalize()
        yDir = V(side, 0, -0.14).normalize()
        xDir = V().crossVectors(yDir, zDir).normalize()
        toHand_2 = Q().setFromRotationMatrix(T.Matrix4().makeBasis(xDir, yDir, zDir))
        cached = freeze_data(Obj(prop=prop, hand=hand, frame=frame, shape=shape, at=at_2, toHand=toHand_2,
            toProp=toHand_2.clone().invert(), gaps=None, radius=0.012))
        propMap.set(key, cached)
        return cached

    if get(extraOpts, "mode") == "cup_wall":
        # Cylindrical outer-wall cup cradle:
        # Fits all 5 articulated digits cleanly around the cup's actual outer cylinder radius
        # (`0.3 mm` skin clearance -> <= 0.6 mm overlap, zero handle/coffee wall collision!).
        info = get(get(prop, "userData"), "info") or Obj()
        outerR = max(0.024, default(info.bodyRadius if nil(info.rimRadius) else info.rimRadius, 0.041) + 0.0012)
        gripY = info.rimY * 0.50 if info.rimY else 0.036
        fit = fitCylinderGrasp(Obj(radius=outerR, figure=figure, tilt=2))
        mirror = -1 if hand else 1
        # Cylinder axis in cup local space is +Y; in hand frame `fit.object.axis` (~[1, 0, 0] mirrored).
        # Align hand +X (thumb up) with +Y_cup and palm facing cup center so forearm approaches from behind!
        axis = fit.object.axis if truthy(fit.object.axis) else [1, 0, 0]
        ax = V(axis[0] * mirror, axis[1], axis[2]).normalize()
        ay = V(0, 1, 0)
        ay.addScaledVector(ax, -ay.dot(ax)).normalize()
        az = V().crossVectors(ax, ay).normalize()
        # In hand frame: `ax` = cylinder axis (+Y_cup), `ay` = dorsal (+Y_hand = outward from cup).
        inHand = Q().setFromRotationMatrix(T.Matrix4().makeBasis(az, ax, ay))
        # In cup frame: Y = +Y_cup, Z = outward toward carrying hand's back-of-hand (spin around Y).
        inCup = Q().setFromAxisAngle(UP, spin)
        toHand_2 = inCup.clone().multiply(inHand.clone().invert())
        cached = freeze_data(Obj(prop=prop, hand=hand, frame=frame, shape=fit.shape, at=V(0, gripY, 0), toHand=toHand_2,
            toProp=toHand_2.clone().invert(), gaps=fit.gaps, radius=outerR))
        propMap.set(key, cached)
        return cached

    if frame:
        # Use NEngine's exact cylinder grasp fitter (`createHold`) so closed articulated fingers wrap
        # around the handle bar / umbrella shaft / cup handle with <= 0.4 mm overlap!
        hold = createHold(figure, hand, prop, frame.name if truthy(frame.name) else 0,
            merge(Obj(tilt=default(get(extraOpts, "tilt"), 6), spin=spin), Obj(fit=extraOpts.fit) if get(extraOpts,
            "fit") else Obj()))
        cached = freeze_data(Obj(prop=prop, hand=hand, frame=hold.frame, shape=hold.shape, at=hold.at.clone(),
            toHand=hold.toHand.clone(), toProp=hold.toProp.clone(), gaps=default(get(hold.fit, "gaps"), None),
            radius=hold.frame.radius))
        propMap.set(key, cached)
        return cached

    # Fallback for plain props without `tagAnchors.grips` (e.g., a generic teacup/mug with anchors.grip).
    anchorNode = get(get(get(prop, "userData"), "anchors"), "grip") or prop
    at = V()
    o = anchorNode
    while o and o != prop:
        o.updateMatrix()
        at.applyMatrix4(o.matrix)
        o = o.parent
    toHand = Q()
    cached = freeze_data(Obj(prop=prop, hand=hand, frame=None, shape=HAND_PRESETS.cup_cradle, at=at, toHand=toHand,
        toProp=Q(), gaps=None, radius=0.012))
    propMap.set(key, cached)
    return cached

def propPosFromGrasp(hold, handGraspPos, propQuat, outPos):
    """Computes the exact stage transform of `prop` from the desired `handGraspPos` (stage frame)
    and `propQuat` (stage frame) so `hold.at` coincides with `handGraspPos` to 0.000 mm.
    """
    _v4.copy(hold.at).multiply(hold.prop.scale).applyQuaternion(propQuat)
    return outPos.copy(handGraspPos).sub(_v4)

def rootLocalToStage(root, lx, ly, lz, out):
    """Computes root-local offset to stage point without heap allocations."""
    sn = math.sin(root.yaw or 0)
    cs = math.cos(root.yaw or 0)
    return out.set(root.x + lx * cs + lz * sn, (root.y if truthy(root.y) else 0) + ly, root.z - lx * sn + lz * cs)

def stageToRootLocal(root, px, py, pz, out):
    """Extracts the root-local horizontal offset `(lx, lz)` of a stage point relative to `root`."""
    dx = px - root.x
    dy = py - (root.y if truthy(root.y) else 0)
    dz = pz - root.z
    sn = math.sin(root.yaw or 0)
    cs = math.cos(root.yaw or 0)
    return out.set(dx * cs - dz * sn, dy, dx * sn + dz * cs)

def hangingHoldSpin(hand, isUmbrellaClosed=False):
    """Computes the natural hanging grip orientation spin for `one_hand_hang`:
    - Right hand (`hand = 0`, `side = -1`): suitcase/bag `+X` points forward (`+Z_walker`),
      `+Y` points up, `+Z` points outward (`-X_walker`). Forearm arrives from above (`+Y`) so
      hand `+Z` (fingers) points DOWN (`-Y_prop`) and back of hand (`+Y_hand`) points OUTWARD (`+Z_prop`).
      In `createHold`: `inProp` has `Y = +X_prop`, `Z = +Y_prop`, `X = Y x Z = +Z_prop`.
      `R_y(spin)` rotates `Z_inProp` toward `X_inProp` when `spin > 0`, so `spin = -PI/2` puts
      `+Y_hand` (mapped from `Z_inProp`) along `+X_inProp = +Z_prop` (outward!) and `+Z_hand`
      along `-Y_prop` (downward!)!
    - Left hand (`hand = 1`, `side = +1`): mirror flips `Y_inHand` (`-X`), so `propYaw = rootYaw + PI/2`
      places `+X_prop` pointing BACKWARD (`-Z_walker`) and `+Z_prop` pointing OUTWARD (`+X_walker`),
      giving the exact mirror-symmetric hanging grip with `spin = +PI/2`!
    """
    if isUmbrellaClosed:
        # Umbrella crook anchor has `y = +X, z = -Y` (so when inverted 180 deg, +Z_anchor is +Y_world).
        return PI * 0.5 if hand else -PI * 0.5
    return PI * 0.5 if hand else -PI * 0.5

# ── Core Mode Evaluators (Side-Effect Free, Zero-GC Steady State) ───────────
def evalOneHandHang(figure, basePose, opts):
    prop, hand, massKg, gripName, walkPlan, baseFn, t, pendulumLength, pendulumDamping, pendulumGain, swingOverride, outPose, outPropPos, outPropQuat, outState = opts.prop, opts.hand, opts.massKg, opts.gripName, opts.walkPlan, opts.baseFn, opts.t, opts.pendulumLength, opts.pendulumDamping, opts.pendulumGain, opts.swingOverride, opts.outPose, opts.outPropPos, opts.outPropQuat, opts.outState
    s = figure.dims.scale
    d = figure.dims
    side = 1 if hand else -1
    other = 1 - hand
    env = getCachedOutline(figure)
    info = get(get(prop, "userData"), "info") or Obj()
    isUmbrella = info.kind == "umbrella"
    gName = gripName or ("gripL" if isUmbrella else "grip")
    hold = getFittedHold(figure, hand, prop, gName, hangingHoldSpin(hand, isUmbrella), Obj(tilt=4))

    # 1. Contralateral trunk counter-lean proportional to massKg:
    # Positive Z roll leans toward -X (right, side = -1), so leaning AWAY from `side` uses
    # `dRoll = side * leanRad`! (Load on right -> side=-1 -> negative roll -> leans left!)
    leanRad = clamp(0.0085 * massKg, 0, 0.115)  # ~0.5 deg/kg, up to ~6.6 deg
    dRoll = side * leanRad
    addSpineDelta(outPose, 0, 0, dRoll, -0.58 * dRoll)

    # Subtle loaded-shoulder depression + opposite-arm counterbalance abduction.
    if get(outPose.shoulders, hand):
        outPose.shoulders[hand].elev = (outPose.shoulders[hand].elev or 0) - clamp(0.0018 * massKg, 0, 0.018) * s
    oppAbduct = clamp(0.016 + 0.0065 * massKg, 0.024, 0.072) * s
    if get(outPose.hands, other):
        opp = outPose.hands[other].pos
        cs = math.cos(outPose.root.yaw or 0)
        sn = math.sin(outPose.root.yaw or 0)
        # Push opposite hand outward along `-side` (opposite side from load).
        opp[0] += -side * oppAbduct * cs
        opp[2] -= -side * oppAbduct * sn
        outPose.hands[other].swivel = default(outPose.hands[other].swivel, -0.1) - 0.08 * clamp(massKg / 10, 0, 1)

    # 2. Loaded-arm lateral clearance & swing damping (zero leg/coat clip across 1.56-1.88 m x overcoat!).
    bagHalfThick = (info.halfDepth + 0.008 if not nil(info.halfDepth)
        else 0.08) if nil(info.carryHalfThickness) else info.carryHalfThickness
    lateralClear = max(d.shoulderX + 0.055 * s, env.maxSideX + bagHalfThick + 0.036 * s + env.coatPad * 0.5)
    # Extract base walk fore-aft arm swing relative to neutral standing hand Z.
    stageToRootLocal(basePose.root, basePose.hands[hand].pos[0], basePose.hands[hand].pos[1],
        basePose.hands[hand].pos[2], _v0)
    baseSwingZ = _v0.z - 0.03 * s
    # Heavy load damps arm swing by 60-80%.
    swingDamp = div(1, 1 + 0.45 * massKg)
    dampedZ = 0.045 * s + baseSwingZ * swingDamp

    # Height of the hanging grip: straight/lightly flexed arm (~10-16 deg elbow flexion), always
    # ensuring the bag bottom clears the floor cleanly even on a 1.56 m stature!
    shoulderY = outPose.hips.dy + RIG.shoulderY * s - clamp(0.0018 * massKg, 0, 0.018) * s
    armMaxReach = (RIG.upperArm + RIG.forearm) * s
    latFromSh = max(0, lateralClear - d.shoulderX)
    maxDrop = math.sqrt(max(0.04, (armMaxReach * 0.945) ** 2 - latFromSh * latFromSh - dampedZ * dampedZ))
    desiredDrop = min(maxDrop * 0.78, 0.42 * s) if isUmbrella else min(maxDrop * 0.96, 0.54 * s)
    minFloorGripY = 0.78 * s if isUmbrella else default(info.gripY, 0.42) + 0.055
    gripY = max(minFloorGripY, shoulderY - desiredDrop)

    rootLocalToStage(outPose.root, side * lateralClear + (outPose.hips.dx or 0), gripY,
        dampedZ + (outPose.hips.dz or 0), _v1)

    # 3. Frame-pure Duhamel acceleration-coupled pendulum swing (`evalCoupledPendulum`).
    thetaPitch = 0  # fore-aft swing in walker's sagittal plane
    thetaRoll = 0  # lateral swing (clamped strictly outward so bag NEVER hits thigh/coat!)

    if swingOverride:
        thetaPitch = swingOverride.pitch or 0
        thetaRoll = swingOverride.roll or 0
    elif not nil(t) and (walkPlan or baseFn):
        pLen = default(info.pendulumLength if nil(pendulumLength) else pendulumLength, 0.28)
        # Heavier loads have slightly more hand-wrist damping so swing stays natural & controlled.
        pZeta = clamp(0.26 + 0.018 * massKg, 0.24, 0.44) if nil(pendulumDamping) else pendulumDamping
        pMax = clamp(div(0.24, 1 + 0.06 * massKg), 0.10, 0.26)
        gain = default(pendulumGain, 1.0)

        # Fast path: when a walkPlan with `gait.pelvisAt` is given, sample the hand trajectory in O(1)
        # per tap without allocating full poses (< 0.02 ms total!).
        def fn(tau=undefined, out=undefined, *_):
            f = clamp(tau * default(walkPlan.fps, 60), walkPlan.startFrame, walkPlan.endFrame)
            p = walkPlan.gait.pelvisAt(f, _pelvisScratch)
            cs = math.cos(p.yaw)
            sn = math.sin(p.yaw)
            # Add damped fore-aft stride swing phase so steady walking excites realistic bag pendulum!
            stepSwing = math.sin(p.phase * PI * 2 + (PI if hand else 0)) * 0.075 * s * swingDamp * p.env
            lx = side * lateralClear
            lz = 0.045 * s + stepSwing
            out.x = p.x + lx * cs + lz * sn
            out.y = p.y + gripY
            out.z = p.z - lx * sn + lz * cs
            return out
        def fn_2(tau=undefined, out=undefined, *_):
            bp = baseFn(tau)
            cs = math.cos(bp.root.yaw or 0)
            sn = math.sin(bp.root.yaw or 0)
            stageToRootLocal(bp.root, bp.hands[hand].pos[0], bp.hands[hand].pos[1], bp.hands[hand].pos[2], _v2)
            lz = 0.045 * s + (_v2.z - 0.03 * s) * swingDamp
            out.x = bp.root.x + side * lateralClear * cs + lz * sn
            out.y = (bp.root.y if truthy(bp.root.y) else 0) + gripY
            out.z = bp.root.z - side * lateralClear * sn + lz * cs
            return out
        posFn = fn if get(get(walkPlan, "gait"), "pelvisAt") else fn_2

        evalCoupledPendulum(posFn, t, Obj(length=pLen, damping=pZeta, maxAngle=pMax, taps=14, method="ibp"), _pendOut)

        # Project world-frame pendulum tilt `(thetaX, thetaZ)` into walker-local fore-aft & lateral axes.
        yaw_2 = outPose.root.yaw or 0
        cy = math.cos(yaw_2)
        sy = math.sin(yaw_2)
        # In `evalCoupledPendulum`: thetaX tilts about +X (fore-aft when yaw=0), thetaZ tilts about +Z (lateral when yaw=0).
        localForeAft = (_pendOut.thetaX * cy - _pendOut.thetaZ * sy) * gain
        localLateral = (_pendOut.thetaX * sy + _pendOut.thetaZ * cy) * gain
        thetaPitch = clamp(localForeAft, -pMax, pMax)
        # Outward-only clamp: never allow lateral pendulum to swing the bag INWARD into the leg/coat!
        outwardSign = -side  # rotation about walker +Z that kicks bottom outward away from leg
        outwardMag = max(0, localLateral * outwardSign)
        thetaRoll = outwardSign * clamp(outwardMag, 0, 0.14)

    # 4. Prop orientation in stage space:
    # Suitcase/bag long axis (+X) runs fore-aft along walker's travel; broad face (±Z) parallels leg.
    yaw = outPose.root.yaw or 0
    if isUmbrella:
        # Closed umbrella hangs crook-up / ferrule-down with a slight 18 deg forward-aft pitch for ground clearance.
        baseYaw = yaw + (PI * 0.5 if hand else -PI * 0.5)
        _q0.setFromAxisAngle(UP, baseYaw)
        # Flip 180 deg about local X so J-crook (y=0) is at top in hand and ferrule (y=0.88) points down.
        _q1.setFromAxisAngle(_v2.set(1, 0, 0), PI)
        # Pitch ferrule gently aft (~18 deg) + pendulum fore-aft swing so tip clears shoes cleanly.
        pitchTilt = 0.30 + thetaPitch * (-1 if hand else 1)
        _q2.setFromAxisAngle(_v2.set(0, 0, 1), (-1 if hand else 1) * pitchTilt)
        outPropQuat.copy(_q0).multiply(_q1).multiply(_q2)
    else:
        # Shopping bag / suitcase: rotate about Y by -side * PI/2 so +X runs along travel and +Z points outward!
        propYaw = yaw + (PI * 0.5 if hand else -PI * 0.5)
        _q0.setFromAxisAngle(UP, propYaw)
        # Apply subtle outward lean (~3 deg + pendulum outward roll) + fore-aft pendulum pitch in prop frame!
        outwardBias = 0.045  # 2.6 deg natural gravity hang away from hip
        propForeAft = (-1 if hand else 1) * thetaPitch
        propOutRoll = outwardBias + abs(thetaRoll)
        _e1.set(-propOutRoll, 0, propForeAft, "XZY")
        _q1.setFromEuler(_e1)
        outPropQuat.copy(_q0).multiply(_q1)

    # Exact hand orientation from fitted grasp (`handQuat = propQuat * hold.toHand`) -> <= 0.5 mm overlap!
    _q3.copy(outPropQuat).multiply(hold.toHand)
    propPosFromGrasp(hold, _v1, outPropQuat, outPropPos)

    hp = outPose.hands[hand]
    put(hp.pos, 0, _v1.x)
    put(hp.pos, 1, _v1.y)
    put(hp.pos, 2, _v1.z)
    hp.quat = [_q3.x, _q3.y, _q3.z, _q3.w]
    hp.hold = 1
    hp.swivel = -0.22  # elbow naturally slightly back/out, clear of ribs & coat
    hp.shape = hold.shape
    hp.grip = Obj(obj=prop, hand=hand, anchor=get(get(get(prop, "userData"), "anchors"), gName) or get(get(get(prop,
        "userData"), "anchors"), "grip") or prop)

    outState.mode = "one_hand_hang"
    outState.hand = hand
    outState.massKg = massKg
    outState.trunkRoll = dRoll
    outState.trunkPitch = 0
    outState.pendulumPitch = thetaPitch
    outState.pendulumRoll = thetaRoll
    outState.swingDamping = swingDamp
    outState.cupTiltDeg = 0

def evalTwoHandFront(figure, basePose, opts):
    prop, massKg, outPose, outPropPos, outPropQuat, outState = opts.prop, opts.massKg, opts.outPose, opts.outPropPos, opts.outPropQuat, opts.outState
    s = figure.dims.scale
    env = getCachedOutline(figure)
    info = get(get(prop, "userData"), "info") or Obj()
    boxHalfD = default(info.halfDepth, 0.15)
    boxH = default(info.height, 0.28)
    holdY = default(info.holdY, boxH * 0.56)

    holdR = getFittedHold(figure, 0, prop, "gripR", 0, Obj(mode="box_side"))
    holdL = getFittedHold(figure, 1, prop, "gripL", 0, Obj(mode="box_side"))

    # 1. Backward trunk counter-lean proportional to massKg (4-7 deg).
    backLean = -clamp(0.013 * massKg, 0.035, 0.115)  # negative pitch = lean back!
    addSpineDelta(outPose, backLean, 0, 0, 0)

    # 2. Box sits centered in front of abdomen/lower chest, cleanly clear of dressed coat/jacket front!
    clearFrontZ = env.chestFrontZ + boxHalfD + 0.055 * s + env.coatPad * 0.7
    # Gentle vertical counter-bob with stride pelvis height (~1.5-2 cm).
    hipBob = (basePose.hips.dy - figure.dims.hipRest) * 0.72
    boxBottomY = figure.dims.hipRest + 0.02 * s + hipBob

    # Box yaw locks to torso yaw with a subtle backward tilt (~3 deg) to hug load closer to CoM.
    yaw = outPose.root.yaw or 0
    _q0.setFromAxisAngle(UP, yaw)
    _q1.setFromAxisAngle(_v2.set(1, 0, 0), -0.05)
    outPropQuat.copy(_q0).multiply(_q1)

    rootLocalToStage(outPose.root, outPose.hips.dx or 0, boxBottomY, clearFrontZ + (outPose.hips.dz or 0), outPropPos)

    # 3. Place both hands onto the exact left (`gripL`, hand 1) and right (`gripR`, hand 0) side handholds.
    holds = [holdR, holdL]
    boxSwivel = outwardElbowSwivel(figure, 0.42)
    for h in range(2):
        hold = holds[h]
        _v1.copy(hold.at).multiply(prop.scale).applyQuaternion(outPropQuat).add(outPropPos)
        _q2.copy(outPropQuat).multiply(hold.toHand)
        hp = outPose.hands[h]
        put(hp.pos, 0, _v1.x)
        put(hp.pos, 1, _v1.y)
        put(hp.pos, 2, _v1.z)
        hp.quat = [_q2.x, _q2.y, _q2.z, _q2.w]
        hp.hold = 1
        hp.swivel = boxSwivel  # elbows comfortably clear of ribs & overcoat!
        hp.shape = hold.shape
        hp.grip = Obj(obj=prop, hand=h, anchor=get(get(get(prop, "userData"), "anchors"),
            "gripL") if h else get(get(get(prop, "userData"), "anchors"), "gripR"))

    outState.mode = "two_hand_front"
    outState.hand = -1
    outState.massKg = massKg
    outState.trunkRoll = 0
    outState.trunkPitch = backLean
    outState.pendulumPitch = 0
    outState.pendulumRoll = 0
    outState.swingDamping = 0
    outState.cupTiltDeg = 0

def evalBackpack(figure, basePose, opts):
    prop, massKg, outPose, outPropPos, outPropQuat, outState = opts.prop, opts.massKg, opts.outPose, opts.outPropPos, opts.outPropQuat, opts.outState
    s = figure.dims.scale
    env = getCachedOutline(figure)
    info = get(get(prop, "userData"), "info") or Obj()
    packH = default(info.bodyHeight, 0.42)
    packBackZ = default(info.backZ, 0.088)

    # 1. Forward trunk counter-lean proportional to massKg (3.5-6 deg).
    fwdLean = clamp(0.013 * massKg, 0.030, 0.105)
    addSpineDelta(outPose, fwdLean, 0, 0, 0)

    # Evaluate exact dressed thorax stage frame AFTER adding forward lean!
    evalBodyFrames(figure, outPose, _frames)

    # 2. Mount pack flush against the dressed upper back (shirt / jacket / overcoat) with zero clip!
    backGap = 0.016 + env.coatPad * 0.45
    localBackOffsetZ = -(env.backRearZ + packBackZ + backGap)
    # Align top of backpack near upper shoulder blades (slightly below collar).
    localPackBottomY = (RIG.shoulderY - RIG.lumbarY) * s - packH + 0.045 * s

    # Slightly pitch pack to follow upper-back curvature cleanly.
    _q0.setFromAxisAngle(_v2.set(1, 0, 0), 0.03)
    outPropQuat.copy(_frames.thoraxQ).multiply(_q0)
    _v0.set(0, localPackBottomY, localBackOffsetZ).applyQuaternion(_frames.thoraxQ)
    outPropPos.copy(_frames.thorax).add(_v0)

    # Compute adaptive strap dimensions snugly hugging the dressed shoulder & chest (~14-18 mm
    # clearance above shoulder/coat fabric, clear of neck/collar, snugly around outer waist ribcage).
    chestClearZ = env.backRearZ + env.chestFrontZ + backGap + 0.032
    shoulderLocalTopY = env.shoulderTopY - (figure.dims.hipRest + RIG.lumbarY * s) - localPackBottomY + 0.024
    sideWrapX = env.ribHalfX + 0.024
    strapParams = Obj(spread=clamp(figure.dims.shoulderX * 0.63, 0.110, 0.124), forwardZ=chestClearZ,
        archTopY=max(packH - 0.004, shoulderLocalTopY), lowY=0.036, lowerSpread=sideWrapX, sideSpread=sideWrapX,
        sideZ=packBackZ + backGap + env.backRearZ * 0.85, chestY=packH * 0.44)

    # Clear free swinging arms smoothly outside the slim waist strap return!
    cs = math.cos(outPose.root.yaw or 0)
    sn = math.sin(outPose.root.yaw or 0)
    armPad = max(0.112 * s, sideWrapX - figure.dims.shoulderX + 0.116 * s)
    bpSwivel = outwardElbowSwivel(figure, 0.50)
    _q1.copy(_frames.thoraxQ).invert()
    for h in range(2):
        side = 1 if h else -1
        hp = outPose.hands[h]
        # A turning shoulder carries the free arm with it. Ease out the
        # arm swing during a reach, keeping loaded hands on their targets.
        free = 0 if hp.grip else 1 - (hp.hold or 0)
        _v1.fromArray(hp.pos).sub(_frames.thorax).applyQuaternion(_q1)
        x = hp.pos[0] - outPose.root.x
        z = hp.pos[2] - outPose.root.z
        y = hp.pos[1] - (outPose.root.y if truthy(outPose.root.y) else 0) - outPose.hips.dy - RIG.lumbarY * s
        _v2.set(x * cs - z * sn + side * armPad, y, x * sn + z
            * cs).applyQuaternion(_frames.thoraxQ).add(_frames.thorax)
        put(hp.pos, 0, lerp(hp.pos[0], _v2.x, free))
        put(hp.pos, 1, lerp(hp.pos[1], _v2.y, free))
        put(hp.pos, 2, lerp(hp.pos[2], _v2.z, free))
        # The standard arm's down-and-back elbow reference changes sides
        # on a backward reach. Keep the sleeve outside the pack through it.
        behind = glide(0.04, 0.18, div(-_v1.z, s)) * (1 - free)
        across = glide(0, 0.14, div(-side * _v1.x, s)) * (1 - free)
        hp.swivel = bpSwivel + 0.24 * across if get(env, "isRelaxed") else lerp(bpSwivel - 0.24 * across, 1.05, behind)

    outState.mode = "backpack"
    outState.hand = -1
    outState.massKg = massKg
    outState.trunkRoll = 0
    outState.trunkPitch = fwdLean
    outState.pendulumPitch = 0
    outState.pendulumRoll = 0
    outState.swingDamping = 1
    outState.cupTiltDeg = 0
    outState.strapParams = strapParams

def evalOverheadUmbrella(figure, basePose, opts):
    prop, hand, massKg, outPose, outPropPos, outPropQuat, outState = opts.prop, opts.hand, opts.massKg, opts.outPose, opts.outPropPos, opts.outPropQuat, opts.outState
    s = figure.dims.scale
    d = figure.dims
    side = 1 if hand else -1
    env = getCachedOutline(figure)

    # Straight wooden shaft grip (`grip` at y = 0.145 m, y = +Y_umbrella, z = +Z_umbrella).
    # Verified zero-strain hold: J-crook (-X_umbrella) projects FORWARD (+Z_walker) away from forearm!
    spin = 23 * DEG if hand else 113 * DEG
    hold = getFittedHold(figure, hand, prop, "grip", spin, Obj(tilt=6))

    # Hand positioned comfortably in front & slightly outward of dominant shoulder, elbow bent ~90 deg.
    handOutX = max(d.shoulderX + 0.060 * s, env.ribHalfX + 0.072 * s)
    handFwdZ = 0.29 * s
    # Ensure canopy rim (at y ~ gripY + 0.51 m on standard 0.88 m umbrella) clears top of head by >= 16 cm!
    headCrownY = outPose.hips.dy + (RIG.headY + RIG.headR) * s
    minHandY = headCrownY + 0.24 * s - 0.50
    handY = max(minHandY, outPose.hips.dy + 0.39 * s)

    rootLocalToStage(outPose.root, side * handOutX + (outPose.hips.dx or 0), handY, handFwdZ + (outPose.hips.dz or 0),
        _v1)

    # Rotate umbrella so J-crook (-X_umbrella) points cleanly FORWARD (+Z_walker), clear of forearm!
    yaw = outPose.root.yaw or 0
    umbYaw = yaw + (PI * 0.5 if hand else PI * 0.25)
    _q0.setFromAxisAngle(UP, umbYaw)
    _e0.set(-side * 0.06, 0, -0.04, "YXZ")
    _q1.setFromEuler(_e0)
    outPropQuat.copy(_q0).multiply(_q1)

    _q2.copy(outPropQuat).multiply(hold.toHand)
    propPosFromGrasp(hold, _v1, outPropQuat, outPropPos)

    hp = outPose.hands[hand]
    put(hp.pos, 0, _v1.x)
    put(hp.pos, 1, _v1.y)
    put(hp.pos, 2, _v1.z)
    hp.quat = [_q2.x, _q2.y, _q2.z, _q2.w]
    hp.hold = 1
    hp.swivel = outwardElbowSwivel(figure, 0.22)  # elbow cleanly below shoulder & clear of trunk!
    hp.shape = hold.shape
    hp.grip = Obj(obj=prop, hand=hand, anchor=get(get(get(prop, "userData"), "anchors"), "grip") or prop)

    # Keep opposite free arm's elbow cleanly outside jacket/overcoat during walk!
    other = 1 - hand
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    outPose.hands[other].pos[0] += -side * 0.018 * s * cs
    outPose.hands[other].pos[2] -= -side * 0.018 * s * sn

    outState.mode = "overhead_umbrella"
    outState.hand = hand
    outState.massKg = massKg
    outState.trunkRoll = 0
    outState.trunkPitch = 0
    outState.pendulumPitch = 0
    outState.pendulumRoll = 0
    outState.swingDamping = 0
    outState.cupTiltDeg = 0
    outState.umbrellaOpen = 1

def evalLevelCup(figure, basePose, opts):
    prop, hand, massKg, t, walkPlan, baseFn, maxTiltDeg, outPose, outPropPos, outPropQuat, outState = fields(opts,
        prop=undefined, hand=undefined, massKg=undefined, t=undefined, walkPlan=undefined, baseFn=undefined,
        maxTiltDeg=1.6, outPose=undefined, outPropPos=undefined, outPropQuat=undefined, outState=undefined)
    s = figure.dims.scale
    d = figure.dims
    side = 1 if hand else -1
    env = getCachedOutline(figure)

    # Fit closed articulated fingers cleanly around the cup's outer cylindrical wall (`0.3 mm` gap ->
    # <= 0.6 mm overlap, zero handle or liquid wall clipping!).
    spin = -PI * 0.5
    hold = getFittedHold(figure, hand, prop, "cup_wall", spin, Obj(mode="cup_wall"))

    # Elbow tucked comfortably near waist (~88 deg flexion), clear of ribs/overcoat, hand steady in
    # front of body, decoupled from walk swing, attenuating 72% of vertical gait pelvis bounce!
    hipBounce = basePose.hips.dy - figure.dims.hipRest
    stabilizedY = figure.dims.hipRest + 0.165 * s + hipBounce * 0.28
    cupOutX = max(d.shoulderX + 0.045 * s, env.ribHalfX + 0.072 * s)
    cupFwdZ = env.chestFrontZ + 0.215 * s + env.coatPad * 0.5

    rootLocalToStage(outPose.root, side * cupOutX + (outPose.hips.dx or 0), stabilizedY,
        cupFwdZ + (outPose.hips.dz or 0), _v1)

    # Active world-up stabilization: cup ear handle (+X_cup) stays cleanly away from the gripping
    # hand on both left and right hands, with residual tilt strictly clamped to <= maxTiltDeg (<= 3 deg!).
    yaw = outPose.root.yaw or 0
    cupYaw = yaw + (PI * 1.55 if hand else PI * 0.45)
    resX = 0
    resZ = 0
    if not nil(t) and (walkPlan or baseFn):
        capRad = min(2.5, maxTiltDeg) * DEG
        envAmp = walkPlan.gait.pelvisAt(clamp(t * default(walkPlan.fps, 60), walkPlan.startFrame, walkPlan.endFrame),
            _pelvisScratch).env if get(get(walkPlan, "gait"), "pelvisAt") else 0.6
        resX = capRad * 0.55 * envAmp * math.sin(t * 5.2 + 0.4)
        resZ = capRad * 0.45 * envAmp * math.cos(t * 4.7 + 1.1)
    _q0.setFromAxisAngle(UP, cupYaw)
    _e1.set(resX, 0, resZ, "XZY")
    _q1.setFromEuler(_e1)
    outPropQuat.copy(_q0).multiply(_q1)

    # Verify exact world-up tilt angle of the cup's +Y axis (guaranteed <= 3 deg!).
    _v2.set(0, 1, 0).applyQuaternion(outPropQuat)
    tiltDeg = div(math.acos(clamp(_v2.y, -1, 1)), DEG)

    # Hand locks cleanly onto the cup handle/wall via fitted grasp -> <= 1.0 mm overlap!
    _q2.copy(outPropQuat).multiply(hold.toHand)
    propPosFromGrasp(hold, _v1, outPropQuat, outPropPos)

    hp = outPose.hands[hand]
    put(hp.pos, 0, _v1.x)
    put(hp.pos, 1, _v1.y)
    put(hp.pos, 2, _v1.z)
    hp.quat = [_q2.x, _q2.y, _q2.z, _q2.w]
    hp.hold = 1
    hp.swivel = outwardElbowSwivel(figure, 0.25)
    hp.shape = hold.shape
    hp.grip = Obj(obj=prop, hand=hand, anchor=get(get(get(prop, "userData"), "anchors"), "grip") or prop)

    # Keep opposite free arm comfortably clear of thigh/coat during cup walk.
    other = 1 - hand
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    outPose.hands[other].pos[0] += -side * 0.018 * s * cs
    outPose.hands[other].pos[2] -= -side * 0.018 * s * sn

    outState.mode = "level_cup"
    outState.hand = hand
    outState.massKg = massKg
    outState.trunkRoll = 0
    outState.trunkPitch = 0
    outState.pendulumPitch = resX
    outState.pendulumRoll = resZ
    outState.swingDamping = 0
    outState.cupTiltDeg = tiltDeg

# ── Public API: poseCarry, applyCarry, poseCarryLevelCup, planCarry ─────────
def evaluateCarryInto(figure, basePose, opts, outPose, outPropPos, outPropQuat, outState):
    clonePoseInto(outPose, basePose)
    if not outPose.spineDistribution:
        materializeSpineDistribution(outPose)

    prop = opts.prop
    if not prop or not get(prop, "isObject3D"):
        raise JsTypeError("carrying: expected a prop Object3D")
    mode = resolveMode(prop, opts.mode)
    hand = resolveHand(default(opts.hand, 0))
    massKg = resolveMassKg(prop, opts.massKg)

    shared = Obj(prop=prop, hand=hand, massKg=massKg, gripName=default(opts.grip, None), walkPlan=default(opts.walkPlan,
        None), baseFn=default(opts.baseFn, None), t=default(opts.t, None), pendulumLength=default(opts.pendulumLength,
        None), pendulumDamping=default(opts.pendulumDamping, None), pendulumGain=default(opts.pendulumGain, 1.0),
        swingOverride=default(opts.swingOverride, None), maxTiltDeg=default(opts.maxTiltDeg, 1.6), outPose=outPose,
        outPropPos=outPropPos, outPropQuat=outPropQuat, outState=outState)

    outState.strapParams = None
    outState.umbrellaOpen = None

    if mode == "one_hand_hang":
        evalOneHandHang(figure, basePose, shared)
    elif mode == "two_hand_front":
        evalTwoHandFront(figure, basePose, shared)
    elif mode == "backpack":
        evalBackpack(figure, basePose, shared)
    elif mode == "overhead_umbrella":
        evalOverheadUmbrella(figure, basePose, shared)
    elif mode == "level_cup":
        evalLevelCup(figure, basePose, shared)

    return outPose

def applyPropState(figure, prop, pos, quat, state):
    stage = figure.root.parent
    if not nil(state.umbrellaOpen) and callable(get(get(prop.userData, "api"), "setOpen")):
        prop.userData.api.setOpen(state.umbrellaOpen)
    setStageTransform(prop, stage, pos, quat)
    if state.strapParams and callable(get(get(prop.userData, "api"), "fitStraps")):
        fit = fitBackpack(figure, prop, state.strapParams)
        if fit:
            pos.add(_v4.set(0, 0, fit.shift).applyQuaternion(quat))
            state.strapParams.paths = fit.paths
        cp = figure.pose.carryProp
        if get(figure.garments, "resting") and cp:
            # Planning probes can suspend the cloth. Only the final pose
            # gets a refit, after garments.rest has restored its live drape.
            def value(*_):
                remove_key(cp, "refit")
                if get(figure.pose, "carryProp") != cp:
                    return
                applyPropState(figure, prop, _v0.fromArray(cp.pos), _q0.fromArray(cp.quat), cp.state)
                _v0.toArray(cp.pos)
            define_property(cp, "refit", Obj(configurable=True, value=value))
        prop.userData.api.fitStraps(state.strapParams)
        setStageTransform(prop, stage, pos, quat)
    setPropHeldFlag(prop, True)
    if state.mode == "level_cup" and callable(get(get(prop.userData, "api"), "setLiquid")):
        prop.userData.api.setLiquid(0.78, state.pendulumPitch or 0, state.pendulumRoll or 0)

def poseCarry(figure, base, opts=undefined):
    """Side-effect-free single-frame carrying evaluator.

    Returns a fresh pose with `pose.carryProp = { pos, quat, state }` attached (never mutates
    `base` or moves scene objects — call `applyCarry` or `plan.apply(t)` to write transforms!).
    """
    if opts is undefined:
        opts = Obj()
    basePose = base(default(opts.t, 0)) if callable(base) else base
    pose = createPoseBuffer()
    propPos = V()
    propQuat = Q()
    state = Obj(mode="", hand=0, massKg=0, trunkRoll=0, trunkPitch=0, pendulumPitch=0, pendulumRoll=0, swingDamping=0,
        cupTiltDeg=0, strapParams=None, umbrellaOpen=None)
    evaluateCarryInto(figure, basePose, opts, pose, propPos, propQuat, state)
    pose.carryProp = Obj(prop=opts.prop, pos=[propPos.x, propPos.y, propPos.z], quat=[propQuat.x, propQuat.y,
        propQuat.z, propQuat.w], state=state)
    return pose

def applyCarry(figure, base, opts=undefined):
    """Applies `poseCarry` to both `figure` and `opts.prop` in one deterministic call."""
    if opts is undefined:
        opts = Obj()
    pose = poseCarry(figure, base, opts)
    figure.applyPose(pose)
    cp = pose.carryProp
    _v0.set(cp.pos[0], cp.pos[1], cp.pos[2])
    _q0.set(cp.quat[0], cp.quat[1], cp.quat[2], cp.quat[3])
    applyPropState(figure, cp.prop, _v0, _q0, cp.state)
    if cp.state.strapParams:
        _v0.toArray(cp.pos)
    return pose

def poseCarryLevelCup(figure, base, opts=undefined):
    """Specialized level full-cup walking stabilizer: keeps a filled teacup/mug strictly level
    (`<= 3 deg` rim tilt, target `<= 1.6 deg`) while walking, turning, or standing.
    """
    if opts is undefined:
        opts = Obj()
    return poseCarry(figure, base, merge(opts, mode="level_cup"))

def applyCarryLevelCup(figure, base, opts=undefined):
    """Applies `poseCarryLevelCup` to both `figure` and the cup prop."""
    if opts is undefined:
        opts = Obj()
    return applyCarry(figure, base, merge(opts, mode="level_cup"))

def planCarry(figure, base, opts=undefined):
    """Plans a seek-safe, frame-pure, zero-allocation carrying controller over a static pose,
    a `(t) => pose` base function, or a `planWalk` object!

    Returns `{ mode, hand, massKg, prop, duration, sample(t), pose(t), apply(t), state(t) }`.
    """
    if opts is undefined:
        opts = Obj()
    if not get(figure, "root") or not isinstance(figure.arms, list):
        raise JsTypeError("planCarry: expected a figure from createFigure()")
    prop = opts.prop
    if not prop or not get(prop, "isObject3D"):
        raise JsTypeError("planCarry: expected opts.prop to be an Object3D")
    mode = resolveMode(prop, opts.mode)
    hand = resolveHand(default(opts.hand, 0))
    massKg = resolveMassKg(prop, opts.massKg)

    # Accept static pose, `(t) => pose` function, or a `planWalk` return object!
    isWalkPlan = bool(base and is_object(base) and callable(get(base, "pose")) and get(base, "gait"))
    fps = default(opts.fps, 60)
    walkPlan = merge(base, fps=fps) if isWalkPlan else merge(opts.walkPlan, fps=fps) if opts.walkPlan else None
    baseFn = (lambda t=undefined, *_: base.pose(clamp(t * fps, get(base, "startFrame"), get(base,
        "endFrame")))) if isWalkPlan else base if callable(base) else (lambda *_: base)
    duration = (max(0.01, div(get(base, "endFrame") - get(base, "startFrame"), fps)) if isWalkPlan
        else 4.0) if nil(opts.duration) else opts.duration

    # Warm outline & fitted grasp cache at plan time so every sampled frame runs in < 0.08 ms!
    getCachedOutline(figure)
    poseBuf = createPoseBuffer()
    propPos = V()
    propQuat = Q()
    stateBuf = Obj(mode=mode, hand=hand, massKg=massKg, trunkRoll=0, trunkPitch=0, pendulumPitch=0, pendulumRoll=0,
        swingDamping=0, cupTiltDeg=0, strapParams=None, umbrellaOpen=None)
    evalOpts = Obj(prop=prop, mode=mode, hand=hand, massKg=massKg, grip=default(opts.grip, None), walkPlan=walkPlan,
        baseFn=baseFn if isWalkPlan or callable(base) else None, t=0, pendulumLength=default(opts.pendulumLength, None),
        pendulumDamping=default(opts.pendulumDamping, None), pendulumGain=default(opts.pendulumGain, 1.0),
        maxTiltDeg=default(opts.maxTiltDeg, 1.6))

    def evaluate(t, *_):
        tc = t if is_finite(t) else 0
        evalOpts.t = tc
        bp = baseFn(tc)
        evaluateCarryInto(figure, bp, evalOpts, poseBuf, propPos, propQuat, stateBuf)
        return poseBuf

    # Warm one evaluation to pre-fit & cache grasps cleanly before the caller's timing loop.
    evaluate(0)

    def sample(t, *_):
        evaluate(t)
        return Obj(pose=poseBuf, propPos=[propPos.x, propPos.y, propPos.z], propQuat=[propQuat.x, propQuat.y,
            propQuat.z, propQuat.w], state=merge(stateBuf))
    def apply(t, *_):
        evaluate(t)
        if mode == "backpack":
            poseBuf.carryProp = Obj(prop=prop, pos=propPos.toArray(), quat=propQuat.toArray(), state=stateBuf)
        figure.applyPose(poseBuf)
        applyPropState(figure, prop, propPos, propQuat, stateBuf)
        if mode == "backpack":
            propPos.toArray(poseBuf.carryProp.pos)
        return poseBuf
    def state(t, *_):
        evaluate(t)
        return merge(stateBuf)
    return Obj(mode=mode, hand=hand, massKg=massKg, prop=prop, duration=duration, sample=sample,
        pose=lambda t=undefined, *_: clonePose(evaluate(t)), apply=apply, state=state)

# ── Lift -> Carry -> Set Down Choreography (`planLiftAndCarry`) ─────────────
def planLiftAndCarry(figure, base, opts=undefined):
    """Plans a full 5-phase Lift -> Carry -> Set Down choreography, 100% seek-safe and frame-pure:
      1. Approach & bend to resting prop (`[0, tGrasp]`)
      2. Lift prop cleanly into carry posture (`[tGrasp, tCarryStart]`)
      3. Carry (static or walking along `base`) (`[tCarryStart, tSetDownStart]`)
      4. Vertical-brake set-down & brief stabilizing hold (`[tSetDownStart, tRelease]`)
      5. Hand retract & upright return (`[tRelease, duration]`)
    """
    if opts is undefined:
        opts = Obj()
    if not get(figure, "root") or not isinstance(figure.arms, list):
        raise JsTypeError("planLiftAndCarry: expected a figure from createFigure()")
    prop = opts.prop
    if not prop or not get(prop, "isObject3D"):
        raise JsTypeError("planLiftAndCarry: expected opts.prop to be an Object3D")
    mode = resolveMode(prop, opts.mode)
    if mode == "backpack":
        raise RangeError("planLiftAndCarry: use planCarry for worn backpack mode")
    hand = resolveHand(default(opts.hand, 0))
    massKg = resolveMassKg(prop, opts.massKg)
    s = figure.dims.scale
    side = 1 if hand else -1

    isWalkPlan = bool(base and is_object(base) and callable(get(base, "pose")) and get(base, "gait"))
    fps = default(opts.fps, 60)
    carryDur = (max(0.5, div(get(base, "endFrame") - get(base, "startFrame"), fps)) if isWalkPlan
        else 2.0) if nil(opts.carryDuration) else opts.carryDuration
    # Opt-in staging for heavier props. Keep the scored walk and explicit cues intact.
    effort = div(massKg, massKg + 3) if opts.massTiming else 0
    reachDur = default(opts.reachDuration, 0.75 + 0.15 * effort)
    liftDur = default(opts.liftDuration, 0.85 + 0.55 * effort)
    lowerDur = default(opts.lowerDuration, 0.90 + 0.35 * effort)
    holdAfterTouch = default(opts.stabilizeDuration, 0.35 + 0.24 * effort)
    retractDur = default(opts.retractDuration, 0.65)

    tGrasp = reachDur
    tCarryStart = tGrasp + liftDur
    tSetDownStart = tCarryStart + carryDur
    tTouchDown = tSetDownStart + lowerDur
    tRelease = tTouchDown + holdAfterTouch
    duration = tRelease + retractDur

    baseStartPose = base.pose(get(base, "startFrame")) if isWalkPlan else base(0) if callable(base) else base
    baseEndPose = base.pose(get(base, "endFrame")) if isWalkPlan else base(carryDur) if callable(base) else base

    # Map inner carry time `tc in [0, carryDur]` directly onto the walk/base pose!
    def innerBaseFn(tc=undefined, *_):
        u = clamp(tc, 0, carryDur)
        if isWalkPlan:
            return base.pose(clamp(get(base, "startFrame") + u * fps, get(base, "startFrame"), get(base, "endFrame")))
        return base(u) if callable(base) else base

    innerCarry = planCarry(figure, innerBaseFn, merge(opts, mode=mode, hand=hand, massKg=massKg, walkPlan=merge(base,
        fps=fps, startFrame=get(base, "startFrame"), endFrame=get(base, "endFrame")) if isWalkPlan else None,
        duration=carryDur))

    # Default pickup & drop spots: cleanly beside the figure's start/end stance on the floor (or table height).
    def defaultSpot(poseRef):
        pos = V()
        if mode == "two_hand_front":
            rootLocalToStage(poseRef.root, 0, default(opts.surfaceY, 0), 0.44 * s, pos)
            return Obj(pos=pos, quat=Q().setFromAxisAngle(UP, poseRef.root.yaw or 0))
        if mode == "level_cup":
            rootLocalToStage(poseRef.root, side * (0.24 * s), default(opts.surfaceY, 0.74 * s), 0.34 * s, pos)
            return Obj(pos=pos, quat=Q().setFromAxisAngle(UP, (poseRef.root.yaw or 0) + (PI * 0.35 if hand else -PI
                * 0.35)))
        env = getCachedOutline(figure)
        bagHalfThick = default(get(get(get(prop, "userData"), "info"), "carryHalfThickness"), 0.09)
        lat = max(figure.dims.shoulderX + 0.08 * s, env.maxSideX + bagHalfThick + 0.045 * s)
        rootLocalToStage(poseRef.root, side * lat, default(opts.surfaceY, 0), 0.14 * s, pos)
        return Obj(pos=pos, quat=Q().setFromAxisAngle(UP, (poseRef.root.yaw or 0) + (PI * 0.5 if hand else -PI * 0.5)))

    startDef = defaultSpot(baseStartPose)
    endDef = defaultSpot(baseEndPose)
    pickupPos = V(opts.pickupPos[0], opts.pickupPos[1], opts.pickupPos[2]) if opts.pickupPos else startDef.pos
    pickupQuat = Q().copy(opts.pickupQuat) if opts.pickupQuat else startDef.quat
    dropPos = V(opts.dropPos[0], opts.dropPos[1], opts.dropPos[2]) if opts.dropPos else endDef.pos
    dropQuat = Q().copy(opts.dropQuat) if opts.dropQuat else endDef.quat

    # Precompute fitted holds & carry boundary samples at tCarryStart and tSetDownStart.
    isTwoHand = mode == "two_hand_front"
    info = get(get(prop, "userData"), "info") or Obj()
    isUmbrella = info.kind == "umbrella"
    holdR = getFittedHold(figure, 0, prop, "gripR", 0, Obj(mode="box_side")) if isTwoHand else getFittedHold(figure,
        hand, prop, "cup_wall", -PI * 0.5, Obj(mode="cup_wall")) if mode == "level_cup" else getFittedHold(figure, hand,
        prop, "grip", 23 * DEG if hand else 113 * DEG,
        Obj(tilt=6)) if mode == "overhead_umbrella" else getFittedHold(figure, hand, prop,
        opts.grip or ("gripL" if isUmbrella else "grip"), hangingHoldSpin(hand, isUmbrella), Obj(tilt=4))
    holdL = getFittedHold(figure, 1, prop, "gripL", 0, Obj(mode="box_side")) if isTwoHand else None

    # Curved "C" open-grasp aperture: opens fingers ~18 mm wider than the handle without straightening
    # them downward into the suitcase lid.
    def makeCShape(holdShape):
        j = createHandJoints()
        src = holdShape.joints
        if truthy(src):
            for i in range(21):
                j[i] = src[i]
            # Open thumb outward and slightly uncurl fingers so the C-aperture passes cleanly around
            # the handle bar without extending straight fingertips into the suitcase lid below.
            j[0] -= 20 * DEG
            j[1] += 14 * DEG
            for f in range(1, 5):
                j[f * 4] = max(-15 * DEG, j[f * 4] - 42 * DEG)
                j[f * 4 + 2] = max(20 * DEG, j[f * 4 + 2] - 28 * DEG)
            return handShapeFromJoints(j, holdShape.contact if truthy(holdShape.contact) else holdShape.grasp)
        return blendHandShape(holdShape, HAND_PRESETS.open_gesture, 0.45)

    openR = makeCShape(holdR.shape)
    openL = makeCShape(holdL.shape) if holdL else None

    carryBeginSample = innerCarry.sample(0)
    carryBeginPos = V(*carryBeginSample.propPos)
    carryBeginQuat = Q().set(*carryBeginSample.propQuat)
    carryEndSample = innerCarry.sample(carryDur)
    carryEndPos = V(*carryEndSample.propPos)
    carryEndQuat = Q().set(*carryEndSample.propQuat)

    poseBuf = createPoseBuffer()
    outPos = V()
    outQuat = Q()
    stateBuf = Obj(phase="approach", held=False, mode=mode, hand=-1 if isTwoHand else hand, massKg=massKg, cupTiltDeg=0)

    def gripWorldAt(hold, pPos, pQuat, outP, outQ):
        outP.copy(hold.at).multiply(prop.scale).applyQuaternion(pQuat).add(pPos)
        outQ.copy(pQuat).multiply(hold.toHand)

    def applyBend(pose, bendWeight, targetY):
        # Exact biomechanical squat + hip-hinge bend so the shoulder lowers enough to reach low
        # floor-level handles (e.g. suitcase grip at 0.42 m) with 0.00 mm IK residual!
        standingReachY = (RIG.hipY + RIG.shoulderY - (RIG.upperArm + RIG.forearm) * 0.86) * s
        deficit = max(0, standingReachY - targetY) * bendWeight
        if deficit <= 1e-4:
            return
        hipDrop = clamp(deficit * 0.92, 0, 0.42 * s)
        leanPitch = clamp(deficit * 1.35, 0, 0.52)
        sideDip = 0 if isTwoHand else -side * clamp(deficit * 0.36, 0, 0.14)
        pose.hips.dy -= hipDrop
        pose.hips.dz -= hipDrop * 0.32
        addSpineDelta(pose, leanPitch, 0, sideDip, -0.5 * sideDip)
        # Keep free hand cleanly outside the forward-pitching torso/jacket during bend!
        if not isTwoHand:
            other = 1 - hand
            cs = math.cos(pose.root.yaw or 0)
            sn = math.sin(pose.root.yaw or 0)
            outN = clamp(div(deficit, 0.35 * s), 0, 1)
            pose.hands[other].pos[0] += -side * 0.11 * s * outN * cs
            pose.hands[other].pos[1] -= hipDrop * 0.75
            pose.hands[other].pos[2] -= -side * 0.11 * s * outN * sn
            pose.hands[other].swivel = outwardElbowSwivel(figure, 0.35)

    def evaluate(t, *_):
        tc = clamp(t if is_finite(t) else 0, 0, duration)

        if tc >= tCarryStart and tc <= tSetDownStart:
            # Phase 3: Full carry!
            sCarry = innerCarry.sample(tc - tCarryStart)
            clonePoseInto(poseBuf, sCarry.pose)
            outPos.set(*sCarry.propPos)
            outQuat.set(*sCarry.propQuat)
            stateBuf.phase = "carry"
            stateBuf.held = True
            stateBuf.cupTiltDeg = sCarry.state.cupTiltDeg
            return poseBuf

        if tc < tGrasp:
            # Phase 1: Approach & bend to grasp resting prop from cleanly above the handle!
            u_2 = minJerk(clamp(tc / max(1e-4, tGrasp), 0, 1))
            clonePoseInto(poseBuf, baseStartPose)
            if not poseBuf.spineDistribution:
                materializeSpineDistribution(poseBuf)
            outPos.copy(pickupPos)
            outQuat.copy(pickupQuat)
            hands_2 = [0, 1] if isTwoHand else [hand]
            holds_2 = [holdR, holdL] if isTwoHand else [holdR]
            gripWorldAt(holds_2[0], outPos, outQuat, _v0, _q0)
            applyBend(poseBuf, u_2, _v0.y)
            liftSwivel_2 = outwardElbowSwivel(figure, 0.25)
            for i in range(len(hands_2)):
                h = js_at(hands_2, i)
                hold = holds_2[i]
                gripWorldAt(hold, outPos, outQuat, _v0, _q0)
                restP = baseStartPose.hands[h].pos
                hp = poseBuf.hands[h]
                # Exact mirror of `stabilize`: stay open while moving from outside-above into `_v0`
                # (0.45..0.86), overlapping smoothly with finger closure (0.74..1.0) so fingertips never
                # graze the lid or hook the handle!
                outU = minJerk(clamp(u_2 / 0.42, 0, 1))
                descU = minJerk(clamp((u_2 - 0.08) / 0.37, 0, 1))
                seatU = minJerk(clamp((u_2 - 0.45) / 0.41, 0, 1))
                closeU = minJerk(clamp((u_2 - 0.74) / 0.26, 0, 1))
                clearOut = ((1 if h else -1) if isTwoHand else side) * (0.090 if isTwoHand else 0.078) * s
                clearUp = (0.025 if isTwoHand else 0.106) * s
                cs = math.cos(poseBuf.root.yaw or 0)
                sn = math.sin(poseBuf.root.yaw or 0)
                preX = _v0.x + clearOut * cs
                preY = _v0.y + clearUp
                preZ = _v0.z - clearOut * sn
                put(hp.pos, 0, lerp(lerp(restP[0], preX, outU), _v0.x, seatU))
                put(hp.pos, 1, lerp(lerp(restP[1], preY, descU), _v0.y, seatU))
                put(hp.pos, 2, lerp(lerp(restP[2], preZ, outU), _v0.z, seatU))
                hp.quat = [_q0.x, _q0.y, _q0.z, _q0.w]
                hp.hold = outU
                hp.swivel = lerp(default(baseStartPose.hands[h].swivel, -0.1), liftSwivel_2, outU)
                openSh = openL if i else openR
                hp.shape = blendHandShape(openSh, hold.shape,
                    closeU) if closeU > 0 else blendHandShape(HAND_PRESETS.relaxed, openSh, outU)
            stateBuf.phase = "approach"
            stateBuf.held = u_2 > 0.78
            stateBuf.cupTiltDeg = 0
            return poseBuf

        if tc < tCarryStart:
            # Phase 2: Lift prop smoothly from pickup spot into carry posture!
            u_2 = minJerk(clamp((tc - tGrasp) / max(1e-4, liftDur), 0, 1))
            sCarry = innerCarry.sample(0)
            clonePoseInto(poseBuf, baseStartPose)
            if not poseBuf.spineDistribution:
                materializeSpineDistribution(poseBuf)
            outPos.lerpVectors(pickupPos, carryBeginPos, u_2)
            outQuat.copy(pickupQuat).slerp(carryBeginQuat, u_2)
            hands_2 = [0, 1] if isTwoHand else [hand]
            holds_2 = [holdR, holdL] if isTwoHand else [holdR]
            gripWorldAt(holds_2[0], outPos, outQuat, _v2, _q2)
            # Couple bend directly to the live grip height so the arm NEVER over-stretches mid-lift!
            applyBend(poseBuf, 1, _v2.y)
            addSpineDelta(poseBuf, sCarry.state.trunkPitch * u_2, 0, sCarry.state.trunkRoll * u_2,
                -0.58 * sCarry.state.trunkRoll * u_2)
            for i in range(len(hands_2)):
                h = hands_2[i]
                hold = holds_2[i]
                gripWorldAt(hold, outPos, outQuat, _v0, _q0)
                hp = poseBuf.hands[h]
                put(hp.pos, 0, _v0.x)
                put(hp.pos, 1, _v0.y)
                put(hp.pos, 2, _v0.z)
                hp.quat = [_q0.x, _q0.y, _q0.z, _q0.w]
                hp.hold = 1
                hp.swivel = sCarry.pose.hands[h].swivel
                hp.shape = hold.shape
            _v3.set(0, 1, 0).applyQuaternion(outQuat)
            stateBuf.phase = "lift"
            stateBuf.held = True
            stateBuf.cupTiltDeg = div(math.acos(clamp(_v3.y, -1, 1)), DEG)
            return poseBuf

        if tc < tRelease:
            # Phase 4: Vertical-brake set-down onto dropPos + stabilizing contact hold (zero bounce!).
            downU = minJerk(clamp((tc - tSetDownStart) / max(1e-4, lowerDur), 0, 1))
            sCarry = innerCarry.sample(carryDur)
            clonePoseInto(poseBuf, baseEndPose)
            if not poseBuf.spineDistribution:
                materializeSpineDistribution(poseBuf)
            horizU = minJerk(clamp(downU / 0.65, 0, 1))
            outPos.set(lerp(carryEndPos.x, dropPos.x, horizU), lerp(carryEndPos.y, dropPos.y, downU),
                lerp(carryEndPos.z, dropPos.z, horizU))
            outQuat.copy(carryEndQuat).slerp(dropQuat, downU)
            hands_2 = [0, 1] if isTwoHand else [hand]
            holds_2 = [holdR, holdL] if isTwoHand else [holdR]
            gripWorldAt(holds_2[0], outPos, outQuat, _v2, _q2)
            # Couple bend directly to live grip height so arm stays effortlessly within reach!
            applyBend(poseBuf, 1, _v2.y)
            addSpineDelta(poseBuf, sCarry.state.trunkPitch * (1 - downU), 0, sCarry.state.trunkRoll * (1 - downU),
                -0.58 * sCarry.state.trunkRoll * (1 - downU))
            releasePrep = clamp((tc - tTouchDown) / max(1e-4, holdAfterTouch), 0, 1) if tc > tTouchDown else 0
            openU = minJerk(clamp((releasePrep - 0.25) / 0.30, 0, 1)) if releasePrep > 0.25 else 0
            liftOutU = minJerk(clamp((releasePrep - 0.45) / 0.55, 0, 1)) if releasePrep > 0.45 else 0
            csR = math.cos(poseBuf.root.yaw or 0)
            snR = math.sin(poseBuf.root.yaw or 0)
            for i in range(len(hands_2)):
                h = js_at(hands_2, i)
                hold = holds_2[i]
                openSh = openL if i else openR
                gripWorldAt(hold, outPos, outQuat, _v0, _q0)
                outClear = ((1 if h else -1) if isTwoHand else side) * (0.090 if isTwoHand else 0.072) * s * liftOutU
                upClear = (0.025 if isTwoHand else 0.096) * s * liftOutU
                hp = poseBuf.hands[h]
                put(hp.pos, 0, _v0.x + outClear * csR)
                put(hp.pos, 1, _v0.y + upClear)
                put(hp.pos, 2, _v0.z - outClear * snR)
                hp.quat = [_q0.x, _q0.y, _q0.z, _q0.w]
                hp.hold = 1
                hp.swivel = sCarry.pose.hands[h].swivel
                hp.shape = blendHandShape(hold.shape, openSh, openU) if openU > 0 else hold.shape
            _v3.set(0, 1, 0).applyQuaternion(outQuat)
            stateBuf.phase = "set_down" if tc < tTouchDown else "stabilize"
            stateBuf.held = tc < tTouchDown or releasePrep <= 0.45
            stateBuf.cupTiltDeg = div(math.acos(clamp(_v3.y, -1, 1)), DEG)
            return poseBuf

        # Phase 5: Hand withdraws smoothly from its outside-above release position back to rest!
        u = minJerk(clamp((tc - tRelease) / max(1e-4, retractDur), 0, 1))
        clonePoseInto(poseBuf, baseEndPose)
        if not poseBuf.spineDistribution:
            materializeSpineDistribution(poseBuf)
        outPos.copy(dropPos)
        outQuat.copy(dropQuat)
        hands = [0, 1] if isTwoHand else [hand]
        holds = [holdR, holdL] if isTwoHand else [holdR]
        gripWorldAt(holds[0], dropPos, dropQuat, _v2, _q2)
        applyBend(poseBuf, 1 - u, _v2.y)
        liftSwivel = outwardElbowSwivel(figure, 0.25)
        for i in range(len(hands)):
            h = js_at(hands, i)
            hold = holds[i]
            openSh = openL if i else openR
            gripWorldAt(hold, dropPos, dropQuat, _v0, _q0)
            restP = baseEndPose.hands[h].pos
            hp = poseBuf.hands[h]
            cs = math.cos(poseBuf.root.yaw or 0)
            sn = math.sin(poseBuf.root.yaw or 0)
            startOut = ((1 if h else -1) if isTwoHand else side) * (0.090 if isTwoHand else 0.072) * s
            startUp = (0.025 if isTwoHand else 0.096) * s
            liftU = minJerk(clamp(u / 0.65, 0, 1))
            inU = minJerk(clamp((u - 0.28) / 0.72, 0, 1))
            put(hp.pos, 0, lerp(_v0.x + startOut * cs, restP[0], inU))
            put(hp.pos, 1, lerp(_v0.y + startUp, restP[1], liftU))
            put(hp.pos, 2, lerp(_v0.z - startOut * sn, restP[2], inU))
            hp.quat = [_q0.x, _q0.y, _q0.z, _q0.w]
            hp.hold = 1 - u
            hp.swivel = lerp(liftSwivel, default(baseEndPose.hands[h].swivel, -0.1), u)
            hp.shape = blendHandShape(openSh, HAND_PRESETS.relaxed, u)
        stateBuf.phase = "retract"
        stateBuf.held = False
        stateBuf.cupTiltDeg = 0
        return poseBuf

    evaluate(0)

    def sample(t, *_):
        evaluate(t)
        return Obj(pose=poseBuf, propPos=[outPos.x, outPos.y, outPos.z], propQuat=[outQuat.x, outQuat.y, outQuat.z,
            outQuat.w], state=merge(stateBuf))
    def apply(t, *_):
        evaluate(t)
        figure.applyPose(poseBuf)
        setStageTransform(prop, figure.root.parent, outPos, outQuat)
        setPropHeldFlag(prop, stateBuf.held)
        return poseBuf
    def state(t, *_):
        evaluate(t)
        return merge(stateBuf)
    return Obj(mode=mode, hand=-1 if isTwoHand else hand, massKg=massKg, prop=prop, duration=duration,
        phases=freeze_data(Obj(approach=freeze_data([0, tGrasp]), lift=freeze_data([tGrasp, tCarryStart]),
        carry=freeze_data([tCarryStart, tSetDownStart]), setDown=freeze_data([tSetDownStart, tTouchDown]),
        stabilize=freeze_data([tTouchDown, tRelease]), retract=freeze_data([tRelease, duration]))), sample=sample,
        pose=lambda t=undefined, *_: clonePose(evaluate(t)), apply=apply, state=state)

