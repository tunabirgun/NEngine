# SPDX-License-Identifier: MIT
# Translated from src/validation/physics_audit.js. Do not edit.
"""NEngine Physics, Biomechanics & Determinism Validation Engine (Pure CPU)

Covers:
  - Closed-manifold winding & positive signed volume (`auditManifolds`)
  - Finite invertible transforms & finite vertices (`auditTransforms`)
  - Biomechanical arm speed (<= 4 deg/f), elbow floor, foot skate (<= 2 mm),
    IK reach residual, and grip slip (<= 1.5 mm) (`createMotionProbe`, `measureGripSlip`)
  - Permanent biomechanical gates: `no_crab_walk` & `no_floating_idle_hands`
    (`auditNoCrabWalk`, `auditNoFloatingIdleHands`, `createBiomechanicalProbe`)
  - 3-Order Forward / Reverse / LCG-1729 Shuffled 64-bit FNV-1a Seek Parity
    (`createDigest`, `shuffled`, `computeSceneSignature`, `auditSeekParity`)
  - Temporal edge-flicker second-difference audit (`auditTemporalFlicker`)
  - Conveyor / circulating prop visibility & teleportation continuity (`auditConveyorContinuity`)
"""
import math
from ..js import (Float64Array, JsTypeError, Map, Obj, RangeError, Set, Uint32Array, Uint8Array, at, char_code, default,
    div, entries as js_entries, fields, fixed, fold, freeze_data, get, has, imul, irange, iround, is_finite, is_integer,
    is_object, join, length, max_, max_pair, merge, min_, min_pair, nil, number, parse_int, push, reverse, set_length,
    slice_of, take, text as js_text, to_string, truthy, typeof, u32, undefined, whole)
from ..core.three import THREE
from ..characters.clothing import assertClothesDraped
from .geometry import manifoldReport, signedVolumeOf

PHYSICS_LIMITS = freeze_data(Obj(armDegPerFrame=4, footSkate=0.002, gripSlip=0.0015, handoffError=0.015,
    elbowFloorSlack=0.004, reachResidual=0.001, 
# Locomotion heading alignment (`no_crab_walk`)
crabWalkMaxAngleDeg=25, crabWalkMaxDistRatio=0.107, crabWalkMaxDurSec=0.30, crabWalkDurDistRatio=0.088, crabWalkBackwardMaxDistRatio=0.115, crabWalkMinSpeedRatio=0.08, 
# Seated / table-resting hand grounding (`no_floating_idle_hands`)
floatingHandMaxGapRatio=0.003, floatingHandMaxIdleSec=0.60, floatingHandMaxGestureSec=3.5, floatingHandIdleSpeedRatio=0.035))

# ── Deterministic LCG-1729 & Streaming 64-Bit FNV-1a Digest ─────────────────
def lcg(seed=undefined):
    if seed is undefined:
        seed = 1729
    state = u32(seed)
    def fn(*_):
        nonlocal state
        state = u32(imul(state, 1664525) + 1013904223)
        return div(state, 4294967296)
    return fn

def shuffled(items, seed=1729):
    out = slice_of(items)
    next_ = lcg(seed)
    for i in range(len(out) - 1, 0, -1):
        j = math.floor(next_() * (i + 1))
        tmp = out[i]
        out[i] = out[j]
        out[j] = tmp
    return out

def createDigest():
    """Streaming 64-bit FNV-1a digest over raw IEEE-754 float64 bytes
    (offset basis 0xcbf29ce484222325, prime 0x100000001b3).
    Folds -0 onto +0 without rounding, so equal digests mean bit-identical state.
    """
    hi = 0xcbf29ce4
    lo = 0x84222325
    f64 = Float64Array(1)
    bytes = Uint8Array(f64.buffer)

    def step(byte, *_):
        nonlocal lo, hi
        lo = lo ^ u32(byte)
        t0 = (lo & 0xffff) * 0x1b3
        t1 = (lo >> 16) * 0x1b3 + (u32(t0) >> 16)
        hi = u32(imul(hi, 0x1b3) + (u32(t1) >> 16) + (lo << 8 & 0xFFFFFFFF))
        lo = (u32(t1) & 0xffff) << 16 & 0xFFFFFFFF | u32(t0) & 0xffff

    def mix(value, *_):
        f64[0] = 0 if value == 0 else value
        for i in range(8):
            step(bytes[i])
    def mixUint32(value, *_):
        v = u32(value)
        step(v & 0xff)
        step(v >> 8 & 0xff)
        step(v >> 16 & 0xff)
        step(v >> 24 & 0xff)
    def mixBytes(text, *_):
        for i in irange(length(text)):
            step(u32(char_code(text, i)) & 0xff)
    return Obj(mix=mix, mixUint32=mixUint32, mixBytes=mixBytes, hi=lambda *_: hi, lo=lambda *_: lo, pair=lambda *_: [hi,
        lo], hex=lambda *_: to_string(hi, 16).rjust(8, "0") + to_string(lo, 16).rjust(8, "0"))

def parseDigestHex(hexStr):
    hi = u32(parse_int(slice_of(hexStr, 0, 8), 16))
    lo = u32(parse_int(slice_of(hexStr, 8, 16), 16))
    return [hi, lo]

def formatDigestPair(hi, lo):
    return to_string(u32(hi), 16).rjust(8, "0") + to_string(u32(lo), 16).rjust(8, "0")

def computeSceneSignature(root, opts=undefined):
    """Deterministic 64-bit FNV-1a scene signature over world transforms, visibility,
    light parameters, and optional dynamic vertex buffers.
    """
    includeDynamicVertices, camera = fields(opts, includeDynamicVertices=True, camera=None)
    assertClothesDraped(root, "computeSceneSignature")
    root.updateMatrixWorld(True)
    digest = createDigest()

    def visit(o, *_):
        digest.mix(1 if o.visible else 0)
        e = o.matrixWorld.elements
        for i in range(16):
            digest.mix(e[i])
        if get(o, "isLight"):
            digest.mix(o.intensity)
            if truthy(o.color):
                digest.mix(o.color.r)
                digest.mix(o.color.g)
                digest.mix(o.color.b)
        if includeDynamicVertices and get(o, "isMesh") and (get(o.userData, "nxDynamicVertices") or get(o.userData,
                "nxDynamicGeometry")) and get(get(o.geometry, "attributes"), "position"):
            arr = o.geometry.attributes.position.array
            for i in range(len(arr)):
                digest.mix(arr[i])
        children = o.children
        for i in range(len(children)):
            visit(children[i])

    visit(root)

    if camera:
        camera.updateMatrixWorld(True)
        ce = camera.matrixWorld.elements
        pe = camera.projectionMatrix.elements
        for i in range(16):
            digest.mix(ce[i])
        for i in range(16):
            digest.mix(pe[i])

    return digest.hex()

# ── Closed-Manifold & Finite Transform Audits ───────────────────────────────
def describe(o, *_):
    names = []
    p = o
    while p and len(names) < 3:
        if truthy(p.name):
            names.append(p.name)
        p = p.parent
    return join(reverse(names), " > ") or "mesh"

def auditManifolds(root=undefined):
    """Every solid must be a closed two-manifold with outward winding (positive signed volume).
    Baked meshes are checked shell-by-shell via `geometry.userData.nxShells`.
    Declared-open sheets (`userData.nxOpen`) are skipped.
    """
    assertClothesDraped(root, "auditManifolds")
    open = []
    inverted = []
    checked = 0
    triangles = 0
    def fn(o, *_):
        nonlocal checked, triangles
        if not get(o, "isMesh") or o.userData.nxOpen:
            return
        pos = o.geometry.attributes.position.array
        idx = o.geometry.index.array if truthy(o.geometry.index) else None
        shells = o.geometry.userData.nxShells or [Obj(start=0, count=length(idx) if idx else whole(length(pos) / 3),
            solid=True, open=None)]
        for shell in shells:
            if shell.open:
                continue
            checked += 1
            rep = manifoldReport(pos, idx, shell.start, shell.count)
            triangles += rep.triangles
            if not rep.closed:
                open.append(Obj(mesh=describe(o), boundary=rep.boundary, nonManifold=rep.nonManifold))
            elif signedVolumeOf(pos, idx, shell.start, shell.count) <= 0:
                inverted.append(Obj(mesh=describe(o)))
    root.traverse(fn)
    return Obj(ok=len(open) == 0 and len(inverted) == 0, checked=checked, triangles=triangles, open=open,
        inverted=inverted)

def auditTransforms(root=undefined):
    """Verifies finite, invertible world transforms and finite vertex coordinates under `root`."""
    assertClothesDraped(root, "auditTransforms")
    root.updateMatrixWorld(True)
    bad = []
    objects = 0
    vertices = 0
    def fn(o, *_):
        nonlocal objects, vertices
        objects += 1
        e = o.matrixWorld.elements
        finite = True
        for i in range(16):
            if not is_finite(e[i]):
                finite = False
                break
        det = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2]
            * e[5])
        if not finite:
            bad.append(Obj(object=describe(o), reason="non-finite matrix"))
        elif abs(det) < 1e-12:
            bad.append(Obj(object=describe(o), reason="degenerate scale"))
        if get(o, "isMesh"):
            arr = o.geometry.attributes.position.array
            vertices += whole(len(arr) / 3)
            for i in range(len(arr)):
                if not is_finite(arr[i]):
                    bad.append(Obj(object=describe(o), reason="non-finite vertex"))
                    break
    root.traverse(fn)
    return Obj(ok=len(bad) == 0, objects=objects, vertices=vertices, invalid=bad)

