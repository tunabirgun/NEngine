# SPDX-License-Identifier: MIT
# Translated from src/characters/dustpan_work.js. Do not edit.
"""NEngine Dustpan Sweeping (`crouch` & `long_handle`)

Complete seek-safe, frame-pure choreography for sweeping floor litter into a dustpan and
emptying it cleanly into a waste bin:
  - `'crouch'` mode: staggered crouch with rear heel lift and balanced forward trunk lean,
    short-handle dustpan lip pressed flush on `y = 0` (`<= 1.0 mm`), 3–4 crisp hand-brush
    strokes pulling litter over the front lip into the pan interior, a final "last line of
    dust" pullback with subtle raised-handle tilt, smooth upright rise carrying the filled pan
    level, foot-by-foot turn/step to the waste bin, and clean pouring tilt over the bin rim.
  - `'long_handle'` mode: upright lobby sweeping holding a long-handle dustpan grounded
    (`<= 1.0 mm` from `y = 0`) in the off-hand and a fitted broom in the sweeping hand, short
    controlled broom strokes pulling litter over the lip, final pullback stroke, level lift,
    foot-by-foot turn/step to the bin, and clean emptying tilt over the bin rim.

Physical litter continuity is solved analytically per particle as a pure function of time `t`:
grounded on `y = 0` -> swept over the front lip (never clipping beneath the pan) -> seated in
a compact mound inside the pan -> carried rigidly during lift/turn -> slides down the tilted
floor -> ballistic fall strictly inside the bin opening -> settled flat on the bin floor with
zero pieces remaining on the ground.
"""
import math
from ..js import (Float32Array, Int32Array, JsTypeError, Map, Obj, RangeError, assign, default, div, fields, fixed,
    fold, freeze_data, get, includes, irange, iround, is_finite, is_integer, is_object, length, map_with, merge, nil,
    put, rem, take as js_take, text, truthy, undefined, whole)
from ..core import three as T
from ..core.math import (clamp, DEG, hash01, hashSeed, lerp, wrapAngle)
from ..kinematics.springs import minJerk
from .figures import RIG, clonePose
from .pose_schema import createPoseBuffer, clonePoseInto
from .prop_choreography import (armAngles, comfortSpin, copyPose, createBodyFrames, createHold, placeKey, tryPoses,
    wristStrain, writeKey)
from .motions import setStageTransform
from .foot_steps import planFootSteps, planTurnInPlace
from .clothing import restClothes
from .arm_posture import readArmPosture
from .body_outline import armDepth, bodyOutlineOf
from ..library.common import (expose, gripAnchor, markDynamic, seat, uid)
from ..library.anchors import tagAnchors
from ..validation.proof import withChecked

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

# Supported dustpan sweeping modes.
DUSTPAN_MODES = freeze_data(["crouch", "long_handle"])

# Audit thresholds for `auditDustpanSweep()`.
DUSTPAN_LIMITS = freeze_data(Obj(lipMaxGap=0.001,  # 1.0 mm max lip height above floor while sweeping
lipMaxUnder=0.001,  # 1.0 mm max lip penetration below floor
grip=0.002,  # 2.0 mm max hand-to-handle residual
wrist=1.25,  # max normalized wrist strain
litterUnderFloor=0.004,  # 4.0 mm max litter penetration under floor
litterUnderPan=0.002,  # 2.0 mm max litter dip below pan floor once inside pan
litterRemainingMax=0,  # zero litter pieces left on floor at end
))

# Zero-GC scratch objects reused across evaluation loops.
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
_posture = Obj()
_angles = Obj(flex=0, dev=0, twist=0, elbow=0)
_frames = createBodyFrames()

def s5(u, *_):
    x = clamp(u, 0, 1)
    return x * x * x * (10 + x * (6 * x - 15))

def windowEase(t, start, dur):
    if not dur > 1e-9:
        return 1 if t >= start else 0
    return s5(div(t - start, dur))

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

def ensureLegsGrounded(pose, fig, wStep=1):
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
        clamped = clamp(div(excess + 0.025 * s, 0.05 * s), 0, 1)
        softDrop = excess if excess > 0.025 * s else 0.025 * s * clamped * clamped * (3 - 2 * clamped) * 0.5 + max(0,
            excess) * 0.5
        pose.hips.dy -= max(0, softDrop) * wStep

# ── Watertight Procedural Cleaning Props ─────────────────────────────────────
def buildSolidPrism(K, parent, partName, a, b, mat):
    n = length(a)
    pos = []
    for ring in [a, b]:
        for q in ring:
            pos.extend([q[0], q[1], q[2]])
    idx = []
    i = 1
    while i + 1 < n:
        idx.extend([0, i + 1, i, n, n + i, n + i + 1])
        i += 1
    for i in irange(n):
        j = rem(i + 1, n)
        idx.extend([i, j, n + i, j, n + j, n + i])
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setIndex(idx)
    K.ensureOutward(geo)
    flat = geo.toNonIndexed()
    flat.computeVertexNormals()
    K.applyBoxProjectedUVs(flat, 0.25)
    m = K.solid(K.mesh(parent, flat, mat))
    m.name = partName
    return m

def createHandDustpan(K, parent, opts=undefined):
    """Watertight short-handle dustpan for crouch sweeping.
    Origin at the center of the front rubber lip on `y = 0`; pan interior extends along `+Z`,
    handle extends rearward along `+Z` tilted gently upward for comfortable floor-level grip.
    """
    if opts is undefined:
        opts = Obj()
    width, depth, height, handleLength, handlePitch = fields(opts, width=0.22, depth=0.20, height=0.056,
        handleLength=0.145, handlePitch=undefined)
    if handlePitch is undefined:
        handlePitch = 26 * DEG
    if not (width > 0.10 and width < 0.50) or not (depth > 0.08 and depth < 0.45) or not (height > 0.025
            and height < 0.18):
        raise RangeError("createHandDustpan: expected width 0.10..0.50 m, depth 0.08..0.45 m, height 0.025..0.18 m")
    if not (handleLength > 0.06 and handleLength < 0.40):
        raise RangeError("createHandDustpan: expected handleLength 0.06..0.40 m")

    g = markDynamic(seat(K.anchor(parent, uid("HandDustpan", opts.name)), opts))
    name = g.name
    panMat = K.mat("#4C6673", 0.46, 0.28) if nil(opts.panMat) else opts.panMat
    lipMat = K.mat("#2A2E32", 0.88, 0.04) if nil(opts.lipMat) else opts.lipMat
    woodMat = K.mat("#9B764E", 0.78, 0.02) if nil(opts.woodMat) else opts.woodMat

    t = 0.003
    lipDepth = 0.016
    lipFrontY = 0.0008
    lipBackY = 0.0020
    backTop = 0.0045
    hw = 0.5 * width

    def floor(z=undefined, *_):
        if z <= lipDepth:
            return lerp(lipFrontY, lipBackY, clamp(z / lipDepth, 0, 1))
        return lerp(lipBackY, backTop, clamp((z - lipDepth) / max(1e-4, depth - lipDepth), 0, 1))

    # Rubber front lip flush at y = 0.
    buildSolidPrism(K, g, f"{text(name)}.lip", [[-hw, 0, 0], [hw, 0, 0], [hw, 0, lipDepth], [-hw, 0, lipDepth]], [[-hw,
        lipFrontY, 0], [hw, lipFrontY, 0], [hw, lipBackY, lipDepth], [-hw, lipBackY, lipDepth]], lipMat)

    # Main pan floor sitting flat on y = 0 behind the rubber lip.
    buildSolidPrism(K, g, f"{text(name)}.floor", [[-hw, 0, lipDepth], [hw, 0, lipDepth], [hw, 0, depth], [-hw, 0,
        depth]], [[-hw, lipBackY, lipDepth], [hw, lipBackY, lipDepth], [hw, backTop, depth], [-hw, backTop, depth]],
        panMat)

    # Tapered closed side walls on top of the floor.
    zRise = min(0.042, 0.24 * depth)
    noseH = min(0.024, 0.48 * height)
    def sideProfile(x):
        return [[x, floor(lipDepth), lipDepth], [x, noseH, zRise], [x, height, depth], [x, floor(depth), depth]]
    buildSolidPrism(K, g, f"{text(name)}.side.left", sideProfile(-hw), sideProfile(-hw + t), panMat)
    buildSolidPrism(K, g, f"{text(name)}.side.right", sideProfile(hw - t), sideProfile(hw), panMat)

    # Back wall closing the rear of the pan.
    buildSolidPrism(K, g, f"{text(name)}.back", [[-hw, 0, depth], [hw, 0, depth], [hw, height, depth], [-hw, height,
        depth]], [[-hw, 0, depth + t], [hw, 0, depth + t], [hw, height, depth + t], [-hw, height, depth + t]], panMat)

    # Angled rear wooden handle with steel ferrule.
    radius = 0.0115
    hY0 = height - 0.011
    hZ0 = depth + t - 0.002
    ay = math.sin(handlePitch)
    az = math.cos(handlePitch)
    rotX = math.pi * 0.5 - handlePitch

    ferrule = K.cyl(g, panMat, 0, hY0 + 0.013 * ay, hZ0 + 0.013 * az, 0.0138, 0.028, 16)
    ferrule.rotation.x = rotX
    ferrule.name = f"{text(name)}.ferrule"

    stick = K.cyl(g, woodMat, 0, hY0 + (0.018 + 0.5 * handleLength) * ay, hZ0 + (0.018 + 0.5 * handleLength) * az,
        radius, handleLength, 16)
    stick.rotation.x = rotX
    stick.name = f"{text(name)}.handle"

    # Grip anchor named 'top' to unify interface with `library.createDustpan()`.
    gDist = 0.018 + 0.54 * handleLength
    gx = 0
    gy = hY0 + gDist * ay
    gz = hZ0 + gDist * az
    grip = Obj(name="top", node=gripAnchor(K, g, f"{text(name)}.top", gx, gy, gz, "power_16"), y=[0, ay, az], z=[0, az,
        -ay], radius=radius, length=0.095, hands=1, role="operate", handPose="power_16")
    tagAnchors(g, Obj(grips=[grip]))

    return expose(g, Obj(), Obj(), Obj(kind="dustpan", variant="hand", width=width, depth=depth, height=height,
        handleLength=handleLength, handlePitch=handlePitch, stick=handleLength, floor=floor, gripLocal=freeze_data([gx,
        gy, gz])))

