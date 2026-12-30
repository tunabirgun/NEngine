# SPDX-License-Identifier: MIT
# Translated from src/characters/low_work.js. Do not edit.
"""NEngine Low-Work Actions (`crouch`, `inspect_floor`, `kneel`, `floor_pickup`)

Frame-pure, seek-safe low-level biomechanics calibrated to natural movement timing:
  - `crouch` / `inspect_floor`: asymmetric staggered foot stance, progressive knee/hip flexion
    with authentic rear heel lift (`~6–8 cm` via Perry 4-rocker `pitch === toeBend`), balanced
    forward trunk lean (`~28–34°`) keeping CoM cleanly inside the support polygon, optional
    stabilizing hand resting flush on the clothed front knee (`<= 4 mm` gap, `0` clip), and
    opposite hand reaching cleanly toward a target floor point before rising smoothly upright.
  - `kneel`: smooth half-kneel descending the rear knee to measured ground contact (`y = 0`,
    no floating knee, no floor penetration), front foot planted flat, rear toes flexed flat on
    the ground, upright/gently leaned torso, and smooth return to standing.
  - `floor_pickup`: staggered crouch approach -> open-hand arrival -> exact `anchorsOf` +
    `fitGrasp` / `placeGrasp` grasp of a floor prop -> draw close to body -> smooth rise holding
    the prop clear of the dressed coat/chest.

Pure CPU, O(1) per frame (`<= 0.3 ms/frame`), bit-exact across forward, reverse, and shuffled
seek orders, compatible with both `'standard'` and `'relaxed'` arm postures across all statures
and garments (shirt, jacket, broad overcoat).
"""
import math
from ..js import (Float64Array, JsTypeError, Obj, RangeError, Regex, at, default, div, every, fields, freeze_data, get,
    irange, is_finite, length, merge, nil, put, slice_of, take, text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, lerp, DEG, hash01
from .figures import (RIG, blendHandShape, clonePose, legJoints, resolveHandShape)
from .pose_schema import createPoseBuffer, clonePoseInto
from .body_outline import bodyOutlineOf, armDepth
from .clothing import restClothes
from .hand_model import createHandPose, clearThumb, HAND_FORM
from .hand_poses import HAND_POSES
from .hand_grasp import fitGrasp, placeGrasp
from ..library.anchors import anchorsOf, anchorPose
from .arm_posture import ARM_POSTURE_LIMITS, readArmPosture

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

def M4():
    return T.Matrix4()

# Canonical low-work styles and real-life calibrated default timings (seconds).
LOW_WORK_STYLES = freeze_data(Obj(crouch=freeze_data(Obj(stepDur=0.55, descendDur=1.18, holdDur=1.80, riseDur=1.50,
    stepBackDur=0.55)), inspect_floor=freeze_data(Obj(stepDur=0.55, descendDur=1.22, holdDur=2.20, riseDur=1.52,
    stepBackDur=0.55)), kneel=freeze_data(Obj(stepDur=0.72, descendDur=1.38, holdDur=2.00, riseDur=1.62,
    stepBackDur=0.72)), floor_pickup=freeze_data(Obj(stepDur=0.58, descendDur=1.44, graspDur=1.44, tuckDur=1.48,
    riseDur=1.78, stepBackDur=0.60, holdCarryDur=0.90))))

def makeCleanPose(spec):
    p = createHandPose(spec)
    j = Float64Array(p.joints)
    clearThumb(j, HAND_FORM)
    return freeze_data(merge(p, joints=j))

LOW_HAND_SHAPES = freeze_data(Obj(
# Gently cupped palm resting lightly over the front knee/lower thigh.
kneeSupport=makeCleanPose(Obj(thumb=[2, 14, 6, 8], index=[14, 16, 8, 2], middle=[16, 18, 8, 0], ring=[18, 18, 8, 2],
    little=[20, 16, 8, 4], arch=5, contact=[0, -0.020, 0.056])), 
# Calm open-curled hand inspecting a floorboard/surface.
inspect=makeCleanPose(Obj(thumb=[6, 18, 8, 10], index=[16, 20, 10, 2], middle=[20, 24, 12, 0], ring=[24, 26, 12, 2],
    little=[28, 24, 12, 3], arch=6, contact=[0, -0.020, 0.062])), 
# Open pre-grasp hand approaching a floor prop.
preGrasp=makeCleanPose(Obj(thumb=[0, 24, 6, 8], index=[12, 14, 6, 4], middle=[14, 16, 6, 0], ring=[16, 16, 8, 3],
    little=[18, 16, 8, 6], arch=4, contact=[0, -0.020, 0.062])), 
# Fallback power grip when a floor item has no `anchorsOf`.
fallbackGrip=makeCleanPose(Obj(thumb=[22, 34, 14, 22], index=[48, 56, 30, 0], middle=[54, 60, 32, 0], ring=[52, 58, 30,
    0], little=[46, 52, 26, 0], arch=10, contact=[0, -0.032, 0.068]))))

# Zero-GC scratch buffers.
_v0 = V()
_v1 = V()
_v2 = V()
_v3 = V()
_v4 = V()
_v5 = V()
_q0 = Q()
_q1 = Q()
_q2 = Q()
_q3 = Q()
_m0 = M4()
_m1 = M4()
_invParent = M4()
_legBuf = Obj(hip=[0, 0, 0], knee=[0, 0, 0], ankle=[0, 0, 0])
_posture = Obj()
_lapHit = Obj(y=0, nx=0, ny=1, nz=0)
_placeOut = Obj(pos=[0, 0, 0], quat=[0, 0, 0, 1], hold=1, shape=None)

def s5(u, *_):
    x = clamp(u, 0, 1)
    return x * x * x * (10 + x * (6 * x - 15))

def windowEase(t, start, dur):
    if not dur > 1e-9:
        return 1 if t >= start else 0
    return s5(div(t - start, dur))

def smoothMin(a, b, k=0.015):
    return 0.5 * (a + b - math.hypot(a - b, k))

def ensureLegsGrounded(pose, fig, wStep=1):
    """Guarantees both legs stay strictly inside soft-IK reach so planted feet NEVER lift off `y = 0`
    while staying identically zero-offset at `wStep === 0` (eliminating any frame 0->1 discontinuity!).
    """
    if not wStep > 1e-6:
        return
    s = fig.dims.scale
    maxReach = (RIG.thigh + RIG.shin) * 0.992 * s
    root = pose.root
    rYaw = root.yaw or 0
    maxHipY = math.inf
    fLoc = [0, 0, 0]
    for i in range(2):
        f = pose.feet[i]
        side = 1 if i else -1
        stageToLocal(root, f.pos[0], f.pos[1], f.pos[2], fLoc)
        pitch = f.pitch or 0
        toeBend = f.toeBend or 0
        fYawLocal = (f.yaw if is_finite(f.yaw) else rYaw) - rYaw
        pivot = RIG.ball * s if pitch > 0 else -RIG.heel * s if pitch < 0 else 0
        forePitch = max(0, pitch - toeBend)
        along = pivot - pivot * math.cos(pitch) + fig.dims.ankle * math.sin(pitch) + (0.073 * s * (1
            - math.cos(forePitch)) if forePitch > 1e-6 else 0)
        up = fig.dims.ankle * math.cos(pitch) + pivot * math.sin(pitch) + (0.073 * s * math.sin(forePitch)
            if forePitch > 1e-6 else 0)
        ax = fLoc[0] + math.sin(fYawLocal) * along
        ay = fLoc[1] + up
        az = fLoc[2] + math.cos(fYawLocal) * along
        hx = (pose.hips.dx or 0) + side * RIG.hipX * s
        hz = pose.hips.dz or 0
        horizSq = (ax - hx) * (ax - hx) + (az - hz) * (az - hz)
        dyMax = math.sqrt(max(0.01 * s * s, maxReach * maxReach - horizSq))
        cap = ay + dyMax
        if cap < maxHipY:
            maxHipY = cap
    excess = pose.hips.dy - maxHipY
    if excess > -0.025 * s:
        # C² smooth excess subtraction: zero when pose.hips.dy <= maxHipY - 0.025*s, smooth inside!
        clamped = clamp(div(excess + 0.025 * s, 0.05 * s), 0, 1)
        softDrop = excess if excess > 0.025 * s else 0.025 * s * clamped * clamped * (3 - 2 * clamped) * 0.5 + max(0,
            excess) * 0.5
        pose.hips.dy -= max(0, softDrop) * wStep

def localToStage(root, lx, ly, lz, out):
    yaw = root.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    out[0] = root.x + lx * cs + lz * sn
    out[1] = (root.y if truthy(root.y) else 0) + ly
    out[2] = root.z - lx * sn + lz * cs
    return out

def stageToLocal(root, sx, sy=undefined, sz=undefined, out=undefined):
    yaw = root.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    dx = sx - root.x
    dz = sz - root.z
    out[0] = dx * cs - dz * sn
    out[1] = sy - (root.y if truthy(root.y) else 0)
    out[2] = dx * sn + dz * cs
    return out

def makeLocalHandQuat(fwd, palmOut, outQ):
    _v2.copy(fwd).normalize()
    _v1.copy(palmOut).negate()
    _v1.addScaledVector(_v2, -_v1.dot(_v2))
    if _v1.lengthSq() < 1e-8:
        _v1.set(0, 1, 0).addScaledVector(_v2, -_v2.y)
    _v1.normalize()
    _v0.crossVectors(_v1, _v2).normalize()
    _v1.crossVectors(_v2, _v0).normalize()
    return outQ.setFromRotationMatrix(_m0.makeBasis(_v0, _v1, _v2))

def localQuatToStage(rootYaw, localQ, outArr):
    _q3.setFromAxisAngle(_v5.set(0, 1, 0), rootYaw or 0).multiply(localQ).normalize()
    outArr[0] = _q3.x
    outArr[1] = _q3.y
    outArr[2] = _q3.z
    outArr[3] = _q3.w
    return outArr

def parseArgs(figure, baseOrOpts, maybeOpts, caller):
    if not get(figure, "root") or not isinstance(figure.arms, list):
        raise JsTypeError(f"{text(caller)}: expected a figure from createFigure()")
    base = opts = undefined
    if baseOrOpts and truthy(baseOrOpts.root) and baseOrOpts.hips and isinstance(baseOrOpts.hands, list):
        base = baseOrOpts
        opts = maybeOpts or Obj()
    else:
        opts = baseOrOpts or Obj()
        base = (opts.base if truthy(opts.base) else figure.pose) or figure.restPose(Obj(x=figure.root.position.x,
            y=figure.root.position.y, z=figure.root.position.z, yaw=figure.root.rotation.y))
    return Obj(base=base, opts=opts)

def makeCanonicalBase(base):
    canon = clonePose(base)
    rYaw = base.root.yaw or 0
    canon.root = Obj(x=0, y=0, z=0, yaw=0)
    for i in range(2):
        stageToLocal(base.root, base.feet[i].pos[0], base.feet[i].pos[1], base.feet[i].pos[2], canon.feet[i].pos)
        canon.feet[i].yaw = (base.feet[i].yaw or 0) - rYaw
        if truthy(base.feet[i].anklePos):
            stageToLocal(base.root, base.feet[i].anklePos[0], base.feet[i].anklePos[1], base.feet[i].anklePos[2],
                canon.feet[i].anklePos)
        stageToLocal(base.root, base.hands[i].pos[0], base.hands[i].pos[1], base.hands[i].pos[2], canon.hands[i].pos)
        if truthy(base.hands[i].quat):
            _q0.setFromAxisAngle(_v5.set(0, 1, 0), -rYaw).multiply(_q1.fromArray(base.hands[i].quat)).normalize()
            canon.hands[i].quat = _q0.toArray()
    return canon

def resolveFrontFoot(opts):
    """Resolves front foot index (`0` right, `1` left). Default `1` (left foot forward, right hand free)."""
    if opts.frontFoot == 0 or opts.frontFoot == 1:
        return opts.frontFoot
    if opts.side == "right":
        return 0
    if opts.side == "left":
        return 1
    if opts.hand == 1:
        return 0  # if left hand reaches, right foot leads
    return 1

def solveLowSwivel(figure, out, work, hand, opts=undefined):
    """Searches optimal swivel for an arm in a low-work pose (compatible with both standard & relaxed armPosture)."""
    preferSwivel, targetAbd, maxAbd, maxBehind = fields(opts, preferSwivel=None, targetAbd=16, maxAbd=42,
        maxBehind=0.21)
    s = figure.dims.scale
    baseSw = default(figure.standingSwivel if nil(preferSwivel) else preferSwivel, 0)
    bestSw = baseSw
    bestCost = math.inf

    def evalSw(sw):
        nonlocal bestCost, bestSw
        work.hands[hand].swivel = sw
        figure.applyPose(work)
        figure.root.updateMatrixWorld(True)
        readArmPosture(figure, hand, _posture)
        dBody = armDepth(figure, hand, Obj(outline=out, includeHand=False, from06=True, signed=True, skipUpdate=True))
        overBody = max(0, dBody + 0.002 * s)
        overAbd = max(0, _posture.abduction - maxAbd)
        overExt = max(0, _posture.extension - 48)
        overFlex = max(0, _posture.flexion - 72)
        overBeh = max(0, _posture.behind - maxBehind)
        overInside = max(0, _posture.inside + 0.004)
        insideOut = 1 if _posture.drawnIn > 0.42 and _posture.goesOut > 0.22 else 0
        resid = max(0, figure.state.hands[hand].residual - 0.003)
        cost = overBody * 2200 + overInside * 1500 + insideOut * 700 + overAbd * 25 + overExt * 25 + overFlex * 20 + overBeh * 400 + resid * 600 + abs(_posture.abduction
            - targetAbd) * 0.15 + abs(sw - baseSw) * 0.2
        if cost < bestCost:
            bestCost = cost
            bestSw = sw

    sw = -1.45
    while sw <= 1.25:
        evalSw(sw)
        sw += 0.12
    c = bestSw
    sw = c - 0.12
    while sw <= c + 0.12:
        evalSw(sw)
        sw += 0.02
    work.hands[hand].swivel = bestSw
    figure.applyPose(work)
    figure.root.updateMatrixWorld(True)
    return bestSw

def minHandToBodyGap(figure, out, hand):
    """Measures minimum signed distance from every vertex of hand `hand` to dressed body `out` (negative = penetration)."""
    rig = figure.hands[hand]
    minSigned = math.inf
    def probeMesh(mesh, *_):
        nonlocal minSigned
        pos = get(get(get(mesh, "geometry"), "attributes"), "position")
        if not pos:
            return
        mat = mesh.matrixWorld
        step = 2 if pos.count > 450 else 1
        i = 0
        while i < pos.count:
            _v0.fromBufferAttribute(pos, i).applyMatrix4(mat)
            d = -out.depthXYZ(_v0.x, _v0.y, _v0.z, 0)
            if d < minSigned:
                minSigned = d
            i += step
    if rig.articulated:
        probeMesh(rig.mitt)
    else:
        probeMesh(rig.mitt)
        if rig.thumb:
            def fn(o, *_):
                if get(o, "isMesh"):
                    probeMesh(o)
            rig.thumb.traverse(fn)
    return minSigned

def solveKneeSupportHand(figure, out, work, frontFoot, supportHand):
    """Places `supportHand` flush on top of the clothed front knee/lower thigh (`0.5–3.5 mm` gap, `0` clip),
    returning `{ pos, quat, swivel, shape, kneeLocalOff }` in figure-local space.
    """
    s = figure.dims.scale
    side = 1 if supportHand else -1
    lj = legJoints(figure, work, frontFoot, _legBuf)
    hx = lj.hip[0]
    hy = lj.hip[1]
    hz = lj.hip[2]
    kx = lj.knee[0]
    ky = lj.knee[1]
    kz = lj.knee[2]
    # Point squarely on the front knee (90% along hip -> knee) well forward of shirt/jacket/overcoat hem!
    along = 0.90
    px = lerp(hx, kx, along) + side * 0.014 * s
    py = lerp(hy, ky, along)
    pz = lerp(hz, kz, along)

    parentMat = figure.root.parent.matrixWorld if figure.root.parent else None
    if parentMat:
        _invParent.copy(parentMat).invert()

    def rayY(lx, lyTop, lz, fallback):
        wx = lx
        wy = lyTop
        wz = lz
        if parentMat:
            _v0.set(lx, lyTop, lz).applyMatrix4(parentMat)
            wx = _v0.x
            wy = _v0.y
            wz = _v0.z
        if not out.rayDownLap(wx, wy, wz, _lapHit):
            return fallback
        if not parentMat:
            return _lapHit.y
        return _v0.set(wx, _lapHit.y, wz).applyMatrix4(_invParent).y

    yTop = py + 0.30 * s
    hitC = rayY(px, yTop, pz, py + 0.088 * s)
    dF = 0.045 * s
    tx = kx - hx
    ty = ky - hy
    tz = kz - hz
    tLen = got if truthy(got := math.hypot(tx, ty, tz)) else 1
    fx = tx / tLen
    fz = tz / tLen
    hitF = rayY(px + fx * dF, yTop, pz + fz * dF, hitC)
    hitB = rayY(px - fx * dF, yTop, pz - fz * dF, hitC)

    fwd = V(fx * 2 * dF, hitF - hitB, fz * 2 * dF).normalize()
    kneeUp = V(0, 1, 0)
    # Slight inward angle of fingers across the knee cap, palm facing downward onto thigh/knee.
    fingerDir = V(fwd.x - side * 0.22, fwd.y - 0.14, fwd.z).normalize()
    palmOut = V(side * 0.10, -0.98, -0.12).normalize()
    qHand = Q()
    makeLocalHandQuat(fingerDir, palmOut, qHand)

    work.hands[supportHand].quat = qHand.toArray()
    work.hands[supportHand].hold = 1
    work.hands[supportHand].roll = 0
    work.hands[supportHand].shape = LOW_HAND_SHAPES.kneeSupport
    work.hands[supportHand].pos = [px, hitC + 0.022 * s, pz]
    solveLowSwivel(figure, out, work, supportHand, Obj(targetAbd=16, maxAbd=38, maxBehind=0.18))

    # Binary-search vertical lift so minimum skin-to-cloth gap lands cleanly at ~2.2 mm (strictly inside [0, 4 mm], 0 clip!).
    targetGap = 0.0022 * min(1.1, s)
    lo = -0.015 * s
    hi = 0.055 * s
    for it in range(12):
        mid = 0.5 * (lo + hi)
        put(work.hands[supportHand].pos, 0, px)
        put(work.hands[supportHand].pos, 1, hitC + mid)
        put(work.hands[supportHand].pos, 2, pz)
        figure.applyPose(work)
        figure.root.updateMatrixWorld(True)
        gap = minHandToBodyGap(figure, out, supportHand)
        if gap < targetGap:
            lo = mid
        else:
            hi = mid
    put(work.hands[supportHand].pos, 1, hitC + hi)
    # Re-verify arm clearance & swivel so forearm never grazes the knee or hip.
    solveLowSwivel(figure, out, work, supportHand, Obj(preferSwivel=work.hands[supportHand].swivel, targetAbd=18,
        maxAbd=40, maxBehind=0.18))
    # One quick final gap re-settle after swivel adjustment.
    for it in range(6):
        figure.applyPose(work)
        figure.root.updateMatrixWorld(True)
        gap = minHandToBodyGap(figure, out, supportHand)
        if gap >= 0.0008 * s and gap <= 0.0036 * s:
            break
        work.hands[supportHand].pos[1] += clamp(targetGap - gap, -0.012 * s, 0.012 * s)
    figure.applyPose(work)
    figure.root.updateMatrixWorld(True)
    measuredGap = minHandToBodyGap(figure, out, supportHand)

    return freeze_data(Obj(pos=freeze_data(slice_of(work.hands[supportHand].pos)),
        quat=freeze_data(slice_of(work.hands[supportHand].quat)), swivel=work.hands[supportHand].swivel,
        shape=LOW_HAND_SHAPES.kneeSupport, measuredGap=measuredGap,
        kneeLocalOff=freeze_data([work.hands[supportHand].pos[0] - kx, work.hands[supportHand].pos[1] - ky,
        work.hands[supportHand].pos[2] - kz])))

def measureRearKneeLowestY(figure, rearFoot):
    """Measures lowest world Y of the rear leg mesh around the knee & upper shin for half-kneel floor contact."""
    if get(figure.garments, "drapeBody"):
        figure.garments.drapeBody()
    figure.root.updateMatrixWorld(True)
    leg = figure.legs[rearFoot]
    kneeW = V()
    leg.joint.getWorldPosition(kneeW)
    s = figure.dims.scale
    rSearch = 0.24 * s
    minY = math.inf

    def scanMesh(mesh):
        nonlocal minY
        pos = get(get(get(mesh, "geometry"), "attributes"), "position")
        if not pos or not mesh.visible:
            return
        mat = mesh.matrixWorld
        for i in irange(pos.count):
            _v0.fromBufferAttribute(pos, i).applyMatrix4(mat)
            if math.hypot(_v0.x - kneeW.x, _v0.z - kneeW.z) <= rSearch and _v0.y < kneeW.y + 0.08 * s:
                if _v0.y < minY:
                    minY = _v0.y

    if not nil(got := get(figure.garments, "parts")) and length(got):
        # Scan ALL trouser meshes within search radius of rear knee so mesh array order never matters!
        trousers = [m for m in figure.garments.parts if Regex("\\.trouser$").test(m.name)]
        for i in range(len(trousers)):
            scanMesh(trousers[i])
    else:
        scanMesh(leg.joint)
        scanMesh(leg.a)
        scanMesh(leg.b)
    return minY if is_finite(minY) else kneeW.y - 0.072 * s

def localBoxOf(obj):
    """Computes world min Y of an object at `(pos, quat, scale)` from its local `Box3`."""
    p = obj.position.clone()
    q = obj.quaternion.clone()
    sc = obj.scale.clone()
    obj.position.set(0, 0, 0)
    obj.quaternion.identity()
    obj.scale.set(1, 1, 1)
    obj.updateMatrix()
    obj.updateWorldMatrix(True, True)
    box = T.Box3().setFromObject(obj)
    obj.position.copy(p)
    obj.quaternion.copy(q)
    obj.scale.copy(sc)
    obj.updateMatrix()
    obj.updateWorldMatrix(True, True)
    return box.set(V(-0.04, 0, -0.04), V(0.04, 0.08, 0.04)) if box.isEmpty() else box

def ensureArmClear(figure, out, work, hand, side, opts=undefined):
    """Keeps an arm clear of the dressed body `out` by pushing gently outward/forward if needed."""
    maxIter, maxAbd, minClear = fields(opts, maxIter=10, maxAbd=42, minClear=0.004)
    s = figure.dims.scale
    for it in irange(maxIter):
        figure.applyPose(work)
        figure.root.updateMatrixWorld(True)
        d = armDepth(figure, hand, Obj(outline=out, includeHand=True, from06=True, signed=True, skipUpdate=True))
        if d <= -minClear * s:
            break
        push = clamp(d + (minClear + 0.002) * s, 0.003 * s, 0.024 * s)
        work.hands[hand].pos[0] += side * push * 0.7
        work.hands[hand].pos[2] += push * 0.7
        solveLowSwivel(figure, out, work, hand, Obj(preferSwivel=work.hands[hand].swivel, targetAbd=18, maxAbd=maxAbd,
            maxBehind=0.20))

# ── 1. Crouch & Inspect Floor ────────────────────────────────────────────────
def planCrouch(figure, baseOrOpts=undefined, maybeOpts=undefined):
    """Plans a staggered crouch or floorboard inspection (`style: 'crouch' | 'inspect_floor'`).

    Options:
      - `style`: `'crouch'` | `'inspect_floor'` (default: `'inspect_floor'` if `target` is given, else `'crouch'`)
      - `frontFoot` / `side`: `0 | 1` or `'left' | 'right'` (default `'left'` = `1`)
      - `kneeSupport`: boolean (default `true` — non-reaching hand braces lightly on front knee)
      - `target`: optional `[x, y, z]` floor point in stage coordinates to inspect/reach toward
      - `depth`: crouch depth factor `0.6..1.1` (default `1.0`)
      - `stepDur`, `descendDur`, `holdDur`, `riseDur`, `stepBackDur`, `returnToRest`, `seed`
    """
    if baseOrOpts is undefined:
        baseOrOpts = Obj()
    if maybeOpts is undefined:
        maybeOpts = None
    src = parseArgs(figure, baseOrOpts, maybeOpts, "planCrouch")
    base, opts = src.base, src.opts
    style = ("inspect_floor" if truthy(opts.target) else "crouch") if nil(opts.style) else opts.style
    if style != "crouch" and style != "inspect_floor":
        raise RangeError(f"planCrouch: expected style 'crouch' or 'inspect_floor' (got \"{text(style)}\")")
    spec = LOW_WORK_STYLES[style]
    frontFoot = resolveFrontFoot(opts)
    rearFoot = 1 - frontFoot
    supportHand = frontFoot
    reachHand = rearFoot
    kneeSupport = opts.kneeSupport is not False
    depth = clamp(default(opts.depth, 1.0), 0.5, 1.15)
    returnToRest = opts.returnToRest is not False
    seed = default(figure.name if nil(opts.seed) else opts.seed, 1)

    stepDur = spec.stepDur if nil(opts.stepDur) else opts.stepDur
    descendDur = spec.descendDur if nil(opts.descendDur) else opts.descendDur
    holdDur = spec.holdDur if nil(opts.holdDur) else opts.holdDur
    riseDur = (spec.riseDur if nil(opts.riseDur) else opts.riseDur) if returnToRest else 0
    stepBackDur = (spec.stepBackDur if nil(opts.stepBackDur) else opts.stepBackDur) if returnToRest else 0
    for k, v in [["stepDur", stepDur], ["descendDur", descendDur], ["holdDur", holdDur], ["riseDur", riseDur],
            ["stepBackDur", stepBackDur]]:
        if not is_finite(v) or v < 0:
            raise RangeError(f"planCrouch: {text(k)} must be a non-negative finite number")

    s = figure.dims.scale
    canonBase = makeCanonicalBase(base)
    out = bodyOutlineOf(figure)
    savedPose = clonePose(figure.pose) if figure.pose else None

    sFront = 1 if frontFoot else -1
    sRear = -sFront

    # Staggered foot stance: front foot stays planted at base; rear foot steps back ~25 cm & slightly wide.
    frontFootLocal = slice_of(canonBase.feet[frontFoot].pos)
    rearFootLocal = [sRear * max(abs(canonBase.feet[rearFoot].pos[0]), 0.132 * s), 0,
        canonBase.feet[rearFoot].pos[2] - 0.255 * s]
    rearYawLocal = sRear * 0.11

    # Deep crouch hip & trunk geometry: rear heel lifts ~7.8 cm (pitch = toeBend = 0.48 rad).
    hipStand = canonBase.hips.dy
    crouchHipY = lerp(hipStand, 0.515 * s, clamp(depth, 0.5, 1.1))
    crouchHipDx = sFront * 0.018 * s
    crouchHipDz = -0.095 * s
    crouchHipPitch = 0.24 * depth
    crouchSpinePitch = 0.34 * depth  # total trunk pitch ~33 deg forward -> CoM cleanly inside support polygon
    rearHeelPitch = 0.48 * clamp(depth, 0.6, 1.1)  # ~27.5 deg -> ~8 cm rear heel lift, toes flat!

    # Resolve target point in figure-local space (if inspecting floor).
    reachTargetLocal = None
    if truthy(opts.target):
        tArr = opts.target if isinstance(opts.target, list) else [opts.target.x, opts.target.y, opts.target.z]
        if not every(tArr, is_finite):
            raise RangeError("planCrouch: target must have finite coordinates")
        reachTargetLocal = stageToLocal(base.root, tArr[0], tArr[1], tArr[2], [0, 0, 0])
        # Keep hand at least 3.2 cm above floor so fingers never clip the floor plane.
        put(reachTargetLocal, 1, max(reachTargetLocal[1], 0.036 * s))
    elif style == "inspect_floor":
        reachTargetLocal = [sRear * 0.055 * s, 0.042 * s, 0.36 * s]

    baseLocalQuats = [[0, 0, 0, 1], [0, 0, 0, 1]]
    supportSpec = None
    reachSpec = None
    headPitchTarget = 0.30
    headYawTarget = 0

    def fn(*_):
        nonlocal supportSpec, reachSpec, headPitchTarget, headYawTarget
        figure.applyPose(canonBase)
        figure.root.updateMatrixWorld(True)
        for i in range(2):
            put(baseLocalQuats, i, figure.arms[i].end.quaternion.toArray())

        # Build canonical bottom-of-crouch pose for exact body-outline measurement.
        work = clonePose(canonBase)
        work.hips.dx = crouchHipDx
        work.hips.dy = crouchHipY
        work.hips.dz = crouchHipDz
        work.hips.pitch = crouchHipPitch
        work.spine.pitch = crouchSpinePitch
        if work.spineDistribution:
            work.spineDistribution.lumbar.pitch = crouchSpinePitch * 0.42
            work.spineDistribution.thoracic.pitch = crouchSpinePitch * 0.58
        work.feet[frontFoot].pos = slice_of(frontFootLocal)
        work.feet[frontFoot].planted = True
        work.feet[rearFoot].pos = rearFootLocal[:]
        work.feet[rearFoot].yaw = rearYawLocal
        work.feet[rearFoot].pitch = rearHeelPitch
        work.feet[rearFoot].toeBend = rearHeelPitch
        work.feet[rearFoot].planted = True

        # Head gazes naturally toward floor target (or ahead-down).
        if truthy(reachTargetLocal):
            headPitchTarget = clamp(0.32 + (0.28 * s - reachTargetLocal[1]) * 0.4, 0.18, 0.48)
            headYawTarget = clamp(math.atan2(reachTargetLocal[0], max(0.25 * s, reachTargetLocal[2])) * 0.45, -0.35,
                0.35)
        else:
            headPitchTarget = 0.12
            headYawTarget = 0
        work.head.pitch = headPitchTarget
        work.head.yaw = headYawTarget

        figure.applyPose(work)
        figure.root.updateMatrixWorld(True)
        out.update(None, Obj(unpressed=True))

        # 1. Solve stabilizing hand on front knee (or relaxed clear hang if kneeSupport is false).
        if kneeSupport:
            supportSpec = solveKneeSupportHand(figure, out, work, frontFoot, supportHand)
        else:
            ljF = legJoints(figure, work, frontFoot, _legBuf)
            qS = Q()
            makeLocalHandQuat(V(-sFront * 0.10, -0.92, 0.36), V(-sFront * 0.94, -0.25, 0.10), qS)
            work.hands[supportHand].pos = [ljF.knee[0] + sFront * 0.12 * s, ljF.knee[1] - 0.04 * s,
                ljF.knee[2] - 0.04 * s]
            work.hands[supportHand].quat = qS.toArray()
            work.hands[supportHand].hold = 1
            work.hands[supportHand].roll = 0
            work.hands[supportHand].shape = HAND_POSES.relaxed
            solveLowSwivel(figure, out, work, supportHand, Obj(targetAbd=16, maxAbd=40))
            ensureArmClear(figure, out, work, supportHand, sFront)
            supportSpec = freeze_data(Obj(pos=freeze_data(slice_of(work.hands[supportHand].pos)),
                quat=freeze_data(slice_of(work.hands[supportHand].quat)), swivel=work.hands[supportHand].swivel,
                shape=HAND_POSES.relaxed, measuredGap=None, kneeLocalOff=None))

        # 2. Solve reaching/inspect hand (or resting free hand for plain crouch).
        qR = Q()
        if truthy(reachTargetLocal):
            # Clamp reach target cleanly within arm reach from crouched shoulder.
            shW = V()
            figure.arms[reachHand].start.getWorldPosition(shW)
            if figure.root.parent:
                figure.root.parent.worldToLocal(shW)
            dx = reachTargetLocal[0] - shW.x
            dy = reachTargetLocal[1] - shW.y
            dz = reachTargetLocal[2] - shW.z
            dist = math.hypot(dx, dy, dz)
            maxReach = figure.dims.armReach * 0.96
            rx = shW.x + div(dx * maxReach, dist) if dist > maxReach else reachTargetLocal[0]
            ry = max(0.036 * s, shW.y + div(dy * maxReach, dist) if dist > maxReach else reachTargetLocal[1])
            rz = shW.z + div(dz * maxReach, dist) if dist > maxReach else reachTargetLocal[2]

            makeLocalHandQuat(V(-sRear * 0.14, -0.58, 0.80), V(-sRear * 0.15, -0.82, -0.55), qR)
            work.hands[reachHand].pos = [rx, ry, rz]
            work.hands[reachHand].quat = qR.toArray()
            work.hands[reachHand].hold = 1
            work.hands[reachHand].roll = 0
            work.hands[reachHand].shape = LOW_HAND_SHAPES.inspect
            solveLowSwivel(figure, out, work, reachHand, Obj(targetAbd=16, maxAbd=42, maxBehind=0.20))
            ensureArmClear(figure, out, work, reachHand, sRear, Obj(minClear=0.014))
            # Keep hand above floor after any clearance adjustment.
            put(work.hands[reachHand].pos, 1, max(work.hands[reachHand].pos[1], 0.036 * s))
        else:
            ljR = legJoints(figure, work, rearFoot, _legBuf)
            makeLocalHandQuat(V(-sRear * 0.10, -0.86, 0.50), V(-sRear * 0.90, -0.35, -0.15), qR)
            work.hands[reachHand].pos = [ljR.knee[0] + sRear * 0.11 * s, max(0.28 * s, ljR.knee[1] + 0.08 * s),
                ljR.knee[2] + 0.06 * s]
            work.hands[reachHand].quat = qR.toArray()
            work.hands[reachHand].hold = 1
            work.hands[reachHand].roll = 0
            work.hands[reachHand].shape = HAND_POSES.relaxed
            solveLowSwivel(figure, out, work, reachHand, Obj(targetAbd=16, maxAbd=40, maxBehind=0.20))
            ensureArmClear(figure, out, work, reachHand, sRear)

        # Align shortest-arc hemispheres with base quaternions.
        def alignQ(bArr, tArr):
            _q0.fromArray(bArr)
            _q1.fromArray(tArr)
            if _q0.dot(_q1) < 0:
                _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w)
            return freeze_data(_q1.toArray())

        supportSpec = freeze_data(merge(supportSpec, quat=alignQ(baseLocalQuats[supportHand], supportSpec.quat),
            baseQuat=freeze_data(slice_of(baseLocalQuats[supportHand]))))
        reachSpec = freeze_data(Obj(pos=freeze_data(slice_of(work.hands[reachHand].pos)),
            quat=alignQ(baseLocalQuats[reachHand], work.hands[reachHand].quat),
            baseQuat=freeze_data(slice_of(baseLocalQuats[reachHand])), swivel=work.hands[reachHand].swivel,
            shape=work.hands[reachHand].shape))

        if savedPose:
            figure.applyPose(savedPose)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)

    # Timeline windows (slightly overlapping step -> descent and rise -> stepBack for organic flow).
    tStepEnd = stepDur
    tDescStart = max(0, stepDur * 0.85)
    tDescEnd = tDescStart + descendDur
    tHoldEnd = tDescEnd + holdDur
    tRiseEnd = tHoldEnd + riseDur
    tStepBackStart = max(tHoldEnd, tRiseEnd - stepBackDur * 0.15) if returnToRest else tHoldEnd
    duration = tStepBackStart + stepBackDur if returnToRest else tHoldEnd

    breathRate = 2 * math.pi * (0.24 + 0.04 * hash01(seed, 101))
    breathPhase = 2 * math.pi * hash01(seed, 103)

    def pose(t=undefined, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = None
        return poseCrouch(plan, t, outBuf)
    def apply(t, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = None
        return applyLowWork(plan, t, outBuf)
    plan = Obj(_kind="low_work", style=style, figure=figure, base=clonePose(base), frontFoot=frontFoot,
        rearFoot=rearFoot, supportHand=supportHand, reachHand=reachHand, kneeSupport=kneeSupport, duration=duration,
        timings=freeze_data(Obj(stepDur=stepDur, descendDur=descendDur, holdDur=holdDur, riseDur=riseDur,
        stepBackDur=stepBackDur, tStepEnd=tStepEnd, tDescStart=tDescStart, tDescEnd=tDescEnd, tHoldEnd=tHoldEnd,
        tRiseEnd=tRiseEnd, tStepBackStart=tStepBackStart, returnToRest=returnToRest)),
        stance=freeze_data(Obj(frontFootLocal=freeze_data(frontFootLocal), rearFootLocal=freeze_data(rearFootLocal),
        rearYawLocal=rearYawLocal, crouchHipY=crouchHipY, crouchHipDx=crouchHipDx, crouchHipDz=crouchHipDz,
        crouchHipPitch=crouchHipPitch, crouchSpinePitch=crouchSpinePitch, rearHeelPitch=rearHeelPitch,
        headPitchTarget=headPitchTarget, headYawTarget=headYawTarget)), hands=freeze_data([supportSpec,
        reachSpec] if supportHand == 0 else [reachSpec, supportSpec]), supportGap=supportSpec.measuredGap,
        breath=freeze_data(Obj(rate=breathRate, phase=breathPhase)),
        comBalance=freeze_data(Obj(supportMinZ=min(frontFootLocal[2], rearFootLocal[2]) - RIG.heel * s,
        supportMaxZ=max(frontFootLocal[2], rearFootLocal[2]) + RIG.toe * s, pelvisZ=crouchHipDz,
        trunkPitchDeg=div(crouchHipPitch + crouchSpinePitch, DEG), rearHeelLiftM=(RIG.ball + RIG.heel) * s
        * math.sin(rearHeelPitch))), pose=pose, apply=apply)
    return freeze_data(plan)

def poseCrouch(planOrFigure, tOrBase=undefined, outOrOpts=undefined):
    """Evaluates a crouch / floor-inspection plan at time `t` (seconds)."""
    if tOrBase is undefined:
        tOrBase = 0
    if outOrOpts is undefined:
        outOrOpts = None
    plan = planOrFigure
    t = tOrBase
    out = outOrOpts

    if not plan or plan._kind != "low_work":
        src = parseArgs(planOrFigure, tOrBase, outOrOpts, "poseCrouch")
        base, opts = src.base, src.opts
        plan = planCrouch(planOrFigure, base, opts)
        t = clamp(opts.u, 0,
            1) * plan.timings.tDescEnd if not nil(opts.u) else plan.timings.tDescEnd + plan.timings.holdDur * 0.5 if nil(opts.t) else opts.t
        out = opts.out or None

    if not is_finite(t):
        raise RangeError(f"poseCrouch: time t must be finite (got {text(t)})")
    pose = clonePoseInto(out, plan.base) if out else clonePose(plan.base)
    T0 = plan.timings
    st = plan.stance
    fig = plan.figure
    s = fig.dims.scale
    root = pose.root
    rYaw = root.yaw or 0

    if t <= 0 or T0.returnToRest and t >= plan.duration:
        return pose

    # 1. Rear foot stagger step (clean lift arc, planted = false only while airborne).
    stepIn = windowEase(t, 0, T0.stepDur)
    stepOut = windowEase(t, T0.tStepBackStart, T0.stepBackDur) if T0.returnToRest and T0.stepBackDur > 0 else 0
    wStep = clamp(stepIn * (1 - stepOut), 0, 1)

    bRearLocal = stageToLocal(root, plan.base.feet[plan.rearFoot].pos[0], plan.base.feet[plan.rearFoot].pos[1],
        plan.base.feet[plan.rearFoot].pos[2], [0, 0, 0])
    liftIn = math.sin(math.pi * stepIn) if stepIn > 1e-4 and stepIn < 1 - 1e-4 else 0
    liftOut = math.sin(math.pi * stepOut) if stepOut > 1e-4 and stepOut < 1 - 1e-4 else 0
    stepLift = max(liftIn, liftOut) * 0.042 * s

    rf = pose.feet[plan.rearFoot]
    rfx = lerp(bRearLocal[0], st.rearFootLocal[0], wStep)
    rfy = stepLift
    rfz = lerp(bRearLocal[2], st.rearFootLocal[2], wStep)
    localToStage(root, rfx, rfy, rfz, rf.pos)
    rf.yaw = lerp(plan.base.feet[plan.rearFoot].yaw or rYaw, rYaw + st.rearYawLocal, wStep)
    rf.planted = stepLift < 1e-4

    # 2. Crouch depth envelope (trunk tracks descent smoothly and unfolds slightly later on rise).
    wDown = windowEase(t, T0.tDescStart, T0.descendDur)
    wUp = windowEase(t, T0.tHoldEnd, T0.riseDur) if T0.returnToRest and T0.riseDur > 0 else 0
    wCrouch = clamp(wDown * (1 - wUp), 0, 1)
    wTrunkDown = windowEase(t, T0.tDescStart, T0.descendDur)
    wTrunkUp = windowEase(t, T0.tHoldEnd + T0.riseDur * 0.16, T0.riseDur
        * 0.84) if T0.returnToRest and T0.riseDur > 0 else 0
    wTrunk = clamp(wTrunkDown * (1 - wTrunkUp), 0, 1)

    # Subtle breathing during hold.
    holdEnv = clamp(windowEase(t, T0.tDescEnd - 0.15, 0.30) * (1 - (windowEase(t, T0.tHoldEnd - 0.15,
        0.30) if T0.returnToRest else 0)), 0, 1)
    breath = holdEnv * math.sin(plan.breath.rate * t + plan.breath.phase)

    # Rear heel lift during crouch (toes stay 100% flat on floor because toeBend === pitch!).
    heelW = s5(clamp((wCrouch - 0.12) / 0.88, 0, 1))
    rf.pitch = st.rearHeelPitch * heelW
    rf.toeBend = rf.pitch

    # Hips & spine (smooth drop during stagger step + exact leg reach guard).
    stepHipDz = st.rearFootLocal[2] * 0.42 * wStep
    stepHipDrop = 0.022 * s * wStep * (1 - wCrouch)
    pose.hips.dx = lerp(plan.base.hips.dx or 0, st.crouchHipDx, wCrouch)
    pose.hips.dy = lerp(plan.base.hips.dy - stepHipDrop, st.crouchHipY, wCrouch) + 0.0025 * s * breath
    pose.hips.dz = lerp(stepHipDz, st.crouchHipDz, wCrouch)
    ensureLegsGrounded(pose, fig, wStep)
    pose.hips.pitch = lerp(plan.base.hips.pitch or 0, st.crouchHipPitch, wTrunk)
    spPitch = lerp(plan.base.spine.pitch or 0, st.crouchSpinePitch, wTrunk)
    spDelta = spPitch - (plan.base.spine.pitch or 0)
    pose.spine.pitch = spPitch
    if pose.spineDistribution:
        pose.spineDistribution.lumbar.pitch += spDelta * 0.42
        pose.spineDistribution.thoracic.pitch += spDelta * 0.58
    pose.chestLift = (pose.chestLift or 0) + 0.002 * s * breath
    pose.head.pitch = lerp(plan.base.head.pitch or 0, st.headPitchTarget, wTrunk) + 0.015 * breath
    pose.head.yaw = lerp(plan.base.head.yaw or 0, st.headYawTarget, wTrunk)

    # 3. Hands: slight outward X ease during stagger step so hanging sleeves stay clear of hips; support hand tracks front knee.
    ljFront = legJoints(fig, pose, plan.frontFoot, _legBuf)
    frontKneeLocal = stageToLocal(root, ljFront.knee[0], ljFront.knee[1], ljFront.knee[2], [0, 0, 0])

    bHandLocal = [0, 0, 0]
    lPos = [0, 0, 0]
    for i in range(2):
        spec = plan.hands[i]
        h = pose.hands[i]
        bh = plan.base.hands[i]
        side = 1 if i else -1
        isSup = i == plan.supportHand
        wi = clamp(windowEase(t, T0.tDescStart + T0.descendDur * 0.10, T0.descendDur * 0.90) * (1 - (windowEase(t,
            T0.tHoldEnd + T0.riseDur * 0.08, T0.riseDur * 0.84) if T0.returnToRest and T0.riseDur > 0 else 0)), 0,
            1) if isSup else clamp(windowEase(t, T0.tDescStart + T0.descendDur * 0.16,
            T0.descendDur * 0.84) * (1 - (windowEase(t, T0.tHoldEnd + T0.riseDur * 0.14,
            T0.riseDur * 0.86) if T0.returnToRest and T0.riseDur > 0 else 0)), 0, 1)

        stageToLocal(root, bh.pos[0], bh.pos[1], bh.pos[2], bHandLocal)
        # Smooth continuous outward clearance during stagger step so hanging jacket/coat sleeves clear hips with zero jump!
        bHandLocal[0] += side * 0.018 * s * wStep * (1 - wi)
        if not wi > 1e-9:
            if wStep > 1e-5:
                localToStage(root, bHandLocal[0], bHandLocal[1], bHandLocal[2], h.pos)
            continue
        sArc = math.sin(math.pi * wi)
        arc = sArc * sArc

        if isSup and spec.kneeLocalOff:
            # Smoothly arc outside the thigh/coat onto the moving front knee so hand NEVER clips trunk or thigh!
            midLift = math.sin(math.pi * wCrouch) ** 2
            ktx = frontKneeLocal[0] + spec.kneeLocalOff[0]
            kty = frontKneeLocal[1] + spec.kneeLocalOff[1]
            ktz = frontKneeLocal[2] + spec.kneeLocalOff[2]
            put(lPos, 0, lerp(bHandLocal[0], ktx, wi) + side * (0.075 * arc + 0.025 * midLift) * s)
            put(lPos, 1, lerp(bHandLocal[1], kty, wi) + (0.048 * arc + 0.022 * midLift) * s)
            put(lPos, 2, lerp(bHandLocal[2], ktz, wi) + (0.068 * arc + 0.022 * midLift) * s)
        else:
            # Gentle floorboard inspection micro-trace during hold for `inspect_floor`.
            inspectX = 0.014 * s * holdEnv * math.sin(plan.breath.rate * 0.8 * t
                + 0.7) if plan.style == "inspect_floor" else 0
            inspectZ = 0.010 * s * holdEnv * math.cos(plan.breath.rate * 0.65
                * t) if plan.style == "inspect_floor" else 0
            put(lPos, 0, lerp(bHandLocal[0], spec.pos[0], wi) + side * 0.108 * s * arc + inspectX)
            put(lPos, 1, lerp(bHandLocal[1], spec.pos[1], wi) + 0.044 * s * arc)
            put(lPos, 2, lerp(bHandLocal[2], spec.pos[2], wi) + 0.080 * s * arc + inspectZ)

        localToStage(root, lPos[0], lPos[1], lPos[2], h.pos)
        h.swivel = lerp(bh.swivel or 0, spec.swivel, wi)
        h.roll = lerp(bh.roll or 0, 0, wi)
        _q0.fromArray(spec.baseQuat)
        _q1.fromArray(spec.quat)
        _q0.slerp(_q1, wi).normalize()
        if not truthy(h.quat):
            h.quat = [0, 0, 0, 1]
        localQuatToStage(rYaw, _q0, h.quat)
        h.hold = wi
        h.shape = blendHandShape(resolveHandShape(bh.shape), spec.shape, wi)

    return pose

# ── 2. Half-Kneel ────────────────────────────────────────────────────────────
def planKneel(figure, baseOrOpts=undefined, maybeOpts=undefined):
    """Plans a smooth half-kneel descending the rear knee to measured ground contact (`y = 0`),
    front foot planted flat, rear toes flexed flat on the ground, and smooth return to standing.
    """
    if baseOrOpts is undefined:
        baseOrOpts = Obj()
    if maybeOpts is undefined:
        maybeOpts = None
    src = parseArgs(figure, baseOrOpts, maybeOpts, "planKneel")
    base, opts = src.base, src.opts
    spec = LOW_WORK_STYLES.kneel
    frontFoot = resolveFrontFoot(opts)
    rearFoot = 1 - frontFoot
    supportHand = frontFoot
    freeHand = rearFoot
    kneeSupport = opts.kneeSupport is not False
    returnToRest = opts.returnToRest is not False
    seed = default(figure.name if nil(opts.seed) else opts.seed, 1)

    stepDur = spec.stepDur if nil(opts.stepDur) else opts.stepDur
    descendDur = spec.descendDur if nil(opts.descendDur) else opts.descendDur
    holdDur = spec.holdDur if nil(opts.holdDur) else opts.holdDur
    riseDur = (spec.riseDur if nil(opts.riseDur) else opts.riseDur) if returnToRest else 0
    stepBackDur = (spec.stepBackDur if nil(opts.stepBackDur) else opts.stepBackDur) if returnToRest else 0
    for k, v in [["stepDur", stepDur], ["descendDur", descendDur], ["holdDur", holdDur], ["riseDur", riseDur],
            ["stepBackDur", stepBackDur]]:
        if not is_finite(v) or v < 0:
            raise RangeError(f"planKneel: {text(k)} must be a non-negative finite number")

    s = figure.dims.scale
    canonBase = makeCanonicalBase(base)
    out = bodyOutlineOf(figure)
    savedPose = clonePose(figure.pose) if figure.pose else None

    sFront = 1 if frontFoot else -1
    sRear = -sFront

    # Front foot stays planted at base; rear foot steps ~65 cm back so thigh drops vertically to knee on floor!
    frontFootLocal = slice_of(canonBase.feet[frontFoot].pos)
    rearFootLocal = [sRear * max(abs(canonBase.feet[rearFoot].pos[0]), 0.125 * s), 0,
        canonBase.feet[rearFoot].pos[2] - 0.65 * s]
    rearYawLocal = sRear * 0.05
    rearToePitch = 0.96  # ~55 deg heel lift with toeBend === pitch -> toes flat on floor!
    rearToeLiftY = 0.0065 * s  # compensates curved shoe-ball sole bevel at 55 deg pitch -> 0 mm floor clip!

    kneelHipDx = sFront * 0.015 * s
    kneelHipDz = -0.155 * s
    kneelHipPitch = 0.07
    kneelSpinePitch = 0.09  # upright/slightly leaned torso (~9 deg total)

    baseLocalQuats = [[0, 0, 0, 1], [0, 0, 0, 1]]
    kneelHipY = 0.48 * s
    rearKneeGroundY = 0.002
    supportSpec = None
    freeSpec = None

    def fn(*_):
        nonlocal kneelHipY, rearKneeGroundY, supportSpec, freeSpec
        figure.applyPose(canonBase)
        figure.root.updateMatrixWorld(True)
        for i in range(2):
            put(baseLocalQuats, i, figure.arms[i].end.quaternion.toArray())

        work = clonePose(canonBase)
        work.hips.dx = kneelHipDx
        work.hips.dz = kneelHipDz
        work.hips.pitch = kneelHipPitch
        work.spine.pitch = kneelSpinePitch
        if work.spineDistribution:
            work.spineDistribution.lumbar.pitch = kneelSpinePitch * 0.42
            work.spineDistribution.thoracic.pitch = kneelSpinePitch * 0.58
        work.feet[rearFoot].pos = [rearFootLocal[0], rearToeLiftY, rearFootLocal[2]]
        work.feet[rearFoot].yaw = rearYawLocal
        work.feet[rearFoot].pitch = rearToePitch
        work.feet[rearFoot].toeBend = rearToePitch
        work.feet[rearFoot].planted = True

        # Binary search `kneelHipY` so the lowest rear-knee/shin vertex sits cleanly at y = 0.004 m (0 clip, no float!).
        targetKneeY = 0.0040 * min(1.1, s)
        lo = 0.34 * s
        hi = 0.58 * s
        for it in range(12):
            mid = 0.5 * (lo + hi)
            work.hips.dy = mid
            figure.applyPose(work)
            figure.root.updateMatrixWorld(True)
            minY = measureRearKneeLowestY(figure, rearFoot)
            if minY < targetKneeY:
                lo = mid
            else:
                hi = mid
        kneelHipY = hi
        work.hips.dy = kneelHipY
        figure.applyPose(work)
        figure.root.updateMatrixWorld(True)
        rearKneeGroundY = measureRearKneeLowestY(figure, rearFoot)
        out.update(None, Obj(unpressed=True))

        # Stabilizing hand on front knee.
        if kneeSupport:
            supportSpec = solveKneeSupportHand(figure, out, work, frontFoot, supportHand)
        else:
            ljF = legJoints(figure, work, frontFoot, _legBuf)
            qS = Q()
            makeLocalHandQuat(V(-sFront * 0.12, -0.88, 0.46), V(-sFront * 0.92, -0.32, 0), qS)
            work.hands[supportHand].pos = [ljF.knee[0] + sFront * 0.11 * s, ljF.knee[1] + 0.02 * s,
                ljF.knee[2] - 0.06 * s]
            work.hands[supportHand].quat = qS.toArray()
            work.hands[supportHand].hold = 1
            work.hands[supportHand].roll = 0
            work.hands[supportHand].shape = HAND_POSES.relaxed
            solveLowSwivel(figure, out, work, supportHand, Obj(targetAbd=16, maxAbd=38))
            ensureArmClear(figure, out, work, supportHand, sFront)
            supportSpec = freeze_data(Obj(pos=freeze_data(slice_of(work.hands[supportHand].pos)),
                quat=freeze_data(slice_of(work.hands[supportHand].quat)), swivel=work.hands[supportHand].swivel,
                shape=HAND_POSES.relaxed, measuredGap=None, kneeLocalOff=None))

        # Opposite hand rests naturally alongside the rear thigh/hip (or reaches toward optional `opts.target`).
        qF = Q()
        if truthy(opts.target):
            tArr = opts.target if isinstance(opts.target, list) else [opts.target.x, opts.target.y, opts.target.z]
            tLoc = stageToLocal(base.root, tArr[0], tArr[1], tArr[2], [0, 0, 0])
            tLoc[1] = max(tLoc[1], 0.04 * s)
            makeLocalHandQuat(V(-sRear * 0.12, -0.52, 0.84), V(-sRear * 0.16, -0.84, -0.52), qF)
            work.hands[freeHand].pos = tLoc
            work.hands[freeHand].shape = LOW_HAND_SHAPES.inspect
        else:
            makeLocalHandQuat(V(-sRear * 0.08, -0.94, 0.32), V(-sRear * 0.95, -0.22, -0.10), qF)
            work.hands[freeHand].pos = [sRear * 0.235 * figure.build * s, kneelHipY - 0.165 * s, kneelHipDz + 0.085 * s]
            work.hands[freeHand].shape = HAND_POSES.relaxed
        work.hands[freeHand].quat = qF.toArray()
        work.hands[freeHand].hold = 1
        work.hands[freeHand].roll = 0
        solveLowSwivel(figure, out, work, freeHand, Obj(targetAbd=16, maxAbd=40, maxBehind=0.20))
        ensureArmClear(figure, out, work, freeHand, sRear)

        def alignQ(bArr, tArr):
            _q0.fromArray(bArr)
            _q1.fromArray(tArr)
            if _q0.dot(_q1) < 0:
                _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w)
            return freeze_data(_q1.toArray())

        supportSpec = freeze_data(merge(supportSpec, quat=alignQ(baseLocalQuats[supportHand], supportSpec.quat),
            baseQuat=freeze_data(slice_of(baseLocalQuats[supportHand]))))
        freeSpec = freeze_data(Obj(pos=freeze_data(slice_of(work.hands[freeHand].pos)),
            quat=alignQ(baseLocalQuats[freeHand], work.hands[freeHand].quat),
            baseQuat=freeze_data(slice_of(baseLocalQuats[freeHand])), swivel=work.hands[freeHand].swivel,
            shape=work.hands[freeHand].shape))

        if savedPose:
            figure.applyPose(savedPose)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)

    tDescStart = max(0, stepDur * 0.85)
    tDescEnd = tDescStart + descendDur
    tHoldEnd = tDescEnd + holdDur
    tRiseEnd = tHoldEnd + riseDur
    tStepBackStart = max(tHoldEnd, tRiseEnd - stepBackDur * 0.15) if returnToRest else tHoldEnd
    duration = tStepBackStart + stepBackDur if returnToRest else tHoldEnd

    breathRate = 2 * math.pi * (0.22 + 0.04 * hash01(seed, 131))
    breathPhase = 2 * math.pi * hash01(seed, 137)

    def pose(t=undefined, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = None
        return poseKneel(plan, t, outBuf)
    def apply(t, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = None
        return applyLowWork(plan, t, outBuf)
    plan = Obj(_kind="low_work", style="kneel", figure=figure, base=clonePose(base), frontFoot=frontFoot,
        rearFoot=rearFoot, supportHand=supportHand, freeHand=freeHand, kneeSupport=kneeSupport, duration=duration,
        rearKneeGroundY=rearKneeGroundY, supportGap=supportSpec.measuredGap, timings=freeze_data(Obj(stepDur=stepDur,
        descendDur=descendDur, holdDur=holdDur, riseDur=riseDur, stepBackDur=stepBackDur, tDescStart=tDescStart,
        tDescEnd=tDescEnd, tHoldEnd=tHoldEnd, tRiseEnd=tRiseEnd, tStepBackStart=tStepBackStart,
        returnToRest=returnToRest)), stance=freeze_data(Obj(frontFootLocal=freeze_data(frontFootLocal),
        rearFootLocal=freeze_data(rearFootLocal), rearYawLocal=rearYawLocal, rearToePitch=rearToePitch,
        rearToeLiftY=rearToeLiftY, kneelHipY=kneelHipY, kneelHipDx=kneelHipDx, kneelHipDz=kneelHipDz,
        kneelHipPitch=kneelHipPitch, kneelSpinePitch=kneelSpinePitch)), hands=freeze_data([supportSpec,
        freeSpec] if supportHand == 0 else [freeSpec, supportSpec]), breath=freeze_data(Obj(rate=breathRate,
        phase=breathPhase)), pose=pose, apply=apply)
    return freeze_data(plan)

def poseKneel(planOrFigure, tOrBase=undefined, outOrOpts=undefined):
    """Evaluates a half-kneel plan at time `t` (seconds)."""
    if tOrBase is undefined:
        tOrBase = 0
    if outOrOpts is undefined:
        outOrOpts = None
    plan = planOrFigure
    t = tOrBase
    out = outOrOpts

    if not plan or plan._kind != "low_work":
        src = parseArgs(planOrFigure, tOrBase, outOrOpts, "poseKneel")
        base, opts = src.base, src.opts
        plan = planKneel(planOrFigure, base, opts)
        t = clamp(opts.u, 0,
            1) * plan.timings.tDescEnd if not nil(opts.u) else plan.timings.tDescEnd + plan.timings.holdDur * 0.5 if nil(opts.t) else opts.t
        out = opts.out or None

    if not is_finite(t):
        raise RangeError(f"poseKneel: time t must be finite (got {text(t)})")
    pose = clonePoseInto(out, plan.base) if out else clonePose(plan.base)
    T0 = plan.timings
    st = plan.stance
    fig = plan.figure
    s = fig.dims.scale
    root = pose.root
    rYaw = root.yaw or 0

    if t <= 0 or T0.returnToRest and t >= plan.duration:
        return pose

    stepIn = windowEase(t, 0, T0.stepDur)
    stepOut = windowEase(t, T0.tStepBackStart, T0.stepBackDur) if T0.returnToRest and T0.stepBackDur > 0 else 0
    wStep = clamp(stepIn * (1 - stepOut), 0, 1)

    bRearLocal = stageToLocal(root, plan.base.feet[plan.rearFoot].pos[0], plan.base.feet[plan.rearFoot].pos[1],
        plan.base.feet[plan.rearFoot].pos[2], [0, 0, 0])
    liftIn = math.sin(math.pi * stepIn) if stepIn > 1e-4 and stepIn < 1 - 1e-4 else 0
    liftOut = math.sin(math.pi * stepOut) if stepOut > 1e-4 and stepOut < 1 - 1e-4 else 0
    stepLift = max(liftIn, liftOut) * 0.048 * s

    rf = pose.feet[plan.rearFoot]
    localToStage(root, lerp(bRearLocal[0], st.rearFootLocal[0], wStep), stepLift, lerp(bRearLocal[2],
        st.rearFootLocal[2], wStep), rf.pos)
    rf.yaw = lerp(plan.base.feet[plan.rearFoot].yaw or rYaw, rYaw + st.rearYawLocal, wStep)
    rf.planted = stepLift < 1e-4

    wDown = windowEase(t, T0.tDescStart, T0.descendDur)
    wUp = windowEase(t, T0.tHoldEnd, T0.riseDur) if T0.returnToRest and T0.riseDur > 0 else 0
    wKneel = clamp(wDown * (1 - wUp), 0, 1)

    holdEnv = clamp(windowEase(t, T0.tDescEnd - 0.15, 0.30) * (1 - (windowEase(t, T0.tHoldEnd - 0.15,
        0.30) if T0.returnToRest else 0)), 0, 1)
    breath = holdEnv * math.sin(plan.breath.rate * t + plan.breath.phase)

    # Rear foot rolls smoothly onto flexed toes (`toeBend === pitch` -> toes stay flat on y = 0).
    toeW = s5(clamp((wKneel - 0.05) / 0.95, 0, 1))
    rf.pitch = st.rearToePitch * toeW
    rf.toeBend = rf.pitch
    put(rf.pos, 1, (root.y if truthy(root.y) else 0) + stepLift + st.rearToeLiftY * toeW)

    # Brief mid-descent/rise forward counterbalance lean so CoM transitions gracefully over the front foot.
    transLean = math.sin(math.pi * wKneel) * 0.14
    stepHipDz = st.rearFootLocal[2] * 0.46 * wStep
    stepHipDrop = 0.075 * s * wStep * (1 - wKneel)
    pose.hips.dx = lerp(plan.base.hips.dx or 0, st.kneelHipDx, wKneel)
    # Subtle rise-only breathing (+0..+1.5 mm) so knee NEVER dips below y = 0!
    pose.hips.dy = lerp(plan.base.hips.dy - stepHipDrop, st.kneelHipY, wKneel) + 0.0012 * s * (0.5 + 0.5
        * breath) * holdEnv
    pose.hips.dz = lerp(stepHipDz, st.kneelHipDz, wKneel)
    ensureLegsGrounded(pose, fig, wStep)
    pose.hips.pitch = lerp(plan.base.hips.pitch or 0, st.kneelHipPitch, wKneel) + transLean * 0.45
    spPitch = lerp(plan.base.spine.pitch or 0, st.kneelSpinePitch, wKneel) + transLean * 0.55
    spDelta = spPitch - (plan.base.spine.pitch or 0)
    pose.spine.pitch = spPitch
    if pose.spineDistribution:
        pose.spineDistribution.lumbar.pitch += spDelta * 0.42
        pose.spineDistribution.thoracic.pitch += spDelta * 0.58
    pose.chestLift = (pose.chestLift or 0) + 0.0022 * s * breath
    pose.head.pitch = lerp(plan.base.head.pitch or 0, 0.12, wKneel) + 0.01 * breath

    ljFront = legJoints(fig, pose, plan.frontFoot, _legBuf)
    frontKneeLocal = stageToLocal(root, ljFront.knee[0], ljFront.knee[1], ljFront.knee[2], [0, 0, 0])
    bHandLocal = [0, 0, 0]
    lPos = [0, 0, 0]

    for i in range(2):
        spec = plan.hands[i]
        h = pose.hands[i]
        bh = plan.base.hands[i]
        side = 1 if i else -1
        isSup = i == plan.supportHand
        wi = clamp(windowEase(t, T0.tDescStart, T0.descendDur * 0.82) * (1 - (windowEase(t,
            T0.tHoldEnd + T0.riseDur * 0.14, T0.riseDur * 0.80) if T0.returnToRest and T0.riseDur > 0 else 0)), 0,
            1) if isSup else wKneel

        if not wi > 1e-9:
            continue
        stageToLocal(root, bh.pos[0], bh.pos[1], bh.pos[2], bHandLocal)
        sArc = math.sin(math.pi * wi)
        arc = sArc * sArc

        if isSup and spec.kneeLocalOff:
            midLift = math.sin(math.pi * wKneel) ** 2
            put(lPos, 0, lerp(bHandLocal[0], frontKneeLocal[0] + spec.kneeLocalOff[0],
                wi) + side * (0.075 * arc + 0.025 * midLift) * s)
            put(lPos, 1, lerp(bHandLocal[1], frontKneeLocal[1] + spec.kneeLocalOff[1],
                wi) + (0.048 * arc + 0.022 * midLift) * s)
            put(lPos, 2, lerp(bHandLocal[2], frontKneeLocal[2] + spec.kneeLocalOff[2],
                wi) + (0.068 * arc + 0.022 * midLift) * s)
        else:
            put(lPos, 0, lerp(bHandLocal[0], spec.pos[0], wi) + side * 0.060 * s * arc)
            put(lPos, 1, lerp(bHandLocal[1], spec.pos[1], wi) + 0.025 * s * arc)
            put(lPos, 2, lerp(bHandLocal[2], spec.pos[2], wi) + 0.045 * s * arc)

        localToStage(root, lPos[0], lPos[1], lPos[2], h.pos)
        h.swivel = lerp(bh.swivel or 0, spec.swivel, wi)
        h.roll = lerp(bh.roll or 0, 0, wi)
        _q0.fromArray(spec.baseQuat)
        _q1.fromArray(spec.quat)
        _q0.slerp(_q1, wi).normalize()
        if not truthy(h.quat):
            h.quat = [0, 0, 0, 1]
        localQuatToStage(rYaw, _q0, h.quat)
        h.hold = wi
        h.shape = blendHandShape(resolveHandShape(bh.shape), spec.shape, wi)

    return pose

# ── 3. Floor Pickup (with `anchorsOf` fitted grasp & rigid item carry) ───────
def planFloorPickup(figure, baseOrOpts=undefined, maybeOpts=undefined):
    """Plans a complete floor pickup of a prop (`item`, ideally tagged with `anchorsOf(item).grips`):
    staggered crouch -> open-hand approach -> fitted grasp -> draw close to body -> smooth rise holding item.
    """
    if baseOrOpts is undefined:
        baseOrOpts = Obj()
    if maybeOpts is undefined:
        maybeOpts = None
    src = parseArgs(figure, baseOrOpts, maybeOpts, "planFloorPickup")
    base, opts = src.base, src.opts
    spec = LOW_WORK_STYLES.floor_pickup
    item = default(opts.item, None)
    if not item or not get(item, "isObject3D"):
        raise JsTypeError("planFloorPickup: opts.item must be a Three.js Object3D")

    frontFoot = resolveFrontFoot(opts)
    rearFoot = 1 - frontFoot
    supportHand = frontFoot
    pickHand = opts.hand if opts.hand == 0 or opts.hand == 1 else rearFoot
    kneeSupport = opts.kneeSupport is not False and supportHand != pickHand
    gripIndex = default(opts.gripIndex, 0)
    seed = default(figure.name if nil(opts.seed) else opts.seed, 1)

    stepDur = spec.stepDur if nil(opts.stepDur) else opts.stepDur
    descendDur = spec.descendDur if nil(opts.descendDur) else opts.descendDur
    graspDur = spec.graspDur if nil(opts.graspDur) else opts.graspDur
    tuckDur = spec.tuckDur if nil(opts.tuckDur) else opts.tuckDur
    riseDur = spec.riseDur if nil(opts.riseDur) else opts.riseDur
    stepBackDur = spec.stepBackDur if nil(opts.stepBackDur) else opts.stepBackDur
    holdCarryDur = spec.holdCarryDur if nil(opts.holdCarryDur) else opts.holdCarryDur

    for k, v in [["stepDur", stepDur], ["descendDur", descendDur], ["graspDur", graspDur], ["tuckDur", tuckDur],
            ["riseDur", riseDur], ["stepBackDur", stepBackDur], ["holdCarryDur", holdCarryDur]]:
        if not is_finite(v) or v < 0:
            raise RangeError(f"planFloorPickup: {text(k)} must be a non-negative finite number")

    # Ensure world matrices of item & stage are up-to-date before reading initial item pose & grip anchor.
    item.updateWorldMatrix(True, True)
    if figure.root.parent:
        figure.root.parent.updateWorldMatrix(True, True)

    stage = figure.root.parent
    itemStartPos = V()
    itemStartQuat = Q()
    itemScale = V()
    item.getWorldPosition(itemStartPos)
    item.getWorldQuaternion(itemStartQuat)
    item.getWorldScale(itemScale)
    if stage:
        _m0.copy(stage.matrixWorld).invert().multiply(item.matrixWorld)
        _m0.decompose(itemStartPos, itemStartQuat, itemScale)
    itemBox = localBoxOf(item)
    itemRadius = max(0.035, 0.5 * math.hypot((itemBox.max.x - itemBox.min.x) * itemScale.x,
        (itemBox.max.z - itemBox.min.z) * itemScale.z))

    # Check `anchorsOf(item)` for exact fitted grasp!
    itemAnchors = anchorsOf(item)
    gripAnchor = default(get(get(itemAnchors, "handle"), 0) if nil(got := get(get(itemAnchors, "grips"),
        gripIndex)) else got, None)

    s = figure.dims.scale
    rYaw = base.root.yaw or 0
    canonBase = makeCanonicalBase(base)
    out = bodyOutlineOf(figure)
    savedPose = clonePose(figure.pose) if figure.pose else None

    sFront = 1 if frontFoot else -1
    sRear = -sFront
    sPick = 1 if pickHand else -1

    # Compute item center in figure-local space.
    itemLocal = stageToLocal(base.root, itemStartPos.x, itemStartPos.y, itemStartPos.z, [0, 0, 0])

    # Fit grasp & determine exact stage hand placement on the floor prop (searching ergonomic approach angles around cylindrical grips!).
    graspShape = LOW_HAND_SHAPES.fallbackGrip
    preGraspShape = LOW_HAND_SHAPES.preGrasp
    graspStagePos = [itemStartPos.x, max(itemStartPos.y + 0.04, 0.045 * s), itemStartPos.z]
    graspStageQuat = [0, 0, 0, 1]
    approachDirLocal = [0, 1, 0]
    fitCandidates = []
    isThinBail = False

    if gripAnchor:
        # For curved thin handles (e.g. lantern bail radius <= 10 mm), pick stature-calibrated digits & arch drop so outer fingers clear the curve!
        isThinBail = gripAnchor.radius <= 0.010 and gripAnchor.handPose == "handle_grip" and gripAnchor.role == "support"
        bailAnchor = merge(gripAnchor, radius=gripAnchor.radius + 0.0025) if isThinBail and s < 0.92 else gripAnchor
        fit = fitGrasp(bailAnchor, Obj(figure=figure, tilt=10, seat=0.073, thumb="wrap", digits=[1,
            2] if s < 0.92 else [1, 2, 3])) if isThinBail else fitGrasp(
# The body continues beyond the marked pickup band. Keep the outer
# fingertips outside the wall throughout the upward pull.
gripAnchor, Obj(figure=figure, tilt=10, half=max(length(gripAnchor) / 2, 0.05 * s)))
        graspShape = fit.shape
        # Build a matched open pre-grasp shape sharing the EXACT same `contact` standoff as `graspShape` so blending preGrasp->grasp NEVER plunges the wrist into the prop!
        preContact = slice_of(graspShape.contact) if truthy(graspShape.contact) else [0, -0.020, 0.062]
        preGraspShape = freeze_data(merge(LOW_HAND_SHAPES.preGrasp, contact=freeze_data(preContact),
            grasp=freeze_data(preContact)))

        isCyl = fit.object.kind == "cylinder" and gripAnchor.handPose != "writing_pinch" and gripAnchor.handPose != "tripod"
        flips = [bool(opts.flip)] if not nil(opts.flip) else [False]
        spins = [0] if isThinBail else [0, math.pi / 4, -math.pi / 4, math.pi / 2, -math.pi / 2, 3 * math.pi / 4,
            -(3 * math.pi) / 4, math.pi] if isCyl else [0]

        for flip in flips:
            for spin in spins:
                useAnchor = gripAnchor
                if abs(spin) > 1e-6:
                    cs = math.cos(spin)
                    sn = math.sin(spin)
                    ax = gripAnchor.x
                    ay = gripAnchor.y
                    az = gripAnchor.z
                    useAnchor = merge(gripAnchor, x=[ax[0] * cs + az[0] * sn, ax[1] * cs + az[1] * sn,
                        ax[2] * cs + az[2] * sn], y=ay, z=[-ax[0] * sn + az[0] * cs, -ax[1] * sn + az[1] * cs,
                        -ax[2] * sn + az[2] * cs])
                cand = Obj(pos=[0, 0, 0], quat=[0, 0, 0, 1], hold=1, shape=fit.shape)
                placeGrasp(cand, fit, useAnchor, figure, Obj(hand=pickHand, flip=flip))
                aPos = V()
                aQuat = Q()
                anchorPose(useAnchor, aPos, aQuat)
                # For curved top bail handles, drop stage Y by stature-calibrated 8–10 mm so the palm & curled digits clear the downward-curving arch!
                if isThinBail:
                    cand.pos[1] -= 0.010 if s < 0.92 or s > 1.02 else 0.008
                # Approach cleanly along palm-normal (+Z of anchor) so side-gripped bottles aren't entered through their neck!
                outZ = V(0, 0, 1).applyQuaternion(aQuat)
                if stage:
                    outZ.applyQuaternion(_q2.copy(stage.getWorldQuaternion(_q1)).invert())
                _q2.setFromAxisAngle(_v5.set(0, 1, 0), -rYaw)
                outZ.applyQuaternion(_q2)
                outZ.y = max(0.75, outZ.y + 0.40) if isThinBail else clamp(outZ.y + 0.12, 0.05, 0.30)
                outZ.normalize()
                fitCandidates.append(Obj(stagePos=cand.pos, stageQuat=cand.quat, localPos=stageToLocal(base.root,
                    cand.pos[0], cand.pos[1], cand.pos[2], [0, 0, 0]), localQuat=Q().setFromAxisAngle(_v5.set(0, 1, 0),
                    -rYaw).multiply(_q1.fromArray(cand.quat)).normalize().toArray(), approachDir=[outZ.x, outZ.y,
                    outZ.z]))
        c0 = fitCandidates[0]
        put(graspStagePos, 0, c0.stagePos[0])
        put(graspStagePos, 1, c0.stagePos[1])
        put(graspStagePos, 2, c0.stagePos[2])
        put(graspStageQuat, 0, c0.stageQuat[0])
        put(graspStageQuat, 1, c0.stageQuat[1])
        put(graspStageQuat, 2, c0.stageQuat[2])
        put(graspStageQuat, 3, c0.stageQuat[3])
        approachDirLocal = c0.approachDir
    else:
        qFallback = Q()
        makeLocalHandQuat(V(-sPick * 0.14, -0.58, 0.80), V(-sPick * 0.14, -0.82, -0.55), qFallback)
        localQuatToStage(rYaw, qFallback, graspStageQuat)
        approachDirLocal = [0, 0.88, -0.47]

    # Convert grasp target to canonical figure-local space.
    graspLocalPos = stageToLocal(base.root, graspStagePos[0], graspStagePos[1], graspStagePos[2], [0, 0, 0])
    graspLocalQuatQ = Q().setFromAxisAngle(_v5.set(0, 1, 0), -rYaw).multiply(_q1.fromArray(graspStageQuat)).normalize()

    # Automatic natural approach half-step when the floor prop sits close to the standing feet (e.g. heavy coat clearance!).
    isTallHandle = graspLocalPos[1] > 0.24 * s
    isOvercoat = figure.build > 1.06
    minItemZ = (0.39 + max(0, figure.build - 0.96) * 0.36) * s if isTallHandle else (0.36 + max(0,
        figure.build - 0.96) * 0.24) * s
    stepBackZ = max(0, minItemZ - itemLocal[2])
    stepSideX = max(0, 0.165 * s - sPick * itemLocal[0]) * (0.72 if figure.build > 1.02 else 0.44)
    hasFrontStep = stepBackZ > 0.012 * s or stepSideX > 0.012 * s
    frontStepDur = 0.52 if hasFrontStep else 0
    stanceShiftX = -sPick * stepSideX if hasFrontStep else 0
    stanceShiftZ = -stepBackZ if hasFrontStep else 0

    # Staggered foot stance (with optional natural approach half-step so coat hem & knees clear the floor prop!).
    frontFootLocal = [canonBase.feet[frontFoot].pos[0] + stanceShiftX, 0, canonBase.feet[frontFoot].pos[2]
        + stanceShiftZ]
    rearFootLocal = [sRear * max(abs(canonBase.feet[rearFoot].pos[0]), 0.132 * s) + stanceShiftX, 0,
        canonBase.feet[rearFoot].pos[2] - 0.26 * s + stanceShiftZ]
    rearYawLocal = sRear * 0.11

    # Crouch depth adapts automatically while keeping rear shin AND overcoat hem cleanly above y = 0!
    minSafeHipY = (0.505 if isOvercoat else 0.478) * s
    lowBonus = clamp(div(0.20 * s - graspLocalPos[1], 0.14 * s), 0, 1)
    broad = max(0, figure.build - 1.04)
    crouchHipY = clamp((0.520 - 0.035 * lowBonus) * s + max(0, graspLocalPos[1] - 0.14 * s) * 0.16, minSafeHipY,
        0.57 * s)
    crouchHipDx = clamp(stanceShiftX + sFront * 0.015 * s + (graspLocalPos[0] - stanceShiftX) * 0.20,
        stanceShiftX - 0.10 * s, stanceShiftX + 0.10 * s)
    crouchHipDz = stanceShiftZ + (-0.095 * s if isTallHandle else clamp((-0.055 + 0.055 * lowBonus) * s + max(0,
        graspLocalPos[2] - stanceShiftZ - 0.36 * s) * 0.32, -0.11 * s, 0.05 * s))
    crouchHipPitch = 0.20 if isTallHandle else 0.27 + 0.07 * lowBonus
    crouchSpinePitch = 0.25 if isTallHandle else 0.35 + 0.07 * lowBonus
    rearHeelPitch = 0.50 + 0.04 * lowBonus  # ~8.2-8.8 cm rear heel lift

    baseLocalQuats = [[0, 0, 0, 1], [0, 0, 0, 1]]
    supportSpec = None
    pickGraspSwivel = default(figure.standingSwivel, 0)
    pickTuckSpec = None
    pickCarrySpec = None
    handToItemPos = [0, 0, 0]
    handToItemQuat = [0, 0, 0, 1]

    def alignQ(bArr, tArr):
        _q0.fromArray(bArr)
        _q1.fromArray(tArr)
        if _q0.dot(_q1) < 0:
            _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w)
        return freeze_data(_q1.toArray())

    def fn(*_):
        nonlocal pickGraspSwivel, pickTuckSpec, pickCarrySpec, supportSpec, graspLocalPos, approachDirLocal, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch, crouchHipDx
        figure.applyPose(canonBase)
        figure.root.updateMatrixWorld(True)
        out.update(None, Obj(unpressed=True))
        for i in range(2):
            put(baseLocalQuats, i, figure.arms[i].end.quaternion.toArray())

        # Measure standing chest front Z so carried item stays cleanly clear of dressed coat/chest!
        standHipY = canonBase.hips.dy
        chestFrontZ = 0.12 * s
        parentMat = figure.root.parent.matrixWorld if figure.root.parent else None
        for ly in [standHipY + 0.04 * s, standHipY + 0.12 * s, standHipY + 0.20 * s]:
            z = 0.32 * s
            while z >= 0.06 * s:
                wx = sPick * 0.14 * s
                wy = ly
                wz = z
                if parentMat:
                    _v0.set(wx, wy, wz).applyMatrix4(parentMat)
                    wx = _v0.x
                    wy = _v0.y
                    wz = _v0.z
                if out.depthXYZ(wx, wy, wz, 0.003 * s) > 0:
                    if z > chestFrontZ:
                        chestFrontZ = z
                    break
                z -= 0.004 * s

        # Build bottom-of-crouch pose and solve grasp + knee support.
        work = clonePose(canonBase)
        work.hips.dx = crouchHipDx
        work.hips.dy = crouchHipY
        work.hips.dz = crouchHipDz
        work.hips.pitch = crouchHipPitch
        work.spine.pitch = crouchSpinePitch
        if work.spineDistribution:
            work.spineDistribution.lumbar.pitch = crouchSpinePitch * 0.42
            work.spineDistribution.thoracic.pitch = crouchSpinePitch * 0.58
        work.feet[frontFoot].pos = frontFootLocal[:]
        work.feet[frontFoot].planted = True
        work.feet[rearFoot].pos = rearFootLocal[:]
        work.feet[rearFoot].yaw = rearYawLocal
        work.feet[rearFoot].pitch = rearHeelPitch
        work.feet[rearFoot].toeBend = rearHeelPitch
        work.feet[rearFoot].planted = True
        work.head.pitch = 0.36
        work.head.yaw = clamp(math.atan2(itemLocal[0], max(0.25 * s, itemLocal[2])) * 0.45, -0.35, 0.35)

        figure.applyPose(work)
        figure.root.updateMatrixWorld(True)
        out.update(None, Obj(unpressed=True))

        # Knee support hand.
        if kneeSupport:
            supportSpec = solveKneeSupportHand(figure, out, work, frontFoot, supportHand)
            supportSpec = freeze_data(merge(supportSpec, quat=alignQ(baseLocalQuats[supportHand], supportSpec.quat),
                baseQuat=freeze_data(slice_of(baseLocalQuats[supportHand]))))

        # Picking hand at floor grasp: pick the candidate orientation with zero residual, zero body clip, and natural wrist alignment!
        chosenCand = at(fitCandidates, 0) or None
        if len(fitCandidates) > 1:
            bestScore = math.inf
            for cand in fitCandidates:
                qCand = alignQ(baseLocalQuats[pickHand], cand.localQuat)
                work.hands[pickHand].pos = slice_of(cand.localPos)
                work.hands[pickHand].quat = slice_of(qCand)
                work.hands[pickHand].hold = 1
                work.hands[pickHand].roll = 0
                work.hands[pickHand].shape = graspShape
                sw = solveLowSwivel(figure, out, work, pickHand, Obj(targetAbd=16, maxAbd=42, maxBehind=0.20))
                figure.applyPose(work)
                figure.root.updateMatrixWorld(True)
                dBody = armDepth(figure, pickHand, Obj(outline=out, includeHand=True, from06=True, signed=True,
                    skipUpdate=True))
                resid = figure.state.hands[pickHand].residual
                # Measure natural wrist-to-forearm alignment (+Z of hand along forearm) AND prefer outer-side approach on vertical cylinders so forearm clears bottle body!
                fDir = _v0.subVectors(figure.arms[pickHand].end.position,
                    figure.arms[pickHand].joint.position).normalize()
                hFwd = _v1.set(0, 0, 1).applyQuaternion(_q1.fromArray(qCand))
                alignPen = max(0, 0.45 - fDir.dot(hFwd))
                # For vertical cylindrical props (e.g. bottles), approach from the NEAR/OUTER body side (`approachDir.z <= 0`,
                # `approachDir.x * sPick >= -0.1`) AND keep palm-forward (`hFwd.z > 0.15`) so wrist clears thighR, trunk, & carry forearm!
                nearSidePen = max(0, cand.approachDir[2] + 0.20) * 45 if not isThinBail else 0
                innerLegPen = max(0, -0.05 - cand.approachDir[0] * sPick) * 35 if not isThinBail else 0
                carryAlignPen = max(0, 0.25 - hFwd.z) * 40 if not isThinBail else 0
                qDist = _q0.fromArray(baseLocalQuats[pickHand]).angleTo(_q1)
                score = max(0, dBody + 0.004
                    * s) * 2500 + resid * 1200 + nearSidePen + innerLegPen + carryAlignPen + alignPen * 18 + qDist * 0.4 + abs(sw
                    - default(figure.standingSwivel, 0)) * 0.3
                if score < bestScore:
                    bestScore = score
                    chosenCand = cand
            put(graspStagePos, 0, chosenCand.stagePos[0])
            put(graspStagePos, 1, chosenCand.stagePos[1])
            put(graspStagePos, 2, chosenCand.stagePos[2])
            put(graspStageQuat, 0, chosenCand.stageQuat[0])
            put(graspStageQuat, 1, chosenCand.stageQuat[1])
            put(graspStageQuat, 2, chosenCand.stageQuat[2])
            put(graspStageQuat, 3, chosenCand.stageQuat[3])
            graspLocalPos = slice_of(chosenCand.localPos)
            graspLocalQuatQ.fromArray(chosenCand.localQuat)
            approachDirLocal = chosenCand.approachDir

        alignedGraspQ = alignQ(baseLocalQuats[pickHand], graspLocalQuatQ.toArray())
        work.hands[pickHand].pos = slice_of(graspLocalPos)
        work.hands[pickHand].quat = slice_of(alignedGraspQ)
        work.hands[pickHand].hold = 1
        work.hands[pickHand].roll = 0
        work.hands[pickHand].shape = graspShape
        pickGraspSwivel = solveLowSwivel(figure, out, work, pickHand, Obj(targetAbd=16, maxAbd=42, maxBehind=0.20))

        # If the hand is still short of the floor prop (`residual > 0.8 mm`), refine crouch until residual === 0 (never dipping shin or overcoat into floor)!
        it = 0
        while it < 10 and figure.state.hands[pickHand].residual > 0.0008:
            crouchHipY = max(minSafeHipY, crouchHipY - 0.006 * s)
            crouchHipDz = min(stanceShiftZ + 0.075 * s, crouchHipDz + 0.016 * s)
            crouchHipPitch = min(0.40, crouchHipPitch + 0.022)
            crouchSpinePitch = min(0.48, crouchSpinePitch + 0.024)
            work.hips.dy = crouchHipY
            work.hips.dx = crouchHipDx
            work.hips.dz = crouchHipDz
            work.hips.pitch = crouchHipPitch
            work.spine.pitch = crouchSpinePitch
            if work.spineDistribution:
                work.spineDistribution.lumbar.pitch = crouchSpinePitch * 0.42
                work.spineDistribution.thoracic.pitch = crouchSpinePitch * 0.58
            figure.applyPose(work)
            figure.root.updateMatrixWorld(True)
            out.update(None, Obj(unpressed=True))
            pickGraspSwivel = solveLowSwivel(figure, out, work, pickHand, Obj(preferSwivel=pickGraspSwivel,
                targetAbd=20, maxAbd=42, maxBehind=0.20))
            it += 1
        # If picking forearm or item grazes a dressed chest/coat at grasp, greedily optimize hip (dx, dy, dz, pitch) checking BOTH item mid & top!
        itemHeightFull = max(0.06, (itemBox.max.y - itemBox.min.y) * itemScale.y)
        def evalClearance(dx, dy, dz, hp, sp):
            work.hips.dx = dx
            work.hips.dy = dy
            work.hips.dz = dz
            work.hips.pitch = hp
            work.spine.pitch = sp
            if work.spineDistribution:
                work.spineDistribution.lumbar.pitch = sp * 0.42
                work.spineDistribution.thoracic.pitch = sp * 0.58
            figure.applyPose(work)
            figure.root.updateMatrixWorld(True)
            out.update(None, Obj(unpressed=True))
            sw = solveLowSwivel(figure, out, work, pickHand, Obj(preferSwivel=pickGraspSwivel, targetAbd=24, maxAbd=44,
                maxBehind=0.20))
            dArm = armDepth(figure, pickHand, Obj(outline=out, includeHand=True, from06=True, signed=True,
                skipUpdate=True))
            dItem = -math.inf
            for hFrac in [0.35, 0.65, 0.92]:
                wx = itemLocal[0]
                wy = itemLocal[1] + itemHeightFull * hFrac
                wz = itemLocal[2]
                di = out.depthXYZ(wx, wy, wz, itemRadius + 0.032 * s)
                if di > dItem:
                    dItem = di
            resid = figure.state.hands[pickHand].residual
            return Obj(score=max(0, dArm + 0.010 * s) * 2000 + max(0, dItem + 0.010 * s) * 2600 + resid * 4000,
                dArm=dArm, dItem=dItem, sw=sw)
        curClear = evalClearance(crouchHipDx, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch)
        if curClear.dArm > -0.010 * s or curClear.dItem > -0.008 * s:
            candidates = [[crouchHipDx, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch], [crouchHipDx,
                max(0.43 * s, crouchHipY - 0.08 * s), crouchHipDz - 0.04 * s, 0.16, 0.20],
                [crouchHipDx - sPick * 0.04 * s, max(0.43 * s, crouchHipY - 0.08 * s), stanceShiftZ - 0.12 * s, 0.16,
                0.20], [stanceShiftX + 0.04 * s, max(0.43 * s, crouchHipY - 0.09 * s), stanceShiftZ - 0.09 * s, 0.18,
                0.24], [crouchHipDx - sPick * 0.05 * s, crouchHipY, stanceShiftZ - 0.14 * s, 0.18, 0.24],
                [stanceShiftX + 0.02 * s, max(0.43 * s, crouchHipY - 0.06 * s), stanceShiftZ - 0.12 * s, 0.22, 0.28]]
            best = [crouchHipDx, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch]
            for cdx, cdy, cdz, chp, csp in candidates:
                dxC = clamp(cdx, stanceShiftX - 0.14 * s, stanceShiftX + 0.14 * s)
                dyC = clamp(cdy, minSafeHipY, 0.58 * s)
                dzC = clamp(cdz, stanceShiftZ - 0.18 * s, stanceShiftZ + 0.06 * s)
                r = evalClearance(dxC, dyC, dzC, chp, csp)
                if r.score < curClear.score:
                    curClear = r
                    best = [dxC, dyC, dzC, chp, csp]
            crouchHipDx, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch = take(best, 5)
            evalClearance(crouchHipDx, crouchHipY, crouchHipDz, crouchHipPitch, crouchSpinePitch)
            pickGraspSwivel = curClear.sw
        if kneeSupport:
            # Re-settle front knee support hand after any crouch depth adjustment!
            supportSpec = solveKneeSupportHand(figure, out, work, frontFoot, supportHand)
            supportSpec = freeze_data(merge(supportSpec, quat=alignQ(baseLocalQuats[supportHand], supportSpec.quat),
                baseQuat=freeze_data(slice_of(baseLocalQuats[supportHand]))))

        # Measure exact rigid wrist-to-item transform in the REAL stage pose so `applyLowWork` moves `item` with 0 mm drift!
        stageGraspPose = clonePose(base)
        stageGraspPose.hips.dx = crouchHipDx
        stageGraspPose.hips.dy = crouchHipY
        stageGraspPose.hips.dz = crouchHipDz
        stageGraspPose.hips.pitch = crouchHipPitch
        stageGraspPose.spine.pitch = crouchSpinePitch
        if stageGraspPose.spineDistribution:
            stageGraspPose.spineDistribution.lumbar.pitch = crouchSpinePitch * 0.42
            stageGraspPose.spineDistribution.thoracic.pitch = crouchSpinePitch * 0.58
        localToStage(base.root, frontFootLocal[0], 0, frontFootLocal[2], stageGraspPose.feet[frontFoot].pos)
        localToStage(base.root, rearFootLocal[0], 0, rearFootLocal[2], stageGraspPose.feet[rearFoot].pos)
        stageGraspPose.feet[rearFoot].yaw = rYaw + rearYawLocal
        stageGraspPose.feet[rearFoot].pitch = rearHeelPitch
        stageGraspPose.feet[rearFoot].toeBend = rearHeelPitch
        stageGraspPose.hands[pickHand].pos = graspStagePos[:]
        stageGraspPose.hands[pickHand].quat = graspStageQuat[:]
        stageGraspPose.hands[pickHand].hold = 1
        stageGraspPose.hands[pickHand].roll = 0
        stageGraspPose.hands[pickHand].swivel = pickGraspSwivel
        stageGraspPose.hands[pickHand].shape = graspShape
        figure.applyPose(stageGraspPose)
        figure.root.updateMatrixWorld(True)

        # Compute rigid offset in `arm.end` local space!
        endNode = figure.arms[pickHand].end
        _m0.copy(endNode.matrixWorld).invert().multiply(item.matrixWorld)
        _m0.decompose(_v0, _q0, _v1)
        put(handToItemPos, 0, _v0.x)
        put(handToItemPos, 1, _v0.y)
        put(handToItemPos, 2, _v0.z)
        put(handToItemQuat, 0, _q0.x)
        put(handToItemQuat, 1, _q0.y)
        put(handToItemQuat, 2, _q0.z)
        put(handToItemQuat, 3, _q0.w)

        # Solve tucked-close-to-body position while still crouched — anchored to shifted stance so forearm never flips!
        itemHeight = max(0.06, (itemBox.max.y - itemBox.min.y) * itemScale.y)
        leanForwardZ = 0.22 * s * math.sin(crouchHipPitch + crouchSpinePitch)
        tuckPos = [stanceShiftX + sPick * max(0.285 * figure.build * s, 0.21 * s + itemRadius * 1.45),
            max(crouchHipY + 0.08 * s, itemHeight + 0.06 * s) if isTallHandle else crouchHipY - 0.11 * s,
            stanceShiftZ + max(0.40 * s, chestFrontZ + leanForwardZ + itemRadius + 0.18 * s)]
        work.hands[pickHand].pos = tuckPos[:]
        work.hands[pickHand].quat = slice_of(alignedGraspQ)
        tuckSwivel = solveLowSwivel(figure, out, work, pickHand, Obj(preferSwivel=pickGraspSwivel, targetAbd=20,
            maxAbd=44))
        ensureArmClear(figure, out, work, pickHand, sPick)
        put(work.hands[pickHand].pos, 2, max(work.hands[pickHand].pos[2], stanceShiftZ + chestFrontZ + leanForwardZ
            + itemRadius + 0.14 * s))
        pickTuckSpec = freeze_data(Obj(pos=freeze_data(slice_of(work.hands[pickHand].pos)), quat=alignedGraspQ,
            swivel=work.hands[pickHand].swivel))

        # Solve upright standing carry pose holding item cleanly clear of coat/chest (and wide overcoat forearm!).
        standWork = clonePose(canonBase)
        carryPos = [sPick * max(0.22 * figure.build * s, 0.17 * s + itemRadius * 1.20), standHipY + 0.065 * s,
            max(0.32 * s, chestFrontZ + itemRadius + 0.15 * s)]
        carryQ = alignQ(alignedGraspQ, alignedGraspQ)
        standWork.hands[pickHand].pos = carryPos[:]
        standWork.hands[pickHand].quat = slice_of(carryQ)
        standWork.hands[pickHand].hold = 1
        standWork.hands[pickHand].roll = 0
        standWork.hands[pickHand].shape = graspShape
        figure.applyPose(standWork)
        figure.root.updateMatrixWorld(True)
        out.update(None, Obj(unpressed=True))
        solveLowSwivel(figure, out, standWork, pickHand, Obj(preferSwivel=tuckSwivel, targetAbd=16, maxAbd=40))
        ensureArmClear(figure, out, standWork, pickHand, sPick)
        # Guarantee extra front clearance for the held item itself so item never touches the overcoat!
        put(standWork.hands[pickHand].pos, 2, max(standWork.hands[pickHand].pos[2],
            chestFrontZ + itemRadius + 0.075 * s))
        solveLowSwivel(figure, out, standWork, pickHand, Obj(preferSwivel=standWork.hands[pickHand].swivel,
            targetAbd=16, maxAbd=40))

        pickCarrySpec = freeze_data(Obj(pos=freeze_data(slice_of(standWork.hands[pickHand].pos)), quat=carryQ,
            swivel=standWork.hands[pickHand].swivel))

        if savedPose:
            figure.applyPose(savedPose)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)

    tFrontStepStart = stepDur
    tDescStart = max(0, stepDur + frontStepDur * 0.85)
    tDescEnd = tDescStart + descendDur
    tGraspEnd = tDescEnd + graspDur
    tTuckEnd = tGraspEnd + tuckDur
    tRiseStart = tGraspEnd + tuckDur * 0.88
    tRiseEnd = tRiseStart + riseDur
    tFrontReturnStart = tRiseEnd
    tStepBackStart = tFrontReturnStart + frontStepDur if hasFrontStep else max(tRiseStart,
        tRiseEnd - stepBackDur * 0.20)
    tStepBackEnd = tStepBackStart + stepBackDur
    duration = tStepBackEnd + holdCarryDur

    breathRate = 2 * math.pi * (0.24 + 0.04 * hash01(seed, 163))
    breathPhase = 2 * math.pi * hash01(seed, 167)

    def pose(t=undefined, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = None
        return poseFloorPickup(plan, t, outBuf)
    def apply(t, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = None
        return applyLowWork(plan, t, outBuf)
    plan = Obj(_kind="low_work", style="floor_pickup", figure=figure, base=clonePose(base), item=item,
        itemName=item.name if truthy(item.name) else "floor_item", hasAnchor=bool(gripAnchor), frontFoot=frontFoot,
        rearFoot=rearFoot, supportHand=supportHand, pickHand=pickHand, kneeSupport=kneeSupport, duration=duration,
        supportGap=default(get(supportSpec, "measuredGap"), None), timings=freeze_data(Obj(stepDur=stepDur,
        frontStepDur=frontStepDur, descendDur=descendDur, graspDur=graspDur, tuckDur=tuckDur, riseDur=riseDur,
        stepBackDur=stepBackDur, holdCarryDur=holdCarryDur, tFrontStepStart=tFrontStepStart, tDescStart=tDescStart,
        tDescEnd=tDescEnd, tGraspEnd=tGraspEnd, tTuckEnd=tTuckEnd, tRiseStart=tRiseStart, tRiseEnd=tRiseEnd,
        tFrontReturnStart=tFrontReturnStart, tStepBackStart=tStepBackStart, tStepBackEnd=tStepBackEnd)),
        stance=freeze_data(Obj(frontFootLocal=freeze_data(frontFootLocal), rearFootLocal=freeze_data(rearFootLocal),
        stanceShiftX=stanceShiftX, stanceShiftZ=stanceShiftZ, hasFrontStep=hasFrontStep, rearYawLocal=rearYawLocal,
        crouchHipY=crouchHipY, crouchHipDx=crouchHipDx, crouchHipDz=crouchHipDz, crouchHipPitch=crouchHipPitch,
        crouchSpinePitch=crouchSpinePitch, rearHeelPitch=rearHeelPitch, headYawTarget=clamp(math.atan2(itemLocal[0],
        max(0.25 * s, itemLocal[2])) * 0.45, -0.35, 0.35))), support=supportSpec,
        pick=freeze_data(Obj(graspPos=freeze_data(slice_of(graspLocalPos)), graspQuat=alignQ(baseLocalQuats[pickHand],
        graspLocalQuatQ.toArray()), baseQuat=freeze_data(slice_of(baseLocalQuats[pickHand])),
        graspSwivel=pickGraspSwivel, graspShape=graspShape, preGraspShape=preGraspShape,
        approachDir=freeze_data(approachDirLocal), isThinBail=isThinBail, tuck=pickTuckSpec, carry=pickCarrySpec)),
        itemRig=freeze_data(Obj(startPos=freeze_data([itemStartPos.x, itemStartPos.y, itemStartPos.z]),
        startQuat=freeze_data([itemStartQuat.x, itemStartQuat.y, itemStartQuat.z, itemStartQuat.w]),
        handToItemPos=freeze_data(handToItemPos), handToItemQuat=freeze_data(handToItemQuat))),
        breath=freeze_data(Obj(rate=breathRate, phase=breathPhase)), pose=pose, apply=apply)
    return freeze_data(plan)

def poseFloorPickup(planOrFigure, tOrBase=undefined, outOrOpts=undefined):
    """Evaluates a floor-pickup plan at time `t` (seconds)."""
    if tOrBase is undefined:
        tOrBase = 0
    if outOrOpts is undefined:
        outOrOpts = None
    plan = planOrFigure
    t = tOrBase
    out = outOrOpts

    if not plan or plan._kind != "low_work":
        src = parseArgs(planOrFigure, tOrBase, outOrOpts, "poseFloorPickup")
        base, opts = src.base, src.opts
        plan = planFloorPickup(planOrFigure, base, opts)
        t = clamp(opts.u, 0,
            1) * plan.duration if not nil(opts.u) else plan.timings.tGraspEnd if nil(opts.t) else opts.t
        out = opts.out or None

    if not is_finite(t):
        raise RangeError(f"poseFloorPickup: time t must be finite (got {text(t)})")
    pose = clonePoseInto(out, plan.base) if out else clonePose(plan.base)
    T0 = plan.timings
    st = plan.stance
    fig = plan.figure
    s = fig.dims.scale
    root = pose.root
    rYaw = root.yaw or 0

    if t <= 0:
        return pose

    # 1. Staggered approach step (rear foot first, then optional small front half-step for coat clearance) & clean return.
    stepIn = windowEase(t, 0, T0.stepDur)
    stepOut = windowEase(t, T0.tStepBackStart, T0.stepBackDur)
    wStep = clamp(stepIn * (1 - stepOut), 0, 1)

    fStepIn = windowEase(t, T0.tFrontStepStart, T0.frontStepDur) if st.hasFrontStep else 0
    fStepOut = windowEase(t, T0.tFrontReturnStart, T0.frontStepDur) if st.hasFrontStep else 0
    wFrontStep = clamp(fStepIn * (1 - fStepOut), 0, 1)

    bFrontLocal = stageToLocal(root, plan.base.feet[plan.frontFoot].pos[0], plan.base.feet[plan.frontFoot].pos[1],
        plan.base.feet[plan.frontFoot].pos[2], [0, 0, 0])
    fLiftIn = math.sin(math.pi * fStepIn) if fStepIn > 1e-4 and fStepIn < 1 - 1e-4 else 0
    fLiftOut = math.sin(math.pi * fStepOut) if fStepOut > 1e-4 and fStepOut < 1 - 1e-4 else 0
    frontLift = max(fLiftIn, fLiftOut) * 0.032 * s
    ff = pose.feet[plan.frontFoot]
    localToStage(root, lerp(bFrontLocal[0], st.frontFootLocal[0], wFrontStep), frontLift, lerp(bFrontLocal[2],
        st.frontFootLocal[2], wFrontStep), ff.pos)
    ff.planted = frontLift < 1e-4

    bRearLocal = stageToLocal(root, plan.base.feet[plan.rearFoot].pos[0], plan.base.feet[plan.rearFoot].pos[1],
        plan.base.feet[plan.rearFoot].pos[2], [0, 0, 0])
    liftIn = math.sin(math.pi * stepIn) if stepIn > 1e-4 and stepIn < 1 - 1e-4 else 0
    liftOut = math.sin(math.pi * stepOut) if stepOut > 1e-4 and stepOut < 1 - 1e-4 else 0
    stepLift = max(liftIn, liftOut) * 0.042 * s

    rf = pose.feet[plan.rearFoot]
    localToStage(root, lerp(bRearLocal[0], st.rearFootLocal[0], wStep), stepLift, lerp(bRearLocal[2],
        st.rearFootLocal[2], wStep), rf.pos)
    rf.yaw = lerp(plan.base.feet[plan.rearFoot].yaw or rYaw, rYaw + st.rearYawLocal, wStep)
    rf.planted = stepLift < 1e-4

    # 2. Crouch descent & smooth rise.
    wDown = windowEase(t, T0.tDescStart, T0.descendDur)
    wUp = windowEase(t, T0.tRiseStart, T0.riseDur)
    wCrouch = clamp(wDown * (1 - wUp), 0, 1)
    wTrunkDown = windowEase(t, T0.tDescStart, T0.descendDur)
    wTrunkUp = windowEase(t, T0.tRiseStart + T0.riseDur * 0.16, T0.riseDur * 0.84)
    wTrunk = clamp(wTrunkDown * (1 - wTrunkUp), 0, 1)

    heelW = s5(clamp((wCrouch - 0.12) / 0.88, 0, 1))
    rf.pitch = st.rearHeelPitch * heelW
    rf.toeBend = rf.pitch

    carryEnv = windowEase(t, T0.tRiseEnd - 0.2, 0.4)
    breath = carryEnv * math.sin(plan.breath.rate * t + plan.breath.phase)

    stepHipDx = st.stanceShiftX * 0.5 * (wStep + wFrontStep)
    stepHipDz = (st.rearFootLocal[2] - st.stanceShiftZ) * 0.42 * wStep + st.stanceShiftZ * 0.5 * (wStep + wFrontStep)
    stepHipDrop = 0.022 * s * max(wStep, wFrontStep) * (1 - wCrouch)
    pose.hips.dx = lerp((plan.base.hips.dx or 0) + stepHipDx, st.crouchHipDx, wCrouch)
    pose.hips.dy = lerp(plan.base.hips.dy - stepHipDrop, st.crouchHipY, wCrouch) + 0.002 * s * breath
    pose.hips.dz = lerp(stepHipDz, st.crouchHipDz, wCrouch)
    ensureLegsGrounded(pose, fig, max(wStep, wFrontStep))
    pose.hips.pitch = lerp(plan.base.hips.pitch or 0, st.crouchHipPitch, wTrunk)
    spPitch = lerp(plan.base.spine.pitch or 0, st.crouchSpinePitch, wTrunk)
    spDelta = spPitch - (plan.base.spine.pitch or 0)
    pose.spine.pitch = spPitch
    if pose.spineDistribution:
        pose.spineDistribution.lumbar.pitch += spDelta * 0.42
        pose.spineDistribution.thoracic.pitch += spDelta * 0.58
    pose.chestLift = (pose.chestLift or 0) + 0.002 * s * breath
    pose.head.pitch = lerp(plan.base.head.pitch or 0, 0.36, wTrunk) + 0.06 * carryEnv
    pose.head.yaw = lerp(plan.base.head.yaw or 0, st.headYawTarget, wTrunk)

    # 3. Support hand on front knee during crouch & mid-rise.
    if plan.kneeSupport and plan.support:
        sup = plan.support
        h_2 = pose.hands[plan.supportHand]
        bh_2 = plan.base.hands[plan.supportHand]
        side = 1 if plan.supportHand else -1
        wSup = clamp(windowEase(t, T0.tDescStart + T0.descendDur * 0.10, T0.descendDur * 0.90) * (1 - windowEase(t,
            T0.tRiseStart + T0.riseDur * 0.10, T0.riseDur * 0.82)), 0, 1)
        wStepAny = max(wStep, wFrontStep)
        stepArmClear = side * 0.042 * s * wStepAny
        if wSup > 1e-9:
            ljFront = legJoints(fig, pose, plan.frontFoot, _legBuf)
            fkLocal = stageToLocal(root, ljFront.knee[0], ljFront.knee[1], ljFront.knee[2], [0, 0, 0])
            bLocal_2 = stageToLocal(root, bh_2.pos[0], bh_2.pos[1], bh_2.pos[2], [0, 0, 0])
            sArc = math.sin(math.pi * wSup)
            arc = sArc * sArc
            midLift = math.sin(math.pi * wCrouch) ** 2
            lx = lerp(bLocal_2[0] + stepHipDx + stepArmClear, fkLocal[0] + sup.kneeLocalOff[0],
                wSup) + side * (0.075 * arc + 0.025 * midLift) * s
            ly = lerp(bLocal_2[1], fkLocal[1] + sup.kneeLocalOff[1], wSup) + (0.048 * arc + 0.022 * midLift) * s
            lz = lerp(bLocal_2[2] + stepHipDz, fkLocal[2] + sup.kneeLocalOff[2],
                wSup) + (0.068 * arc + 0.022 * midLift) * s
            localToStage(root, lx, ly, lz, h_2.pos)
            h_2.swivel = lerp(bh_2.swivel or 0, sup.swivel, wSup)
            h_2.roll = lerp(bh_2.roll or 0, 0, wSup)
            _q0.fromArray(sup.baseQuat)
            _q1.fromArray(sup.quat)
            _q0.slerp(_q1, wSup).normalize()
            if not truthy(h_2.quat):
                h_2.quat = [0, 0, 0, 1]
            localQuatToStage(rYaw, _q0, h_2.quat)
            h_2.hold = wSup
            h_2.shape = blendHandShape(resolveHandShape(bh_2.shape), sup.shape, wSup)
        elif wStepAny > 1e-6:
            bLocal_2 = stageToLocal(root, bh_2.pos[0], bh_2.pos[1], bh_2.pos[2], [0, 0, 0])
            localToStage(root, bLocal_2[0] + stepHipDx + stepArmClear, bLocal_2[1], bLocal_2[2] + stepHipDz, h_2.pos)

    # 4. Picking hand: reach -> open pre-grasp -> close onto anchor -> tuck close -> rise to carry.
    pk = plan.pick
    h = pose.hands[plan.pickHand]
    bh = plan.base.hands[plan.pickHand]
    bLocal = stageToLocal(root, bh.pos[0], bh.pos[1], bh.pos[2], [0, 0, 0])

    wReach = windowEase(t, T0.tDescStart + T0.descendDur * 0.12, T0.descendDur * 0.88)
    wClose = windowEase(t, T0.tDescEnd, T0.graspDur)
    wTuck = windowEase(t, T0.tGraspEnd, T0.tuckDur)
    wCarry = windowEase(t, T0.tRiseStart, T0.riseDur)

    lPos = [0, 0, 0]
    swivel = bh.swivel or 0
    holdW = 0

    sPick = 1 if plan.pickHand else -1
    bLocal[0] += sPick * 0.024 * s * wStep * (1 - wReach)

    if t <= T0.tGraspEnd:
        # Approach cleanly along outward palm-normal:
        # - curved top bail: seat open hand down onto bail BEFORE fingers curl underneath
        # - vertical cylinder (bottle): curl fingers smoothly around glass AS the palm seats
        sArc = math.sin(math.pi * wReach)
        wSlideIn = windowEase(t, T0.tDescEnd, T0.graspDur * 0.36) if get(pk, "isThinBail") else windowEase(t,
            T0.tDescEnd + T0.graspDur * 0.08, T0.graspDur * 0.72)
        standoff = 0.072 * s * wReach * (1 - wSlideIn) + 0.048 * s * sArc * sArc
        outArc = 0.075 if get(pk, "isThinBail") else 0.135
        put(lPos, 0, lerp(bLocal[0] + stepHipDx, pk.graspPos[0], wReach) + (pk.approachDir[0] * standoff + sPick
            * outArc * s * sArc * sArc))
        put(lPos, 1, lerp(bLocal[1], pk.graspPos[1], wReach) + pk.approachDir[1] * standoff + (0 if get(pk,
            "isThinBail") else 0.045 * s * sArc * sArc))
        put(lPos, 2, lerp(bLocal[2] + stepHipDz, pk.graspPos[2], wReach) + pk.approachDir[2] * standoff)
        swivel = lerp(bh.swivel or 0, pk.graspSwivel, wReach)
        holdW = s5(clamp(wReach / 0.15, 0, 1))
        _q0.fromArray(pk.baseQuat)
        _q1.fromArray(pk.graspQuat)
        _q0.slerp(_q1, wReach).normalize()
        # Smoothly open into matched-contact pre-grasp on approach, then close gently onto anchor!
        preW = windowEase(t, T0.tDescStart + T0.descendDur * 0.18, T0.descendDur * 0.52)
        openShape = blendHandShape(resolveHandShape(bh.shape), pk.preGraspShape, preW)
        closeW = windowEase(t, T0.tDescEnd + T0.graspDur * 0.24, T0.graspDur * 0.76) if get(pk,
            "isThinBail") else windowEase(t, T0.tDescEnd + T0.graspDur * 0.04, T0.graspDur * 0.78)
        h.shape = blendHandShape(openShape, pk.graspShape, closeW)
    else:
        # Lift close to body (tuck), then rise smoothly into upright carry pose!
        tx = lerp(pk.graspPos[0], pk.tuck.pos[0], wTuck)
        ty = lerp(pk.graspPos[1], pk.tuck.pos[1], wTuck)
        tz = lerp(pk.graspPos[2], pk.tuck.pos[2], wTuck)
        put(lPos, 0, lerp(tx, pk.carry.pos[0] + stepHipDx, wCarry))
        put(lPos, 1, lerp(ty, pk.carry.pos[1], wCarry) + 0.002 * s * breath)
        put(lPos, 2, lerp(tz, pk.carry.pos[2] + stepHipDz, wCarry))
        swTuck = lerp(pk.graspSwivel, pk.tuck.swivel, wTuck)
        swivel = lerp(swTuck, pk.carry.swivel, wCarry)
        holdW = 1
        _q0.fromArray(pk.graspQuat)
        _q1.fromArray(pk.carry.quat)
        _q0.slerp(_q1, wCarry).normalize()
        h.shape = pk.graspShape

    localToStage(root, lPos[0], lPos[1], lPos[2], h.pos)
    h.swivel = swivel
    h.roll = lerp(bh.roll or 0, 0, holdW)
    if holdW > 1e-9:
        if not truthy(h.quat):
            h.quat = [0, 0, 0, 1]
        localQuatToStage(rYaw, _q0, h.quat)
        h.hold = holdW

    # Mark prop as held once hand seats into the contact shell so `auditBodies({ things: true })` applies `handHeld`.
    gripOnFrac = 0.35 if get(pk, "isThinBail") else 0.12
    if t >= T0.tDescEnd + T0.graspDur * gripOnFrac:
        h.grip = Obj(hand=plan.pickHand, target=plan.itemName, active=True)
    else:
        h.grip = None

    return pose

# ── 4. Unified Apply Helper (updates figure + held item deterministically!) ──
def applyLowWork(planOrFigure, tOrBase=undefined, outOrOpts=undefined):
    """Evaluates and applies any `low_work` plan (`crouch`, `inspect_floor`, `kneel`, `floor_pickup`)
    to its figure — and for `floor_pickup`, updates the picked `item` transform deterministically
    (100% bit-exact seek-safe in any frame order).
    """
    if tOrBase is undefined:
        tOrBase = 0
    if outOrOpts is undefined:
        outOrOpts = None
    plan = planOrFigure
    t = tOrBase
    out = outOrOpts

    if not plan or plan._kind != "low_work":
        src = parseArgs(planOrFigure, tOrBase, outOrOpts, "applyLowWork")
        base, opts = src.base, src.opts
        style = ("floor_pickup" if opts.item else "crouch") if nil(opts.style) else opts.style
        if style == "kneel":
            plan = planKneel(planOrFigure, base, opts)
        elif style == "floor_pickup":
            plan = planFloorPickup(planOrFigure, base, opts)
        else:
            plan = planCrouch(planOrFigure, base, opts)
        t = (clamp(opts.u, 0, 1) * plan.duration if not nil(opts.u) else plan.duration * 0.5) if nil(opts.t) else opts.t
        out = opts.out or None

    pose = undefined
    if plan.style == "kneel":
        pose = poseKneel(plan, t, out)
    elif plan.style == "floor_pickup":
        pose = poseFloorPickup(plan, t, out)
    else:
        pose = poseCrouch(plan, t, out)

    fig = plan.figure
    fig.applyPose(pose)

    # For floor_pickup, place `item` deterministically on floor before lift, or rigidly in the picking hand after lift!
    if plan.style == "floor_pickup" and plan.item:
        item = plan.item
        ir = plan.itemRig
        liftStart = plan.timings.tGraspEnd
        if t <= liftStart:
            item.position.set(ir.startPos[0], ir.startPos[1], ir.startPos[2])
            item.quaternion.set(ir.startQuat[0], ir.startQuat[1], ir.startQuat[2], ir.startQuat[3])
        else:
            fig.root.updateWorldMatrix(True, True)
            endNode = fig.arms[plan.pickHand].end
            _m0.compose(_v0.set(ir.handToItemPos[0], ir.handToItemPos[1], ir.handToItemPos[2]),
                _q0.set(ir.handToItemQuat[0], ir.handToItemQuat[1], ir.handToItemQuat[2], ir.handToItemQuat[3]),
                _v1.set(1, 1, 1))
            _m1.multiplyMatrices(endNode.matrixWorld, _m0)
            if item.parent:
                item.parent.updateWorldMatrix(True, False)
                _invParent.copy(item.parent.matrixWorld).invert()
                _m1.premultiply(_invParent)
            _m1.decompose(_v2, _q1, _v3)
            item.position.copy(_v2)
            item.quaternion.copy(_q1)
        item.updateMatrix()
        item.updateWorldMatrix(True, True)

    return pose

ARM_POSTURE_LIMITS