# ── Motion Probe (Foot Skate, Arm Speed, Elbow Floor, Reach Residual, Grip) ─
def vecDist3(a, b):
    return math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

_mpHeel = THREE.Vector3()
_mpBall = THREE.Vector3()
_mpToe = THREE.Vector3()
_mpTmp = THREE.Vector3()
_mpStageInv = THREE.Matrix4()
_mpAnkleY = 0.096
_mpHeelZ = 0.055
_mpBallZ = 0.118
_mpToeRelZ = 0.074

def resolveFigureFoot(st, i):
    if not st:
        return None
    if isinstance(st.feet, list) and at(st.feet, i):
        return st.feet[i]
    return st.rightFoot or None if i == 0 else st.leftFoot or None

def resolveFigureHand(st, i):
    if not st:
        return None
    if isinstance(st.hands, list) and at(st.hands, i):
        return st.hands[i]
    return st.rightHand or None if i == 0 else st.leftHand or None

def resolveStagePointInto(figure, ref, out):
    if not truthy(ref):
        return None
    if get(ref, "isObject3D"):
        ref.updateWorldMatrix(True, False)
        if callable(get(figure, "stagePoint")):
            figure.stagePoint(ref, out)
            return out
        ref.getWorldPosition(out)
        if get(get(figure, "root"), "parent"):
            figure.root.parent.updateWorldMatrix(True, False)
            figure.root.parent.worldToLocal(out)
        return out
    if is_object(ref) and (has(ref, "anchor") or has(ref, "obj")):
        targetObj = None
        if get(get(ref, "anchor"), "isObject3D"):
            targetObj = get(ref, "anchor")
        elif isinstance(get(ref, "anchor"), str) and get(get(get(get(get(ref, "obj"), "userData"), "anchors"), get(ref,
                "anchor")), "isObject3D"):
            targetObj = get(ref, "obj").userData.anchors[get(ref, "anchor")]
        elif get(get(ref, "obj"), "isObject3D"):
            targetObj = get(ref, "obj")
        if not targetObj:
            return resolveStagePointInto(figure, get(ref, "anchor"), out)
        targetObj.updateWorldMatrix(True, False)
        if isinstance(get(ref, "localPoint"), list) and length(get(ref, "localPoint")) >= 3:
            out.set(get(ref, "localPoint")[0], get(ref, "localPoint")[1], get(ref,
                "localPoint")[2]).applyMatrix4(targetObj.matrixWorld)
            if get(get(figure, "root"), "parent"):
                figure.root.parent.updateWorldMatrix(True, False)
                figure.root.parent.worldToLocal(out)
        elif callable(get(figure, "stagePoint")):
            figure.stagePoint(targetObj, out)
        else:
            targetObj.getWorldPosition(out)
            if get(get(figure, "root"), "parent"):
                figure.root.parent.updateWorldMatrix(True, False)
                figure.root.parent.worldToLocal(out)
        if isinstance(get(ref, "offset"), list) and length(get(ref, "offset")) >= 3:
            out.x += get(ref, "offset")[0]
            out.y += get(ref, "offset")[1]
            out.z += get(ref, "offset")[2]
        elif truthy(get(ref, "offset")) and is_finite(get(ref, "offset").x) and is_finite(get(ref,
                "offset").y) and is_finite(get(ref, "offset").z):
            out.x += get(ref, "offset").x
            out.y += get(ref, "offset").y
            out.z += get(ref, "offset").z
        return out
    if isinstance(ref, list) and len(ref) >= 3:
        return out.set(ref[0], ref[1], ref[2])
    if is_finite(get(ref, "x")) and is_finite(get(ref, "y")) and is_finite(get(ref, "z")):
        return out.set(get(ref, "x"), get(ref, "y"), get(ref, "z"))
    return None

def computeLiveFootPoints(figure, i, foot, outHeel, outBall, outToe):
    leg = get(get(figure, "legs"), i)
    if leg and truthy(leg.end):
        parent = get(figure.root, "parent") or None
        outHeel.set(0, -_mpAnkleY, -_mpHeelZ).applyMatrix4(leg.end.matrixWorld)
        outBall.set(0, -_mpAnkleY, _mpBallZ).applyMatrix4(leg.end.matrixWorld)
        if leg.toePivot:
            outToe.set(0, 0, _mpToeRelZ).applyMatrix4(leg.toePivot.matrixWorld)
        else:
            outToe.set(0, -_mpAnkleY, _mpBallZ + _mpToeRelZ).applyMatrix4(leg.end.matrixWorld)
        if parent:
            _mpStageInv.copy(parent.matrixWorld).invert()
            outHeel.applyMatrix4(_mpStageInv)
            outBall.applyMatrix4(_mpStageInv)
            outToe.applyMatrix4(_mpStageInv)
        soleY = foot.soleY if is_finite(get(foot, "soleY")) else min_(outHeel.y, outBall.y, outToe.y)
        return Obj(live=True, soleY=soleY)
    if get(foot, "contact"):
        outHeel.set(foot.contact.x, foot.contact.y, foot.contact.z)
        outBall.copy(outHeel)
        outToe.copy(outHeel)
        soleY = foot.soleY if is_finite(foot.soleY) else foot.contact.y
        return Obj(live=False, soleY=soleY)
    return Obj(live=False, soleY=math.nan)