def createHandBrush(K, parent, opts=undefined):
    """Watertight short wooden-backed hand brush (dustpan whisk brush) with flexing closed-prism
    bristle bundles. Origin at bottom center of bristle tips (`y = 0`); wide bristle head runs
    along `X`, sweeps along `+Z`, and wooden handle extends rearward along `-Z` tilted gently upward.
    """
    if opts is undefined:
        opts = Obj()
    width, bristles, handleLength, handlePitch = fields(opts, width=0.150, bristles=0.056, handleLength=0.165,
        handlePitch=undefined)
    if handlePitch is undefined:
        handlePitch = 18 * DEG
    if not (width > 0.07 and width < 0.35) or not (bristles > 0.025 and bristles < 0.14):
        raise RangeError("createHandBrush: expected width 0.07..0.35 m and bristles 0.025..0.14 m")
    if not (handleLength > 0.05 and handleLength < 0.30):
        raise RangeError("createHandBrush: expected handleLength 0.05..0.30 m")

    g = markDynamic(seat(K.anchor(parent, uid("HandBrush", opts.name)), opts))
    name = g.name
    woodMat = K.mat("#9E7548", 0.78, 0.02) if nil(opts.woodMat) else opts.woodMat
    bristleMat = K.mat("#C6A264", 0.94, 0) if nil(opts.bristleMat) else opts.bristleMat

    # Closed 5-sided bristle bundles (watertight, deform via `api.settle`).
    rows = 3
    cols = 10
    SIDES = 5
    RINGS = 4
    pos = []
    share = []
    foot = []
    index = []
    for r in range(rows):
        for c in range(cols):
            key = hashSeed(name, 100 * r + c)
            u = (c + 0.5 + 0.22 * (hash01(key, 1) - 0.5)) / cols - 0.5
            v = (r + 0.5) / rows - 0.5
            cut = 0.002 * hash01(key, 2)
            first = whole(len(pos) / 3)
            for k in range(RINGS):
                w = div(k, RINGS - 1)
                y = lerp(cut, bristles, w)
                x = u * lerp(width * 0.96, width * 0.88, w)
                z = v * lerp(0.032, 0.024, w)
                thick = lerp(0.0052, 0.0042, w)
                for s in range(SIDES):
                    a = 2 * math.pi * (s + 0.5 * k) / SIDES
                    pos.extend([x + thick * math.cos(a), y, z + thick * math.sin(a)])
                    share.append(w)
                    foot.append(cut)
            k = 0
            while k + 1 < RINGS:
                for s in range(SIDES):
                    a = first + k * SIDES + s
                    b = first + k * SIDES + (s + 1) % SIDES
                    index.extend([a, a + SIDES, b, b, a + SIDES, b + SIDES])
                k += 1
            last = first + (RINGS - 1) * SIDES
            s = 1
            while s + 1 < SIDES:
                index.extend([first, first + s, first + s + 1])
                index.extend([last, last + s + 1, last + s])
                s += 1
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setIndex(index)
    K.ensureOutward(geo)
    geo.computeVertexNormals()
    head = K.mesh(g, geo, bristleMat)
    head.name = f"{text(name)}.bristles"

    # Wooden brush stock on top of bristles.
    stockH = 0.022
    stockD = 0.036
    K.boxOn(g, woodMat, 0, bristles - 0.002, 0, width, stockH, stockD).name = f"{text(name)}.stock"

    # Angled wooden handle extending rearward along -Z from the back center of the stock.
    radius = 0.0115
    ay = math.sin(handlePitch)
    az = -math.cos(handlePitch)
    hY0 = bristles + stockH * 0.52
    hZ0 = -0.5 * stockD + 0.004
    rotX = -(math.pi * 0.5 - handlePitch)
    handle = K.cyl(g, woodMat, 0, hY0 + 0.5 * handleLength * ay, hZ0 + 0.5 * handleLength * az, radius, handleLength,
        16)
    handle.rotation.x = rotX
    handle.name = f"{text(name)}.handle"

    rest = Float32Array(pos)

    def settle(item=undefined, bend=undefined, *_):
        if item is undefined:
            item = [0, 1, 0, 0]
        nx, ny, nz, d = js_take(item, 4)
        if bend is undefined:
            bend = 0
        b = clamp(bend, -0.55 * bristles, 0.55 * bristles)
        p = geo.attributes.position
        invNy = div(1, ny) if abs(ny) > 1e-4 else 1
        for i in irange(p.count):
            w = share[i]
            low = (1 - w) * (1 - w)
            x = rest[3 * i]
            z = rest[3 * i + 2] + b * low
            gY = -(d + nx * x + nz * (rest[3 * i + 2] + b)) * invNy
            p.setY(i, lerp(min(max(foot[i], gY), 0.78 * bristles), bristles, w))
            p.setZ(i, z)
        p.needsUpdate = True

    gDist = 0.54 * handleLength
    gy = hY0 + gDist * ay
    gz = hZ0 + gDist * az
    grip = Obj(name="grip", node=gripAnchor(K, g, f"{text(name)}.grip", 0, gy, gz, "power_16"), y=[0, ay, az], z=[0,
        -az, ay], radius=radius, length=0.095, hands=1, role="operate", handPose="power_16")
    tagAnchors(g, Obj(grips=[grip]))

    return expose(g, Obj(settle=settle), Obj(), Obj(kind="hand_brush", width=width, bristles=bristles,
        handleLength=handleLength, shaftRadius=radius, gripLocal=freeze_data([0, gy, gz]), tips=Obj(sides=SIDES,
        rings=RINGS, bundles=rows * cols)))

def createWasteBin(K, parent, opts=undefined):
    """Watertight open-top tapered waste bin with a real hollow interior so poured litter falls cleanly
    inside and rests on the inner bottom floor.
    """
    if opts is undefined:
        opts = Obj()
    height, radiusTop, radiusBottom, wall, floorThick, segs = fields(opts, height=0.40, radiusTop=0.165,
        radiusBottom=0.130, wall=0.009, floorThick=0.015, segs=28)
    if not (height > 0.18 and height < 1.1) or not (radiusTop > 0.08 and radiusTop < 0.45):
        raise RangeError("createWasteBin: expected height 0.18..1.1 m and radiusTop 0.08..0.45 m")
    if not (radiusBottom > 0.05 and radiusBottom <= radiusTop) or not (wall > 0.002 and wall < 0.04):
        raise RangeError("createWasteBin: invalid bottom radius or wall thickness")

    g = markDynamic(seat(K.anchor(parent, uid("WasteBin", opts.name)), opts))
    name = g.name
    bodyMat = K.mat("#545C62", 0.56, 0.32) if nil(opts.bodyMat) else opts.bodyMat
    rimMat = K.mat("#3A4046", 0.45, 0.42) if nil(opts.rimMat) else opts.rimMat

    rimH = 0.008
    rOutRim = radiusTop + 0.005
    rInTop = radiusTop - wall
    rInBot = radiusBottom - wall

    # Closed revolution profile (strictly non-self-intersecting, single 2-manifold).
    # Pole at bottom center -> outer base -> outer wall -> rolled top rim -> inner wall -> inner base -> inner pole.
    rings = [[radiusBottom, 0], [radiusTop, height - rimH], [rOutRim, height], [rOutRim, height + rimH], [rInTop,
        height + rimH], [rInTop, height - rimH], [rInBot, floorThick]]
    nR = len(rings)
    pos = []
    idx = []

    # Bottom outer center pole (0) and inner floor center pole (1).
    pos.extend([0, 0, 0])
    pos.extend([0, floorThick, 0])

    for r in range(nR):
        rad, y = js_take(rings[r], 2)
        for s in irange(segs):
            a = div(2 * math.pi * s, segs)
            pos.extend([rad * math.cos(a), y, rad * math.sin(a)])

    def ringStart(r):
        return 2 + r * segs

    # Bottom outer cap (normal pointing -Y).
    for s in irange(segs):
        sNext = rem(s + 1, segs)
        idx.extend([0, ringStart(0) + s, ringStart(0) + sNext])
    # Quads connecting consecutive profile rings.
    for r in range(nR - 1):
        a0 = ringStart(r)
        b0 = ringStart(r + 1)
        for s in irange(segs):
            sNext = rem(s + 1, segs)
            idx.extend([a0 + s, b0 + s, a0 + sNext])
            idx.extend([a0 + sNext, b0 + s, b0 + sNext])
    # Inner floor cap (normal pointing +Y).
    lastRing = ringStart(nR - 1)
    for s in irange(segs):
        sNext = rem(s + 1, segs)
        idx.extend([1, lastRing + sNext, lastRing + s])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setIndex(idx)
    K.ensureOutward(geo)
    geo.computeVertexNormals()
    K.applyBoxProjectedUVs(geo, 0.3)
    mesh = K.solid(K.mesh(g, geo, bodyMat))
    mesh.name = f"{text(name)}.body"

    # Subtle decorative base ring collar (separate closed solid, strictly outside outer wall).
    baseBand = K.cylOn(g, rimMat, 0, 0, 0, radiusBottom + 0.002, 0.022, segs)
    baseBand.name = f"{text(name)}.baseRing"

    return expose(g, Obj(), Obj(), Obj(kind="waste_bin", height=height, rimY=height + rimH, radius=rOutRim,
        innerRadius=rInTop, innerBotRadius=rInBot, floorY=floorThick))

# ── Bin Descriptor Helper ────────────────────────────────────────────────────
def resolveBinSpec(bin, root):
    if not bin:
        # Default bin to the figure's left-front (~68 deg left, 0.62 m away).
        p = localToStage(root, 0.56, 0, 0.24, [0, 0, 0])
        return freeze_data(Obj(x=p[0], y=p[1], z=p[2], rimY=0.408, radius=0.17, innerRadius=0.156, innerBotRadius=0.121,
            floorY=0.015))
    if get(bin, "isObject3D"):
        bin.updateWorldMatrix(True, False)
        wp = bin.getWorldPosition(V())
        info = get(bin.userData, "info")
        if info and is_finite(info.rimY):
            return freeze_data(Obj(x=wp.x, y=wp.y, z=wp.z, rimY=wp.y + info.rimY, radius=default(info.radius, 0.17),
                innerRadius=default(info.innerRadius, 0.14), innerBotRadius=default(info.innerRadius
                if nil(info.innerBotRadius) else info.innerBotRadius, 0.11), floorY=wp.y + default(info.floorY, 0.015)))
        box = T.Box3().setFromObject(bin)
        r = 0.5 * min(box.max.x - box.min.x, box.max.z - box.min.z)
        return freeze_data(Obj(x=0.5 * (box.min.x + box.max.x), y=box.min.y, z=0.5 * (box.min.z + box.max.z),
            rimY=box.max.y, radius=r, innerRadius=r * 0.88, innerBotRadius=r * 0.72, floorY=box.min.y + 0.018))
    if is_object(bin) and is_finite(bin.x) and is_finite(bin.z):
        r = default(bin.radius, 0.165)
        return freeze_data(Obj(x=bin.x, y=default(bin.y, 0), z=bin.z, rimY=default(bin.y, 0) + default(bin.rimY, 0.408),
            radius=r, innerRadius=default(bin.innerRadius, r * 0.90), innerBotRadius=default(bin.innerBotRadius,
            r * 0.74), floorY=default(bin.y, 0) + default(bin.floorY, 0.015)))
    raise JsTypeError("planDustpanSweep: bin must be a WasteBin Object3D or { x, z, rimY, radius } descriptor")

# ── Swivel & Hold Optimization ───────────────────────────────────────────────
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

def solveSwivelForKeys(figure, outline, poseBuf, hand, keyList, opts=undefined):
    preferSwivel, maxAbd = fields(opts, preferSwivel=0, maxAbd=46)
    s = figure.dims.scale
    bestSw = preferSwivel
    bestCost = math.inf

    # Evaluate per-key outline once (trunk/legs do not depend on arm swivel!), cutting planning time ~10x.
    def evalSw(sw):
        nonlocal bestCost, bestSw
        worst = 0
        for k in range(len(keyList)):
            src = keyList[k]
            body, key = src.body, src.key
            copyPose(poseBuf, body)
            writeKey(poseBuf.hands[hand], key, _frames)
            poseBuf.hands[hand].swivel = sw
            poseBuf.hands[hand].shape = key.shape
            figure.applyPose(poseBuf)
            figure.root.updateMatrixWorld(True)
            if outline:
                outline.update(None, Obj(unpressed=True))
            readArmPosture(figure, hand, _posture)
            w = wristStrain(armAngles(figure, hand, _angles))
            dBody = armDepth(figure, hand, Obj(outline=outline, includeHand=False, from06=False, signed=True,
                skipUpdate=True)) if outline else -0.02
            resid = figure.state.hands[hand].residual
            overBody = max(0, dBody + 0.005 * s)
            overAbd = max(0, _posture.abduction - maxAbd)
            overBeh = max(0, _posture.behind - 0.20)
            overInside = max(0, _posture.inside + 0.004)
            insideOut = 1 if _posture.drawnIn > 0.36 and _posture.goesOut > 0.18 else 0
            overLevel = 1 if _posture.level > 0.35 and _posture.raised < 0.06 else 0
            overWrist = max(0, w - 1.05)
            cost = overBody * 2400 + overInside * 2200 + insideOut * 2800 + overLevel * 500 + overAbd * 35 + overBeh * 450 + overWrist * 900 + max(0,
                resid - 0.001) * 1200 + abs(sw - preferSwivel) * 0.15
            if cost > worst:
                worst = cost
        if worst < bestCost:
            bestCost = worst
            bestSw = sw

    sw = -1.40
    while sw <= 1.20:
        evalSw(sw)
        sw += 0.15
    c = bestSw
    sw = c - 0.15
    while sw <= c + 0.15:
        evalSw(sw)
        sw += 0.03
    return bestSw

