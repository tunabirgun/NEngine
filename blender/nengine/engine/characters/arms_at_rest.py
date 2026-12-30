# SPDX-License-Identifier: MIT
# Translated from src/characters/arms_at_rest.js. Do not edit.
"""NEngine Arms-at-Rest Postures (`crossed`, `behind_back`, `pockets`, `hips`)

Frame-pure, seek-safe resting arm postures calibrated to natural timing:
  - `crossed`: staggered two-stage fold (`~0.42–0.48 s` arm lead stagger, `~1.48 s` total fold,
    `+0.55 s` gentle shoulder settle; outer arm peels off `~0.17 s` first on uncross), outer hand
    resting cleanly on opposite upper arm, inner hand tucked inside opposite elbow crease, elbows
    close to ribs — measured directly against `bodyOutlineOf(figure)` across shirt, jacket, and
    heavy overcoat.
  - `behind_back`: contemplative lumbar/sacral clasp with gently drawn-back shoulders, hands
    meeting cleanly behind the lower back/coat tail with zero garment penetration.
  - `pockets`: hands tucked cleanly at the side trouser/coat pocket openings with relaxed elbows.
  - `hips`: hands resting on the waist/iliac crest, fingers angled forward-down, thumbs back,
    elbows angled naturally outward-back within `ARM_POSTURE_LIMITS`.

Pure CPU, zero per-frame heap allocations when an `out` pose buffer is supplied, bit-exact
across forward, reverse, and shuffled seek orders, compatible with both `'standard'` and
`'relaxed'` arm postures.
"""
import math
from ..js import (Float64Array, JsTypeError, Obj, RangeError, Regex, default, div, fields, freeze_data, get, has_own,
    irange, is_finite, join, keys, merge, nil, power, put, slice_of, text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, lerp, DEG, hash01
from .figures import RIG, blendHandShape, clonePose, resolveHandShape
from .pose_schema import createPoseBuffer, clonePoseInto
from .body_outline import bodyOutlineOf, armDepth, registerApplyPose
from .clothing import SLEEVE, tubeWidthAt, restClothes, handSpheresOf
from .hand_model import createHandPose, clearThumb, HAND_FORM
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

# Canonical resting arm styles and their real-life calibrated default timings (seconds).
ARMS_AT_REST_STYLES = freeze_data(Obj(crossed=freeze_data(Obj(enter=1.80, stagger=0.44, settle=0.55, hold=3.0,
    release=1.72, releaseStagger=0.24, breathAmp=1.0)), behind_back=freeze_data(Obj(enter=1.66, stagger=0.14,
    settle=0.35, hold=3.0, release=1.72, releaseStagger=0.12, breathAmp=0.85)), pockets=freeze_data(Obj(enter=1.15,
    stagger=0.10, settle=0.25, hold=3.0, release=1.08, releaseStagger=0.08, breathAmp=0.90)),
    hips=freeze_data(Obj(enter=1.12, stagger=0.10, settle=0.25, hold=3.0, release=1.06, releaseStagger=0.08,
    breathAmp=0.90))))

# Pre-built anatomically clean articulated hand shapes (every one passes clearThumb & digitDigit <= 2 mm).
def makeCleanPose(spec):
    p = createHandPose(spec)
    j = Float64Array(p.joints)
    clearThumb(j, HAND_FORM)
    return freeze_data(merge(p, joints=j))

REST_HAND_SHAPES = freeze_data(Obj(
# Outer hand resting gently over opposite upper arm/bicep (softly curved fingers, relaxed thumb).
crossedOuter=makeCleanPose(Obj(thumb=[12, 18, 12, 16], index=[22, 24, 12, 2], middle=[25, 26, 14, 0], ring=[28, 26, 14,
    2], little=[30, 24, 14, 4], arch=8, contact=[0, -0.020, 0.060])), 
# Inner hand tucked softly inside opposite elbow crease (slightly curled fingers, compact thumb).
crossedInner=makeCleanPose(Obj(thumb=[14, 16, 14, 18], index=[30, 34, 16, 1], middle=[34, 36, 18, 0], ring=[36, 36, 18,
    1], little=[38, 32, 16, 3], arch=10, contact=[0, -0.020, 0.058])), 
# Hands loosely clasped behind lumbar/sacrum.
behindClasp=makeCleanPose(Obj(thumb=[14, 18, 14, 18], index=[32, 36, 18, 2], middle=[36, 38, 20, 0], ring=[38, 38, 20,
    2], little=[40, 34, 18, 3], arch=10, contact=[0, -0.020, 0.060])), 
# Hand resting neatly at side trouser/coat pocket opening (fingers softly tucked, thumb eased).
pocketTuck=makeCleanPose(Obj(thumb=[8, 20, 8, 12], index=[24, 28, 14, 1], middle=[28, 30, 16, 0], ring=[30, 30, 16, 1],
    little=[32, 28, 14, 2], arch=8, contact=[0, -0.019, 0.058])), 
# Hand cupping the iliac crest / waist (fingers forward-down, thumb abducted gently back).
hipCup=makeCleanPose(Obj(thumb=[4, 24, 8, 10], index=[18, 22, 10, 2], middle=[20, 24, 12, 0], ring=[22, 24, 12, 2],
    little=[25, 22, 10, 4], arch=7, contact=[0, -0.019, 0.058]))))

# Scratch buffers (zero per-frame GC).
_v0 = V()
_v1 = V()
_v2 = V()
_v3 = V()
_v4 = V()
_v5 = V()
_vS0 = V()
_vE0 = V()
_vW0 = V()
_vS1 = V()
_vE1 = V()
_vW1 = V()
_q0 = Q()
_q1 = Q()
_q2 = Q()
_m0 = M4()
_posture = Obj()
_spotsA = Float64Array(64 * 4)
_spotsB = Float64Array(64 * 4)

def s5(u, *_):
    """C² quintic minimum-jerk ease from 0 to 1."""
    x = clamp(u, 0, 1)
    return x * x * x * (10 + x * (6 * x - 15))

def windowEase(t, start, dur):
    if not dur > 1e-9:
        return 1 if t >= start else 0
    return s5(div(t - start, dur))

def segSegDistSq(p0x, p0y, p0z, p1x, p1y, p1z, q0x, q0y, q0z, q1x, q1y, q1z):
    """Squared distance between two 3D segments P0->P1 and Q0->Q1."""
    ux = p1x - p0x
    uy = p1y - p0y
    uz = p1z - p0z
    vx = q1x - q0x
    vy = q1y - q0y
    vz = q1z - q0z
    wx = p0x - q0x
    wy = p0y - q0y
    wz = p0z - q0z
    a = ux * ux + uy * uy + uz * uz
    b = ux * vx + uy * vy + uz * vz
    c = vx * vx + vy * vy + vz * vz
    d = ux * wx + uy * wy + uz * wz
    e = vx * wx + vy * wy + vz * wz
    D = a * c - b * b
    sc = undefined
    sN = undefined
    sD = D
    tc = undefined
    tN = undefined
    tD = D
    if D < 1e-12:
        sN = 0
        sD = 1
        tN = e
        tD = c
    else:
        sN = b * e - c * d
        tN = a * e - b * d
        if sN < 0:
            sN = 0
            tN = e
            tD = c
        elif sN > sD:
            sN = sD
            tN = e + b
            tD = c
    if tN < 0:
        tN = 0
        if -d < 0:
            sN = 0
        elif -d > a:
            sN = sD
        else:
            sN = -d
            sD = a
    elif tN > tD:
        tN = tD
        if -d + b < 0:
            sN = 0
        elif -d + b > a:
            sN = sD
        else:
            sN = -d + b
            sD = a
    sc = 0 if abs(sN) < 1e-12 else div(sN, sD)
    tc = 0 if abs(tN) < 1e-12 else div(tN, tD)
    rx = wx + sc * ux - tc * vx
    ry = wy + sc * uy - tc * vy
    rz = wz + sc * uz - tc * vz
    return rx * rx + ry * ry + rz * rz

def localToStage(root, lx, ly, lz, out):
    """Transforms a figure-local offset `(lx, ly, lz)` (relative to root origin, rotated by root.yaw) into stage coords."""
    yaw = root.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    out[0] = root.x + lx * cs + lz * sn
    out[1] = (root.y if truthy(root.y) else 0) + ly
    out[2] = root.z - lx * sn + lz * cs
    return out

def stageToLocal(root, sx, sy=undefined, sz=undefined, out=undefined):
    """Transforms a stage point into figure-local coordinates `(lx, ly, lz)`."""
    yaw = root.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    dx = sx - root.x
    dz = sz - root.z
    out[0] = dx * cs - dz * sn
    out[1] = sy - (root.y if truthy(root.y) else 0)
    out[2] = dx * sn + dz * cs
    return out

def localDirToStage(root=undefined, dx=undefined, dy=undefined, dz=undefined, out=undefined, *_):
    """Converts a root-local direction `(dx, dy, dz)` to stage space."""
    yaw = root.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    return out.set(dx * cs + dz * sn, dy, -dx * sn + dz * cs)

def makeLocalHandQuat(fwd, palmOut, outQ):
    """Constructs a canonical hand quaternion in figure-local space from finger direction `fwd` (+Z) and palm normal `palmOut` (-Y)."""
    _v2.copy(fwd).normalize()
    # Hand +Y is back of hand (-palmOut).
    _v1.copy(palmOut).negate()
    _v1.addScaledVector(_v2, -_v1.dot(_v2))
    if _v1.lengthSq() < 1e-8:
        _v1.set(0, 1, 0).addScaledVector(_v2, -_v2.y)
    _v1.normalize()
    _v0.crossVectors(_v1, _v2).normalize()
    _v1.crossVectors(_v2, _v0).normalize()
    return outQ.setFromRotationMatrix(_m0.makeBasis(_v0, _v1, _v2))

def localQuatToStage(rootYaw, localQ, outArr):
    """Rotates a figure-local quaternion into stage space by `root.yaw`."""
    _q1.setFromAxisAngle(_v5.set(0, 1, 0), rootYaw or 0).multiply(localQ).normalize()
    outArr[0] = _q1.x
    outArr[1] = _q1.y
    outArr[2] = _q1.z
    outArr[3] = _q1.w
    return outArr

def measureDressedTorso(figure, out, hipY):
    """Measures dressed front/back/side surface of `figure` via `bodyOutlineOf` in figure-local space (at canonical root=0)."""
    s = figure.dims.scale
    parentMat = figure.root.parent.matrixWorld if figure.root.parent else None
    def probeDepth(lx, ly, lz, r=undefined):
        if r is undefined:
            r = 0.002 * s
        if parentMat:
            _v0.set(lx, ly, lz).applyMatrix4(parentMat)
            return out.depthXYZ(_v0.x, _v0.y, _v0.z, r)
        return out.depthXYZ(lx, ly, lz, r)

    # Scan front chest/coat surface across sternum height (`hipY + 0.14..0.30 * s`) and x in `[-0.14..+0.14] * s`.
    chestFrontZ = 0.11 * s
    for ly in [hipY + 0.15 * s, hipY + 0.21 * s, hipY + 0.27 * s]:
        for lx in [-0.11 * s, -0.05 * s, 0, 0.05 * s, 0.11 * s]:
            z = 0.32 * s
            while z >= 0.06 * s:
                if probeDepth(lx, ly, z, 0.003 * s) > 0:
                    if z > chestFrontZ:
                        chestFrontZ = z
                    break
                z -= 0.003 * s

    # Scan back lumbar/coat surface across sacrum height (`hipY - 0.10..+0.08 * s`).
    backZ = -0.11 * s
    for ly in [hipY - 0.09 * s, hipY - 0.03 * s, hipY + 0.03 * s, hipY + 0.08 * s]:
        for lx in [-0.11 * s, -0.05 * s, 0, 0.05 * s, 0.11 * s]:
            z = -0.32 * s
            while z <= -0.06 * s:
                if probeDepth(lx, ly, z, 0.003 * s) > 0:
                    if z < backZ:
                        backZ = z
                    break
                z += 0.003 * s

    # Scan side waist surface (`hipY + 0.05..0.10 * s`, `z = 0.0..0.04 * s`) and side pocket surface (`hipY - 0.10..-0.05 * s`, `z = 0.02..0.07 * s`).
    waistX = 0.14 * figure.build * s
    for ly in [hipY + 0.05 * s, hipY + 0.08 * s, hipY + 0.11 * s]:
        for lz in [-0.01 * s, 0.02 * s, 0.05 * s]:
            x = 0.34 * s
            while x >= 0.10 * s:
                if probeDepth(x, ly, lz, 0.003 * s) > 0:
                    if x > waistX:
                        waistX = x
                    break
                x -= 0.003 * s

    hipPocketX = 0.16 * figure.build * s
    for ly in [hipY - 0.12 * s, hipY - 0.08 * s, hipY - 0.04 * s]:
        for lz in [0.01 * s, 0.04 * s, 0.07 * s]:
            x = 0.36 * s
            while x >= 0.10 * s:
                if probeDepth(x, ly, lz, 0.003 * s) > 0:
                    if x > hipPocketX:
                        hipPocketX = x
                    break
                x -= 0.003 * s

    # Chest half-width at ribcage height (`hipY + 0.16..0.24 * s`).
    ribX = 0.15 * figure.build * s
    for ly in [hipY + 0.15 * s, hipY + 0.21 * s]:
        for lz in [-0.02 * s, 0.02 * s, 0.06 * s]:
            x = 0.34 * s
            while x >= 0.10 * s:
                if probeDepth(x, ly, lz, 0.003 * s) > 0:
                    if x > ribX:
                        ribX = x
                    break
                x -= 0.003 * s

    return Obj(chestFrontZ=chestFrontZ, backZ=backZ, waistX=waistX, hipPocketX=hipPocketX, ribX=ribX)

def measureArmToArmOverlap(figure, out):
    """Measures maximum overlap (>0) between left and right arms/hands (sleeves + palms + digits)."""
    s = figure.dims.scale
    a0 = figure.arms[0]
    a1 = figure.arms[1]
    a0.start.getWorldPosition(_vS0)
    a0.joint.getWorldPosition(_vE0)
    a0.end.getWorldPosition(_vW0)
    a1.start.getWorldPosition(_vS1)
    a1.joint.getWorldPosition(_vE1)
    a1.end.getWorldPosition(_vW1)

    upR0 = out.upperArmR[0]
    loR0 = out.forearmR[0]
    upR1 = out.upperArmR[1]
    loR1 = out.forearmR[1]
    rFore0 = loR0[1] * s
    rFore1 = loR1[1] * s
    rUp0 = upR0[1] * s
    rUp1 = upR1[1] * s

    worst = -math.inf
    def checkSeg(ax, ay, az, bx, by, bz, ra, cx, cy, cz, dx, dy, dz, rb):
        nonlocal worst
        d = math.sqrt(segSegDistSq(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz))
        pen = ra + rb - d
        if pen > worst:
            worst = pen

    # Forearm vs Forearm, Forearm vs Opposite Upperarm
    checkSeg(_vE0.x, _vE0.y, _vE0.z, _vW0.x, _vW0.y, _vW0.z, rFore0, _vE1.x, _vE1.y, _vE1.z, _vW1.x, _vW1.y, _vW1.z,
        rFore1)
    checkSeg(_vE0.x, _vE0.y, _vE0.z, _vW0.x, _vW0.y, _vW0.z, rFore0, _vS1.x, _vS1.y, _vS1.z, _vE1.x, _vE1.y, _vE1.z,
        rUp1)
    checkSeg(_vE1.x, _vE1.y, _vE1.z, _vW1.x, _vW1.y, _vW1.z, rFore1, _vS0.x, _vS0.y, _vS0.z, _vE0.x, _vE0.y, _vE0.z,
        rUp0)

    # Hand spheres of each hand against opposite arm segments and opposite hand spheres.
    nA = handSpheresOf(figure, 0, None, _spotsA, 0, s, 0.002)
    nB = handSpheresOf(figure, 1, None, _spotsB, 0, s, 0.002)

    for i in irange(nA):
        o = i * 4
        x = _spotsA[o]
        y = _spotsA[o + 1]
        z = _spotsA[o + 2]
        r = _spotsA[o + 3]
        checkSeg(x, y, z, x, y, z, r, _vS1.x, _vS1.y, _vS1.z, _vE1.x, _vE1.y, _vE1.z, rUp1)
        checkSeg(x, y, z, x, y, z, r, _vE1.x, _vE1.y, _vE1.z, _vW1.x, _vW1.y, _vW1.z, rFore1)
        for j in irange(nB):
            q = j * 4
            d = math.hypot(x - _spotsB[q], y - _spotsB[q + 1], z - _spotsB[q + 2])
            pen = r + _spotsB[q + 3] - d
            if pen > worst:
                worst = pen
    for j in irange(nB):
        q = j * 4
        x = _spotsB[q]
        y = _spotsB[q + 1]
        z = _spotsB[q + 2]
        r = _spotsB[q + 3]
        checkSeg(x, y, z, x, y, z, r, _vS0.x, _vS0.y, _vS0.z, _vE0.x, _vE0.y, _vE0.z, rUp0)
        checkSeg(x, y, z, x, y, z, r, _vE0.x, _vE0.y, _vE0.z, _vW0.x, _vW0.y, _vW0.z, rFore0)
    return worst

def solveBestSwivel(figure, out, work, hand, opts=undefined):
    """Searches the cleanest `swivel` for arm `hand` on canonical `work` pose respecting `ARM_POSTURE_LIMITS` and dressed `out`."""
    preferSwivel, targetAbd, maxAbd, targetBehind, maxBehind, maxDelta, from06 = fields(opts, preferSwivel=None,
        targetAbd=16, maxAbd=42, targetBehind=0.05, maxBehind=0.21, maxDelta=0.72, from06=True)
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
        dTrunk = armDepth(figure, hand, Obj(outline=out, includeHand=True, from06=from06, signed=True, skipUpdate=True))
        overTrunk = max(0, dTrunk + 0.003 * s)
        overAbd = max(0, _posture.abduction - maxAbd)
        overExt = max(0, _posture.extension - 46)
        overFlex = max(0, _posture.flexion - 66)
        overBeh = max(0, _posture.behind - maxBehind)
        overInside = max(0, _posture.inside + 0.006)
        insideOut = 1 if _posture.drawnIn > 0.38 and _posture.goesOut > 0.18 else 0
        elbowLevel = _posture.level + 0.065 if _posture.level > -0.065 and _posture.raised < 0.03 else 0
        resid = max(0, figure.state.hands[hand].residual - 0.003)
        cost = overTrunk * 2400 + overInside * 1500 + insideOut * 900 + elbowLevel * 600 + overAbd * 25 + overExt * 25 + overFlex * 35 + overBeh * 400 + resid * 600 + abs(_posture.abduction
            - targetAbd) * 0.18 + abs(_posture.behind - targetBehind) * 12 + abs(sw - baseSw) * 0.45
        if cost < bestCost:
            bestCost = cost
            bestSw = sw
        return cost

    # Stay within a continuous swivel corridor around `baseSw` so transitions never flip the elbow across the arm!
    lo = max(-1.45, baseSw - maxDelta)
    hi = min(1.25, baseSw + maxDelta)
    sw = lo
    while sw <= hi + 1e-6:
        evalSw(sw)
        sw += 0.08
    center = bestSw
    sw = max(lo, center - 0.08)
    while sw <= min(hi, center + 0.08) + 1e-6:
        evalSw(sw)
        sw += 0.015
    work.hands[hand].swivel = bestSw
    figure.applyPose(work)
    figure.root.updateMatrixWorld(True)
    return bestSw

def parsePlanArgs(figure, baseOrOpts, maybeOpts):
    if not get(figure, "root") or not isinstance(figure.arms, list):
        raise JsTypeError("planArmsAtRest: expected a figure from createFigure()")
    base = opts = undefined
    if baseOrOpts and truthy(baseOrOpts.root) and baseOrOpts.hips and isinstance(baseOrOpts.hands, list):
        base = baseOrOpts
        opts = maybeOpts or Obj()
    else:
        opts = baseOrOpts or Obj()
        base = (opts.base if truthy(opts.base) else figure.pose) or figure.restPose(Obj(x=figure.root.position.x,
            y=figure.root.position.y, z=figure.root.position.z, yaw=figure.root.rotation.y))
    return Obj(base=base, opts=opts)

def planArmsAtRest(figure, baseOrOpts=undefined, maybeOpts=undefined):
    """Plans a dressed-body-cleared, real-life-timed resting arm posture (`crossed`, `behind_back`,
    `pockets`, `hips`) for `figure` over `base`.

    Accepts `(figure, base, opts)` or `(figure, opts)`.
    """
    if baseOrOpts is undefined:
        baseOrOpts = Obj()
    if maybeOpts is undefined:
        maybeOpts = None
    src = parsePlanArgs(figure, baseOrOpts, maybeOpts)
    base, opts = src.base, src.opts
    style = default(opts.style, "crossed")
    if not has_own(ARMS_AT_REST_STYLES, style):
        raise RangeError(f"planArmsAtRest: unknown style \"{text(style)}\" (expected {join(keys(ARMS_AT_REST_STYLES), ", ")})")
    spec = ARMS_AT_REST_STYLES[style]
    seed = default(figure.name if nil(opts.seed) else opts.seed, 1)
    leadSide = opts.leadSide if opts.leadSide == "left" or opts.leadSide == "right" else ("left" if hash01(seed,
        41) < 0.5 else "right") if opts.leadSide == "auto" else "left"
    leadIdx = 1 if leadSide == "left" else 0
    overIdx = 1 - leadIdx

    enter = spec.enter if nil(opts.enter) else opts.enter
    stagger = clamp(spec.stagger if nil(opts.stagger) else opts.stagger, 0, enter * 0.55)
    settle = spec.settle if nil(opts.settle) else opts.settle
    hold = spec.hold if nil(opts.hold) else opts.hold
    returnToRest = opts.returnToRest is not False
    release = (spec.release if nil(opts.release) else opts.release) if returnToRest else 0
    releaseStagger = clamp(spec.releaseStagger if nil(opts.releaseStagger) else opts.releaseStagger, 0,
        release * 0.45) if returnToRest else 0
    breathAmp = spec.breathAmp if nil(opts.breathAmp) else opts.breathAmp

    for k, v in [["enter", enter], ["hold", hold], ["release", release], ["settle", settle]]:
        if not is_finite(v) or v < 0:
            raise RangeError(f"planArmsAtRest: {text(k)} must be a non-negative finite number")
    if not enter > 0:
        raise RangeError("planArmsAtRest: enter must be > 0")

    duration = enter + settle + hold + release
    s = figure.dims.scale
    build = figure.build
    out = bodyOutlineOf(figure)
    savedPose = clonePose(figure.pose) if figure.pose else None

    # Canonical local-frame pose (root at origin, yaw 0) for invariant dressed-body measurement.
    canonBase = clonePose(base)
    rYaw = base.root.yaw or 0
    canonBase.root = Obj(x=0, y=0, z=0, yaw=0)
    for i in range(2):
        stageToLocal(base.root, base.feet[i].pos[0], base.feet[i].pos[1], base.feet[i].pos[2], canonBase.feet[i].pos)
        canonBase.feet[i].yaw = (base.feet[i].yaw or 0) - rYaw
        if truthy(base.feet[i].anklePos):
            stageToLocal(base.root, base.feet[i].anklePos[0], base.feet[i].anklePos[1], base.feet[i].anklePos[2],
                canonBase.feet[i].anklePos)
        stageToLocal(base.root, base.hands[i].pos[0], base.hands[i].pos[1], base.hands[i].pos[2],
            canonBase.hands[i].pos)
        if truthy(base.hands[i].quat):
            _q0.setFromAxisAngle(_v5.set(0, 1, 0), -rYaw).multiply(_q1.fromArray(base.hands[i].quat)).normalize()
            canonBase.hands[i].quat = _q0.toArray()

    hipY = canonBase.hips.dy
    targetHands = [None, None]
    baseLocalQuats = [[0, 0, 0, 1], [0, 0, 0, 1]]
    arcOffsets = [[0, 0, 0], [0, 0, 0]]
    spinePitchDelta = 0
    chestLiftDelta = 0
    shoulderDropDelta = 0
    headPitchDelta = 0

    def fn(*_):
        nonlocal spinePitchDelta, chestLiftDelta, shoulderDropDelta, headPitchDelta
        figure.applyPose(canonBase)
        figure.root.updateMatrixWorld(True)
        out.update(None, Obj(unpressed=True))

        # Record exact base hand quaternions in root-local space for C² flip-free blending.
        for i in range(2):
            put(baseLocalQuats, i, figure.arms[i].end.quaternion.toArray())

        m = measureDressedTorso(figure, out, hipY)
        foreR = tubeWidthAt(SLEEVE, 1.45) * s
        upR = tubeWidthAt(SLEEVE, 0.72) * s
        isOvercoat = (undefined if nil(got := get(figure.garments, "parts")) else any(Regex("\\.garment$").test(p.name)
            for p in got)) and m.chestFrontZ > 0.145 * s

        work = clonePose(canonBase)
        # Subtle posture adjustments per style.
        if style == "crossed":
            spinePitchDelta = -0.020  # slight poised uprightness
            chestLiftDelta = 0.002 * s
            shoulderDropDelta = -0.006 * s  # settles gently during +0.55 s shoulder drop
            headPitchDelta = 0.025
        elif style == "behind_back":
            spinePitchDelta = -0.032  # proud contemplative posture (shoulders back)
            chestLiftDelta = 0.005 * s
            shoulderDropDelta = -0.004 * s
            headPitchDelta = 0.015
        elif style == "pockets":
            spinePitchDelta = 0.018  # relaxed casual poise
            chestLiftDelta = -0.001 * s
            shoulderDropDelta = -0.005 * s
        elif style == "hips":
            spinePitchDelta = -0.024
            chestLiftDelta = 0.004 * s
            shoulderDropDelta = -0.003 * s

        work.spine.pitch += spinePitchDelta
        work.chestLift = (work.chestLift or 0) + chestLiftDelta
        work.shoulderBreath = (work.shoulderBreath or 0) + shoulderDropDelta
        if work.spineDistribution:
            work.spineDistribution.lumbar.pitch += spinePitchDelta * 0.42
            work.spineDistribution.thoracic.pitch += spinePitchDelta * 0.58

        figure.applyPose(work)
        figure.root.updateMatrixWorld(True)
        out.update(None, Obj(unpressed=True))

        if style == "crossed":
            sLead = 1 if leadIdx else -1
            sOver = -sLead
            # Inner (leading) arm folds snugly across lower sternum; outer (trailing) arm rests cleanly above it against chest.
            innerY = hipY + (0.122 if isOvercoat else 0.142) * s
            outerY = hipY + (0.214 if isOvercoat else 0.232) * s
            baseZ = m.chestFrontZ + foreR + 0.008 * s

            # Inner arm target: tucked cleanly inside/in front of opposite upper-arm crease.
            innerX = sOver * min(0.138 * build * s, m.ribX * 0.76)
            innerZ = baseZ
            # Outer arm target: resting snugly on front-outer face of leading upper arm/bicep.
            outerX = sLead * min(0.190 * build * s, m.ribX + upR * 0.50)
            outerZ = baseZ + 0.028 * s

            innerQ = Q()
            makeLocalHandQuat(V(sOver * 0.94, 0.08, -0.32), V(0, -0.35, -0.94), innerQ)
            outerQ = Q()
            makeLocalHandQuat(V(sLead * 0.92, -0.06, -0.38), V(-sLead * 0.25, -0.45, -0.86), outerQ)

            work.hands[leadIdx].pos = [innerX, innerY, innerZ]
            work.hands[leadIdx].quat = innerQ.toArray()
            work.hands[leadIdx].hold = 1
            work.hands[leadIdx].roll = 0
            work.hands[leadIdx].shape = REST_HAND_SHAPES.crossedInner

            work.hands[overIdx].pos = [outerX, outerY, outerZ]
            work.hands[overIdx].quat = outerQ.toArray()
            work.hands[overIdx].hold = 1
            work.hands[overIdx].roll = 0
            work.hands[overIdx].shape = REST_HAND_SHAPES.crossedOuter

            # Solve elbows snugly beside the ribs (not jutting forward!) for BOTH standard and relaxed arm postures.
            crossFrom06 = isOvercoat
            solveBestSwivel(figure, out, work, leadIdx, Obj(targetAbd=10, maxAbd=34, targetBehind=0.03, maxBehind=0.14,
                from06=crossFrom06))
            solveBestSwivel(figure, out, work, overIdx, Obj(targetAbd=12, maxAbd=36, targetBehind=0.02, maxBehind=0.14,
                from06=crossFrom06))

            # Iterative exact dressed-trunk & arm-to-arm clearance solver (0 mm overlap, snug chest hug across shirt/jacket/overcoat).
            for iter_ in range(14):
                figure.applyPose(work)
                figure.root.updateMatrixWorld(True)
                dInner = armDepth(figure, leadIdx, Obj(outline=out, includeHand=True, from06=crossFrom06, signed=True,
                    skipUpdate=True))
                dOuter = armDepth(figure, overIdx, Obj(outline=out, includeHand=True, from06=crossFrom06, signed=True,
                    skipUpdate=True))
                dArms = measureArmToArmOverlap(figure, out)

                moved = False
                if dInner > -0.004 * s:
                    push = clamp(dInner + 0.006 * s, 0.003 * s, 0.020 * s)
                    put(work.hands[leadIdx].pos, 2, min(work.hands[leadIdx].pos[2] + push, m.chestFrontZ + 0.135 * s))
                    put(work.hands[overIdx].pos, 2, min(work.hands[overIdx].pos[2] + push * 0.70,
                        m.chestFrontZ + 0.165 * s))
                    moved = True
                if dOuter > -0.004 * s:
                    push = clamp(dOuter + 0.006 * s, 0.003 * s, 0.020 * s)
                    put(work.hands[overIdx].pos, 2, min(work.hands[overIdx].pos[2] + push, m.chestFrontZ + 0.165 * s))
                    moved = True
                if dArms > -0.009 * s:
                    push = clamp(dArms + 0.011 * s, 0.003 * s, 0.018 * s)
                    work.hands[overIdx].pos[1] += push * 0.65
                    work.hands[leadIdx].pos[1] -= push * 0.30
                    put(work.hands[overIdx].pos, 2, min(work.hands[overIdx].pos[2] + push * 0.30,
                        m.chestFrontZ + 0.165 * s))
                    work.hands[leadIdx].pos[0] -= sOver * push * 0.24
                    moved = True
                if moved:
                    solveBestSwivel(figure, out, work, leadIdx, Obj(preferSwivel=work.hands[leadIdx].swivel,
                        targetAbd=10, maxAbd=36, targetBehind=0.03, maxBehind=0.14, from06=crossFrom06))
                    solveBestSwivel(figure, out, work, overIdx, Obj(preferSwivel=work.hands[overIdx].swivel,
                        targetAbd=12, maxAbd=38, targetBehind=0.02, maxBehind=0.14, from06=crossFrom06))
                else:
                    break

            # Transition arcs: inner arm folds low-front, outer arm sweeps cleanly over inner hand.
            overArcZ = 0.095 * s if isOvercoat else 0.096 * s
            overArcY = 0.115 * s if isOvercoat else 0.118 * s
            put(arcOffsets, leadIdx, [sLead * 0.052 * s, -0.028 * s, 0.058 * s])
            put(arcOffsets, overIdx, [sOver * 0.052 * s, overArcY, overArcZ])
        elif style == "behind_back":
            sLead = 1 if leadIdx else -1
            sOver = -sLead
            # Sacral clasp height + out-down elbow swivel keeps behind <= 0.21 m and extension <= 44 deg across all statures!
            claspY = hipY - 0.095 * s
            baseBackZ = m.backZ - 0.040 * s

            # Hands meeting gently behind the sacrum at matching low height (never pushed up into jacket flare!).
            leadPos = [sLead * 0.036 * s, claspY - 0.008 * s, baseBackZ]
            overPos = [sOver * 0.056 * s, claspY + 0.006 * s, baseBackZ - 0.010 * s]

            # Natural forearm-aligned hand orientations (gentle pronation, smooth from base).
            leadQ = Q()
            makeLocalHandQuat(V(sOver * 0.84, -0.50, -0.20), V(0, 0.18, 0.98), leadQ)
            overQ = Q()
            makeLocalHandQuat(V(sLead * 0.82, -0.52, 0.22), V(0, -0.18, 0.98), overQ)

            work.hands[leadIdx].pos = leadPos
            work.hands[leadIdx].quat = leadQ.toArray()
            work.hands[leadIdx].hold = 1
            work.hands[leadIdx].roll = 0
            work.hands[leadIdx].shape = REST_HAND_SHAPES.behindClasp

            work.hands[overIdx].pos = overPos
            work.hands[overIdx].quat = overQ.toArray()
            work.hands[overIdx].hold = 1
            work.hands[overIdx].roll = 0
            work.hands[overIdx].shape = REST_HAND_SHAPES.behindClasp

            # Keep standard swivel cleanly out-down (-1.18) so elbows never dive behind >= 22 cm or cross the IK pole!
            isStd = default(figure.standingSwivel, 0) < -0.4
            swPref = -1.18 if isStd else 0.45
            swDelta = 0.18 if isStd else 0.65
            solveBestSwivel(figure, out, work, leadIdx, Obj(preferSwivel=swPref, targetAbd=24, maxAbd=42,
                targetBehind=0.10, maxBehind=0.17, maxDelta=swDelta))
            solveBestSwivel(figure, out, work, overIdx, Obj(preferSwivel=swPref, targetAbd=24, maxAbd=42,
                targetBehind=0.10, maxBehind=0.17, maxDelta=swDelta))

            minBackZ = m.backZ - (0.098 if isOvercoat else 0.092) * s
            maxOverX = (0.098 if isOvercoat else 0.088) * s
            for iter_ in range(14):
                figure.applyPose(work)
                figure.root.updateMatrixWorld(True)
                d0 = armDepth(figure, leadIdx, Obj(outline=out, includeHand=True, from06=True, signed=True,
                    skipUpdate=True))
                d1 = armDepth(figure, overIdx, Obj(outline=out, includeHand=True, from06=True, signed=True,
                    skipUpdate=True))
                dArms = measureArmToArmOverlap(figure, out)

                moved = False
                if d0 > -0.008 * s:
                    push = clamp(d0 + 0.010 * s, 0.003 * s, 0.020 * s)
                    put(work.hands[leadIdx].pos, 2, max(work.hands[leadIdx].pos[2] - push, minBackZ))
                    put(work.hands[overIdx].pos, 2, max(work.hands[overIdx].pos[2] - push * 0.70, minBackZ - 0.015 * s))
                    moved = True
                if d1 > -0.008 * s:
                    push = clamp(d1 + 0.010 * s, 0.003 * s, 0.020 * s)
                    put(work.hands[overIdx].pos, 2, max(work.hands[overIdx].pos[2] - push, minBackZ - 0.015 * s))
                    moved = True
                if dArms > -0.005 * s:
                    push = clamp(dArms + 0.007 * s, 0.003 * s, 0.016 * s)
                    put(work.hands[overIdx].pos, 0, sOver * min(abs(work.hands[overIdx].pos[0]) + push * 0.70,
                        maxOverX))
                    put(work.hands[leadIdx].pos, 0, sLead * min(abs(work.hands[leadIdx].pos[0]) + push * 0.25,
                        0.068 * s))
                    put(work.hands[overIdx].pos, 1, min(work.hands[overIdx].pos[1] + push * 0.35, claspY + 0.028 * s))
                    put(work.hands[overIdx].pos, 2, max(work.hands[overIdx].pos[2] - push * 0.20, minBackZ - 0.015 * s))
                    moved = True
                if moved:
                    solveBestSwivel(figure, out, work, leadIdx, Obj(preferSwivel=swPref, targetAbd=26, maxAbd=42,
                        targetBehind=0.10, maxBehind=0.17, maxDelta=swDelta))
                    solveBestSwivel(figure, out, work, overIdx, Obj(preferSwivel=swPref, targetAbd=26, maxAbd=42,
                        targetBehind=0.10, maxBehind=0.17, maxDelta=swDelta))
                else:
                    break

            # Sweep hands smoothly around the outer hip/coat edge (compact width keeps standard elbow well bent!).
            sideArc = clamp(m.hipPocketX - 0.125 * s, 0.055 * s, 0.078 * s if isStd else 0.085 * s)
            put(arcOffsets, leadIdx, [sLead * sideArc, 0.004 * s, -0.004 * s])
            put(arcOffsets, overIdx, [sOver * sideArc, 0.008 * s, -0.006 * s])
        elif style == "pockets":
            pocketY = hipY - (0.115 if isOvercoat else 0.090) * s
            pocketZ = (0.065 if isOvercoat else 0.055) * s

            for i in range(2):
                side = 1 if i else -1
                px = side * (m.hipPocketX + 0.026 * s)
                hq = Q()
                # Fingers angle downward-forward along pocket seam, palm faces gently inward toward thigh/hip.
                makeLocalHandQuat(V(-side * 0.22, -0.88, 0.42), V(-side * 0.92, -0.18, -0.34), hq)
                work.hands[i].pos = [px, pocketY, pocketZ]
                work.hands[i].quat = hq.toArray()
                work.hands[i].hold = 1
                work.hands[i].roll = 0
                work.hands[i].shape = REST_HAND_SHAPES.pocketTuck

                solveBestSwivel(figure, out, work, i, Obj(targetAbd=14, maxAbd=36, targetBehind=0.08, maxBehind=0.18))
                for iter_ in range(12):
                    figure.applyPose(work)
                    figure.root.updateMatrixWorld(True)
                    d = armDepth(figure, i, Obj(outline=out, includeHand=True, from06=True, signed=True,
                        skipUpdate=True))
                    if d <= -0.005 * s:
                        break
                    push = clamp(d + 0.007 * s, 0.003 * s, 0.022 * s)
                    work.hands[i].pos[0] += side * push
                    work.hands[i].pos[2] += push * 0.22
                    solveBestSwivel(figure, out, work, i, Obj(preferSwivel=work.hands[i].swivel, targetAbd=14,
                        maxAbd=38, targetBehind=0.08, maxBehind=0.18))
                put(arcOffsets, i, [side * 0.045 * s, 0.015 * s, 0.035 * s])
        elif style == "hips":
            waistY = hipY + 0.055 * s
            waistZ = 0.022 * s

            for i in range(2):
                side = 1 if i else -1
                hx = side * (m.waistX + 0.028 * s)
                hq = Q()
                # Fingers angled forward-downward around the iliac crest, thumb back, palm cupping waist.
                makeLocalHandQuat(V(-side * 0.34, -0.58, 0.74), V(-side * 0.90, -0.28, -0.34), hq)
                work.hands[i].pos = [hx, waistY, waistZ]
                work.hands[i].quat = hq.toArray()
                work.hands[i].hold = 1
                work.hands[i].roll = 0
                work.hands[i].shape = REST_HAND_SHAPES.hipCup

                solveBestSwivel(figure, out, work, i, Obj(targetAbd=28, maxAbd=42, targetBehind=0.12, maxBehind=0.20))
                for iter_ in range(12):
                    figure.applyPose(work)
                    figure.root.updateMatrixWorld(True)
                    d = armDepth(figure, i, Obj(outline=out, includeHand=True, from06=True, signed=True,
                        skipUpdate=True))
                    if d <= -0.005 * s:
                        break
                    push = clamp(d + 0.007 * s, 0.003 * s, 0.022 * s)
                    work.hands[i].pos[0] += side * push
                    work.hands[i].pos[2] += push * 0.15
                    solveBestSwivel(figure, out, work, i, Obj(preferSwivel=work.hands[i].swivel, targetAbd=28,
                        maxAbd=43, targetBehind=0.12, maxBehind=0.20))
                put(arcOffsets, i, [side * 0.065 * s, 0.02 * s, 0.035 * s])

        # Verify transition midpoints (`u = 0.25, 0.50, 0.75`) and boost clearing arc if any graze occurs!
        probeBuf = createPoseBuffer()
        def evalMidProbe(w0, w1):
            clonePoseInto(probeBuf, canonBase)
            wAll = max(w0, w1)
            probeBuf.spine.pitch += spinePitchDelta * wAll
            probeBuf.chestLift += chestLiftDelta * wAll
            for i in range(2):
                wi = w0 if i == 0 else w1
                sArc = math.sin(math.pi * wi)
                arc = sArc if style == "crossed" and i == overIdx else power(max(0, sArc), 1.25)
                bp = canonBase.hands[i].pos
                tp = work.hands[i].pos
                ao = arcOffsets[i]
                put(probeBuf.hands[i].pos, 0, lerp(bp[0], tp[0], wi) + ao[0] * arc)
                put(probeBuf.hands[i].pos, 1, lerp(bp[1], tp[1], wi) + ao[1] * arc)
                put(probeBuf.hands[i].pos, 2, lerp(bp[2], tp[2], wi) + ao[2] * arc)
                probeBuf.hands[i].swivel = lerp(canonBase.hands[i].swivel or 0, work.hands[i].swivel, wi)
                _q0.fromArray(baseLocalQuats[i])
                _q1.fromArray(work.hands[i].quat)
                if _q0.dot(_q1) < 0:
                    _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w)
                _q0.slerp(_q1, wi).normalize()
                probeBuf.hands[i].quat = _q0.toArray()
                probeBuf.hands[i].hold = s5(clamp(wi / 0.14, 0, 1))
                probeBuf.hands[i].roll = lerp(canonBase.hands[i].roll or 0, 0, wi)
                probeBuf.hands[i].shape = blendHandShape(canonBase.hands[i].shape, work.hands[i].shape, wi)
            figure.applyPose(probeBuf)
            figure.root.updateMatrixWorld(True)
            out.update(None, Obj(unpressed=True))

        for pass_ in range(7):
            boosted = False
            probePairs = []
            for frac in [0.22, 0.45, 0.65, 0.78, 0.82, 0.88, 0.94]:
                tProbe = frac * enter
                wLead = windowEase(tProbe, 0, max(0.2, enter - stagger))
                wOver = windowEase(tProbe, stagger, max(0.2, enter - stagger))
                probePairs.append([wLead if leadIdx == 0 else wOver, wLead if leadIdx == 1 else wOver])
            if style == "crossed" and returnToRest and release > 0:
                relDur = max(0.15, release - releaseStagger)
                for frac in [0.20, 0.42, 0.65]:
                    tRel = frac * release
                    wOver = 1 - windowEase(tRel, 0, relDur)
                    wLead = 1 - windowEase(tRel, releaseStagger, relDur)
                    probePairs.append([wLead if leadIdx == 0 else wOver, wLead if leadIdx == 1 else wOver])
            probeFrom06 = isOvercoat if style == "crossed" else True
            for w0, w1, *_ in probePairs:
                evalMidProbe(w0, w1)
                for i in range(2):
                    side = 1 if i else -1
                    d = armDepth(figure, i, Obj(outline=out, includeHand=True, from06=probeFrom06, signed=True,
                        skipUpdate=True))
                    if d > -0.003 * s:
                        extra = clamp(d + 0.007 * s, 0.005 * s, 0.020 * s)
                        if style == "crossed":
                            arcOffsets[i][2] = min(arcOffsets[i][2] + extra * 0.55, 0.145 * s)
                            arcOffsets[i][0] += side * extra * 0.35
                        elif style == "behind_back":
                            curX = abs(arcOffsets[i][0])
                            arcOffsets[i][0] = side * min(curX + extra * 0.65, 0.115 * s)
                        else:
                            arcOffsets[i][0] += side * extra * 0.8
                        boosted = True
                if style == "crossed" or style == "behind_back":
                    dArms = measureArmToArmOverlap(figure, out)
                    if dArms > -0.003 * s:
                        extra = clamp(dArms + 0.008 * s, 0.006 * s, 0.024 * s)
                        if style == "crossed":
                            zCap = 0.165 * s
                            yCap = 0.185 * s
                            arcOffsets[overIdx][2] = min(arcOffsets[overIdx][2] + extra * 0.55, zCap)
                            arcOffsets[overIdx][1] = min(arcOffsets[overIdx][1] + extra * 0.65, yCap)
                            arcOffsets[overIdx][0] += (1 if overIdx else -1) * extra * 0.25
                        else:
                            arcOffsets[overIdx][2] -= extra * 0.35
                        boosted = True
            if not boosted:
                break

        for i in range(2):
            # Ensure shortest-arc hemisphere alignment between baseLocalQuat and targetLocalQuat.
            _q0.fromArray(baseLocalQuats[i])
            _q1.fromArray(work.hands[i].quat)
            if _q0.dot(_q1) < 0:
                _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w)
            put(targetHands, i, freeze_data(Obj(pos=freeze_data(slice_of(work.hands[i].pos)),
                quat=freeze_data(_q1.toArray()), baseQuat=freeze_data(_q0.toArray()), swivel=work.hands[i].swivel,
                shape=work.hands[i].shape, arc=freeze_data(slice_of(arcOffsets[i])))))

        if savedPose:
            figure.applyPose(savedPose)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)

    breathRate = 2 * math.pi * (0.22 + 0.04 * hash01(seed, 71))
    breathPhase = 2 * math.pi * hash01(seed, 73)

    def pose(t=undefined, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = None
        return poseArmsAtRest(plan, t, outBuf)
    def apply(t, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = None
        return applyArmsAtRest(plan, t, outBuf)
    plan = Obj(_kind="arms_at_rest", style=style, figure=figure, base=clonePose(base), leadSide=leadSide,
        leadIdx=leadIdx, overIdx=overIdx, duration=duration, timings=freeze_data(Obj(enter=enter, stagger=stagger,
        settle=settle, hold=hold, release=release, releaseStagger=releaseStagger, returnToRest=returnToRest)),
        posture=freeze_data(Obj(spinePitchDelta=spinePitchDelta, chestLiftDelta=chestLiftDelta,
        shoulderDropDelta=shoulderDropDelta, headPitchDelta=headPitchDelta)), breath=freeze_data(Obj(amp=breathAmp,
        rate=breathRate, phase=breathPhase)), hands=freeze_data(targetHands), pose=pose, apply=apply)
    return freeze_data(plan)

def poseArmsAtRest(planOrFigure, tOrBase=undefined, outOrOpts=undefined):
    """Evaluates an `arms_at_rest` plan at time `t` (seconds), returning a seek-safe pose.

    Accepts either:
      - `poseArmsAtRest(plan, t, out)`
      - `poseArmsAtRest(figure, base, { style, t, u, ... })` (one-shot convenience)
    """
    if tOrBase is undefined:
        tOrBase = 0
    if outOrOpts is undefined:
        outOrOpts = None
    plan = planOrFigure
    t = tOrBase
    out = outOrOpts

    if not plan or plan._kind != "arms_at_rest":
        src = parsePlanArgs(planOrFigure, tOrBase, outOrOpts)
        base, opts = src.base, src.opts
        plan = planArmsAtRest(planOrFigure, base, opts)
        if not nil(opts.u):
            u = clamp(opts.u, 0, 1)
            t = u * (plan.timings.enter + plan.timings.settle)
        else:
            t = plan.timings.enter + plan.timings.settle + plan.timings.hold * 0.5 if nil(opts.t) else opts.t
        out = opts.out or None

    if not is_finite(t):
        raise RangeError(f"poseArmsAtRest: time t must be finite (got {text(t)})")
    pose = clonePoseInto(out, plan.base) if out else clonePose(plan.base)
    src_2 = plan.timings
    enter, stagger, settle, hold, release, releaseStagger, returnToRest = src_2.enter, src_2.stagger, src_2.settle, src_2.hold, src_2.release, src_2.releaseStagger, src_2.returnToRest
    leadIdx, overIdx = plan.leadIdx, plan.overIdx
    s = plan.figure.dims.scale
    root = pose.root
    rYaw = root.yaw or 0

    # Outside active window -> bit-exact base pose.
    if t <= 0 or returnToRest and t >= plan.duration:
        return pose

    armDur = max(0.15, enter - stagger)
    relStart = enter + settle + hold
    relDur = max(0.15, release - releaseStagger)

    # Per-arm smooth C² enter/release weights.
    # Enter: leadIdx folds first, overIdx follows after `stagger`.
    # Release: overIdx (outer arm) peels out first, leadIdx unfolds after `releaseStagger`.
    enterLead = windowEase(t, 0, armDur)
    enterOver = windowEase(t, stagger, armDur)
    relOver = windowEase(t, relStart, relDur) if returnToRest and release > 0 else 0
    relLead = windowEase(t, relStart + releaseStagger, relDur) if returnToRest and release > 0 else 0

    wArm = [0, 0]
    put(wArm, leadIdx, clamp(enterLead * (1 - relLead), 0, 1))
    put(wArm, overIdx, clamp(enterOver * (1 - relOver), 0, 1))

    wBody = clamp(windowEase(t, 0, enter) * (1 - (windowEase(t, relStart, release) if returnToRest and release > 0
        else 0)), 0, 1)
    wSettle = clamp(windowEase(t, enter, settle) * (1 - (windowEase(t, relStart,
        release * 0.55) if returnToRest and release > 0 else 0)), 0, 1) if settle > 1e-6 else wBody

    # Gentle breathing micro-motion smoothly modulated inside the hold window.
    breathEnv = min(wArm[0], wArm[1])
    breathCycle = math.sin(plan.breath.rate * t + plan.breath.phase)
    breathAmt = plan.breath.amp * breathEnv * breathCycle

    # Posture adjustments (spine, thoracic breath, shoulder settle, slight contemplative head poise).
    spDelta = plan.posture.spinePitchDelta * wBody
    pose.spine.pitch += spDelta
    if pose.spineDistribution:
        pose.spineDistribution.lumbar.pitch += spDelta * 0.42
        pose.spineDistribution.thoracic.pitch += spDelta * 0.58
    pose.head.pitch += plan.posture.headPitchDelta * wSettle
    pose.chestLift = (pose.chestLift or 0) + plan.posture.chestLiftDelta * wBody + 0.0024 * s * breathAmt
    pose.shoulderBreath = (pose.shoulderBreath or 0) + plan.posture.shoulderDropDelta * wSettle + 0.0018 * s * breathAmt

    # Apply each arm smoothly in stage space.
    bLocal = [0, 0, 0]
    lPos = [0, 0, 0]
    for i in range(2):
        w = wArm[i]
        if not w > 1e-9:
            continue
        th = plan.hands[i]
        h = pose.hands[i]
        bh = plan.base.hands[i]

        stageToLocal(root, bh.pos[0], bh.pos[1], bh.pos[2], bLocal)
        sArc = math.sin(math.pi * w)
        arc = sArc if plan.style == "crossed" and i == overIdx else power(max(0, sArc), 1.25)
        breathY = (0.0022 if plan.style == "crossed" else 0.0014) * s * breathAmt
        breathZ = (0.0012 if plan.style == "crossed" else -0.0010 if plan.style == "behind_back" else 0) * s * breathAmt

        put(lPos, 0, lerp(bLocal[0], th.pos[0], w) + th.arc[0] * arc)
        put(lPos, 1, lerp(bLocal[1], th.pos[1], w) + th.arc[1] * arc + breathY)
        put(lPos, 2, lerp(bLocal[2], th.pos[2], w) + th.arc[2] * arc + breathZ)
        localToStage(root, lPos[0], lPos[1], lPos[2], h.pos)

        h.swivel = lerp(bh.swivel or 0, th.swivel, w)
        h.roll = lerp(bh.roll or 0, 0, w)

        _q0.fromArray(th.baseQuat)
        _q1.fromArray(th.quat)
        _q0.slerp(_q1, w).normalize()
        if not truthy(h.quat):
            h.quat = [0, 0, 0, 1]
        localQuatToStage(rYaw, _q0, h.quat)
        # Ramp hold to 1.0 early (by w=0.14) so forearm -Z transitions never trigger setFromUnitVectors antipodal flips!
        h.hold = s5(clamp(w / 0.14, 0, 1))

        h.shape = blendHandShape(resolveHandShape(bh.shape), th.shape, w)

    return pose

def applyArmsAtRest(planOrFigure, tOrBase=undefined, outOrOpts=undefined):
    """Evaluates and applies an `arms_at_rest` pose directly to the figure."""
    if tOrBase is undefined:
        tOrBase = 0
    if outOrOpts is undefined:
        outOrOpts = None
    pose = poseArmsAtRest(planOrFigure, tOrBase, outOrOpts)
    fig = planOrFigure.figure if get(planOrFigure, "_kind") == "arms_at_rest" else planOrFigure
    fig.applyPose(pose)
    return pose

# Keep unused-import guard clean.
registerApplyPose
RIG
DEG
ARM_POSTURE_LIMITS
localDirToStage