def createMotionProbe(figures, limits=undefined, opts=undefined):
    """Zero-GC per-frame motion probe. Call `sample(frame)` on consecutive frames
    (including any halo frames before `coreStart`), then `report()`.
    Measures planted-foot skate (<= 2 mm), live sole height, arm angular speed in the
    figure's facing frame (<= 4 deg/f), elbow floor, IK reach residual, and grip slip
    (<= 1.5 mm). Requires non-zero foot and hand sample coverage when figures exist.
    """
    if limits is undefined:
        limits = PHYSICS_LIMITS
    if opts is undefined:
        opts = Obj()
    L = limits if limits is PHYSICS_LIMITS else merge(PHYSICS_LIMITS, limits)
    coreStart = default(opts.coreStart, -math.inf)
    coreEnd = default(opts.coreEnd, math.inf)

    tracks = [Obj(figure=figure, lastFrame=None, sampledFootFrames=0, sampledHandFrames=0, feet=[Obj(has=False,
        planted=False, pitch=0, x=0, y=0, z=0, hx=0, hy=0, hz=0, bx=0, by=0, bz=0), Obj(has=False, planted=False,
        pitch=0, x=0, y=0, z=0, hx=0, hy=0, hz=0, bx=0, by=0, bz=0)], arms=[Obj(has=False, ux=0, uy=0, uz=0, fx=0, fy=0,
        fz=0), Obj(has=False, ux=0, uy=0, uz=0, fx=0, fy=0, fz=0)], worst=Obj(skate=0, soleErr=0, armDeg=0, elbowDip=0,
        residual=0, gripSlip=0), at=Obj()) for figure in figures]

    radToDeg = 180 / math.pi

    def sample(frame, *_):
        inCore = frame >= coreStart and frame < coreEnd
        for ti in range(len(tracks)):
            tr = tracks[ti]
            st = tr.figure.state
            pose = tr.figure.pose or None
            yaw = default(get(get(tr.figure.root, "rotation"), "y") if nil(got := get(get(pose, "root"),
                "yaw")) else got, 0)
            consecutive = tr.lastFrame is not None and frame - tr.lastFrame == 1
            c = math.cos(yaw)
            s = math.sin(yaw)

            def note(key, value=undefined, *_):
                if inCore and is_finite(value) and value > tr.worst[key]:
                    tr.worst[key] = value
                    tr.at[key] = frame

            frameFootSampled = False
            frameHandSampled = False

            for i in range(2):
                foot = resolveFigureFoot(st, i)
                prevFoot = tr.feet[i]
                if foot and truthy(foot.contact):
                    liveFoot = computeLiveFootPoints(tr.figure, i, foot, _mpHeel, _mpBall, _mpToe)
                    pitch = foot.pitch if is_finite(foot.pitch) else 0
                    if is_finite(foot.contact.x) and is_finite(foot.contact.y) and is_finite(foot.contact.z) and is_finite(liveFoot.soleY):
                        frameFootSampled = True
                    if foot.planted and liveFoot.live and get(get(get(pose, "feet"), i),
                            "pos") and is_finite(liveFoot.soleY):
                        expectedY = pose.feet[i].pos[1]
                        if is_finite(expectedY):
                            note("soleErr", abs(liveFoot.soleY - expectedY))
                    if consecutive and prevFoot.has and prevFoot.planted and foot.planted:
                        skate = math.hypot(foot.contact.x - prevFoot.x, foot.contact.y - prevFoot.y,
                            foot.contact.z - prevFoot.z)
                        if liveFoot.live:
                            heelSkate = math.hypot(_mpHeel.x - prevFoot.hx, _mpHeel.y - prevFoot.hy,
                                _mpHeel.z - prevFoot.hz)
                            ballSkate = math.hypot(_mpBall.x - prevFoot.bx, _mpBall.y - prevFoot.by,
                                _mpBall.z - prevFoot.bz)
                            if pitch < -1e-4 and prevFoot.pitch < -1e-4:
                                skate = max_pair(skate, heelSkate)
                            elif pitch > 1e-4 and prevFoot.pitch > 1e-4:
                                skate = max_pair(skate, ballSkate)
                            elif abs(pitch) <= 1e-4 and abs(prevFoot.pitch) <= 1e-4:
                                skate = max_(skate, heelSkate, ballSkate)
                        note("skate", skate)
                    prevFoot.has = True
                    prevFoot.planted = bool(foot.planted)
                    prevFoot.pitch = pitch
                    prevFoot.x = foot.contact.x
                    prevFoot.y = foot.contact.y
                    prevFoot.z = foot.contact.z
                    prevFoot.hx = _mpHeel.x
                    prevFoot.hy = _mpHeel.y
                    prevFoot.hz = _mpHeel.z
                    prevFoot.bx = _mpBall.x
                    prevFoot.by = _mpBall.y
                    prevFoot.bz = _mpBall.z
                    note("residual", foot.residual or 0)

                hand = resolveFigureHand(st, i)
                if hand and hand.shoulder and hand.elbow and hand.wrist:
                    poseHand = get(get(pose, "hands"), i) or None
                    if is_finite(hand.elbow.x) and is_finite(hand.wrist.y) and is_finite(hand.shoulder.z):
                        frameHandSampled = True
                    note("residual", hand.residual or 0)

                    # Upper arm direction in figure-local facing frame
                    dx = hand.elbow.x - hand.shoulder.x
                    dy = hand.elbow.y - hand.shoulder.y
                    dz = hand.elbow.z - hand.shoulder.z
                    inv = 1 / (got_2 if truthy(got_2 := math.hypot(dx, dy, dz)) else 1)
                    ux = (dx * c - dz * s) * inv
                    uy = dy * inv
                    uz = (dx * s + dz * c) * inv

                    # Forearm direction in figure-local facing frame
                    dx = hand.wrist.x - hand.elbow.x
                    dy = hand.wrist.y - hand.elbow.y
                    dz = hand.wrist.z - hand.elbow.z
                    inv = 1 / (got_3 if truthy(got_3 := math.hypot(dx, dy, dz)) else 1)
                    fx = (dx * c - dz * s) * inv
                    fy = dy * inv
                    fz = (dx * s + dz * c) * inv

                    prevArm = tr.arms[i]
                    if consecutive and prevArm.has:
                        dotU = max_pair(-1, min_pair(1, ux * prevArm.ux + uy * prevArm.uy + uz * prevArm.uz))
                        dotF = max_pair(-1, min_pair(1, fx * prevArm.fx + fy * prevArm.fy + fz * prevArm.fz))
                        deg = max_pair(math.acos(dotU), math.acos(dotF)) * radToDeg
                        note("armDeg", deg)
                    prevArm.has = True
                    prevArm.ux = ux
                    prevArm.uy = uy
                    prevArm.uz = uz
                    prevArm.fx = fx
                    prevArm.fy = fy
                    prevArm.fz = fz

                    elbowFloor = default(get(poseHand, "floor") if nil(hand.elbowFloor) else hand.elbowFloor, None)
                    if not nil(elbowFloor):
                        note("elbowDip", elbowFloor - hand.elbow.y)

                    poseGripTarget = next((g for g in pose.gripTargets if g and g.hand == i),
                        undefined) or None if isinstance(get(pose, "gripTargets"), list) else None
                    gripRef = default(default(get(poseHand, "gripAnchor") if nil(got_4 := get(poseHand,
                        "grip") if nil(got_5 := hand.gripAnchor if nil(hand.grip) else hand.grip) else got_5)
                        else got_4, poseGripTarget), None)
                    if gripRef and hand.grasp:
                        target = resolveStagePointInto(tr.figure, gripRef, _mpTmp)
                        if target:
                            note("gripSlip", vecDist3(hand.grasp, target))
                    if (hand.wristLocked or get(pose, "wristLocked")) and truthy(hand.target) and hand.grasp:
                        tgt = resolveStagePointInto(tr.figure, hand.target, _mpTmp)
                        if tgt:
                            note("residual", vecDist3(hand.grasp, tgt))

            if inCore:
                if frameFootSampled:
                    tr.sampledFootFrames += 1
                if frameHandSampled:
                    tr.sampledHandFrames += 1
            tr.lastFrame = frame

    def report(*_):
        rows = [merge(Obj(figure=tr.figure.name if truthy(tr.figure.name) else "figure"), tr.worst,
            sampledFootFrames=tr.sampledFootFrames, sampledHandFrames=tr.sampledHandFrames,
            at=merge(tr.at)) for tr in tracks]
        def worst(key):
            return max_(0, *[r[key] for r in rows])
        sampledFootFrames = fold(rows, lambda s, r: s + r.sampledFootFrames, 0)
        sampledHandFrames = fold(rows, lambda s, r: s + r.sampledHandFrames, 0)
        violations = []
        for r in rows:
            if r.sampledFootFrames <= 0:
                violations.append(Obj(code="ZERO_FOOT_COVERAGE", figure=r.figure, measured=0, required=1,
                    message=f"{js_text(r.figure)}: 0 foot frames sampled"))
            if r.sampledHandFrames <= 0:
                violations.append(Obj(code="ZERO_HAND_COVERAGE", figure=r.figure, measured=0, required=1,
                    message=f"{js_text(r.figure)}: 0 hand frames sampled"))
            if r.skate > L.footSkate:
                violations.append(Obj(code="FOOT_SKATE", figure=r.figure, measured=r.skate, required=L.footSkate,
                    frame=r.at.skate))
            if r.soleErr > L.footSkate:
                violations.append(Obj(code="FOOT_SOLE_LIFT", figure=r.figure, measured=r.soleErr, required=L.footSkate,
                    frame=r.at.soleErr))
            if r.armDeg > L.armDegPerFrame:
                violations.append(Obj(code="ARM_SPEED", figure=r.figure, measured=r.armDeg, required=L.armDegPerFrame,
                    frame=r.at.armDeg))
            if r.elbowDip > L.elbowFloorSlack:
                violations.append(Obj(code="ELBOW_BELOW_FLOOR", figure=r.figure, measured=r.elbowDip,
                    required=L.elbowFloorSlack, frame=r.at.elbowDip))
            if r.residual > L.reachResidual:
                violations.append(Obj(code="REACH_RESIDUAL", figure=r.figure, measured=r.residual,
                    required=L.reachResidual, frame=r.at.residual))
            if r.gripSlip > L.gripSlip:
                violations.append(Obj(code="GRIP_SLIP", figure=r.figure, measured=r.gripSlip, required=L.gripSlip,
                    frame=r.at.gripSlip))
        return Obj(ok=len(violations) == 0, violations=violations, rows=rows, footSkate=worst("skate"),
            soleErr=worst("soleErr"), armDegPerFrame=worst("armDeg"), elbowDip=worst("elbowDip"),
            residual=worst("residual"), gripSlip=worst("gripSlip"), sampledFootFrames=sampledFootFrames,
            sampledHandFrames=sampledHandFrames, figuresCount=len(figures))

    return Obj(sample=sample, report=report)

# Distance between a hand's solved grasp point and a grip anchor, in stage metres.
def measureGripSlip(figure=undefined, hand=undefined, anchor=undefined):
    h = resolveFigureHand(figure.state, hand)
    grasp = h.grasp
    target = resolveStagePointInto(figure, anchor, _mpTmp)
    return vecDist3(grasp, target)

# ── Biomechanical Gates: `no_crab_walk` & `no_floating_idle_hands` ──────────
def signedAngle(rad):
    return math.atan2(math.sin(rad), math.cos(rad))