# ── Main Planner: `planDustpanSweep` ─────────────────────────────────────────
def planDustpanSweep(figure, base, opts=undefined):
    """Plans a complete dustpan sweeping + bin emptying sequence.

    @param {object} figure - NEngine figure from `createFigure()`.
    @param {object} base - Standing pose of the figure.
    @param {object} opts
    @param {'crouch'|'long_handle'} [opts.mode='crouch']
    @param {THREE.Object3D} opts.dustpan - `createHandDustpan()` (crouch) or `createDustpan()` (long_handle).
    @param {THREE.Object3D} opts.broom - `createHandBrush()` (crouch) or `createBroom()` (long_handle).
    @param {THREE.Object3D|object} [opts.bin] - `createWasteBin()` or `{ x, z, rimY, radius }`.
    @param {THREE.Object3D} [opts.litter] - `createLitter()` floor particles.
    @param {number} [opts.strokes=4] - Number of sweep strokes (3 main + 1 last-line stroke by default).
    @param {number} [opts.pace=1] - Speed multiplier (> 0).
    @param {string|number} [opts.seed] - Deterministic seed.
    """
    if opts is undefined:
        opts = Obj()
    if not get(figure, "root") or not isinstance(figure.arms, list) or not isinstance(figure.legs, list):
        raise JsTypeError("planDustpanSweep: expected a figure from createFigure()")
    if not get(base, "root") or not isinstance(base.feet, list) or not isinstance(base.hands, list):
        raise JsTypeError("planDustpanSweep: expected a valid standing base pose")

    mode = default(opts.mode, "crouch")
    if not includes(DUSTPAN_MODES, mode):
        raise RangeError(f"planDustpanSweep: expected mode 'crouch' or 'long_handle' (got \"{text(mode)}\")")
    dustpan = opts.dustpan
    broom = opts.broom
    if not get(get(dustpan, "userData"), "info") or dustpan.userData.info.kind != "dustpan":
        raise RangeError("planDustpanSweep: expected a dustpan from createHandDustpan() or createDustpan()")
    broomKind = get(get(get(broom, "userData"), "info"), "kind")
    if mode == "crouch" and broomKind != "hand_brush":
        raise RangeError("planDustpanSweep: crouch mode expects a hand brush from createHandBrush()")
    if mode == "long_handle" and broomKind != "broom":
        raise RangeError("planDustpanSweep: long_handle mode expects an upright broom from createBroom()")

    strokeCount = default(opts.strokes, 4)
    if not is_integer(strokeCount) or strokeCount < 2 or strokeCount > 6:
        raise RangeError("planDustpanSweep: strokes must be an integer between 2 and 6")
    pace = default(opts.pace, 1)
    if not is_finite(pace) or pace <= 0:
        raise RangeError("planDustpanSweep: pace must be a positive finite number")
    seed = hashSeed(default(figure.name if nil(opts.seed) else opts.seed, 1))
    litter = default(opts.litter, None)
    if litter and get(get(litter.userData, "info"), "kind") != "litter":
        raise JsTypeError("planDustpanSweep: expected litter from createLitter()")

    panInfo = dustpan.userData.info
    broomInfo = broom.userData.info
    s = figure.dims.scale
    build = default(figure.build, 1)
    root0 = Obj(x=base.root.x if truthy(base.root.x) else 0, y=base.root.y if truthy(base.root.y) else 0,
        z=base.root.z if truthy(base.root.z) else 0, yaw=base.root.yaw or 0)
    floorY = root0.y
    binSpec = resolveBinSpec(opts.bin, root0)

    # Left hand (1) holds the dustpan; right hand (0) holds the brush / broom.
    panHand = 1
    broomHand = 0

    # ── 1. Timing Schedule ────────────────────────────────────────────────────
    invP = div(1, pace)
    isCrouch = mode == "crouch"

    # Phase 1: approach & ground dustpan lip (crouch descends with staggered feet).
    stepDur = 0.58 * invP if isCrouch else 0
    descendDur = 1.32 * invP if isCrouch else 1.05 * invP
    tDescStart = stepDur * 0.78 if isCrouch else 0
    tSweepStart = tDescStart + descendDur + 0.14 * invP

    # Phase 2: sweeping strokes (3 main + 1 final "last line of dust" stroke).
    strokes = []
    cursor = tSweepStart
    for k in irange(strokeCount):
        isLast = k == strokeCount - 1
        pullbackDur = 0.42 * invP if isLast else 0
        if isLast:
            cursor += pullbackDur
        pullDur = (0.62 if isLast else 0.65 if isCrouch else 0.60) * invP
        backDur = (0.52 if isLast else 0.54 if isCrouch else 0.50) * invP
        def r(q=undefined, *_):
            return hash01(hashSeed(seed, k + 17), q)
        startXOffset = -0.06 * s if isLast else lerp(-0.20, -0.14, k / max(1, strokeCount - 2)) * s + (r(1)
            - 0.5) * 0.018 * s
        zOffset = (r(2) - 0.5) * 0.025 * s
        strokes.append(freeze_data(Obj(index=k, isLast=isLast, pullbackStart=cursor - pullbackDur if isLast else cursor,
            pullbackDur=pullbackDur, t=cursor, pull=pullDur, back=backDur, until=cursor + pullDur + backDur,
            startXOffset=startXOffset, zOffset=zOffset)))
        cursor += pullDur + backDur + (0.14 if isLast else 0.06) * invP
    tSweepEnd = cursor

    # Phase 3: rise (crouch) or lift filled dustpan level.
    riseDur = 1.55 * invP if isCrouch else 1.05 * invP
    stepBackDur = 0.58 * invP if isCrouch else 0
    tRiseEnd = tSweepEnd + riseDur
    tStepBackStart = tRiseEnd - stepBackDur * 0.18 if isCrouch else tRiseEnd
    tStandReady = tStepBackStart + stepBackDur + 0.12 * invP if isCrouch else tRiseEnd + 0.10 * invP

    # Phase 4: turn (and optionally step closer) to face the waste bin cleanly via `planFootSteps` / `planTurnInPlace`.
    # In long_handle mode, aim slightly right of the bin (~40 deg) so the bin sits at left-front (`+X`),
    # keeping the left upper arm strictly clear of the chest/overcoat while tipping the tall lobby dustpan!
    binDx = binSpec.x - root0.x
    binDz = binSpec.z - root0.z
    binDist = math.hypot(binDx, binDz)
    binYawWorld = math.atan2(binDx, binDz)
    targetFaceYaw = wrapAngle(binYawWorld - 0.16) if isCrouch else wrapAngle(binYawWorld - 0.72)
    targetRelTurn = wrapAngle(targetFaceYaw - root0.yaw)
    idealStandDist = clamp((0.54 if isCrouch else 0.62) * s + binSpec.radius * 0.25, 0.48 * s, 0.82 * s)
    standBase = clonePose(base)

    turnPlan = undefined
    needStepDist = binDist - idealStandDist
    if abs(needStepDist) <= 0.14 * s:
        # Pure foot-by-foot turn in place!
        turnPlan = planTurnInPlace(figure, standBase, targetRelTurn, Obj(pace=pace * 0.92, most=55 * DEG))
    else:
        # First turn toward bin, then take 1–2 calm forward steps to the ideal pouring stand-off!
        turnOnly = planTurnInPlace(figure, standBase, targetRelTurn, Obj(pace=pace * 0.92, most=55 * DEG))
        afterTurn = turnOnly.pose(turnOnly.duration)
        stepLen = clamp(needStepDist, -0.35 * s, 0.90 * s)
        dirX = math.sin(binYawWorld)
        dirZ = math.cos(binYawWorld)
        nPairs = max(1, math.ceil(div(abs(stepLen), 0.34 * s)))
        steps = []
        stT = turnOnly.duration + 0.16 * invP
        fYaw = [afterTurn.feet[0].yaw, afterTurn.feet[1].yaw]
        for p in range(nPairs):
            frac = div(p + 1, nPairs)
            move = stepLen * frac
            for foot in [1, 0]:
                take = 0.54 * invP
                nx = afterTurn.feet[foot].pos[0] + dirX * move
                nz = afterTurn.feet[foot].pos[2] + dirZ * move
                steps.append(Obj(foot=foot, at=stT, take=take, x=nx, z=nz, yaw=fYaw[foot], lift=0.022))
                stT += take + 0.14 * invP
        walkSteps = planFootSteps(figure, afterTurn, steps, Obj(lead=0.28 * invP, settle=0.34 * invP))
        totalDur = walkSteps.duration
        def pose(lt=undefined, out=undefined, *_):
            if lt <= turnOnly.duration:
                return turnOnly.pose(lt, out)
            return walkSteps.pose(lt - turnOnly.duration, out)
        turnPlan = freeze_data(Obj(duration=totalDur, pose=pose))

    tTurnStart = tStandReady
    tTurnEnd = tTurnStart + turnPlan.duration
    endStandPose = clonePose(turnPlan.pose(turnPlan.duration))
    rootEnd = Obj(x=endStandPose.root.x, y=endStandPose.root.y if truthy(endStandPose.root.y) else 0,
        z=endStandPose.root.z, yaw=endStandPose.root.yaw or 0)

    # Phase 5: raise filled pan over bin rim -> pour tilt -> hold/shake -> level -> lower to relaxed carry.
    reachBinDur = 0.95 * invP
    tipDownDur = 0.92 * invP
    pourHoldDur = 0.72 * invP
    tipBackDur = 0.85 * invP
    retractDur = 0.95 * invP
    settleDur = 0.45 * invP

    tReachEnd = tTurnEnd + reachBinDur
    tTipPeakStart = tReachEnd + tipDownDur
    tTipPeakEnd = tTipPeakStart + pourHoldDur
    tLevelEnd = tTipPeakEnd + tipBackDur
    tRetractEnd = tLevelEnd + retractDur
    duration = tRetractEnd + settleDur

    timings = freeze_data(Obj(stepDur=stepDur, descendDur=descendDur, tDescStart=tDescStart, tSweepStart=tSweepStart,
        tSweepEnd=tSweepEnd, riseDur=riseDur, stepBackDur=stepBackDur, tRiseEnd=tRiseEnd, tStepBackStart=tStepBackStart,
        tStandReady=tStandReady, tTurnStart=tTurnStart, tTurnEnd=tTurnEnd, tReachEnd=tReachEnd,
        tTipPeakStart=tTipPeakStart, tTipPeakEnd=tTipPeakEnd, tLevelEnd=tLevelEnd, tRetractEnd=tRetractEnd,
        duration=duration))

    # ── 2. Stance & Work-Zone Geometry (Figure-Local Frame) ───────────────────
    # Front foot = left (1), rear foot = right (0) in crouch mode (matching low_work.js):
    # stepping the right foot back opens the entire right sweeping corridor clear of shins & coat!
    frontFoot = 1
    rearFoot = 0
    canonBase = makeCanonicalBase(base)
    rearFootLocal = [-max(abs(canonBase.feet[rearFoot].pos[0]), 0.132 * s), 0, canonBase.feet[rearFoot].pos[2] - 0.255
        * s]
    rearYawLocal = -0.11
    # Balanced crouch: hips low (`0.405 s`) & gently back (`-0.045 s`) so knees & overcoat hem stay
    # behind the workspace while shoulders easily reach the floor with 0.00 mm grip residual!
    crouchHipY = lerp(canonBase.hips.dy, 0.405 * s, 1.0)
    crouchHipDx = 0.010 * s
    crouchHipDz = -0.045 * s
    crouchHipPitch = 0.34
    crouchSpinePitch = 0.40
    rearHeelPitch = 0.52  # ~8.2 cm rear heel lift, toes flat (toeBend === pitch)

    # Grip offset in pan local space (works identically for `createHandDustpan` and `createDustpan`).
    panGripLocal = V(0, panInfo.gripLocal[1] if isCrouch else panInfo.height + panInfo.stick - 0.06,
        panInfo.gripLocal[2] if isCrouch else panInfo.depth - 0.012)

    # Dustpan floor-work placement in figure-local space (gently widens with `build` for broad coats):
    buildExtra = max(0, build - 1.0)
    panWorkYawLocal = math.pi * 0.5 + (0.32 if isCrouch else 0.06)
    panWorkX0 = (0.048 + 0.28 * buildExtra if isCrouch else 0.095) * s
    panWorkZ0 = (0.455 + 0.06 * buildExtra if isCrouch else 0.495) * s
    lastLinePullback = (0.032 if isCrouch else 0.056) * s
    lastLineTiltRad = (6.0 if isCrouch else 4.2) * DEG

    # Carry placement computed directly from a close, coat-clear waist-front grip target!
    # `panCarryYawLocal = PI/2 + 0.46` puts the pan body well forward of shinL while staying close to work & pour yaw!
    panCarryYawLocal = math.pi * 0.5 + 0.46 if isCrouch else math.pi * 0.5 - 0.10
    panCarryTilt = (8.0 if isCrouch else 2.0) * DEG
    carryPanQ = Q().setFromAxisAngle(V(0, 1, 0), panCarryYawLocal).multiply(Q().setFromAxisAngle(V(1, 0, 0),
        panCarryTilt))
    carryGripOff = panGripLocal.clone().applyQuaternion(carryPanQ)
    panCarryGripX = (0.295 if isCrouch else 0.285) * build * s
    panCarryGripY = (0.80 if isCrouch else 0.92) * s
    panCarryGripZ = (0.325 if isCrouch else 0.355) * s
    panCarryX = panCarryGripX - carryGripOff.x
    panCarryY = max(0.12 * s, panCarryGripY - carryGripOff.y)
    panCarryZ = panCarryGripZ - carryGripOff.z
    # Re-sync exact carry grip position after clamping `panCarryY` so tTurnEnd has ZERO discontinuity!
    panCarryGripYExact = panCarryY + carryGripOff.y

    # Broom / brush carry rest in figure-local space (strictly clear of coat/hips/thighs).
    brushCarryYawLocal = panWorkYawLocal - 0.14 if isCrouch else 0.20
    brushCarryX = -(0.220 if isCrouch else 0.285) * build * s
    brushCarryZ = (0.340 if isCrouch else 0.445) * s
    brushCarryY = 0.72 * s if isCrouch else 0.07 * s

    # Target pan placement over waste bin rim in `rootEnd` local space.
    # In crouch mode, combining nose-down pitch (`-29 deg`) with gentle inward roll (`+20 deg`)
    # yields a steep ~35 deg pouring slope while keeping wrist strain well below 1.0!
    binInEndLocal = stageToLocal(rootEnd, binSpec.x, binSpec.rimY, binSpec.z, [0, 0, 0])
    panPourYawLocal = 80 * DEG if isCrouch else math.pi * 0.5 - 0.16
    pourTiltRad = (25 if isCrouch else 40) * DEG
    pourRollRad = 24 * DEG if isCrouch else 0
    # Scale crouch pour height with stature so tall figures never over-reach downward toward a low bin!
    pourLipY = max(binSpec.rimY - rootEnd.y + 0.10, 0.375
        * figure.dims.height) if isCrouch else binSpec.rimY - rootEnd.y + 0.065
    panPourX = clamp(binInEndLocal[0] + 0.04 * s, 0.08 * s, 0.28 * s) if isCrouch else clamp(binInEndLocal[0] + 0.08
        * s, 0.30 * s, 0.56 * s)
    panPourZ = clamp(binInEndLocal[2] - 0.03 * s, 0.36 * s, 0.46 * s) if isCrouch else clamp(binInEndLocal[2] - 0.03
        * s, 0.36 * s, 0.52 * s)
    # Precompute exact pour-peak grip position in `rootEnd` local space (clear of chest AND comfortably in reach!).
    pourPeakPanQ = Q().setFromAxisAngle(V(0, 1, 0), panPourYawLocal).multiply(Q().setFromAxisAngle(V(1, 0, 0),
        -pourTiltRad)).multiply(Q().setFromAxisAngle(V(0, 0, 1), pourRollRad))
    pourPeakGripOff = panGripLocal.clone().applyQuaternion(pourPeakPanQ)
    panPourGripX = clamp(panPourX + pourPeakGripOff.x, 0.265 * build * s, 0.340 * build * s) if isCrouch else max(0.290
        * build * s, panPourX + pourPeakGripOff.x)
    panPourGripY = pourLipY + pourPeakGripOff.y
    panPourGripZ = clamp(panPourZ + pourPeakGripOff.z, 0.31 * s, 0.39 * s) if isCrouch else max(0.32 * s,
        panPourZ + pourPeakGripOff.z)
    # Intermediate arrival grip over bin.
    prePourTiltRad = 0 if isCrouch else 16 * DEG
    prePourPanQ = Q().setFromAxisAngle(V(0, 1, 0), panPourYawLocal).multiply(Q().setFromAxisAngle(V(1, 0, 0),
        -prePourTiltRad))
    prePourGripOff = panGripLocal.clone().applyQuaternion(prePourPanQ)
    panPreGripX = clamp(panPourX + prePourGripOff.x, 0.265 * build * s, 0.340 * build
        * s) if isCrouch else lerp(panCarryGripX, panPourGripX, 0.55)
    panPreGripY = pourLipY + prePourGripOff.y if isCrouch else lerp(panCarryGripYExact, panPourGripY, 0.72)
    panPreGripZ = clamp(panPourZ + prePourGripOff.z, 0.31 * s, 0.39 * s) if isCrouch else lerp(panCarryGripZ,
        panPourGripZ, 0.65)

    # ── 3. Pose & Prop Trajectory Functions (Zero-GC Analytical) ──────────────
    def evalBodyPose(t, out):
        """Evaluates the base lower-body + root + trunk pose at time `t` into `out` (before arms/hands)."""
        if t < tTurnStart:
            clonePoseInto(out, base)
            rYaw = root0.yaw
            if isCrouch:
                # Stagger step + crouch descent/hold/rise (reusing low_work.js biomechanics).
                stepIn = windowEase(t, 0, stepDur)
                stepOut = windowEase(t, tStepBackStart, stepBackDur)
                wStep = clamp(stepIn * (1 - stepOut), 0, 1)

                liftIn = math.sin(math.pi * stepIn) if stepIn > 1e-4 and stepIn < 1 - 1e-4 else 0
                liftOut = math.sin(math.pi * stepOut) if stepOut > 1e-4 and stepOut < 1 - 1e-4 else 0
                stepLift = max(liftIn, liftOut) * 0.040 * s

                rf = out.feet[rearFoot]
                bRear = canonBase.feet[rearFoot].pos
                localToStage(out.root, lerp(bRear[0], rearFootLocal[0], wStep), stepLift, lerp(bRear[2],
                    rearFootLocal[2], wStep), rf.pos)
                rf.yaw = lerp(base.feet[rearFoot].yaw or rYaw, rYaw + rearYawLocal, wStep)
                rf.planted = stepLift < 1e-4

                wDown = windowEase(t, tDescStart, descendDur)
                wUp = windowEase(t, tSweepEnd, riseDur)
                wCrouch = clamp(wDown * (1 - wUp), 0, 1)
                # Trunk leads slightly into the crouch descent and unfolds slightly later on rise (authentic CoM balance!).
                wTrunkDown = windowEase(t, max(0, tDescStart - 0.14 * invP), descendDur * 0.90)
                wTrunkUp = windowEase(t, tSweepEnd + riseDur * 0.10, riseDur * 0.90)
                wTrunk = clamp(wTrunkDown * (1 - wTrunkUp), 0, 1)

                heelW = s5(clamp((wCrouch - 0.12) / 0.88, 0, 1))
                rf.pitch = rearHeelPitch * heelW
                rf.toeBend = rf.pitch

                stepHipDz = rearFootLocal[2] * 0.42 * wStep
                stepHipDrop = 0.020 * s * wStep * (1 - wCrouch)
                out.hips.dx = lerp(base.hips.dx or 0, crouchHipDx, wCrouch)
                out.hips.dy = lerp(base.hips.dy - stepHipDrop, crouchHipY, wCrouch)
                out.hips.dz = lerp(stepHipDz, crouchHipDz, wCrouch)
                ensureLegsGrounded(out, figure, wStep)

                out.hips.pitch = lerp(base.hips.pitch or 0, crouchHipPitch, wTrunk)
                spPitch = lerp(base.spine.pitch or 0, crouchSpinePitch, wTrunk)
                spDelta = spPitch - (base.spine.pitch or 0)
                out.spine.pitch = spPitch
                if out.spineDistribution:
                    out.spineDistribution.lumbar.pitch += spDelta * 0.42
                    out.spineDistribution.thoracic.pitch += spDelta * 0.58
                out.head.pitch = lerp(base.head.pitch or 0, 0.34, wTrunk)
                out.head.yaw = lerp(base.head.yaw or 0, 0.05, wTrunk)
            else:
                # Upright long-handle stance: gentle forward lean & gaze down at lobby pan during sweep.
                wEngage = windowEase(t, 0, descendDur) * (1 - windowEase(t, tSweepEnd, riseDur))
                spDelta = 0.14 * wEngage
                out.spine.pitch += spDelta
                out.hips.dy -= 0.010 * s * wEngage
                if out.spineDistribution:
                    out.spineDistribution.lumbar.pitch += spDelta * 0.35
                    out.spineDistribution.thoracic.pitch += spDelta * 0.65
                out.head.pitch += 0.32 * wEngage
                out.head.yaw += 0.08 * wEngage

            # Subtle stroke-synchronized trunk yaw & gaze follow during sweeping.
            sw = evalSweepPhase(t)
            if sw.active > 1e-4:
                yawDelta = 0.10 * sw.bodyFollow * sw.active
                out.spine.yaw += yawDelta
                if out.spineDistribution:
                    out.spineDistribution.lumbar.yaw += 0.25 * yawDelta
                    out.spineDistribution.thoracic.yaw += 0.75 * yawDelta
                out.head.yaw += 0.14 * sw.bodyFollow * sw.active
            return out

        if t <= tTurnEnd:
            turnPlan.pose(t - tTurnStart, out)
            # Slight glance down at bin as turn completes.
            wLook = windowEase(t, tTurnStart + turnPlan.duration * 0.4, turnPlan.duration * 0.6)
            out.head.pitch += 0.22 * wLook
            return out

        # At the waste bin: natural forward lean & soft knee bend while pouring cleanly into the bin.
        clonePoseInto(out, endStandPose)
        wPourEngage = windowEase(t, tTurnEnd, reachBinDur) * (1 - windowEase(t, tLevelEnd, retractDur))
        leanPitch = (0.24 if isCrouch else 0.12) * wPourEngage
        if isCrouch:
            out.hips.dy -= 0.045 * s * wPourEngage
            out.hips.pitch += 0.10 * wPourEngage
        out.spine.pitch += leanPitch
        if out.spineDistribution:
            out.spineDistribution.lumbar.pitch += 0.35 * leanPitch
            out.spineDistribution.thoracic.pitch += 0.65 * leanPitch
        out.head.pitch += 0.22 + 0.22 * wPourEngage
        return out

    _swState = Obj(active=0, sweeping=False, strokeIndex=-1, isLast=False, pullU=0, backU=0, pullbackW=0, brushX=0,
        brushY=0, brushZ=0, brushSpeed=0, bodyFollow=0)

    def evalSweepPhase(t, out=undefined):
        """Evaluates the sweeping stroke kinematics in figure-local space (zero-GC)."""
        if out is undefined:
            out = _swState
        first = strokes[0]
        last = strokes[len(strokes) - 1]
        wIn = windowEase(t, tDescStart + descendDur * 0.55, descendDur * 0.45 + 0.14 * invP)
        wOut = windowEase(t, tSweepEnd, riseDur * 0.45)
        out.active = clamp(wIn * (1 - wOut), 0, 1)

        # Pullback weight for the final "last line of dust" stroke (stays active until sweep finishes!).
        out.pullbackW = windowEase(t, last.pullbackStart, last.pullbackDur) * (1 - windowEase(t, tSweepEnd,
            riseDur * 0.55))

        # Active stroke lookup.
        activeIdx = -1
        for k in range(len(strokes)):
            if t >= strokes[k].t:
                activeIdx = k
        st = strokes[activeIdx] if activeIdx >= 0 else first
        next_ = strokes[activeIdx + 1] if activeIdx >= 0 and activeIdx + 1 < len(strokes) else st

        dt = t - st.t
        isSweeping = activeIdx >= 0 and dt > 0 and dt < st.pull
        uPull = 0 if activeIdx < 0 else clamp(div(dt, st.pull), 0, 1)
        uBack = 0 if activeIdx < 0 else clamp(div(dt - st.pull, st.back), 0, 1)

        # Current dustpan front lip center in figure-local space (shifts left by pullback on last stroke).
        pbX = lastLinePullback * math.sin(panWorkYawLocal) * out.pullbackW
        pbZ = lastLinePullback * math.cos(panWorkYawLocal) * out.pullbackW
        lipX = panWorkX0 + pbX
        lipZ = panWorkZ0 + pbZ

        # Brush sweeps from right (`-X`) cleanly onto the dustpan front lip without crossing midline into coat!
        xBeginBase = (-0.20 - 0.36 * buildExtra if isCrouch else -0.22) * s
        xBegin = xBeginBase + st.startXOffset * 0.20 + pbX * 0.5
        xEnd = min(lipX - 0.016 * s, (0.055 - 0.42 * buildExtra) * s) if isCrouch else lipX + 0.055 * s
        nextBegin = xBeginBase + next_.startXOffset * 0.20 + pbX * 0.5

        mPull = minJerk(uPull)
        mBack = minJerk(uBack)
        bx = lerp(lerp(xBegin, xEnd, mPull), nextBegin, mBack)
        bz = lipZ + lerp(st.zOffset, next_.zOffset, mBack) + 0.012 * s * math.sin(math.pi * mPull)
        liftArc = (0.042 if isCrouch else 0.055) * s * math.sin(math.pi * mBack)
        preLift = (0.030 if isCrouch else 0.040) * s * (1 - windowEase(t, first.t - 0.28 * invP, 0.28 * invP))
        postLift = (0.030 if isCrouch else 0.040) * s * windowEase(t, last.until, 0.25 * invP)

        out.sweeping = isSweeping
        out.strokeIndex = activeIdx
        out.isLast = activeIdx == len(strokes) - 1
        out.pullU = uPull
        out.backU = uBack
        out.brushX = bx
        out.brushY = max(liftArc, preLift, postLift)
        out.brushZ = bz
        out.brushSpeed = div(xEnd - xBegin, st.pull) * 30 * uPull * uPull * (1 - uPull) * (1
            - uPull) if isSweeping else 0
        refMid = 0.5 * (xBeginBase + panWorkX0)
        refSpan = max(0.18 * s, panWorkX0 - xBeginBase)
        out.bodyFollow = clamp(div(bx - refMid, refSpan), -1, 1)
        return out

    def evalPanTransform(t, bodyPose, outPos, outQuat):
        """Evaluates world `(position, quaternion, tiltRad, lipGapM)` of the dustpan at time `t` (zero-GC)."""
        r = bodyPose.root
        rYaw = r.yaw or 0
        sw = evalSweepPhase(t)

        lx = undefined
        ly = undefined
        lz = undefined
        lYaw = undefined
        lTiltX = undefined
        lRollZ = 0
        if t < tTurnStart:
            # Synchronized with hip descent/rise + outward/forward knee-clearance bow so pan clears shinL & coat!
            wGround = windowEase(t, tDescStart, descendDur) * (1 - windowEase(t, tSweepEnd, riseDur))
            kneeArc = math.sin(math.pi * wGround) ** 2 if isCrouch else 0
            stepIn = windowEase(t, 0, stepDur) if isCrouch else 0
            stepOut = windowEase(t, tStepBackStart, stepBackDur) if isCrouch else 0
            wStepOnly = clamp(stepIn * (1 - stepOut), 0, 1) * (1 - wGround)
            hipShiftZ = (bodyPose.hips.dz or 0) * wStepOnly * (1 - kneeArc) if isCrouch else 0
            pbX = lastLinePullback * math.sin(panWorkYawLocal) * sw.pullbackW
            pbZ = lastLinePullback * math.cos(panWorkYawLocal) * sw.pullbackW
            workX = panWorkX0 + pbX
            workZ = panWorkZ0 + pbZ

            # Smooth outward `+X/+Z` arc clears both front shinL and broad overcoat hem while staying strictly in reach!
            lx = lerp(panCarryX, workX, wGround) + (0.044 * build + 0.24 * buildExtra) * s * kneeArc
            lz = lerp(panCarryZ, workZ, wGround) + hipShiftZ + (0.052 + 0.12 * buildExtra) * s * kneeArc
            ly = lerp(panCarryY, 0, wGround)
            lYaw = lerp(panCarryYawLocal, panWorkYawLocal, wGround)
            lTiltX = lerp(panCarryTilt, -lastLineTiltRad * sw.pullbackW, wGround)
        elif t <= tTurnEnd:
            # Carried level in figure-local frame during foot-by-foot turn to bin!
            chestYaw = get(bodyPose.spine, "yaw") or 0
            cs = math.cos(chestYaw)
            sn = math.sin(chestYaw)
            lx = panCarryX * cs + panCarryZ * sn
            lz = -panCarryX * sn + panCarryZ * cs
            ly = panCarryY
            lYaw = panCarryYawLocal + chestYaw
            lTiltX = panCarryTilt
        else:
            # At the bin: grip-driven smooth swing keeps hand clear of chest & in reach for BOTH modes!
            wReach = windowEase(t, tTurnEnd, reachBinDur) * (1 - windowEase(t, tLevelEnd, retractDur))
            wTip = windowEase(t, tReachEnd, tipDownDur) * (1 - windowEase(t, tTipPeakEnd, tipBackDur))
            wShakeEnv = windowEase(t, tTipPeakStart + 0.08 * invP, 0.16 * invP) * (1 - windowEase(t,
                tTipPeakEnd - 0.18 * invP, 0.16 * invP))
            shakeTilt = 2.0 * DEG * wShakeEnv * math.sin(2 * math.pi * 3.0 * (t - tTipPeakStart))

            dYaw = wrapAngle(panPourYawLocal - panCarryYawLocal)
            lYaw = panCarryYawLocal + dYaw * wReach
            baseTilt = lerp(panCarryTilt, -prePourTiltRad, wReach)
            lTiltX = lerp(baseTilt, -pourTiltRad, wTip) - shakeTilt
            lRollZ = pourRollRad * wTip

            gx = lerp(lerp(panCarryGripX, panPreGripX, wReach), panPourGripX, wTip)
            gy = lerp(lerp(panCarryGripYExact, panPreGripY, wReach), panPourGripY, wTip)
            gz = lerp(lerp(panCarryGripZ, panPreGripZ, wReach), panPourGripZ, wTip)
            _q0.setFromAxisAngle(_v4.set(0, 1, 0), lYaw)
            _q1.setFromAxisAngle(_v4.set(1, 0, 0), lTiltX)
            _q0.multiply(_q1)
            if lRollZ != 0:
                _q1.setFromAxisAngle(_v4.set(0, 0, 1), lRollZ)
                _q0.multiply(_q1)
            _v5.copy(panGripLocal).applyQuaternion(_q0)
            lx = gx - _v5.x
            ly = gy - _v5.y
            lz = gz - _v5.z

        posArr = localToStage(r, lx, ly, lz, [0, 0, 0])
        outPos.set(posArr[0], posArr[1], posArr[2])
        _q0.setFromAxisAngle(_v4.set(0, 1, 0), rYaw + lYaw)
        _q1.setFromAxisAngle(_v4.set(1, 0, 0), lTiltX)
        outQuat.copy(_q0).multiply(_q1)
        if lRollZ != 0:
            _q1.setFromAxisAngle(_v4.set(0, 0, 1), lRollZ)
            outQuat.multiply(_q1)
        outQuat.normalize()

        return Obj(tiltRad=-lTiltX, lipGapM=abs(posArr[1] - floorY))

    def evalBroomTransform(t, bodyPose, outPos, outQuat):
        """Evaluates world `(position, quaternion, bend)` of the hand brush / upright broom at time `t`."""
        r = bodyPose.root
        rYaw = r.yaw or 0
        sw = evalSweepPhase(t)
        bend = 0

        if isCrouch:
            lx = ly = lz = lYaw = lRoll = undefined
            if t < tTurnStart:
                wWork = windowEase(t, tDescStart, descendDur) * (1 - windowEase(t, tSweepEnd, riseDur))
                kneeArc = math.sin(math.pi * wWork) ** 2
                stepIn = windowEase(t, 0, stepDur)
                stepOut = windowEase(t, tStepBackStart, stepBackDur)
                wStepOnly = clamp(stepIn * (1 - stepOut), 0, 1) * (1 - wWork)
                hipShiftZ = (bodyPose.hips.dz or 0) * wStepOnly * (1 - kneeArc)
                lx = lerp(brushCarryX, sw.brushX, wWork) - 0.018 * s * kneeArc
                lz = lerp(brushCarryZ, sw.brushZ, wWork) + hipShiftZ + 0.018 * s * kneeArc
                ly = lerp(brushCarryY, sw.brushY, wWork)
                # Brush +Z faces directly into the pan mouth (`panWorkYawLocal`); rear handle (-Z) points right (-X)!
                workYaw = panWorkYawLocal
                carryYaw = brushCarryYawLocal
                lYaw = lerp(carryYaw, workYaw, wWork)
                lRoll = lerp(-0.18, -0.06 * math.sin(math.pi * sw.pullU) if sw.sweeping else 0, wWork)
                bend = -min(0.024, 0.030 * sw.brushSpeed) if sw.sweeping else 0
            else:
                # Carried comfortably clear at right side; relaxes downward smoothly during forward pour lean!
                chestYaw = get(bodyPose.spine, "yaw") or 0 if t <= tTurnEnd else 0
                wPourDrop = windowEase(t, tTurnEnd, reachBinDur) * (1 - windowEase(t, tLevelEnd,
                    retractDur)) if t > tTurnEnd else 0
                cs = math.cos(chestYaw)
                sn = math.sin(chestYaw)
                lx = brushCarryX * cs + brushCarryZ * sn
                lz = -brushCarryX * sn + brushCarryZ * cs + 0.02 * s * wPourDrop
                ly = brushCarryY - 0.08 * s * wPourDrop
                lYaw = brushCarryYawLocal + chestYaw
                lRoll = -0.18
            pArr = localToStage(r, lx, ly, lz, [0, 0, 0])
            outPos.set(pArr[0], pArr[1], pArr[2])
            _q0.setFromAxisAngle(_v4.set(0, 1, 0), rYaw + lYaw)
            _q1.setFromAxisAngle(_v4.set(1, 0, 0), lRoll)
            outQuat.copy(_q0).multiply(_q1).normalize()
            return bend

        # Long-handle upright broom (held by right hand at 'lower' grip, kept well clear of trunk & right arm!).
        gripDist = broomInfo.grips.lower
        tipX = tipY = tipZ = topX = topZ = undefined
        if t < tTurnStart:
            wWork = windowEase(t, 0, descendDur) * (1 - windowEase(t, tSweepEnd, riseDur))
            tipX = lerp(brushCarryX, sw.brushX, wWork)
            tipZ = lerp(brushCarryZ, sw.brushZ, wWork)
            tipY = lerp(brushCarryY, sw.brushY, wWork)
            # Right hand stays well forward (`z ~ 0.34 s`) & clear of the overcoat/chest while steering strokes!
            topX = lerp(brushCarryX - 0.02 * s, sw.brushX * 0.35 - 0.24 * build * s, wWork)
            topZ = lerp(brushCarryZ - 0.06 * s, max(0.34 * s, sw.brushZ - 0.14 * s), wWork)
            bend = -min(0.065, 0.045 * sw.brushSpeed) if sw.sweeping else 0
        else:
            chestYaw = get(bodyPose.spine, "yaw") or 0 if t <= tTurnEnd else 0
            cs = math.cos(chestYaw)
            sn = math.sin(chestYaw)
            bx0 = brushCarryX
            bz0 = brushCarryZ
            tipX = bx0 * cs + bz0 * sn
            tipZ = -bx0 * sn + bz0 * cs
            tipY = brushCarryY
            topX = (bx0 - 0.02 * s) * cs + (bz0 - 0.06 * s) * sn
            topZ = -(bx0 - 0.02 * s) * sn + (bz0 - 0.06 * s) * cs

        pTip = localToStage(r, tipX, tipY, tipZ, [0, 0, 0])
        pTop = localToStage(r, topX, 0, topZ, [0, 0, 0])
        d2 = (pTop[0] - pTip[0]) ** 2 + (pTop[2] - pTip[2]) ** 2
        pTop[1] = pTip[1] + math.sqrt(max(0.08, gripDist * gripDist - d2))

        _v0.set(pTip[0], pTip[1], pTip[2])
        _v1.set(pTop[0], pTop[1], pTop[2])
        _v2.subVectors(_v1, _v0).normalize()  # handle +Y axis
        faceYaw = rYaw + panWorkYawLocal
        _v3.set(math.sin(faceYaw), 0, math.cos(faceYaw))
        _v3.addScaledVector(_v2, -_v3.dot(_v2)).normalize()  # local Z
        _v4.crossVectors(_v2, _v3).normalize()  # local X
        outQuat.setFromRotationMatrix(_m0.makeBasis(_v4, _v2, _v3))
        # Smooth C^2 bristle press envelope (eliminates any 1-frame step jump at stroke start/end!).
        pressEnv = s5(clamp(sw.pullU / 0.18, 0, 1)) * (1 - s5(clamp((sw.pullU - 0.82) / 0.18, 0,
            1))) * (1 - s5(clamp(sw.backU / 0.12, 0, 1))) if sw.strokeIndex >= 0 else 0
        press = 0.011 * pressEnv * (1 - minJerk(clamp(tipY / 0.04)))
        outPos.copy(_v0).y -= press
        return bend

    # ── 4. Fit Hand Holds, Comfort Spins & Per-Phase Body-Clear Swivels ──────
    # Search both handle orientations (`flip: false` and `flip: true`) + tilts so thumb points
    # naturally along the shaft, then solve per-phase body-clear swivels (`carry`, `work`, `pour`)
    # and blend smoothly between phases so arms stay 100% clear of trunk, coat, thighs, and shins!
    holds = [None, None]
    phaseSwivels = [Obj(carry=0, work=0, pour=0, tip=0), Obj(carry=0, work=0, pour=0, tip=0)]
    spins = [i * math.pi / 6 - math.pi for i in range(12)]
    checkBody = bool(figure.garments)
    outline = bodyOutlineOf(figure) if checkBody else None

    # Compact 6-probe set: [0]=carry, [1]=sweepStart, [2]=sweepMid, [3]=sweepLastEnd, [4]=pourArrival, [5]=pourPeak.
    probeTimes = [0.05, strokes[0].t, strokes[0].t + 0.5 * strokes[0].pull, strokes[len(strokes) - 1].until, tReachEnd,
        tTipPeakStart + 0.25 * pourHoldDur]

    savedPose = clonePose(figure.pose) if figure.pose else None
    probeBuf = createPoseBuffer()
    panP = V()
    panQ = Q()
    brP = V()
    brQ = Q()

    def fn(*_):
        bodies = [evalBodyPose(t, createPoseBuffer()) for t in probeTimes]
        def fn(t, i):
            p = V()
            q = Q()
            evalPanTransform(t, bodies[i], p, q)
            return Obj(p=p, q=q)
        panTransforms = map_with(probeTimes, fn)
        def fn_2(t, i):
            p = V()
            q = Q()
            evalBroomTransform(t, bodies[i], p, q)
            return Obj(p=p, q=q)
        broomTransforms = map_with(probeTimes, fn_2)

        def solvedPenalty(fig=undefined, hand=undefined, *_):
            w = wristStrain(armAngles(fig, hand, _angles))
            pen = 65 * (w - 1.05) ** 2 if w > 1.05 else 0
            res = fig.state.hands[hand].residual
            if res > 0.001:
                pen += 1200 * (res - 0.001)
            if outline:
                d = armDepth(fig, hand, Obj(outline=outline, includeHand=False, from06=False, skipUpdate=True))
                if d > 0.001 * s:
                    pen += 2600 * (d - 0.001 * s)
            readArmPosture(fig, hand, _posture)
            if _posture.abduction > 46:
                pen += 3.0 * (_posture.abduction - 46) ** 2
            if _posture.behind > 0.20:
                pen += 200 * (_posture.behind - 0.20)
            if _posture.drawnIn > 0.42 and _posture.goesOut > 0.22:
                pen += 80
            return pen

        def pickBestHold(hand, prop, gripName, tilts, transforms):
            best = None
            for flip in [False, True]:
                for tilt in tilts:
                    candHold = createHold(figure, hand, prop, gripName, Obj(tilt=tilt, flip=flip))
                    def fn(spin=undefined, *_, candHold=candHold):
                        candHold.setSpin(spin)
                        return [placeKey(candHold, tr.p, tr.q) for tr in transforms]
                    found = comfortSpin(figure, bodies[1], hand, fn, Obj(spins=spins, body=outline, bodies=bodies,
                        solved=solvedPenalty))
                    candHold.setSpin(found.spin)
                    maxW = 0
                    maxR = 0
                    maxD = 0
                    for k in range(len(transforms)):
                        copyPose(probeBuf, bodies[k])
                        writeKey(probeBuf.hands[hand], placeKey(candHold, transforms[k].p, transforms[k].q), _frames)
                        probeBuf.hands[hand].swivel = found.swivel
                        probeBuf.hands[hand].shape = candHold.shape
                        figure.applyPose(probeBuf)
                        figure.root.updateMatrixWorld(True)
                        maxW = max(maxW, wristStrain(armAngles(figure, hand, _angles)))
                        maxR = max(maxR, figure.state.hands[hand].residual)
                        if outline:
                            outline.update(None, Obj(unpressed=True))
                            maxD = max(maxD, armDepth(figure, hand, Obj(outline=outline, includeHand=False,
                                from06=False, skipUpdate=True)))
                    score = maxW * 12 + maxR * 5000 + max(0, maxD) * 2600
                    if not best or score < best.score:
                        best = Obj(hold=candHold, swivel=found.swivel, score=score)
            keys = [Obj(body=bodies[i], key=merge(placeKey(best.hold, tr.p, tr.q), shape=best.hold.shape)) for i,
                tr in enumerate(transforms)]
            swCarry = solveSwivelForKeys(figure, outline, probeBuf, hand, [keys[0]], Obj(preferSwivel=best.swivel,
                maxAbd=44))
            swWork = solveSwivelForKeys(figure, outline, probeBuf, hand, [keys[1], keys[2], keys[3]],
                Obj(preferSwivel=swCarry, maxAbd=44))
            swPour = solveSwivelForKeys(figure, outline, probeBuf, hand, [keys[4]], Obj(preferSwivel=swCarry,
                maxAbd=44))
            swTip = solveSwivelForKeys(figure, outline, probeBuf, hand, [keys[5]], Obj(preferSwivel=swPour, maxAbd=44))
            return Obj(hold=best.hold, swivels=Obj(carry=swCarry, work=swWork, pour=swPour, tip=swTip))

        panChoice = pickBestHold(panHand, dustpan, "top", [-18, 0, 14, 24] if isCrouch else [-30, -22, -14],
            panTransforms)
        put(holds, panHand, panChoice.hold)
        put(phaseSwivels, panHand, panChoice.swivels)

        broomChoice = pickBestHold(broomHand, broom, "grip" if isCrouch else "lower", [-18, -6,
            8] if isCrouch else [-22, -12], broomTransforms)
        put(holds, broomHand, broomChoice.hold)
        put(phaseSwivels, broomHand, broomChoice.swivels)

        if savedPose:
            figure.applyPose(savedPose)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)

    def swivelAt(hand, t=undefined):
        sw = phaseSwivels[hand]
        wWork = windowEase(t, tDescStart, descendDur) * (1 - windowEase(t, tSweepEnd, riseDur))
        wPour = windowEase(t, tTurnEnd, reachBinDur) * (1 - windowEase(t, tLevelEnd, retractDur))
        wTip = windowEase(t, tReachEnd, tipDownDur) * (1 - windowEase(t, tTipPeakEnd, tipBackDur))
        return sw.carry + (sw.work - sw.carry) * wWork + (sw.pour - sw.carry) * wPour + (sw.tip - sw.pour) * wTip

    # ── 5. Physical Litter Continuity Table (100% Capture, Zero Clip, Zero Left) ──
    litterTable = None
    if litter:
        starts = litter.userData.info.start
        count = len(starts)
        leafR = 0.5 * default(litter.userData.info.size, 0.042)
        hw = 0.5 * panInfo.width
        wallMargin = 0.012 + 0.52 * leafR
        maxSlotX = max(0.025, hw - wallMargin)
        minSlotZ = 0.042
        maxSlotZ = max(minSlotZ + 0.03, panInfo.depth - wallMargin)

        # Measure work-time pan frame for ordering particles right-to-left & assigning strokes.
        workBody0 = evalBodyPose(strokes[0].t, createPoseBuffer())
        workPanP0 = V()
        workPanQ0 = Q()
        evalPanTransform(strokes[0].t, workBody0, workPanP0, workPanQ0)
        invPanQ0 = workPanQ0.clone().invert()

        # Pre-sort particles by distance in front of the pan lip so earlier strokes sweep the far/right
        # pile and the final "last line of dust" stroke sweeps the last strip right beside the lip!
        def fn_2(st, idx):
            _v0.set(st[0] - workPanP0.x, 0, st[1] - workPanP0.z).applyQuaternion(invPanQ0)
            return Obj(idx=idx, distAhead=-_v0.z, lateral=_v0.x)
        ranked = map_with(starts, fn_2)
        ranked.sort(key=lambda b: -b.distAhead)

        strokeOf = Int32Array(count)
        lastLineCount = max(1, iround(count * 0.20))
        mainCount = count - lastLineCount
        mainStrokes = strokeCount - 1
        for rIdx in range(count):
            pIdx = ranked[rIdx].idx
            if rIdx >= mainCount:
                strokeOf[pIdx] = strokeCount - 1
            else:
                strokeOf[pIdx] = min(mainStrokes - 1, math.floor(rIdx / max(1, mainCount) * mainStrokes))

        # Evaluate pan transform at pouring peak so ballistic exit velocities aim cleanly into bin interior!
        pourBody = evalBodyPose(tTipPeakStart + 0.25 * pourHoldDur, createPoseBuffer())
        pourPanP = V()
        pourPanQ = Q()
        evalPanTransform(tTipPeakStart + 0.25 * pourHoldDur, pourBody, pourPanP, pourPanQ)

        binSafeR = max(0.025, binSpec.innerBotRadius - leafR * 0.95)
        golden = 2.399963229728653

        def fn_3(st, i):
            def r(q=undefined, *_):
                return hash01(hashSeed(seed, i * 31 + 7), q)
            k = strokeOf[i]
            stroke = strokes[k]

            # Capture timing inside stroke k: starts smoothly as brush reaches piece, finishes cleanly before stroke pull ends!
            tHit = stroke.t + stroke.pull * lerp(0.10, 0.44, r(1))
            tCaptured = stroke.t + stroke.pull * lerp(0.78, 0.98, r(2))

            # Non-overlapping mound slot strictly inside the dustpan interior.
            frac = div(i + 0.5, count)
            slotZ = lerp(minSlotZ, maxSlotZ, clamp(0.15 + 0.78 * r(3), 0, 1))
            slotX = (r(4) * 2 - 1) * maxSlotX
            layer = math.floor(frac * 3) * 0.0014 + r(5) * 0.0012
            slotY = panInfo.floor(slotZ) + 0.0030 + layer
            slotYaw = 2 * math.pi * r(6)
            slotPitch = (r(7) - 0.5) * 0.14
            slotRoll = (r(8) - 0.5) * 0.14
            slotQuat = Q().setFromEuler(T.Euler(slotPitch, slotYaw, slotRoll, "YXZ")).toArray()

            # Pour release timing: begins once pan tilt crosses ~26 deg (staggered smoothly over 0.48 s; front leaves exit first).
            zNorm = clamp((slotZ - minSlotZ) / max(1e-4, maxSlotZ - minSlotZ), 0, 1)
            tSlideStart = tReachEnd + tipDownDur * 0.46 + (zNorm * 0.26 + r(9) * 0.22) * invP
            slideDur = lerp(0.14, 0.22, zNorm) * invP
            tLipExit = tSlideStart + slideDur

            # Evaluate exact world pan transform at `tLipExit` so exit clears cleanly past the front lip!
            exitBody = evalBodyPose(tLipExit, createPoseBuffer())
            exitPanP = V()
            exitPanQ = Q()
            evalPanTransform(tLipExit, exitBody, exitPanP, exitPanQ)
            exitLocal = V(slotX * 0.65, panInfo.floor(0.002) + 0.003, -0.014)
            exitWorld = exitLocal.clone().applyQuaternion(exitPanQ).add(exitPanP)

            # Final landing spot strictly inside the waste bin bottom!
            rad = binSafeR * math.sqrt(clamp(0.05 + 0.90 * div(i + 0.5, count), 0, 1))
            ang = i * golden + r(10) * 0.35
            binLandX = binSpec.x + rad * math.cos(ang)
            binLandZ = binSpec.z + rad * math.sin(ang)
            binLandY = binSpec.floorY + 0.0012 + math.floor(frac * 4) * 0.0015 + r(11) * 0.0012
            binLandYaw = 2 * math.pi * r(12)
            binLandQuat = Q().setFromAxisAngle(V(0, 1, 0), binLandYaw).toArray()

            # Ballistic fall duration under g = 9.81 m/s^2 (ensuring clean downward fall into bin opening).
            dropH = max(0.05, exitWorld.y - binLandY)
            vInitDown = 0.28 + 0.14 * r(13)
            gAcc = 9.81
            fallDur = (-vInitDown + math.sqrt(vInitDown * vInitDown + 2 * gAcc * dropH)) / gAcc
            tLand = tLipExit + fallDur

            # Ensure landing finishes well before the plan ends!
            return freeze_data(Obj(startX=st[0], startZ=st[1], startTurn=st[2], strokeIndex=k, tHit=tHit,
                tCaptured=tCaptured, slotPos=freeze_data([slotX, slotY, slotZ]), slotQuat=freeze_data(slotQuat),
                tSlideStart=tSlideStart, slideDur=slideDur, tLipExit=tLipExit, exitWorld=freeze_data([exitWorld.x,
                exitWorld.y, exitWorld.z]), exitPanQuat=freeze_data(exitPanQ.toArray()), vInitDown=vInitDown,
                fallDur=fallDur, tLand=tLand, binLandPos=freeze_data([binLandX, binLandY, binLandZ]),
                binLandQuat=freeze_data(binLandQuat), tumbleAxis=freeze_data([r(14) - 0.5, 0.3, r(15) - 0.5]),
                tumbleSpin=lerp(2.2, 5.2, r(16))))
        litterTable = map_with(starts, fn_3)

    # Zero-GC litter evaluator for particle `i` at time `t`.
    _lp = V()
    _lq = Q()
    _lq2 = Q()
    _invPanQ = Q()
    _locP = V()
    _tAxis = V()

    def evalLitterPiece(i, t, curPanPos, curPanQuat, outPos, outQuat):
        item = litterTable[i]

        # 1. Stationary on the floor before capture stroke reaches it.
        if t <= item.tHit:
            outPos.set(item.startX, floorY, item.startZ)
            outQuat.setFromAxisAngle(_v5.set(0, 1, 0), item.startTurn)
            return "floor"

        # 2. Sweeping over the floor & UP over the dustpan front lip into its pan slot!
        if t < item.tCaptured:
            u = clamp((t - item.tHit) / max(1e-6, item.tCaptured - item.tHit), 0, 1)
            m = minJerk(u)
            # Target world slot inside current dustpan frame.
            _lp.set(item.slotPos[0], item.slotPos[1], item.slotPos[2]).applyQuaternion(curPanQuat).add(curPanPos)
            wx = lerp(item.startX, _lp.x, m)
            wz = lerp(item.startZ, _lp.z, m)

            # Transform candidate world XZ into pan local frame to enforce strict lip-climbing height!
            _invPanQ.copy(curPanQuat).invert()
            _locP.set(wx - curPanPos.x, 0, wz - curPanPos.z).applyQuaternion(_invPanQ)
            zPan = _locP.z

            wy = undefined
            if zPan <= -0.015:
                # Still on the floor in front of the dustpan lip.
                wy = floorY + 0.003 * math.sin(math.pi * u)
                outPos.set(wx, wy, wz)
            elif zPan < 0.025:
                # Climbing smoothly OVER the front lip (never under the pan!).
                overU = s5((zPan + 0.015) / 0.040)
                panFloorHere = panInfo.floor(max(0, zPan))
                _locP.y = lerp(0.001, panFloorHere + 0.0035, overU) + 0.0025 * math.sin(math.pi * overU)
                outPos.copy(_locP).applyQuaternion(curPanQuat).add(curPanPos)
                if outPos.y < floorY:
                    outPos.y = floorY
            else:
                # Inside the pan interior: compute in pan-local coordinates so tilted last-line pan NEVER clips!
                panFloorHere = panInfo.floor(clamp(zPan, 0, panInfo.depth))
                targetLocalY = lerp(panFloorHere + 0.0035, item.slotPos[1], s5((u - 0.5) * 2))
                _locP.y = max(panFloorHere + 0.0030, targetLocalY)
                outPos.copy(_locP).applyQuaternion(curPanQuat).add(curPanPos)
            _lq.setFromAxisAngle(_v5.set(0, 1, 0), item.startTurn)
            _lq2.copy(curPanQuat).multiply(_q3.fromArray(item.slotQuat))
            if _lq.dot(_lq2) < 0:
                _lq2.set(-_lq2.x, -_lq2.y, -_lq2.z, -_lq2.w)
            outQuat.copy(_lq).slerp(_lq2, m).normalize()
            return "sweeping"

        # 3. Riding rigidly inside the dustpan (through pullback, rise, carry, turn, reach over bin).
        if t <= item.tSlideStart:
            outPos.set(item.slotPos[0], item.slotPos[1], item.slotPos[2]).applyQuaternion(curPanQuat).add(curPanPos)
            outQuat.copy(curPanQuat).multiply(_q3.fromArray(item.slotQuat)).normalize()
            return "inPan"

        # 4a. Sliding forward along the tilted dustpan floor cleanly past the front lip edge.
        if t < item.tLipExit:
            u = clamp((t - item.tSlideStart) / max(1e-6, item.slideDur), 0, 1)
            su = u * u  # smooth acceleration down the tilted pan
            lx = lerp(item.slotPos[0], item.slotPos[0] * 0.65, su)
            lz = lerp(item.slotPos[2], -0.014, su)
            ly = panInfo.floor(clamp(lz, 0, panInfo.depth)) + 0.003 + (1 - su) * (item.slotPos[1]
                - panInfo.floor(item.slotPos[2]))
            outPos.set(lx, ly, lz).applyQuaternion(curPanQuat).add(curPanPos)
            outQuat.copy(curPanQuat).multiply(_q3.fromArray(item.slotQuat)).normalize()
            return "pouring"

        # 4b. Free-falling ballistically inside the open waste bin mouth under gravity!
        if t < item.tLand:
            dt = t - item.tLipExit
            u = clamp(dt / max(1e-6, item.fallDur), 0, 1)
            # Horizontal ease smoothly channels every leaf cleanly inside the bin opening and down onto its floor slot!
            hu = 1 - (1 - u) * (1 - u)
            wx = lerp(item.exitWorld[0], item.binLandPos[0], hu)
            wz = lerp(item.exitWorld[2], item.binLandPos[2], hu)
            wy = max(item.binLandPos[1], item.exitWorld[1] - item.vInitDown * dt - 0.5 * 9.81 * dt * dt)
            outPos.set(wx, wy, wz)

            # Gentle tumbling quaternion that levels smoothly onto the bin floor.
            _lq.fromArray(item.exitPanQuat).multiply(_q3.fromArray(item.slotQuat)).normalize()
            _tAxis.set(item.tumbleAxis[0], item.tumbleAxis[1], item.tumbleAxis[2]).normalize()
            _lq2.setFromAxisAngle(_tAxis, item.tumbleSpin * dt * (1 - 0.5 * u))
            _lq.premultiply(_lq2).normalize()
            _q3.fromArray(item.binLandQuat)
            if _lq.dot(_q3) < 0:
                _q3.set(-_q3.x, -_q3.y, -_q3.z, -_q3.w)
            outQuat.copy(_lq).slerp(_q3, s5(clamp((u - 0.55) / 0.45, 0, 1))).normalize()
            return "pouring"

        # 5. Settled cleanly inside the bottom of the waste bin!
        outPos.set(item.binLandPos[0], item.binLandPos[1], item.binLandPos[2])
        outQuat.fromArray(item.binLandQuat)
        return "inBin"

    # ── 6. Frame-Pure Pose & Apply Evaluators ─────────────────────────────────
    buffer = createPoseBuffer()
    stage = figure.root.parent

    def sample(t, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = buffer
        if not is_finite(t):
            raise RangeError(f"planDustpanSweep: time t must be finite (got {text(t)})")
        tc = clamp(t, 0, duration)
        p = evalBodyPose(tc, outBuf)
        evalPanTransform(tc, p, panP, panQ)
        evalBroomTransform(tc, p, brP, brQ)

        writeKey(p.hands[panHand], placeKey(holds[panHand], panP, panQ), _frames)
        p.hands[panHand].swivel = swivelAt(panHand, tc)
        p.hands[panHand].shape = holds[panHand].shape

        writeKey(p.hands[broomHand], placeKey(holds[broomHand], brP, brQ), _frames)
        p.hands[broomHand].swivel = swivelAt(broomHand, tc)
        p.hands[broomHand].shape = holds[broomHand].shape

        return p

    _groundN = V()
    _invBroomQ = Q()
    _litPos = V()
    _litQuat = Q()

    def apply(t, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = buffer
        tc = clamp(t, 0, duration)
        p = sample(tc, outBuf)
        figure.applyPose(p)
        setStageTransform(dustpan, stage, panP, panQ)
        setStageTransform(broom, stage, brP, brQ)

        # Flex bristles against the floor (and over the lip during strokes!).
        bend = evalBroomTransform(tc, p, brP, brQ)
        if get(get(broom.userData, "api"), "settle"):
            _groundN.set(0, 1, 0).applyQuaternion(_invBroomQ.copy(brQ).invert())
            broom.userData.api.settle([_groundN.x, _groundN.y, _groundN.z, brP.y - floorY], bend)

        if truthy(litterTable):
            for i in range(len(litterTable)):
                st = evalLitterPiece(i, tc, panP, panQ, _litPos, _litQuat)
                if st == "floor":
                    litter.userData.api.place(i, litterTable[i].startX, litterTable[i].startZ, litterTable[i].startTurn,
                        0)
                else:
                    litter.userData.api.put(i, _litPos, _litQuat)
        return p

    # Diagnostic scan for non-silent warnings (same pattern as `planSweep`).
    warnings = []
    def fn_4(*_):
        before = clonePose(figure.pose) if figure.pose else None
        scanBuf = createPoseBuffer()
        maxGrip = 0
        maxWrist = 0
        maxLipGap = 0
        endF = math.ceil(duration * 30)
        for f in range(endF + 1):
            t = div(f, 30)
            p = sample(t, scanBuf)
            figure.applyPose(p)
            figure.root.updateWorldMatrix(True, True)
            for h in [0, 1]:
                maxGrip = max(maxGrip, figure.state.hands[h].residual)
                maxWrist = max(maxWrist, wristStrain(armAngles(figure, h, _angles)))
            sw = evalSweepPhase(t)
            if sw.sweeping:
                pt = evalPanTransform(t, p, panP, panQ)
                maxLipGap = max(maxLipGap, pt.lipGapM)
        if before:
            figure.applyPose(before)
            figure.root.updateWorldMatrix(True, True)
        if maxGrip > DUSTPAN_LIMITS.grip:
            warnings.append(f"GRIP_GAP: hand is {fixed(1000 * maxGrip, 1)} mm off handle (limit {fixed(1000 * DUSTPAN_LIMITS.grip, 1)} mm)")
        if maxWrist > DUSTPAN_LIMITS.wrist:
            warnings.append(f"WRIST_STRAIN: peak wrist strain {fixed(maxWrist, 2)} exceeds {text(DUSTPAN_LIMITS.wrist)}")
        if maxLipGap > DUSTPAN_LIMITS.lipMaxGap:
            warnings.append(f"LIP_OFF_FLOOR: dustpan lip rose {fixed(1000 * maxLipGap, 2)} mm during sweeping (limit 1.0 mm)")
    tryPoses(figure, fn_4)

    def state(t, *_):
        tc = clamp(t, 0, duration)
        body = evalBodyPose(tc, createPoseBuffer())
        pP = V()
        pQ = Q()
        bP = V()
        bQ = Q()
        panMeta = evalPanTransform(tc, body, pP, pQ)
        evalBroomTransform(tc, body, bP, bQ)
        sw = evalSweepPhase(tc, merge(_swState))

        phase = "settle"
        if tc < tSweepStart:
            phase = "crouch_descend" if isCrouch else "ready"
        elif tc < tSweepEnd:
            phase = "sweep_last_line" if get(sw, "isLast") else "sweep"
        elif tc < tTurnStart:
            phase = "rise_carry" if isCrouch else "lift_carry"
        elif tc < tTurnEnd:
            phase = "turn_to_bin"
        elif tc < tLevelEnd:
            phase = "pour_into_bin"
        elif tc < tRetractEnd:
            phase = "retract"

        litterCounts = Obj(floor=0, sweeping=0, inPan=0, pouring=0, inBin=0)
        if truthy(litterTable):
            for i in range(len(litterTable)):
                st = evalLitterPiece(i, tc, pP, pQ, _litPos, _litQuat)
                litterCounts[st] += 1

        return Obj(phase=phase, sweeping=sw.sweeping, stroke=sw.strokeIndex, lastLine=get(sw,
            "isLast") and tc >= strokes[len(strokes) - 1].pullbackStart and tc <= tSweepEnd, lipGapM=panMeta.lipGapM,
            panPosition=pP, panQuaternion=pQ, panTiltDeg=div(panMeta.tiltRad, DEG), broomPosition=bP,
            broomQuaternion=bQ, litterCounts=litterCounts)

    def pose_2(t=undefined, outBuf=undefined, *_):
        if outBuf is undefined:
            outBuf = None
        return sample(t, outBuf) if outBuf else clonePose(sample(t, buffer))
    def fn_5(i=undefined, t=undefined, *_):
        tc = clamp(t, 0, duration)
        body = evalBodyPose(tc, createPoseBuffer())
        pP = V()
        pQ = Q()
        evalPanTransform(tc, body, pP, pQ)
        pos = V()
        quat = Q()
        st = evalLitterPiece(i, tc, pP, pQ, pos, quat)
        return Obj(state=st, pos=pos.toArray(), quat=quat.toArray())
    plan = Obj(kind="dustpan_sweep", mode=mode, figure=figure, base=clonePose(base), dustpan=dustpan, broom=broom,
        bin=binSpec, litter=litter, holds=freeze_data(holds), panHand=panHand, broomHand=broomHand,
        strokes=freeze_data(strokes), timings=timings, duration=duration, warnings=freeze_data(warnings), sample=sample,
        pose=pose_2, apply=apply, state=state, litterAt=fn_5 if truthy(litterTable) else None)
    return freeze_data(plan)

def poseDustpanSweep(plan, t=0, outBuf=None):
    """Evaluates a dustpan sweep plan's figure pose at time `t` (seconds)."""
    if not plan or plan.kind != "dustpan_sweep":
        raise JsTypeError("poseDustpanSweep: expected a plan from planDustpanSweep()")
    return plan.pose(t, outBuf)

def applyDustpanSweep(plan, t=0, outBuf=undefined):
    """Applies a dustpan sweep plan's figure pose, dustpan, broom/brush, and litter at time `t`."""
    if outBuf is undefined:
        outBuf = None
    if not plan or plan.kind != "dustpan_sweep":
        raise JsTypeError("applyDustpanSweep: expected a plan from planDustpanSweep()")
    return plan.apply(t, outBuf)

# ── Audit Gate (`auditDustpanSweep`) ─────────────────────────────────────────
def auditDustpanSweep(figure, plan, opts=undefined):
    """Audits a dustpan sweeping + bin emptying plan frame by frame from live world geometry:
      - Dustpan front lip grounded `<= 1.0 mm` from `y = 0` throughout all sweeping strokes
      - Both hands locked to tool grips within `DUSTPAN_LIMITS.grip` & wrists within `DUSTPAN_LIMITS.wrist`
      - Litter grounded on floor before sweep, never clips beneath dustpan floor while sweeping/riding,
        and leaves `0` pieces remaining on the floor at the end (100% captured & emptied into the bin)
    """
    opts = default(opts, Obj())
    fps = opts.fps
    if fps is undefined:
        fps = 60
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    to = opts.to
    if to is undefined:
        to = plan.duration
    observe = opts.observe
    if observe is undefined:
        observe = None
    if not plan or plan.kind != "dustpan_sweep":
        raise JsTypeError("auditDustpanSweep: expected a plan from planDustpanSweep()")
    dustpan, litter, holds, bin = plan.dustpan, plan.litter, plan.holds, plan.bin
    panInfo = dustpan.userData.info
    L = DUSTPAN_LIMITS
    floorY = plan.base.root.y if truthy(plan.base.root.y) else 0

    violations = Map()
    def add(code=undefined, t=undefined, value=undefined, limit=undefined, message=undefined, *_):
        cur = violations.get(code)
        if not cur:
            violations.set(code, Obj(code=code, at=t, value=value, limit=limit, count=1, message=message))
        else:
            cur.count += 1
            if abs(value - limit) > abs(cur.value - limit):
                assign(cur, Obj(at=t, value=value, limit=limit, message=message))

    worst = Obj(lipGapM=0, lipUnderM=0, gripM=0, wrist=0, litterUnderFloorM=0, litterUnderPanM=0, litterRemaining=0,
        litterInBinPct=100)
    checked = Obj(frames=0, sweepingFrames=0, hands=0, litterChecks=0)

    apply = (lambda t=undefined, *_: plan.apply(t)) if nil(observe) else observe
    lipPts = [V(-0.45 * panInfo.width, 0, 0), V(0, 0, 0), V(0.45 * panInfo.width, 0, 0)]
    pW = V()
    invPanMat = M4()
    pLocal = V()
    ang = Obj(flex=0, dev=0, twist=0, elbow=0)

    fStart = iround(from_ * fps)
    fEnd = iround(to * fps)
    for f in range(fStart, fEnd + 1):
        t = div(f, fps)
        apply(t)
        figure.root.updateWorldMatrix(True, True)
        dustpan.updateWorldMatrix(True, True)
        checked.frames += 1

        # 1. Hand grip & wrist strain.
        for hold in holds:
            hold.frame.node.getWorldPosition(pW)
            gap = figure.state.hands[hold.hand].grasp.distanceTo(pW)
            strain = wristStrain(armAngles(figure, hold.hand, ang))
            worst.gripM = max(worst.gripM, gap)
            worst.wrist = max(worst.wrist, strain)
            checked.hands += 1
            if gap > L.grip:
                add("HAND_OFF_HANDLE", t, gap, L.grip,
                    f"hand {text(hold.hand)} is {fixed(1000 * gap, 2)} mm off handle at {fixed(t, 2)} s")
            if strain > L.wrist:
                add("WRIST_STRAIN", t, strain, L.wrist,
                    f"hand {text(hold.hand)} wrist strain {fixed(strain, 2)} > {text(L.wrist)} at {fixed(t, 2)} s")

        # 2. Dustpan front lip grounded <= 1.0 mm on y = 0 during sweeping strokes!
        st = plan.state(t)
        if st.sweeping:
            checked.sweepingFrames += 1
            for k in range(len(lipPts)):
                pW.copy(lipPts[k]).applyMatrix4(dustpan.matrixWorld)
                h = pW.y - floorY
                if h > worst.lipGapM:
                    worst.lipGapM = h
                if -h > worst.lipUnderM:
                    worst.lipUnderM = -h
                if h > L.lipMaxGap:
                    add("LIP_OFF_FLOOR", t, h, L.lipMaxGap,
                        f"dustpan lip is {fixed(1000 * h, 2)} mm above floor at {fixed(t, 2)} s (limit 1.0 mm)")
                if h < -L.lipMaxUnder:
                    add("LIP_UNDER_FLOOR", t, -h, L.lipMaxUnder,
                        f"dustpan lip penetrates floor by {fixed(-1000 * h, 2)} mm at {fixed(t, 2)} s")

        # 3. Litter physical continuity (sampled every 3rd frame + final frame).
        if litter and (rem(f, 3) == 0 or f == fEnd):
            litter.updateWorldMatrix(True, True)
            invPanMat.copy(dustpan.matrixWorld).invert()
            count = litter.userData.info.count
            meshes = [o for o in litter.children if get(o, "isMesh") and get(get(o.geometry, "attributes"), "position")]
            totalVerts = fold(meshes, lambda sum, m: sum + m.geometry.attributes.position.count, 0)
            stride = iround(totalVerts / max(1, count))

            remainingFloor = 0
            insideBin = 0
            for m in meshes:
                pos = m.geometry.attributes.position
                baseV = 0
                while baseV < pos.count:
                    minY = math.inf
                    cx = 0
                    cy = 0
                    cz = 0
                    for j in range(stride):
                        pW.fromBufferAttribute(pos, baseV + j).applyMatrix4(m.matrixWorld)
                        if pW.y < minY:
                            minY = pW.y
                        cx += pW.x
                        cy += pW.y
                        cz += pW.z
                    cx = div(cx, stride)
                    cy = div(cy, stride)
                    cz = div(cz, stride)
                    checked.litterChecks += 1

                    underFloor = floorY - minY
                    if underFloor > worst.litterUnderFloorM:
                        worst.litterUnderFloorM = underFloor
                    if underFloor > L.litterUnderFloor:
                        add("LITTER_UNDER_FLOOR", t, underFloor, L.litterUnderFloor,
                            f"litter dipped {fixed(1000 * underFloor, 2)} mm under floor at {fixed(t, 2)} s")

                    # Check that particles inside pan XZ bounds never clip underneath the pan floor while sweeping/riding!
                    if t <= plan.timings.tReachEnd:
                        pLocal.set(cx, cy, cz).applyMatrix4(invPanMat)
                        if pLocal.z > 0.020 and pLocal.z < panInfo.depth - 0.005 and abs(pLocal.x) < 0.5 * panInfo.width - 0.004 and pLocal.y < panInfo.height and pLocal.y > -0.025:
                            underPan = panInfo.floor(pLocal.z) - pLocal.y
                            if underPan > worst.litterUnderPanM:
                                worst.litterUnderPanM = underPan
                            if underPan > L.litterUnderPan:
                                add("LITTER_UNDER_PAN", t, underPan, L.litterUnderPan,
                                    f"litter clipped {fixed(1000 * underPan, 2)} mm under dustpan floor at {fixed(t, 2)} s")

                    if f == fEnd:
                        dBin = math.hypot(cx - bin.x, cz - bin.z)
                        if dBin <= bin.innerRadius and cy >= bin.floorY - 0.005 and cy <= bin.rimY + 0.02:
                            insideBin += 1
                        else:
                            remainingFloor += 1
                    baseV += stride

            if f == fEnd:
                worst.litterRemaining = remainingFloor
                worst.litterInBinPct = 100 * insideBin / max(1, count)
                if remainingFloor > L.litterRemainingMax:
                    add("LITTER_LEFT_BEHIND", t, remainingFloor, L.litterRemainingMax,
                        f"{remainingFloor} litter pieces left outside the bin at end ({fixed(t, 2)} s)")

    return withChecked(Obj(ok=violations.size == 0, violations=[*violations.values()], worst=worst), checked,
        Obj(name="auditDustpanSweep"))