def auditNoCrabWalk(samples=undefined, opts=undefined):
    """Evaluates `no_crab_walk` over a time-ordered locomotion trace for one figure.
    Each sample: `{ frame, x, z, yaw, s = 1, allowBackward = false, stageRun = 0 }`.
    """
    figure, fps, stride, limits = fields(opts, figure="figure", fps=60, stride=1, limits=PHYSICS_LIMITS)
    L = limits if limits is PHYSICS_LIMITS else merge(PHYSICS_LIMITS, limits)
    violations = []
    if not truthy(samples) or len(samples) < 2:
        return Obj(ok=True, violations=violations)

    dt = div(stride, fps)
    alphaTol = L.crabWalkMaxAngleDeg * math.pi / 180
    backTol = 155 * math.pi / 180
    span = None

    def flush(*_):
        nonlocal span
        if not span:
            return
        s = span.s
        isBack = span.kind == "backward_slide"
        violated = not span.allowBackward and span.dist > L.crabWalkBackwardMaxDistRatio * s if isBack else span.dist > L.crabWalkMaxDistRatio * s or span.durationSec > L.crabWalkMaxDurSec and span.dist > L.crabWalkDurDistRatio * s
        if violated:
            violations.append(Obj(code="no_crab_walk", figure=figure, kind=span.kind, frame=span.startFrame,
                startFrame=span.startFrame, endFrame=span.endFrame, maxHeadingErrDeg=number(fixed(span.maxErrRad * 180
                / math.pi, 2)), misalignedDist=number(fixed(span.dist, 4)), durationSec=number(fixed(span.durationSec,
                3))))
        span = None

    for i in range(len(samples)):
        cur = samples[i]
        s = default(cur.s, 1)
        run = default(cur.stageRun, 0)
        prev = at(samples, i - 1) if i > 0 and default(at(samples, i - 1).stageRun,
            0) == run and cur.frame - at(samples, i - 1).frame == stride else None
        next_ = samples[i + 1] if i + 1 < len(samples) and default(samples[i + 1].stageRun,
            0) == run and samples[i + 1].frame - cur.frame == stride else None
        if not prev and not next_:
            flush()
            continue
        vx = div(next_.x - prev.x, 2 * dt) if prev and next_ else div(next_.x - cur.x,
            dt) if next_ else div(cur.x - prev.x, dt)
        vz = div(next_.z - prev.z, 2 * dt) if prev and next_ else div(next_.z - cur.z,
            dt) if next_ else div(cur.z - prev.z, dt)
        speed = math.hypot(vx, vz)
        if speed < L.crabWalkMinSpeedRatio * s:
            flush()
            continue
        phi = math.atan2(vx, vz)
        alpha = abs(signedAngle(cur.yaw - phi))
        if alpha <= alphaTol:
            flush()
            continue
        kind = "backward_slide" if alpha >= backTol else "lateral_crab_walk"
        if not span or span.kind != kind or run != span.stageRun or cur.frame - span.endFrame != stride:
            flush()
            span = Obj(kind=kind, stageRun=run, s=s, allowBackward=bool(cur.allowBackward), startFrame=cur.frame,
                endFrame=cur.frame, maxErrRad=alpha, dist=speed * dt, durationSec=dt)
        else:
            span.endFrame = cur.frame
            span.maxErrRad = max_pair(span.maxErrRad, alpha)
            span.dist += speed * dt
            span.durationSec += dt
            span.allowBackward = span.allowBackward and bool(cur.allowBackward)
    flush()
    return Obj(ok=len(violations) == 0, violations=violations)

def auditNoFloatingIdleHands(samples=undefined, opts=undefined):
    """Evaluates `no_floating_idle_hands` over a time-ordered hand support trace for one hand.
    Each sample: `{ frame, px, py, pz, s = 1, handGap, elbowGap = Infinity, grounded, stageRun = 0 }`.
    """
    figure, hand, fps, stride, limits = fields(opts, figure="figure", hand="right", fps=60, stride=1,
        limits=PHYSICS_LIMITS)
    L = limits if limits is PHYSICS_LIMITS else merge(PHYSICS_LIMITS, limits)
    violations = []
    if not truthy(samples) or len(samples) < 2:
        return Obj(ok=True, violations=violations)

    dt = div(stride, fps)
    idleSpan = None
    ungroundedSpan = None
    reportedIdleWindows = []

    def flushIdle():
        nonlocal idleSpan
        if idleSpan and idleSpan.durationSec > L.floatingHandMaxIdleSec:
            reportedIdleWindows.append([idleSpan.startFrame, idleSpan.endFrame])
            violations.append(Obj(code="no_floating_idle_hands", reason="idle_hover", figure=figure, hand=hand,
                frame=idleSpan.startFrame, startFrame=idleSpan.startFrame, endFrame=idleSpan.endFrame,
                minGap=number(fixed(idleSpan.minGap, 4)), elbowGap=number(fixed(idleSpan.minElbowGap,
                4)) if is_finite(idleSpan.minElbowGap) else None, durationSec=number(fixed(idleSpan.durationSec, 3))))
        idleSpan = None

    def flushUngrounded():
        nonlocal ungroundedSpan
        if ungroundedSpan and ungroundedSpan.durationSec > L.floatingHandMaxGestureSec:
            overlapsIdle = any(a <= ungroundedSpan.endFrame and b >= ungroundedSpan.startFrame for a, b,
                *_ in reportedIdleWindows)
            if not overlapsIdle:
                violations.append(Obj(code="no_floating_idle_hands", reason="prolonged_ungrounded_gesture",
                    figure=figure, hand=hand, frame=ungroundedSpan.startFrame, startFrame=ungroundedSpan.startFrame,
                    endFrame=ungroundedSpan.endFrame, minGap=number(fixed(ungroundedSpan.minGap, 4)),
                    elbowGap=number(fixed(ungroundedSpan.minElbowGap, 4)) if is_finite(ungroundedSpan.minElbowGap)
                    else None, durationSec=number(fixed(ungroundedSpan.durationSec, 3))))
        ungroundedSpan = None

    for i in range(len(samples)):
        cur = samples[i]
        s = default(cur.s, 1)
        run = default(cur.stageRun, 0)
        prev = at(samples, i - 1) if i > 0 and default(at(samples, i - 1).stageRun,
            0) == run and cur.frame - at(samples, i - 1).frame == stride else None
        if not prev:
            flushIdle()
            flushUngrounded()
        vHand = div(math.hypot(cur.px - prev.px, cur.py - prev.py, cur.pz - prev.pz), dt) if prev else 0

        gapTol = L.floatingHandMaxGapRatio * s
        isGrounded = bool(cur.grounded) if cur.grounded is not undefined else cur.handGap >= -0.006 * s and cur.handGap <= gapTol

        if isGrounded:
            flushIdle()
            flushUngrounded()
            continue

        if not ungroundedSpan:
            ungroundedSpan = Obj(s=s, startFrame=cur.frame, endFrame=cur.frame, minGap=cur.handGap,
                minElbowGap=default(cur.elbowGap, math.inf), durationSec=dt)
        else:
            ungroundedSpan.endFrame = cur.frame
            if cur.handGap < ungroundedSpan.minGap:
                ungroundedSpan.minGap = cur.handGap
            if default(cur.elbowGap, math.inf) < ungroundedSpan.minElbowGap:
                ungroundedSpan.minElbowGap = cur.elbowGap
            ungroundedSpan.durationSec += dt

        if vHand < L.floatingHandIdleSpeedRatio * s:
            if not idleSpan:
                idleSpan = Obj(s=s, startFrame=cur.frame, endFrame=cur.frame, minGap=cur.handGap,
                    minElbowGap=default(cur.elbowGap, math.inf), durationSec=dt)
            else:
                idleSpan.endFrame = cur.frame
                if cur.handGap < idleSpan.minGap:
                    idleSpan.minGap = cur.handGap
                if default(cur.elbowGap, math.inf) < idleSpan.minElbowGap:
                    idleSpan.minElbowGap = cur.elbowGap
                idleSpan.durationSec += dt
        else:
            flushIdle()
    flushIdle()
    flushUngrounded()
    return Obj(ok=len(violations) == 0, violations=violations)

def createBiomechanicalProbe(limits=undefined):
    """Scene-graph biomechanical probe tracking all visible human figures
    (`userData.isHumanFigure || userData.nxFigure`) across frames for both
    `no_crab_walk` and `no_floating_idle_hands`.
    """
    if limits is undefined:
        limits = PHYSICS_LIMITS
    L = limits if limits is PHYSICS_LIMITS else merge(PHYSICS_LIMITS, limits)
    figRecords = Map()
    raycaster = THREE.Raycaster()
    rayOrigin = THREE.Vector3()
    downDir = THREE.Vector3(0, -1, 0)
    tmpV = THREE.Vector3()
    tmpW = THREE.Vector3()
    tmpP = THREE.Vector3()
    tmpAnchor = THREE.Vector3()
    tmpInv = THREE.Matrix4()
    hits = []

    def handDomeDrop(uy, s):
        u = max_pair(-1, min_pair(1, uy))
        rW = 0.022 * s
        hY = 0.028 * s
        return math.sqrt(rW * rW * (1 - u * u) + hY * hY * u * u)

    def isOpaqueSolid(mesh):
        u = mesh.userData or Obj()
        if get(u, "isContactAO") or u.nonSolid or u.excludeFromContactAudit or get(u, "isTypography") or get(u,
                "isSubtitle"):
            return False
        mat = mesh.material
        if not truthy(mat):
            return False
        list_ = mat if isinstance(mat, list) else [mat]
        for m in list_:
            if not m or m.visible is False or m.transparent:
                continue
            if is_finite(m.opacity) and m.opacity < 0.99:
                continue
            return True
        return False

    def supportYBelow(x, z, maxY, figObj, solids, declaredY):
        bestY = -math.inf
        if is_finite(declaredY) and declaredY <= maxY:
            bestY = max_pair(bestY, declaredY)
        rayOrigin.set(x, maxY + 0.02, z)
        raycaster.set(rayOrigin, downDir)
        raycaster.near = 0
        raycaster.far = 1.5
        i = 0
        while i < len(solids):
            entry = solids[i]
            if entry.owner == figObj:
                i += 1
                continue
            if not entry.aabb:
                if get(entry.mesh, "isBatchedMesh"):
                    if not entry.mesh.boundingBox and callable(get(entry.mesh, "computeBoundingBox")):
                        entry.mesh.computeBoundingBox()
                    entry.aabb = entry.mesh.boundingBox.clone().applyMatrix4(entry.mesh.matrixWorld) if entry.mesh.boundingBox else THREE.Box3()
                else:
                    g = entry.mesh.geometry
                    if not g.boundingBox:
                        g.computeBoundingBox()
                    entry.aabb = g.boundingBox.clone().applyMatrix4(entry.mesh.matrixWorld) if g.boundingBox else THREE.Box3()
            bb = entry.aabb
            if x < bb.min.x - 1e-4 or x > bb.max.x + 1e-4 or z < bb.min.z - 1e-4 or z > bb.max.z + 1e-4:
                i += 1
                continue
            if bb.min.y > maxY:
                i += 1
                continue
            set_length(hits, 0)
            entry.mesh.raycast(raycaster, hits)
            for k in range(len(hits)):
                py = hits[k].point.y
                if py <= maxY and py > bestY:
                    bestY = py
            i += 1
        return bestY

    def nearGripOrHeldProp(worldPt, s, gripAnchors, heldBoxes):
        tol = 0.028 * s
        tolSq = tol * tol
        for i in range(len(gripAnchors)):
            a = gripAnchors[i]
            dx = worldPt.x - a.x
            dy = worldPt.y - a.y
            dz = worldPt.z - a.z
            if dx * dx + dy * dy + dz * dz <= tolSq:
                return True
        for i in range(len(heldBoxes)):
            hb = heldBoxes[i]
            if worldPt.x >= hb.min.x - tol and worldPt.x <= hb.max.x + tol and worldPt.y >= hb.min.y - tol and worldPt.y <= hb.max.y + tol and worldPt.z >= hb.min.z - tol and worldPt.z <= hb.max.z + tol:
                return True
        return False

    def sample(root, frame=undefined, stageRun=undefined, *_):
        if stageRun is undefined:
            stageRun = 0
        root.updateMatrixWorld(True)
        figures = []
        solids = []
        gripAnchors = []
        heldBoxes = []
        hasSeatedOrTable = False

        def walk(obj, ownerFig=undefined, *_):
            nonlocal hasSeatedOrTable
            if not obj.visible or get(obj, "isCamera") or get(obj, "isLight"):
                return
            own = ownerFig
            if (get(obj.userData, "isHumanFigure") or get(obj.userData, "nxFigure")) and not get(obj, "isMesh"):
                figures.append(obj)
                own = obj
                u = obj.userData
                fig = u.figure or None
                hasFloor = bool(get(u, "isSeatedFigure") or u.atTableOrCounter or not nil(u.declaredTableTopY)
                    or not nil(u.tableTopY) or not nil(get(get(get(get(fig, "state"), "hands"), 0),
                    "elbowFloor")) or not nil(get(get(get(get(fig, "state"), "hands"), 1),
                    "elbowFloor")) or not nil(get(get(get(fig, "state"), "leftHand"), "elbowFloor"))
                    or not nil(get(get(get(fig, "state"), "rightHand"), "elbowFloor")) or not nil(get(get(get(get(fig,
                    "pose"), "hands"), 0), "floor")) or not nil(get(get(get(get(fig, "pose"), "hands"), 1), "floor")))
                if hasFloor and not u.excludeFromFloatingHandAudit:
                    hasSeatedOrTable = True
            if not own:
                name = obj.name if truthy(obj.name) else ""
                if get(obj.userData, "grip") or get(obj.userData,
                        "nxGrip") or name.endswith(".grip") or name.endswith(".handleFront") or name.endswith(".handleBack") or name.endswith(".pageCorner") or name.endswith(".homeL") or name.endswith(".homeR"):
                    obj.getWorldPosition(tmpAnchor)
                    gripAnchors.append(Obj(x=tmpAnchor.x, y=tmpAnchor.y, z=tmpAnchor.z))
                if get(get(get(obj.userData, "nx"), "prop"), "held"):
                    box = THREE.Box3().setFromObject(obj)
                    if not box.isEmpty():
                        heldBoxes.append(box)
            if get(obj, "isMesh") and not get(obj, "isInstancedMesh") and get(get(obj.geometry, "attributes"),
                    "position") and isOpaqueSolid(obj):
                solids.append(Obj(mesh=obj, owner=own, aabb=None))
            for i in range(length(obj.children)):
                walk(obj.children[i], own)
        walk(root, None)

        for fi in range(len(figures)):
            figObj = figures[fi]
            u = figObj.userData or Obj()
            fig = u.figure or None
            name = get(u.assemblyMeta, "id") or get(fig, "name") or figObj.name or f"figure[{fi}]"
            s = u.figureMetrics.s if is_finite(get(u.figureMetrics, "s")) else fig.dims.scale if is_finite(get(get(fig,
                "dims"), "scale")) else 1.0
            rec = figRecords.get(name)
            if not rec:
                rec = Obj(name=name, s=s, loco=[], hands=Obj(left=[], right=[]), atTable=False, sampledHandFrames=0,
                    sampledFootFrames=0)
                figRecords.set(name, rec)

            isSeatedLive = bool(get(u, "isSeatedFigure") or get(get(get(fig, "pose"), "sitStandState"),
                "seatContact") or get(get(fig, "pose"), "hips") and get(get(fig, "dims"),
                "hipStand") and fig.pose.hips.dy < fig.dims.hipStand * 0.85)

            if not isSeatedLive and not u.allowCrabWalk:
                m = figObj.matrixWorld.elements
                yaw = math.atan2(m[8], m[10])
                rec.loco.append(Obj(frame=frame, stageRun=stageRun, x=m[12], z=m[14], yaw=yaw, s=s,
                    allowBackward=bool(u.allowBackwardWalk)))

            if get(fig, "state") and (resolveFigureFoot(fig.state, 0) or resolveFigureFoot(fig.state, 1)):
                rec.sampledFootFrames += 1
            elif not isSeatedLive and not u.allowCrabWalk:
                rec.sampledFootFrames += 1

            declaredY = u.declaredTableTopY if is_finite(u.declaredTableTopY) else u.tableTopY if is_finite(u.tableTopY) else None
            hasLiveTableFloor = bool(u.atTableOrCounter or not nil(declaredY) or not nil(get(get(get(get(fig, "state"),
                "hands"), 0), "elbowFloor")) or not nil(get(get(get(get(fig, "state"), "hands"), 1),
                "elbowFloor")) or not nil(get(get(get(fig, "state"), "leftHand"), "elbowFloor"))
                or not nil(get(get(get(fig, "state"), "rightHand"), "elbowFloor")) or not nil(get(get(get(get(fig,
                "pose"), "hands"), 0), "floor")) or not nil(get(get(get(get(fig, "pose"), "hands"), 1), "floor")))
            grasps = u.activeGrasps if isinstance(u.activeGrasps, list) else []
            hasLiveHands = bool(fig and (resolveFigureHand(fig.state, 0) or resolveFigureHand(fig.state, 1)))

            if hasSeatedOrTable and not u.excludeFromFloatingHandAudit and hasLiveHands and hasLiveTableFloor:
                rec.atTable = True
                snap = Obj()
                stageMat = fig.root.parent.matrixWorld if get(fig.root, "parent") else None
                headObj = fig.head or get(u.figureJoints, "headGroup") or None

                for hi in range(2):
                    side = "right" if hi == 0 else "left"
                    hState = resolveFigureHand(fig.state, hi)
                    if not hState or not hState.grasp or not hState.elbow:
                        continue
                    poseHand = get(get(fig.pose, "hands"), hi) or None

                    tmpP.set(hState.grasp.x, hState.grasp.y, hState.grasp.z)
                    tmpV.set(hState.elbow.x, hState.elbow.y, hState.elbow.z)
                    if hState.wrist:
                        tmpW.set(hState.wrist.x, hState.wrist.y, hState.wrist.z)
                    else:
                        tmpW.copy(tmpP)

                    if stageMat:
                        tmpP.applyMatrix4(stageMat)
                        tmpV.applyMatrix4(stageMat)
                        tmpW.applyMatrix4(stageMat)

                    handMinY = tmpP.y
                    elbowMinY = tmpV.y - 0.028 * s

                    graspGrounded = False
                    gEntry = next((g for g in grasps if g and g.hand == side and g.weight >= 0.5
                        and g.reached is not False), undefined)
                    if gEntry:
                        graspGrounded = True
                    if not graspGrounded:
                        gripRef = default(get(poseHand, "gripAnchor") if nil(got := get(poseHand,
                            "grip") if nil(got_2 := hState.gripAnchor if nil(hState.grip) else hState.grip) else got_2)
                            else got, None)
                        if gripRef:
                            tgt = resolveStagePointInto(fig, gripRef, tmpAnchor)
                            if tgt:
                                if stageMat:
                                    tgt.applyMatrix4(stageMat)
                                if tgt.distanceTo(tmpP) <= 0.03 * s:
                                    graspGrounded = True
                    if not graspGrounded and nearGripOrHeldProp(tmpP, s, gripAnchors, heldBoxes):
                        graspGrounded = True
                    if not graspGrounded and (hState.wristLocked or get(fig.pose,
                            "wristLocked")) and nearGripOrHeldProp(tmpP, s * 2.5, gripAnchors, heldBoxes):
                        graspGrounded = True

                    supPalm = supportYBelow(tmpP.x, tmpP.z, handMinY + 0.012 * s, figObj, solids, declaredY)
                    supWrist = supportYBelow(tmpW.x, tmpW.z, handMinY + 0.012 * s, figObj, solids, declaredY)
                    handSupY = max_pair(supPalm, supWrist)
                    handGap = handMinY - handSupY if is_finite(handSupY) else math.inf
                    elbowSupY = supportYBelow(tmpV.x, tmpV.z, elbowMinY + 0.012 * s, figObj, solids, declaredY)
                    elbowGap = elbowMinY - elbowSupY if is_finite(elbowSupY) else math.inf

                    chinDist = math.inf
                    if headObj:
                        tmpInv.copy(headObj.matrixWorld).invert()
                        localPalm = tmpAnchor.copy(tmpP).applyMatrix4(tmpInv)
                        hNorm = math.hypot(div(localPalm.x, 0.10 * s), div(localPalm.y, 0.136 * s), div(localPalm.z,
                            0.11 * s))
                        distC = math.hypot(localPalm.x, localPalm.y, localPalm.z)
                        chinDist = max_pair(0, (max_pair(0, distC * (1 - 1 / hNorm)) if hNorm > 1e-4 else 0) - 0.022
                            * s)

                    gapTol = L.floatingHandMaxGapRatio * s
                    grounded = graspGrounded or handGap >= -0.006 * s and handGap <= gapTol or elbowGap >= -0.006 * s and elbowGap <= gapTol and chinDist <= 0.014 * s

                    snap[side] = Obj(frame=frame, stageRun=stageRun, px=tmpP.x, py=tmpP.y, pz=tmpP.z, s=s,
                        handGap=handGap, elbowGap=elbowGap, grounded=grounded)
                if truthy(snap.left) and truthy(snap.right):
                    dLR = math.hypot(snap.left.px - snap.right.px, snap.left.py - snap.right.py,
                        snap.left.pz - snap.right.pz)
                    if dLR <= 0.052 * s:
                        if snap.left.grounded and not snap.right.grounded:
                            snap.right.grounded = True
                        elif snap.right.grounded and not snap.left.grounded:
                            snap.left.grounded = True
                if truthy(snap.left):
                    rec.hands.left.append(snap.left)
                if truthy(snap.right):
                    rec.hands.right.append(snap.right)
                if truthy(snap.left) or truthy(snap.right):
                    rec.sampledHandFrames += 1
            elif hasSeatedOrTable and (get(u, "isSeatedFigure")
                    or u.atTableOrCounter) and not u.excludeFromFloatingHandAudit and u.figureArms:
                rec.atTable = True
                snap = Obj()
                for side_2 in ["left", "right"]:
                    arm = at(u.figureArms, side_2)
                    if not arm or not arm.elbow:
                        continue
                    elObj = arm.elbow
                    foreLen = max_pair(0.05 * s, abs(arm.anchor.position.y)) if arm.anchor else 0.19 * s
                    elObj.getWorldPosition(tmpV)
                    tmpW.set(0, -foreLen, 0).applyMatrix4(elObj.matrixWorld)
                    tmpP.set(0, -(foreLen + 0.014 * s), 0).applyMatrix4(elObj.matrixWorld)
                    uy = max_pair(-1, min_pair(1, (tmpW.y - tmpV.y) / max_pair(1e-6, foreLen)))
                    handMinY = tmpW.y - handDomeDrop(uy, s)
                    elbowMinY = tmpV.y - 0.028 * s

                    graspGrounded = False
                    gEntry = next((g for g in grasps if g and g.hand == side_2 and g.weight >= 0.5
                        and g.reached is not False), undefined)
                    if gEntry:
                        graspGrounded = True

                    supPalm = supportYBelow(tmpP.x, tmpP.z, handMinY + 0.01 * s, figObj, solids, declaredY)
                    supWrist = supportYBelow(tmpW.x, tmpW.z, handMinY + 0.01 * s, figObj, solids, declaredY)
                    handSupY = max_pair(supPalm, supWrist)
                    handGap = handMinY - handSupY if is_finite(handSupY) else math.inf
                    elbowSupY = supportYBelow(tmpV.x, tmpV.z, elbowMinY + 0.01 * s, figObj, solids, declaredY)
                    elbowGap = elbowMinY - elbowSupY if is_finite(elbowSupY) else math.inf

                    chinDist = math.inf
                    if get(u.figureJoints, "headGroup"):
                        tmpInv.copy(u.figureJoints.headGroup.matrixWorld).invert()
                        localPalm = tmpP.clone().applyMatrix4(tmpInv)
                        hNorm = math.hypot(div(localPalm.x, 0.071 * s), div(localPalm.y - 0.125 * s, 0.096 * s),
                            div(localPalm.z, 0.076 * s))
                        distC = math.hypot(localPalm.x, localPalm.y - 0.125 * s, localPalm.z)
                        chinDist = max_pair(0, (max_pair(0, distC * (1 - 1 / hNorm)) if hNorm > 1e-4 else 0) - 0.022
                            * s)

                    gapTol = L.floatingHandMaxGapRatio * s
                    grounded = graspGrounded or handGap >= -0.006 * s and handGap <= gapTol or elbowGap >= -0.006 * s and elbowGap <= gapTol and chinDist <= 0.014 * s

                    snap[side_2] = Obj(frame=frame, stageRun=stageRun, px=tmpP.x, py=tmpP.y, pz=tmpP.z, s=s,
                        handGap=handGap, elbowGap=elbowGap, grounded=grounded)
                if truthy(snap.left) and truthy(snap.right):
                    dLR = math.hypot(snap.left.px - snap.right.px, snap.left.py - snap.right.py,
                        snap.left.pz - snap.right.pz)
                    if dLR <= 0.052 * s:
                        if snap.left.grounded and not snap.right.grounded:
                            snap.right.grounded = True
                        elif snap.right.grounded and not snap.left.grounded:
                            snap.left.grounded = True
                if truthy(snap.left):
                    rec.hands.left.append(snap.left)
                if truthy(snap.right):
                    rec.hands.right.append(snap.right)
                if truthy(snap.left) or truthy(snap.right):
                    rec.sampledHandFrames += 1
            elif hasSeatedOrTable and (get(u, "isSeatedFigure") or u.atTableOrCounter
                    or hasLiveTableFloor) and not u.excludeFromFloatingHandAudit:
                rec.atTable = True

    def exportTraces(*_):
        out = Obj()
        for name, rec in figRecords:
            out[name] = Obj(name=rec.name, s=rec.s, atTable=rec.atTable, sampledHandFrames=rec.sampledHandFrames,
                sampledFootFrames=rec.sampledFootFrames, loco=rec.loco, hands=Obj(left=rec.hands.left,
                right=rec.hands.right))
        return out

    def report(opts=undefined, *_):
        fps, stride = fields(opts, fps=60, stride=1)
        violations = []
        sampledHandFrames = 0
        sampledFootFrames = 0
        atTableFigures = 0
        for rec in figRecords.values():
            sampledHandFrames += rec.sampledHandFrames
            sampledFootFrames += rec.sampledFootFrames
            if rec.atTable:
                atTableFigures += 1
                if rec.sampledHandFrames <= 0:
                    violations.append(Obj(code="ZERO_HAND_COVERAGE", figure=rec.name, measured=0, required=1,
                        message=f"{js_text(rec.name)}: seated/at-table figure produced 0 hand grounding samples"))
            violations.extend(auditNoCrabWalk(rec.loco, Obj(figure=rec.name, fps=fps, stride=stride,
                limits=L)).violations)
            violations.extend(auditNoFloatingIdleHands(rec.hands.left, Obj(figure=rec.name, hand="left", fps=fps,
                stride=stride, limits=L)).violations)
            violations.extend(auditNoFloatingIdleHands(rec.hands.right, Obj(figure=rec.name, hand="right", fps=fps,
                stride=stride, limits=L)).violations)
        return Obj(ok=len(violations) == 0, violations=violations, sampledHandFrames=sampledHandFrames,
            sampledFootFrames=sampledFootFrames, atTableFigures=atTableFigures, figuresCount=figRecords.size)

    return Obj(sample=sample, exportTraces=exportTraces, report=report)

# ── 3-Order Forward / Reverse / LCG-1729 Shuffled 64-Bit FNV-1a Seek Parity ─
def auditSeekParity(director=undefined, frames=undefined, opts=undefined):
    """Evaluates `director.signature(f)` (or plain function `director(f)`) over `frames`
    in Forward, Reverse, and LCG-1729 Shuffled order; all three must agree frame-by-frame.
    """
    opts = default(opts, Obj())
    seed = opts.seed
    if seed is undefined:
        seed = 1729
    if director and is_object(director):
        assertClothesDraped(director, "auditSeekParity")
    sigOf = director if callable(director) else (lambda f=undefined, *_: director.signature(f))
    forward = Map()
    mismatches = []
    for i in range(len(frames)):
        f = frames[i]
        forward.set(f, sigOf(f))
    passes = Obj(reverse=reverse(slice_of(frames)), shuffled=shuffled(frames, seed))
    for order, list_ in js_entries(passes):
        for i in range(len(list_)):
            f = list_[i]
            sig = sigOf(f)
            expected = forward.get(f)
            if sig != expected:
                mismatches.append(Obj(order=order, frame=f, expected=expected, got=sig))
    digest = createDigest()
    for i in range(len(frames)):
        digest.mixBytes(js_text(forward.get(frames[i])))
    return Obj(ok=len(mismatches) == 0, frames=len(frames), orders=["forward", "reverse", "shuffled"],
        mismatches=mismatches, digest=digest.hex(), distinct=Set(forward.values()).size)

# ── Temporal Flicker Audit (Per-Pixel Second Difference) ────────────────────
def resolveAuditRegion(region, width, height):
    if nil(region):
        return Obj(x0=0, y0=0, x1=width, y1=height)
    x0 = y0 = x1 = y1 = undefined
    if isinstance(region, list) and len(region) >= 4:
        x0, y0, x1, y1 = take(region, 4)
    elif is_object(region):
        if not nil(get(region, "x0")) or not nil(get(region, "x1")) or not nil(get(region, "y0")) or not nil(get(region,
                "y1")):
            x0 = default(get(region, "x0"), 0)
            y0 = default(get(region, "y0"), 0)
            x1 = default(get(region, "x1"), width)
            y1 = default(get(region, "y1"), height)
        elif not nil(get(region, "left")) or not nil(get(region, "right")) or not nil(get(region,
                "top")) or not nil(get(region, "bottom")):
            x0 = default(get(region, "left"), 0)
            y0 = default(get(region, "top"), 0)
            x1 = default(get(region, "right"), width)
            y1 = default(get(region, "bottom"), height)
        else:
            x0 = default(get(region, "x"), 0)
            y0 = default(get(region, "y"), 0)
            w = default(get(region, "w") if nil(get(region, "width")) else get(region, "width"), width - x0)
            h = default(get(region, "h") if nil(get(region, "height")) else get(region, "height"), height - y0)
            x1 = x0 + w
            y1 = y0 + h
    else:
        raise JsTypeError("auditTemporalFlicker: region must be null, [x0,y0,x1,y1], or a box object")
    cx0 = max_pair(0, min_pair(width, math.floor(x0)))
    cy0 = max_pair(0, min_pair(height, math.floor(y0)))
    cx1 = max_pair(0, min_pair(width, math.ceil(x1)))
    cy1 = max_pair(0, min_pair(height, math.ceil(y1)))
    if not (cx1 > cx0 and cy1 > cy0):
        raise RangeError(f"auditTemporalFlicker: empty region [{js_text(cx0)}, {js_text(cx1)}) x [{js_text(cy0)}, {js_text(cy1)}) for {js_text(width)}x{js_text(height)} frame")
    return Obj(x0=cx0, y0=cy0, x1=cx1, y1=cy1)

def auditTemporalFlicker(rgbFrames, opts=undefined):
    """Computes per-pixel temporal second-difference `|f[t+1] - 2*f[t] + f[t-1]|`
    across `>= 3` consecutive decoded RGB/RGBA frames (`{ data, width, height, channels }`).
    Detects subpixel depth-outline strobe and frame-to-frame edge oscillation.
    """
    region, maxSecondDiff, maxFlickerRatio = fields(opts, region=None, maxSecondDiff=28, maxFlickerRatio=0.004)
    if not isinstance(rgbFrames, list) or len(rgbFrames) < 3:
        raise RangeError(f"auditTemporalFlicker requires an array of >= 3 frames (got {js_text(len(rgbFrames) if isinstance(rgbFrames, list) else typeof(rgbFrames))})")
    first = rgbFrames[0]
    if not first or not truthy(first.data) or not is_integer(first.width) or not is_integer(first.height) or first.width <= 0 or first.height <= 0:
        raise JsTypeError("auditTemporalFlicker: each frame must provide { data, width, height, channels }")
    width = first.width
    height = first.height
    inferredChannels = iround(div(length(first.data), width * height))
    channels = default(first.channels, inferredChannels)
    if not is_integer(channels) or channels < 1 or channels > 4:
        raise RangeError(f"auditTemporalFlicker: unsupported channel count {js_text(channels)}")
    requiredLen = width * height * channels
    buffers = [undefined] * len(rgbFrames)
    for t in range(len(rgbFrames)):
        fr = at(rgbFrames, t)
        ch = default(get(fr, "channels"), channels)
        if not fr or not truthy(fr.data) or fr.width != width or fr.height != height or ch != channels:
            raise RangeError(f"auditTemporalFlicker: frame {t} dimensions/channels do not match frame 0")
        if length(fr.data) < requiredLen:
            raise RangeError(f"auditTemporalFlicker: frame {t} data length {length(fr.data)} < {js_text(requiredLen)}")
        buffers[t] = fr.data

    box = resolveAuditRegion(region, width, height)
    regionW = box.x1 - box.x0
    regionH = box.y1 - box.y0
    pixelCount = regionW * regionH
    rgbCount = min_pair(3, channels)
    frameCount = len(buffers)

    # Exact O(1)-memory histogram for standard 8-bit integer RGB second differences (0..510),
    # with exact Float32Array fallback if fractional pixel values are supplied.
    hist = Uint32Array(512)
    nonIntValues = None
    maxD2 = 0
    flickerPixels15 = 0
    flickerPixels30 = 0
    hotX = box.x0
    hotY = box.y0
    hotFrameIndex = 1

    y = box.y0
    while y < box.y1:
        rowBase = y * width
        x = box.x0
        while x < box.x1:
            idx = (rowBase + x) * channels
            pixMax = 0
            pixFrame = 1
            for t in range(1, frameCount - 1):
                prev = at(buffers, t - 1)
                cur = buffers[t]
                next_ = at(buffers, t + 1)
                tripletMax = 0
                for c in irange(rgbCount):
                    d2 = abs(next_[idx + c] - 2 * cur[idx + c] + prev[idx + c])
                    if d2 > tripletMax:
                        tripletMax = d2
                if tripletMax > pixMax:
                    pixMax = tripletMax
                    pixFrame = t

            if pixMax > 15:
                flickerPixels15 += 1
            if pixMax > 30:
                flickerPixels30 += 1
            if pixMax > maxD2:
                maxD2 = pixMax
                hotX = x
                hotY = y
                hotFrameIndex = pixFrame

            bin = iround(pixMax)
            if not truthy(nonIntValues) and bin >= 0 and bin <= 511 and abs(pixMax - bin) < 1e-9:
                hist[bin] += 1
            else:
                if not truthy(nonIntValues):
                    nonIntValues = []
                    for b in range(512):
                        k = 0
                        while k < hist[b]:
                            nonIntValues.append(b)
                            k += 1
                nonIntValues.append(pixMax)
            x += 1
        y += 1

    p999D2 = 0
    if truthy(nonIntValues):
        nonIntValues.sort()
        pos = 0.999 * (len(nonIntValues) - 1)
        lo = math.floor(pos)
        hi = math.ceil(pos)
        p999D2 = nonIntValues[lo] + (nonIntValues[hi] - nonIntValues[lo]) * (pos - lo)
    else:
        pos = 0.999 * (pixelCount - 1)
        loIdx = math.floor(pos)
        hiIdx = math.ceil(pos)
        cum = 0
        vLo = 0
        vHi = 0
        gotLo = False
        for b in range(512):
            cum += hist[b]
            if not gotLo and cum > loIdx:
                vLo = b
                gotLo = True
            if cum > hiIdx:
                vHi = b
                break
        p999D2 = vLo + (vHi - vLo) * (pos - loIdx)

    hotIdx = (hotY * width + hotX) * channels
    rgbSeries = [undefined] * frameCount
    for t in range(frameCount):
        buf = buffers[t]
        triple = [undefined] * int(rgbCount)
        for c in irange(rgbCount):
            triple[c] = buf[hotIdx + c]
        rgbSeries[t] = triple

    flickerRatio = flickerPixels15 / pixelCount if pixelCount > 0 else 0
    ok = maxD2 <= maxSecondDiff and flickerRatio <= maxFlickerRatio

    return Obj(ok=ok, maxD2=maxD2, p999D2=number(fixed(p999D2, 4)), flickerPixels15=flickerPixels15,
        flickerPixels30=flickerPixels30, flickerRatio=number(fixed(flickerRatio, 6)), hottestPixel=Obj(x=hotX, y=hotY,
        d2=maxD2, frameIndex=hotFrameIndex, rgb=rgbSeries), pixelCount=pixelCount, frames=frameCount, region=box)

# ── Conveyor / Circulating Prop Continuity Audit ────────────────────────────
def extractPoint3(sample):
    src = default(get(sample, "position") if nil(got := get(sample, "pos")) else got, sample)
    if isinstance(src, list) and len(src) >= 3:
        return Obj(x=number(src[0]), y=number(src[1]), z=number(src[2]))
    if truthy(src) and is_object(src) and (has(src, "x") or has(src, "y") or has(src, "z")):
        return Obj(x=number(get(src, "x")), y=number(default(get(src, "y"), 0)), z=number(default(get(src, "z"), 0)))
    return None

def pointStrictlyInVoidZone(p, zone):
    if not zone:
        return False
    if callable(zone):
        return bool(zone(p))
    if not nil(zone.center) and is_finite(zone.radius):
        c = extractPoint3(zone.center)
        if not c:
            return False
        dx = p.x - c.x
        dy = p.y - c.y
        dz = p.z - c.z
        return dx * dx + dy * dy + dz * dz < zone.radius * zone.radius

    minX = -math.inf
    maxX = math.inf
    minY = -math.inf
    maxY = math.inf
    minZ = -math.inf
    maxZ = math.inf

    if not nil(zone.min) or not nil(zone.max):
        mn = extractPoint3(zone.min) if not nil(zone.min) else None
        mx = extractPoint3(zone.max) if not nil(zone.max) else None
        if mn:
            minX = mn.x
            minY = mn.y
            minZ = mn.z
        if mx:
            maxX = mx.x
            maxY = mx.y
            maxZ = mx.z
    elif not nil(zone.center) and (not nil(zone.halfSize) or not nil(zone.size)):
        c = extractPoint3(zone.center)
        def fn():
            s = extractPoint3(zone.size)
            return Obj(x=s.x * 0.5, y=s.y * 0.5, z=s.z * 0.5) if s else None
        hs = extractPoint3(zone.halfSize) if not nil(zone.halfSize) else fn()
        if not c or not hs:
            return False
        minX = c.x - abs(hs.x)
        maxX = c.x + abs(hs.x)
        minY = c.y - abs(hs.y)
        maxY = c.y + abs(hs.y)
        minZ = c.z - abs(hs.z)
        maxZ = c.z + abs(hs.z)
    else:
        if isinstance(zone.x, list):
            minX = zone.x[0]
            maxX = zone.x[1]
        if isinstance(zone.y, list):
            minY = zone.y[0]
            maxY = zone.y[1]
        if isinstance(zone.z, list):
            minZ = zone.z[0]
            maxZ = zone.z[1]
        if is_finite(zone.minX):
            minX = zone.minX
        if is_finite(zone.maxX):
            maxX = zone.maxX
        if is_finite(zone.minY):
            minY = zone.minY
        if is_finite(zone.maxY):
            maxY = zone.maxY
        if is_finite(zone.minZ):
            minZ = zone.minZ
        if is_finite(zone.maxZ):
            maxZ = zone.maxZ

    return p.x > minX and p.x < maxX and p.y > minY and p.y < maxY and p.z > minZ and p.z < maxZ

def pointInAnyVoidZone(p, voidZones):
    for i in range(len(voidZones)):
        if pointStrictlyInVoidZone(p, voidZones[i]):
            return True
    return False

def normalizeConveyorTracks(entries):
    tracks = Map()
    def pushSample(id, sample, fallbackIndex):
        list_ = tracks.get(id)
        if not truthy(list_):
            list_ = []
            tracks.set(id, list_)
        push(list_, Obj(sample=sample, order=fallbackIndex))

    if isinstance(entries, list):
        for i in range(len(entries)):
            item = at(entries, i)
            if not item or not is_object(item):
                continue
            nested = default(item.trace if nil(got := item.frames if nil(item.samples) else item.samples) else got,
                None)
            if isinstance(nested, list):
                id = js_text(f"prop_{i}" if nil(got_2 := item.prop if nil(got_3 := item.name if nil(item.id)
                    else item.id) else got_3) else got_2)
                for j in range(len(nested)):
                    pushSample(id, nested[j], j)
            else:
                id = js_text(default(item.prop if nil(got_4 := item.name if nil(item.id) else item.id) else got_4,
                    "prop_0"))
                pushSample(id, item, i)
    elif truthy(entries) and is_object(entries):
        for id, list_ in js_entries(entries):
            if not isinstance(list_, list):
                continue
            for j in range(len(list_)):
                pushSample(id, list_[j], j)

    normalized = []
    for id, items in tracks:
        hasExplicitFrames = all(is_finite(get(it.sample, "frame")) for it in items)
        if hasExplicitFrames:
            items.sort(key=lambda a: a.sample.frame)
        normalized.append(Obj(id=id, hasExplicitFrames=hasExplicitFrames, samples=[Obj(frame=it.sample.frame
            if hasExplicitFrames else idx, stageRun=default(get(it.sample, "stageRun"), 0), visible=get(it.sample,
            "visible") is not False, pos=extractPoint3(it.sample)) for idx, it in enumerate(items)]))
    return normalized

def auditConveyorContinuity(entries, opts=undefined):
    """Verifies that moving/circulating conveyor props never teleport or visibility-pop
    in visible space. A step `|pos[f] - pos[f-1]| > maxJumpMeters` is legal ONLY when
    BOTH endpoints lie strictly inside declared hooded `voidZones` (whether rendered
    inside an opaque hood or with `visible === false` inside a void).
    """
    maxJumpMeters, voidZones, stride = fields(opts, maxJumpMeters=0.04, voidZones=[], stride=1)
    zones = voidZones if isinstance(voidZones, list) else []
    tracks = normalizeConveyorTracks(entries)
    violations = []
    checkedSteps = 0
    maxVisibleJump = 0

    for ti in range(len(tracks)):
        track = tracks[ti]
        samples = track.samples
        for i in range(len(samples)):
            cur = samples[i]
            if not truthy(cur.pos) or not is_finite(cur.pos.x) or not is_finite(cur.pos.y) or not is_finite(cur.pos.z):
                violations.append(Obj(code="CONVEYOR_NON_FINITE", prop=track.id, fromFrame=cur.frame, toFrame=cur.frame,
                    message=f"{js_text(track.id)}: non-finite position at frame {js_text(cur.frame)}"))
                continue
            if i == 0:
                continue
            prev = at(samples, i - 1)
            if not truthy(prev.pos) or not is_finite(prev.pos.x) or not is_finite(prev.pos.y) or not is_finite(prev.pos.z):
                continue
            if prev.stageRun != cur.stageRun:
                continue
            if track.hasExplicitFrames and cur.frame - prev.frame != stride:
                continue

            checkedSteps += 1
            jump = math.hypot(cur.pos.x - prev.pos.x, cur.pos.y - prev.pos.y, cur.pos.z - prev.pos.z)
            prevInVoid = pointInAnyVoidZone(prev.pos, zones)
            curInVoid = pointInAnyVoidZone(cur.pos, zones)
            bothInVoid = prevInVoid and curInVoid

            if (prev.visible or cur.visible) and not bothInVoid and jump > maxVisibleJump:
                maxVisibleJump = jump

            if jump > maxJumpMeters and not bothInVoid:
                violations.append(Obj(code="CONVEYOR_TELEPORT", prop=track.id, fromFrame=prev.frame, toFrame=cur.frame,
                    jumpMeters=number(fixed(jump, 6)), maxJumpMeters=maxJumpMeters, fromPos=[prev.pos.x, prev.pos.y,
                    prev.pos.z], toPos=[cur.pos.x, cur.pos.y, cur.pos.z], fromInVoid=prevInVoid, toInVoid=curInVoid,
                    fromVisible=prev.visible, toVisible=cur.visible))
            elif prev.visible != cur.visible and not prevInVoid and not curInVoid:
                violations.append(Obj(code="CONVEYOR_VISIBILITY_POP", prop=track.id, fromFrame=prev.frame,
                    toFrame=cur.frame, jumpMeters=number(fixed(jump, 6)), maxJumpMeters=maxJumpMeters,
                    fromPos=[prev.pos.x, prev.pos.y, prev.pos.z], toPos=[cur.pos.x, cur.pos.y, cur.pos.z],
                    fromInVoid=prevInVoid, toInVoid=curInVoid, fromVisible=prev.visible, toVisible=cur.visible))

    return Obj(ok=len(violations) == 0, checkedProps=len(tracks), checkedSteps=checkedSteps,
        maxVisibleJump=number(fixed(maxVisibleJump, 6)), maxJumpMeters=maxJumpMeters, voidZonesCount=length(zones),
        violations=violations)

