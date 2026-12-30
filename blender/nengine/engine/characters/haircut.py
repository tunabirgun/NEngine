# SPDX-License-Identifier: MIT
# Translated from src/characters/haircut.js. Do not edit.
"""NEngine Haircut

Scissors over comb: the comb goes into the hair with its teeth up and rises along the head, the blades lie along
it and shut again and again, then both hands come away and begin beside it. The way of the tools is planned on the
measured surface of the dressed head and follows the head when it moves; the hands follow the tools.

The plan is a function of time in seconds and may be sampled in any order.
"""
import math
from ..js import (Float64Array, Map, Obj, RangeError, Regex, assign, at as js_at, default, div, fields, fixed,
    flat as js_flat, fold, freeze_data, from_end, get, irange, iround, length, map_with, nil, pairs, put, rem,
    set_length, slice_of, sort, splice, take as js_take, text, truthy, undefined, unshift)
from ..core import three as T
from ..core.math import (DEG, clamp, hash01, hashSeed, lerp)
from ..kinematics.springs import minJerk
from .figures import blendHandShape, clonePose
from .body_outline import bodyOutlineOf
from .clothing import handSpheresOf, restClothes
from .pose_schema import createPoseBuffer
from .hand_grasp import GRASP_CLEARANCE, fitPinchGrasp, graspCylinder, graspGap
from .hand_model import (createHandFrame, createHandJoints, handShapeFromJoints, readHandShape, solveHandFrame)
from .head_surface import createHeadSurface
from .scissors_grasp import fitScissorsGrasp
from .prop_choreography import (armAngles, copyPose, createBodyFrames, createHold, placeKey, tryPoses, wristStrain,
    writeKey)
from .motions import setStageTransform
from .arm_posture import readArmPosture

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
PI = math.pi

def step(t, a=undefined, b=undefined):
    return minJerk(clamp(div(t - a, b - a)))

# Limits of `auditHaircut()`. E: own estimate.
# m between the middle of a ring and the bone of the digit in it; the rings are 12.5 mm wide inside
HAIRCUT_LIMITS = freeze_data(Obj(ring=0.004,
comb=0.0015,  # m between the pads and the handle of the comb
teeth=freeze_data([-0.016, 0.003]),  # m the tips of the teeth lie in or off the hair while it is cut
blades=0.001,  # m the blades keep at least off the hair that stays, E
along=0.012,  # m between blades and comb while they cut
head=0.002,  # m between the skin of the hands and the head
apart=0.03,  # m between the bodies of the two
wrist=3.0,  # E: cost of `wristStrain()`, 1 at the edge of the comfortable range
snip=freeze_data([0.09, 0.17]),  # rad: shut at least to the first and open at least to the second
))

def planCutStrokes(opts=undefined):
    """Plans the strokes: `[{ phi, t, up, off, y0, y1, snips }]`. Each begins beside the last one, some are short, and
    after a few of them there is a moment to look.
    """
    count, phi, width, begin, seed, pace = fields(opts, count=8, phi=180, width=32, begin=1.2, seed=1, pace=1)
    if not count >= 1 or not pace > 0:
        raise RangeError("planCutStrokes: expected at least one stroke and a positive pace")
    out = []
    t = begin
    for n in irange(count):
        def r(k=undefined, *_):
            return hash01(hashSeed(seed, n), k)
        # Across the field to and fro, a hand's breadth at a time.
        u = div(n, count - 1) if count > 1 else 0.5
        place = phi + width * math.sin(2 * PI * (0.85 * u + 0.08)) + 5 * (r(1) - 0.5)
        y0 = lerp(-0.058, -0.042, r(2))
        y1 = lerp(0.018, 0.042, r(3))
        up = div(y1 - y0, lerp(0.050, 0.062, r(4))) * pace
        many = max(2, iround(div(up, lerp(0.48, 0.55, r(5)) * pace)))
        beat = up / many
        snips = [t + (k + 0.55 + 0.10 * (r(10 + k) - 0.5)) * beat for k in range(many)]
        out.append(freeze_data(Obj(phi=place, t=t, up=up, y0=y0, y1=y1, beat=beat, snips=freeze_data(snips))))
        t += up + (lerp(1.9, 2.5, r(7)) if r(6) < 0.28 and n < count - 1 else lerp(0.95, 1.2, r(7))) * pace
    return freeze_data(out)

def capsules(figure):
    """Trunk, thighs and shins of a figure as capsules `[from, to, radius]` in the world."""
    s = figure.scale
    figure.root.updateWorldMatrix(True, True)
    def at(bone=undefined, x=undefined, y=undefined, z=undefined):
        return figure[bone].localToWorld(V(x, y, z))
    out = [[at("lumbar", -0.05, -0.06, 0), at("lumbar", 0.05, -0.06, 0), 0.125 * s], [at("lumbar", 0, 0, 0),
        at("lumbar", 0, 0.18, 0), 0.125 * s], [at("thoracic", -0.07, 0.12, 0), at("thoracic", 0.07, 0.12, 0),
        0.125 * s]]
    for leg in figure.legs:
        a, b, c = leg.start.getWorldPosition(V()), leg.mid.clone().applyMatrix4(figure.body.matrixWorld), leg.end.getWorldPosition(V())
        out.extend([[a, b, 0.085 * s], [b, c, 0.062 * s]])
    return out

def feetRoom(one, other, seat):
    """Room between the shoes of one and the seat of the other, a circle of radius `seat` on the ground."""
    room = math.inf
    src = other.pose.root
    x, z = src.x, src.z
    for f in one.pose.feet:
        for u in [-0.05, 0.07, 0.19]:
            room = min(room, math.hypot(f.pos[0] + math.sin(f.yaw) * u * one.scale - x,
                f.pos[2] + math.cos(f.yaw) * u * one.scale - z) - 0.035 * one.scale - seat)
    return room

def bodyRoom(one, other=undefined):
    room = math.inf
    theirs = capsules(other)
    for a, b, r, *_ in capsules(one):
        for c, d, q, *_ in theirs:
            # Closest points of two segments by a few rounds of projection.
            p = a.clone().lerp(b, 0.5)
            x = V()
            u = V()
            for k in range(6):
                u.subVectors(d, c)
                x.copy(c).addScaledVector(u, clamp(div(_v2.subVectors(p, c).dot(u), u.lengthSq())))
                u.subVectors(b, a)
                p.copy(a).addScaledVector(u, clamp(div(_v2.subVectors(x, a).dot(u), u.lengthSq())))
            room = min(room, p.distanceTo(x) - r - q)
    return room

_v1 = V()
_v2 = V()

def fitHandle(radius, figure, way, slant):
    """Thumb and forefinger closed onto a round handle that lies across the tips, or aslant by `slant` radians."""
    fit = fitPinchGrasp(Obj(thickness=2 * radius, style="precision", figure=figure))
    form = figure.arms[0].rig.form
    frame = createHandFrame(form)
    q = Float64Array(fit.shape.joints)
    c = fit.object.center
    across, along = fit.object.across, fit.object.axis
    axis = [v * math.cos(slant) + along[i] * math.sin(slant) for i, v in enumerate(across)]
    rod = graspCylinder(Obj(center=c, axis=axis, radius=div(radius, figure.scale), half=0.03))
    for digit, joint in [[1, 4], [0, 0]]:
        low, high = q[joint] - 0.35, q[joint] + 0.35
        for k in range(30):
            q[joint] = 0.5 * (low + high)
            solveHandFrame(q, frame)
            if graspGap(frame, digit, rod) > GRASP_CLEARANCE:
                low = q[joint]
            else:
                high = q[joint]
    return Obj(shape=handShapeFromJoints(q, c), object=rod, kind="rod", axis=[v * way for v in axis],
        toPalm=[across[i] * math.sin(slant) - v * math.cos(slant) for i, v in enumerate(along)])

def planHaircut(opts=undefined):
    """Plans a haircut. `barber`: `{ figure, base }`, right-handed; without `base` the place behind or beside the head is
    chosen. `client`: `{ figure, base }` with the dressed head and the seated pose. `scissors` and `comb` from
    `library.createHairScissors()` and `library.createComb()`, all in one stage. `phi`: middle of the field that is cut,
    in degrees round the head from the face, positive to the left of the client; `width`: how far it goes to both sides.
    `seat`: radius of the seat on the ground in metres, where the feet of the barber cannot be.

    `warnings` says what will not look right from here, a wrist that is bent too far for example.

    Returns `{ duration, strokes, base, warnings, sounds, pose(t), apply(t, { client, barber }), state(t) }`. `apply(t)` poses both
    people and places the tools; poses of an idle or a talk may be given for that moment.
    """
    barber, client, scissors, comb, surface, phi, width, count, begin, seed, pace, seat, duration = fields(opts,
        barber=undefined, client=undefined, scissors=undefined, comb=undefined, surface=None, phi=170, width=20,
        count=8, begin=1.2, seed=1, pace=1, seat=0.23, duration=None)
    if get(get(get(comb, "userData"), "info"), "kind") != "comb":
        raise RangeError("planHaircut: expected a comb from createComb")
    if get(get(get(scissors, "userData"), "info"), "kind") != "hair_scissors":
        raise RangeError("planHaircut: expected scissors from createHairScissors")
    figure = barber.figure
    if not get(get(get(get(figure, "arms"), 0), "rig"), "articulated"):
        raise RangeError(f"planHaircut: \"{text(get(figure, "name") or "figure")}\" needs createFigure(..., {{ hands: 'articulated', upperBody: 'articulated' }})")
    stage = figure.root.parent
    client.figure.applyPose(client.base)
    skin = createHeadSurface(client.figure) if nil(surface) else surface
    strokes = planCutStrokes(Obj(count=count, phi=phi, width=width, begin=begin, seed=seed, pace=pace))
    last = from_end(strokes, -1)
    end = last.t + last.up + 2.0 if nil(duration) else duration
    s = client.figure.dims.scale
    info = scissors.userData.info
    # Small hands open the blades less, so that the thumb does not have to hurry.
    SHUT, WIDE = 0.05, 0.23 * min(1, figure.scale)

    # ── The way of the tools round the head ──
    def wayAt(t, out=undefined):
        """Place on the head and distance from it: `phi`, `y`, `off`, and how far the scissors have joined the comb."""
        i = 0
        for k in range(1, len(strokes)):
            if t >= strokes[k].t - 0.10:
                i = k
        a = strokes[i]
        b = js_at(strokes, min(len(strokes) - 1, i + 1))
        done = a.t + a.up
        next_ = done + 1.6 if b == a else b.t - 0.10
        # In, up along the head with even speed, out, and round to the next place.
        rise = clamp(div(t - a.t, a.up))
        over = step(t, done, next_)
        out.phi = lerp(a.phi, b.phi, over)
        even = rise + 0.08 * math.sin(2 * PI * rise) * -1
        out.y = lerp(lerp(a.y0, a.y1, even), a.y1 if b == a else b.y0, over)
        out.off = max(1 - step(t, a.t - 0.45 * pace, a.t + 0.05), step(t, done - 0.02,
            done + 0.42 * pace) * (1 if b == a else 1 - step(t, b.t - 0.45 * pace, b.t + 0.05)))
        out.join = 1 - out.off
        return out

    w = Obj(phi=0, y=0, off=0, join=0)
    # Place, outward direction, distance and join along the way, smoothed over a tenth of a second: the measured surface
    # has small facets that a hand does not follow.
    RATE = 60
    EDGE = 60
    def fn():
        total = math.ceil(end * RATE) + 2 * EDGE
        def fn(_, i):
            wayAt((i - EDGE) / RATE, w)
            a, b = V(), V()
            skin.at(w.phi, div(w.y, s), a, b)
            return [*a.toArray(), *b.toArray(), w.off, w.join]
        raw = [fn(undefined, i) for i in range(total)]
        kernel = [math.exp(-0.5 * ((k - 12) / 4.5) ** 2) for k in range(25)]
        sum = fold(kernel, lambda a, b: a + b, 0)
        return [[div(fold(kernel, lambda a, g, k: a + g * js_at(raw, clamp(i + k - 12, 0, total - 1))[c], 0),
            sum) for c, __ in enumerate(raw[0])] for i, _ in enumerate(raw)]
    path = fn()

    def onPath(t, out):
        x = clamp(t * RATE + EDGE, 1, len(path) - 3)
        i = math.floor(x)
        u = x - i
        a, b, c, d = js_at(path, i - 1), path[i], path[i + 1], path[i + 2]
        for k in range(8):
            out[k] = b[k] + 0.5 * u * (c[k] - a[k] + u * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + u * (3 * (b[k] - c[k])
                + d[k] - a[k])))
        return out

    spot = [0] * 8
    push = None

    def pushAt(t):
        """How far the blades stand off the comb in addition, so that they only take the hair over it."""
        if not truthy(push):
            return 0
        x = clamp(t * RATE + EDGE, 0, len(push) - 1.001)
        i = math.floor(x)
        return lerp(push[i], push[i + 1], x - i)

    p, n, up, right, P, N = js_take([V() for _ in range(6)], 6)
    basis = T.Matrix4()
    headAt = T.Matrix4()
    inverse = T.Matrix4()

    def readHead():
        """Head of the client in the frame of the stage, as the client is posed now."""
        client.figure.root.updateWorldMatrix(True, True)
        headAt.copy(client.figure.head.matrixWorld)
        if stage:
            headAt.premultiply(inverse.copy(stage.matrixWorld).invert())
        return headAt

    LEAN = 24 * DEG  # the spine of the comb stands off the head, so that the hair lies over the teeth

    def tools(t, out):
        onPath(t, spot)
        P.set(spot[0], spot[1], spot[2])
        N.set(spot[3], spot[4], spot[5])
        off, join = clamp(spot[6]), clamp(spot[7])
        P.applyMatrix4(headAt)
        N.transformDirection(headAt).normalize()
        up.set(0, 1, 0).addScaledVector(N, -N.y).normalize()
        right.crossVectors(up, N).normalize()
        # Comb and blades may both slope a little.
        if slope:
            _q1.setFromAxisAngle(N, slope)
            up.applyQuaternion(_q1)
            right.applyQuaternion(_q1)
        # Comb: teeth up and into the hair, the row across, its face to the one who cuts.
        # While off the head, lift slightly upward so hands and rings stay clear of the client's shoulders/back.
        teeth = out.teeth.copy(up).multiplyScalar(math.cos(LEAN)).addScaledVector(N, -math.sin(LEAN))
        face = out.face.crossVectors(right, teeth)
        out.comb.position.copy(P).addScaledVector(N, -0.004 + 0.055 * off).addScaledVector(up,
            0.032 * off).addScaledVector(right, -0.010)
        out.comb.quaternion.setFromRotationMatrix(basis.makeBasis(right, teeth, face))
        # The blade of the fingers lies still along the comb, a little under the tips of its teeth.
        out.scissors.position.copy(out.comb.position).addScaledVector(right, 0.055 * length(info) / 0.165 + 0.030
            + 0.045 * (1 - join)).addScaledVector(face, 0.0068 + pushAt(t) + 0.034 * (1 - join)).addScaledVector(teeth,
            -0.0105 + 0.018 * (1 - join))
        n.copy(right).negate()
        # Back of the hand to the one who cuts, or the palm.
        _v1.copy(face).multiplyScalar(palm)
        out.still.setFromRotationMatrix(basis.makeBasis(p.crossVectors(_v1, n), _v1, n))
        if roll:
            out.still.premultiply(_q1.setFromAxisAngle(n, roll))
        out.angle = angleAt(t)
        # The other half turns; the frame of the scissors lies between the two.
        out.scissors.quaternion.copy(out.still).multiply(_q1.setFromAxisAngle(UP, -info.half(0, out.angle)))
        out.off = off
        out.join = join
        return out

    roll = 0
    slope = 0
    palm = 1

    def angleAt(t):
        """Angle between the blades: open on the way in, shut at every snip, nearly shut while the hands are away."""
        open = SHUT + 0.02
        for k in strokes:
            near = step(t, k.t - 0.40, k.t + 0.05) * (1 - step(t, from_end(k.snips, -1) + 0.05, from_end(k.snips,
                -1) + 0.45))
            if near <= 0:
                continue
            shut = 0
            for c in k.snips:
                d = div(abs(t - c), 0.48 * k.beat)
                if d < 1:
                    shut = max(shut, math.cos(0.5 * PI * d) ** 2)
            open = max(open, lerp(SHUT + 0.02, lerp(WIDE, SHUT, shut), near))
        return open

    def blank():
        return Obj(comb=Obj(position=V(), quaternion=Q()), scissors=Obj(position=V(), quaternion=Q()), still=Q(),
            teeth=V(), face=V(), angle=0, off=0, join=0)
    now = blank()

    # ── Where the barber stands, and how the tools lie in the hands ──
    readHead()
    middle = V().applyMatrix4(headAt)
    def toHeadNow():
        return toHead.copy(client.figure.head.matrixWorld).invert()
    buffer = createPoseBuffer()
    frames = createBodyFrames()
    # Hardest moments first, so that a bad hold is dropped early: the outer strokes, then the rest with the ways between.
    samples = js_flat([[k.t + 0.95 * k.up, k.t + 0.05 * k.up, k.t - 0.18] for k in sort([*strokes], lambda a,
        b: abs(b.phi - phi) - abs(a.phi - phi))])
    splice(samples, 2, 0, begin - 0.7, last.t + last.up + 0.7)

    def standing(at, far=undefined, aside=undefined, turn=undefined, *_):
        # Out from the head at `at` degrees round it, looking at it.
        d = V(math.sin(at * DEG), 0, math.cos(at * DEG)).transformDirection(headAt)
        l = got if truthy(got := math.hypot(d.x, d.z)) else 1
        x, z = d.x / l, d.z / l
        return figure.restPose(Obj(x=middle.x + x * far + z * aside, y=0, z=middle.z + z * far - x * aside,
            yaw=math.atan2(-float(x), -float(z)) + turn))

    def shifted(own, x, z, yaw):
        """A standing pose put somewhere else."""
        return figure.restPose(Obj(x=x, y=own.root.y if truthy(own.root.y) else 0, z=z, yaw=yaw))

    def body(out, base=undefined, t=undefined, *_):
        copyPose(out, base)
        # Bent a little over the work, turned after the comb, higher or lower with it.
        turn, high, off = 0, 0, 0
        for d in [-0.3, -0.15, 0, 0.15, 0.3]:
            wayAt(t + 0.1 + d, w)
            turn += (w.phi - phi) / 5
            high += w.y / 5
            off += w.off / 5
        yaw = -0.22 * turn * DEG
        lean = 0.13 - 0.35 * high - 0.05 * off
        out.spine.pitch += lean
        out.spine.yaw += yaw
        out.hips.dx += 0.10 * math.sin(turn * DEG) * figure.scale
        out.hips.dy -= 0.006 * figure.scale
        if out.spineDistribution:
            for k, v in [["pitch", lean], ["yaw", yaw]]:
                out.spineDistribution.lumbar[k] += 0.35 * v
                out.spineDistribution.thoracic[k] += 0.65 * v
        return out

    hold = Obj()
    grips = [g for g in [fitScissorsGrasp(scissors, Obj(figure=figure, angles=[SHUT, WIDE], lead=lead)) for lead in [20,
        35, 50, 65, 80]] if max(g.miss, default=-math.inf) < 0.003]
    if not len(grips):
        raise RangeError("planHaircut: the rings of the scissors do not fit this hand")
    handQ = Q()

    def holdScissors(out, tool, grip, swivel):
        """Right hand at the half with the finger ring."""
        h = out.hands[0]
        handQ.copy(tool.still).multiply(_q1.copy(grip.turn).invert())
        _v1.fromArray(info.rings[0]).applyQuaternion(tool.still).add(tool.scissors.position)
        put(h.pos, 0, _v1.x)
        put(h.pos, 1, _v1.y)
        put(h.pos, 2, _v1.z)
        if not truthy(h.quat):
            h.quat = [0, 0, 0, 1]
        h.quat[0] = handQ.x
        h.quat[1] = handQ.y
        h.quat[2] = handQ.z
        h.quat[3] = handQ.w
        h.hold = 1
        h.swivel = swivel
        h.elbowCarry = 0
        h.roll = 0
        h.floor = None
        u = clamp(div(tool.angle - SHUT, WIDE - SHUT)) * 2
        h.shape = blendHandShape(grip.shut, grip.half, u) if u < 1 else blendHandShape(grip.half, grip.wide, u - 1)

    def holdComb(out, tool, swivel):
        writeKey(out.hands[1], placeKey(hold.comb, tool.comb.position, tool.comb.quaternion), frames)
        out.hands[1].swivel = swivel
        out.hands[1].shape = hold.comb.shape

    handFrame = [createHandFrame(figure.arms[h].rig.form) for h in [0, 1]]
    joints = createHandJoints()
    zero = [0, 0, 0]
    toHead = T.Matrix4()
    def roomApart():
        """Least room between the trunks and thighs of the two, as both are posed now: capsules round the bones."""
        return min(bodyRoom(figure, client.figure), feetRoom(figure, client.figure, seat))

    def roomOf(h):
        """Least room between a hand and the dressed head in metres, as both are posed now."""
        rig = figure.arms[h].rig
        figure.root.updateWorldMatrix(True, False)
        rig.root.updateWorldMatrix(True, False)
        readHandShape(rig.shape, joints, zero)
        solveHandFrame(joints, handFrame[h])
        m = _m1.multiplyMatrices(toHead, rig.root.matrixWorld)
        B = handFrame[h].balls
        room = math.inf
        for i in range(80):
            _v1.set(B[4 * i] * (-1 if h else 1), B[4 * i + 1], B[4 * i + 2]).applyMatrix4(m)
            l = _v1.length()
            if l < 0.35:
                room = min(room, (l - skin.radius(_v1.x, _v1.y, _v1.z)) * s - B[4 * i + 3] * figure.scale)
        return room

    clientOutline = bodyOutlineOf(client.figure)
    barberOutline = bodyOutlineOf(figure)
    clientOutline.update(None, Obj(unpressed=True))
    _restChestMat = T.Matrix4()
    _toRestChest = T.Matrix4()
    if figure.garments:
        barberOutline.update(None, Obj(unpressed=True))
        figure.root.updateMatrixWorld(True)
        _restChestMat.copy(figure.thoracic.matrixWorld)
    _armSpots = Float64Array(64 * 4)
    _aS = V()
    _aE = V()
    _aW = V()
    clientArmCaps = []
    for ah in range(2):
        arm = client.figure.arms[ah]
        upR = clientOutline.upperArmR[ah][0] * s
        loR = clientOutline.forearmR[ah][1] * s
        cs = arm.start.getWorldPosition(V())
        ce = arm.joint.getWorldPosition(V())
        cw = arm.end.getWorldPosition(V())
        clientArmCaps.extend([[cs, ce, upR], [ce, cw, loR]])
    def segPtDist(px, py, pz, a, b):
        abx = b.x - a.x
        aby = b.y - a.y
        abz = b.z - a.z
        t = clamp(((px - a.x) * abx + (py - a.y) * aby + (pz - a.z) * abz) / max(1e-9,
            abx * abx + aby * aby + abz * abz), 0, 1)
        return math.hypot(px - (a.x + abx * t), py - (a.y + aby * t), pz - (a.z + abz * t))

    def clientBodyOverlap(h):
        """Deepest signed overlap (> 0 inside, < 0 clear) of barber arm/hand `h` against client's dressed trunk & arms."""
        bs = figure.dims.scale
        arm = figure.arms[h]
        figure.root.updateMatrixWorld(True)
        arm.start.getWorldPosition(_aS)
        arm.joint.getWorldPosition(_aE)
        arm.end.getWorldPosition(_aW)
        n = 0
        def addSpot(x, y, z, r):
            nonlocal n
            o = ((n := n + 1) - 1) * 4
            _armSpots[o] = x
            _armSpots[o + 1] = y
            _armSpots[o + 2] = z
            _armSpots[o + 3] = r
        upR = barberOutline.upperArmR[h]
        loR = barberOutline.forearmR[h]
        for i in range(4):
            u = lerp(0.45, 1.0, div(i, 3))
            addSpot(lerp(_aS.x, _aE.x, u), lerp(_aS.y, _aE.y, u), lerp(_aS.z, _aE.z, u), upR[min(2, i)] * bs)
        for i in range(4):
            u = (i + 1) * 0.25
            addSpot(lerp(_aE.x, _aW.x, u), lerp(_aE.y, _aW.y, u), lerp(_aE.z, _aW.z, u), loR[i] * bs)
        n = handSpheresOf(figure, h, None, _armSpots, n, bs, 0.004)
        worst = -math.inf
        for i in irange(n):
            o = i * 4
            x = _armSpots[o]
            y = _armSpots[o + 1]
            z = _armSpots[o + 2]
            r = _armSpots[o + 3]
            dBody = clientOutline.depthXYZ(x, y, z, r)
            if dBody > worst:
                worst = dBody
            for c in range(len(clientArmCaps)):
                cap = clientArmCaps[c]
                dArm = r + cap[2] - segPtDist(x, y, z, cap[0], cap[1])
                if dArm > worst:
                    worst = dArm
        return worst

    def selfBodyOverlap(h):
        """Deepest signed overlap (> 0 inside, < 0 clear) of barber arm `h` against the barber's own dressed trunk."""
        if not figure.garments:
            return -math.inf
        bs = figure.dims.scale
        arm = figure.arms[h]
        figure.root.updateMatrixWorld(True)
        _toRestChest.multiplyMatrices(_restChestMat, _m1.copy(figure.thoracic.matrixWorld).invert())
        arm.start.getWorldPosition(_aS)
        arm.joint.getWorldPosition(_aE)
        arm.end.getWorldPosition(_aW)
        upR = barberOutline.upperArmR[h]
        loR = barberOutline.forearmR[h]
        worst = -math.inf
        for i in range(4):
            u = lerp(0.45, 1.0, div(i, 3))
            _v1.set(lerp(_aS.x, _aE.x, u), lerp(_aS.y, _aE.y, u), lerp(_aS.z, _aE.z, u)).applyMatrix4(_toRestChest)
            d = barberOutline.depthXYZ(_v1.x, _v1.y, _v1.z, upR[min(2, i)] * bs)
            if d > worst:
                worst = d
        for i in range(4):
            u = (i + 1) * 0.25
            _v1.set(lerp(_aE.x, _aW.x, u), lerp(_aE.y, _aW.y, u), lerp(_aE.z, _aW.z, u)).applyMatrix4(_toRestChest)
            d = barberOutline.depthXYZ(_v1.x, _v1.y, _v1.z, loR[i] * bs)
            if d > worst:
                worst = d
        return worst

    _abdBuf = Obj()
    def strain(h):
        st = figure.state.hands[h]
        near = max(0, 0.014 - roomOf(h))
        clientHit = max(0, clientBodyOverlap(h) + 0.002) if client.figure.garments else 0
        selfHit = max(0, selfBodyOverlap(h) + 0.001) if figure.garments else 0
        abdOver = max(0, readArmPosture(figure, h, _abdBuf).abduction - 58)
        a = wristStrain(armAngles(figure, h))
        wOver = max(0, a - 2.3)
        return a + 0.5 * a ** 3 + 12 * wOver * wOver + (near / 0.003) ** 2 + (clientHit / 0.003) ** 2 + (selfHit
            / 0.003) ** 2 + (st.residual / 0.003) ** 2 + 4 * max(0, div(st.elbow.y - st.shoulder.y,
            figure.scale) + 0.04) + 0.15 * abdOver * abdOver
    SWIVELS = [-0.8, -0.4, 0, 0.4, 0.8, 1.2]
    places = [barber.base] if truthy(barber.base) else js_flat([js_flat([[standing(phi, far * figure.scale, aside,
        turn) for turn in [-0.6, -0.3, 0, 0.3, 0.6]] for aside in [-0.36, -0.24, -0.12, 0, 0.12, 0.24,
        0.36]]) for far in [0.46, 0.54, 0.62]])
    combs = js_flat([(lambda way: [(lambda slant: createHold(figure, 1, comb, "handle", Obj(fitter=lambda frame,
        *_: fitHandle(frame.radius, figure, way, slant))))(v) for v in [-0.9, -0.45, 0, 0.45, 0.9]])(v) for v in [1,
        -1]])
    best = Obj(cost=math.inf)
    free = Map()

    def standsFree(base):
        """Whether both bodies have room when the barber stands here; the lowest and the highest work are tried."""
        if free.has(base):
            return free.get(base)
        room = math.inf
        for t in [samples[0], samples[1], from_end(samples, -1)]:
            body(buffer, base, t)
            figure.applyPose(buffer)
            room = min(room, roomApart())
        free.set(base, room > HAIRCUT_LIMITS.apart + 0.01)
        return free.get(base)

    def toolsFor(times):
        def fn(t):
            tool = blank()
            tools(t, tool)
            return Obj(t=t, tool=tool)
        return [fn(v) for v in times]
    def facing(base, *_):
        """People face what they work on; a turn of more than twenty degrees beside it costs."""
        a = math.atan2(middle.x - base.root.x, middle.z - base.root.z) - base.root.yaw
        return (max(0, abs(math.atan2(math.sin(a), math.cos(a))) - 0.35) / 0.12) ** 2
    def total(list_, base, h, take, most):
        cost = 4 * facing(base) if h else 0
        if not standsFree(base):
            return math.inf
        for item in list_:
            t, tool = item.t, item.tool
            body(buffer, base, t)
            take(tool)
            figure.applyPose(buffer)
            cost += strain(h)
            if cost > most:
                return math.inf
        return cost

    def easiest(set_, base, spins, swivels, most=undefined):
        """Easiest hold of both tools for a slope and a place to stand; `most` is the cost that has to be beaten."""
        left = Obj(cost=most)
        for c in combs:
            for spin in spins:
                for swivel in swivels:
                    hold.comb = c.setSpin(spin)
                    cost = total(set_.flat, base, 1, lambda tool: holdComb(buffer, tool, swivel), left.cost)
                    if cost < left.cost:
                        left = Obj(cost=cost, hold=c, spin=spin, swivel=swivel)
        if not left.hold:
            return None
        other = Obj(cost=most - left.cost)
        for item in set_.rolled:
            x, q, list_ = item.roll, item.palm, item.list
            for grip in set_.grips:
                for swivel_2 in swivels:
                    cost = total(list_, base, 0, lambda tool: holdScissors(buffer, tool, grip, swivel_2), other.cost)
                    if cost < other.cost:
                        other = Obj(cost=cost, grip=grip, swivel=swivel_2, roll=x, palm=q)
        return Obj(cost=left.cost + other.cost, base=base, left=left, right=other, slope=slope) if other.grip else None

    def setOf(times, rolls, some):
        nonlocal roll, palm
        roll = 0
        palm = 1
        flat = toolsFor(times)
        def fn(q):
            def fn(x):
                nonlocal roll, palm
                roll = x
                palm = q
                return Obj(roll=x, palm=q, list=toolsFor(times))
            return [fn(v) for v in rolls]
        return Obj(flat=flat, grips=some, rolled=js_flat([fn(v) for v in [1, -1]]))
    toHeadNow()

    def hardest(found):
        """The hardest moments of a hold over the whole time, one for each hand, its room at the head, and its clearance from the client's body."""
        nonlocal slope, roll, palm
        slope = found.slope
        roll = found.right.roll
        palm = found.right.palm
        hold.comb = found.left.hold.setSpin(found.left.spin)
        tool = blank()
        out = js_flat([[Obj(strain=0, room=math.inf, overlap=-math.inf, t=0), Obj(strain=0, room=math.inf,
            overlap=-math.inf, t=0)] for _ in [0, 1]])
        hit = [Obj(hand=hand, strain=0, room=math.inf, overlap=-math.inf, selfOverlap=-math.inf, t=0) for hand in [0,
            1]] if client.figure.garments or figure.garments else []
        t = 0.1
        while t < end:
            tools(t, tool)
            body(buffer, found.base, t)
            holdComb(buffer, tool, found.left.swivel)
            holdScissors(buffer, tool, found.right.grip, found.right.swivel)
            figure.applyPose(buffer)
            for h in [0, 1]:
                m = Obj(hand=h, t=t, strain=wristStrain(armAngles(figure, h)), room=roomOf(h), overlap=-math.inf,
                    selfOverlap=-math.inf)
                if m.strain > out[2 * h].strain:
                    out[2 * h] = m
                if m.room < out[2 * h + 1].room:
                    out[2 * h + 1] = m
                if len(hit):
                    ov = clientBodyOverlap(h) if client.figure.garments else -math.inf
                    sov = selfBodyOverlap(h) if figure.garments else -math.inf
                    if max(ov, sov) > max(hit[h].overlap, hit[h].selfOverlap):
                        hit[h] = Obj(hand=h, t=t, strain=0, room=math.inf, overlap=ov, selfOverlap=sov)
            t += 0.06
        return [*out, *hit]

    def fn_2(*_):
        nonlocal slope, best
        # First roughly over all places and slopes, then exactly for the best few.
        SPINS = [k * PI / 6 for k in range(12)]
        rough = []
        for tilt in [-0.5, -0.25, 0, 0.25, 0.5]:
            slope = tilt
            set_ = setOf([samples[0], samples[1], from_end(samples, -2)], [-0.5, 0], [_ for k,
                _ in enumerate(grips) if rem(k, 2) == (1 if len(grips) > 2 else 0)])
            for base in places:
                most = math.inf if len(rough) < 9 else rough[8].cost
                found = easiest(set_, base, [_ for k, _ in enumerate(SPINS) if rem(k, 2) == 0], [0, 0.8], most)
                if found:
                    rough.append(found)
                    rough.sort(key=lambda a: a.cost)
                    set_length(rough, min(9, len(rough)))
        few = []
        for r in rough:
            slope = r.slope
            found = easiest(setOf(samples, [-0.6, -0.3, 0], grips), r.base, [_ for k, _ in enumerate(SPINS) if rem(k,
                2) == 0], [0, 0.6, 1.2], default(get(js_at(few, 3), "cost"), math.inf))
            if found:
                few.append(found)
                few.sort(key=lambda a: a.cost)
                set_length(few, min(4, len(few)))
        # Then place, slopes, elbows and the turn of the comb in the hand are adjusted together.
        def adjust(f, most=undefined, *_):
            v = [f.base.root.x, f.base.root.z, f.base.root.yaw, f.slope, f.right.roll, f.left.spin, f.left.swivel,
                f.right.swivel]
            unit = [0.05, 0.05, 0.12, 0.12, 0.15, 0.25, 0.3, 0.3]
            bound = [None, None, None, 0.6, 0.8, None, None, None]
            own = figure.restPose(Obj(x=0, y=0, z=0, yaw=0))
            list_ = [Obj(t=t, tool=blank()) for t in samples]
            def costOf(most):
                nonlocal slope, roll, palm
                slope = v[3]
                roll = v[4]
                palm = f.right.palm
                stand = shifted(own, v[0], v[1], v[2]) if nil(barber.base) else barber.base
                hold.comb = f.left.hold.setSpin(v[5])
                cost = 4 * facing(stand)
                for item in list_:
                    t, tool = item.t, item.tool
                    tools(t, tool)
                    body(buffer, stand, t)
                    holdComb(buffer, tool, v[6])
                    holdScissors(buffer, tool, f.right.grip, v[7])
                    figure.applyPose(buffer)
                    cost += strain(0) + strain(1) + (max(0, HAIRCUT_LIMITS.apart + 0.02 - roomApart()) / 0.01) ** 2
                    if cost > most:
                        return math.inf
                return cost
            cost = costOf(math.inf)
            size = 1
            while size > 0.12:
                moved = False
                for k in range(3 if truthy(barber.base) else 0, 8):
                    for way in [size, -size]:
                        was = v[k]
                        put(v, k, clamp(was + way * unit[k], -bound[k], bound[k]) if js_at(bound,
                            k) else was + way * unit[k])
                        c = math.inf if js_at(v, k) == was else costOf(cost)
                        if c < cost - 1e-6:
                            cost = c
                            moved = True
                            break
                        put(v, k, was)
                if not moved:
                    size *= 0.5
            return Obj(cost=cost, base=clonePose(shifted(own, v[0], v[1], v[2])) if nil(barber.base) else barber.base,
                slope=v[3], left=Obj(hold=f.left.hold, spin=v[5], swivel=v[6]), right=Obj(grip=f.right.grip,
                swivel=v[7], roll=v[4], palm=f.right.palm)) if cost < most else None
        for f in few:
            best = default(adjust(f, best.cost), best)
        # A bad moment between the samples is added to them, and the best hold adjusted once more.
        k = 0
        while k < 2 and truthy(best.base):
            bad = [m for m in hardest(best) if m.strain > 0.8 * HAIRCUT_LIMITS.wrist or m.room < 2 * HAIRCUT_LIMITS.head
                or m.overlap > -0.006 or m.selfOverlap > -0.002]
            if not len(bad):
                break
            unshift(samples, *[m.t for m in bad])
            best = default(adjust(best, math.inf), best)
            k += 1
    tryPoses(figure, fn_2)
    if not truthy(best.base):
        raise RangeError("planHaircut: the hands do not reach the head from here")
    hold.comb = best.left.hold.setSpin(best.left.spin)
    roll = best.right.roll
    palm = best.right.palm
    slope = best.slope
    base = best.base
    tool = blank()
    inner = _m1.copy(headAt).invert().clone()
    def fn_3(_, i):
        tools((i - EDGE) / RATE, tool)
        gap = math.inf
        # The still blade, and the other one as far open as it goes.
        for k in range(13 + 1):
            p.set(0, 0, div(k % 7, 6) * info.blade)
            if k > 6:
                p.applyQuaternion(_q1.setFromAxisAngle(UP, info.half(1, WIDE) - info.half(0, WIDE)))
            p.applyQuaternion(tool.still).add(tool.scissors.position).applyMatrix4(inner)
            gap = min(gap, (p.length() - skin.radius(p.x, p.y, p.z)) * s)
        return max(0, 0.0035 - gap)
    need = map_with(path, fn_3)
    wide = [max(slice_of(need, max(0, i - 8), i + 9), default=-math.inf) for i, _ in enumerate(need)]
    def fn_4(_, i):
        part = slice_of(wide, max(0, i - 8), i + 9)
        return div(fold(part, lambda a, b: a + b, 0), len(part))
    push = map_with(wide, fn_4)
    # What does not go well from here is said, not hidden.
    warnings = []
    if not get(figure.dims, "articulated"):
        warnings.append(f"{text(figure.name if truthy(figure.name) else "figure")}: wrists bend further without createFigure(..., {{ upperBody: 'articulated' }})")
    def fn_5(*_):
        worst = hardest(best)
        for h in [0, 1]:
            name = "left" if h else "right"
            if worst[2 * h + 1].room < HAIRCUT_LIMITS.head:
                warnings.append(f"the {name} hand has no room beside the head at {fixed(worst[2 * h + 1].t, 1)} s: choose another phi or a smaller width")
            if worst[2 * h].strain > HAIRCUT_LIMITS.wrist:
                warnings.append(f"the {name} wrist is bent too far at {fixed(worst[2 * h].t, 1)} s: choose another phi, or a seat that brings the head to the height of the shoulders")
        if any(any(pushAt(t) > 0.0052 for t in k.snips) for k in strokes):
            warnings.append("the hair stands out too far over the comb: cut lower or choose shorter hair")
        if roomApart() < HAIRCUT_LIMITS.apart:
            warnings.append("there is no room to stand here")
    tryPoses(figure, fn_5)
    looks = [k for i, k in enumerate(strokes) if i + 1 < len(strokes) and strokes[i + 1].t - k.t - k.up > 1.6 * pace]

    def sample(t, own=undefined, *_):
        if own is undefined:
            own = base
        tools(t, now)
        out = body(buffer, own, t)
        holdScissors(out, now, best.right.grip, best.right.swivel)
        holdComb(out, now, best.left.swivel)
        # Eyes on the comb; now and then the head goes to the side to see whether it is even.
        at = V()
        other = blank()
        for d in [-0.24, -0.12, 0, 0.12, 0.24]:
            at.addScaledVector(tools(t + 0.08 + d, other).comb.position, 0.2)
        eye = V(own.root.x, 1.60 * figure.scale, own.root.z)
        yaw = own.root.yaw or 0
        ahead = 0.20 * figure.scale
        eye.x += math.sin(yaw) * ahead
        eye.z += math.cos(yaw) * ahead
        dx, dz = at.x - eye.x, at.z - eye.z
        a = math.atan2(dx, dz) - yaw
        out.head.yaw += clamp(0.6 * math.atan2(math.sin(a), math.cos(a)), -0.5, 0.5)
        out.head.pitch += clamp(0.75 * math.atan2(eye.y - at.y, math.hypot(dx, dz)) - 0.5 * (out.spine.pitch
            - own.spine.pitch), -0.1, 0.5)
        for i, k in enumerate(looks):
            e = step(t, k.t + k.up + 0.15, k.t + k.up + 0.8) * (1 - step(t, k.t + k.up + 1.2, k.t + k.up + 1.9))
            side = -1 if truthy(rem(i, 2)) else 1
            out.head.roll += side * 0.13 * e
            out.spine.roll += side * 0.05 * e
        breath = math.sin(2 * PI * t / 3.6)
        out.chestLift += 0.004 * figure.scale * breath
        return out

    sounds = js_flat([[Obj(kind="comb", t=k.t), *[Obj(kind="snip", t=t) for t in k.snips]] for k in strokes])
    def pose(t=undefined, own=undefined, *_):
        readHead()
        return clonePose(sample(t, own))
    def state(t, *_):
        o = tools(t, blank())
        return Obj(angle=o.angle, off=o.off, join=o.join)
    def apply(t, opts=undefined, *_):
        sitting, own = fields(opts, client=undefined, barber=base)
        if sitting is undefined:
            sitting = client.base
        client.figure.applyPose(sitting)
        readHead()
        figure.applyPose(sample(t, own))
        setStageTransform(comb, stage, now.comb.position, now.comb.quaternion)
        scissors.userData.api.open(now.angle)
        setStageTransform(scissors, stage, now.scissors.position, now.scissors.quaternion)
    return freeze_data(Obj(kind="haircut", figure=figure, client=client, scissors=scissors, comb=comb, surface=skin,
        strokes=strokes, base=base, seat=seat, duration=end, grip=best.right.grip, warnings=freeze_data(warnings),
        tilt=freeze_data(Obj(slope=best.slope, roll=best.right.roll, palm=best.right.palm, swivels=[best.right.swivel,
        best.left.swivel])), strain=div(best.cost, len(samples)) / 2, sounds=freeze_data(sounds), pose=pose,
        state=state, apply=apply))

UP = V(0, 1, 0)
_q1 = Q()

# ── Audit ────────────────────────────────────────────────────────────────────
def auditHaircut(plan, opts=undefined):
    """Measures a haircut frame by frame from what is posed: thumb and ring finger in the rings, the comb between the
    tips, its teeth in the hair and the blades beside them while it is cut, blades and hands off the head, blades that
    really open and shut, and both wrists. `observe(t)` may replace `plan.apply`. Returns
    `{ ok, violations, checked, worst }`.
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
    figure, client, scissors, comb, surface, strokes = plan.figure, plan.client, plan.scissors, plan.comb, plan.surface, plan.strokes
    L = HAIRCUT_LIMITS
    cut = scissors.userData.info
    row = comb.userData.info
    violations = Map()
    worst = Obj(apart=math.inf, ring=0, comb=0, deep=math.inf, off=-math.inf, blades=math.inf, along=0, head=math.inf,
        wrist=0)
    checked = Obj(frames=0, rings=0, teeth=0, blades=0, skin=0, snips=0)
    def add(code=undefined, t=undefined, value=undefined, limit=undefined, message=undefined, *_):
        twin = violations.get(code)
        if not twin:
            violations.set(code, Obj(code=code, at=t, value=value, limit=limit, count=1, message=message))
        else:
            twin.count += 1
            if abs(value - limit) > abs(twin.value - limit):
                assign(twin, Obj(at=t, value=value, message=message))
    apply = (lambda t=undefined, *_: plan.apply(t)) if nil(observe) else observe
    s = client.figure.dims.scale
    frame = [createHandFrame(figure.arms[h].rig.form) for h in [0, 1]]
    joints = createHandJoints()
    contact = [0, 0, 0]
    toHead = T.Matrix4()
    p, q, d = V(), V(), V()
    angles = Obj(flex=0, dev=0, twist=0, elbow=0)
    def offHead(v):
        """Distance of a stage point to the outside of the dressed head, in metres."""
        q.copy(v).applyMatrix4(toHead)
        l = q.length()
        return math.inf if l > 0.5 else (l - surface.radius(q.x, q.y, q.z)) * s
    def toSegment(v, a, b):
        d.subVectors(b, a)
        u = clamp(div(q.subVectors(v, a).dot(d), d.lengthSq()))
        return q.copy(a).addScaledVector(d, u).distanceTo(v)
    opened = Map()
    a, b = V(), V()
    def fn(*_):
        for f in range(math.ceil(from_ * fps), math.floor(to * fps) + 1):
            t = div(f, fps)
            apply(t)
            figure.root.updateWorldMatrix(True, True)
            client.figure.root.updateWorldMatrix(True, True)
            scissors.updateWorldMatrix(True, True)
            comb.updateWorldMatrix(True, True)
            toHead.copy(client.figure.head.matrixWorld).invert()
            checked.frames += 1
            stroke = default(next((k for k in strokes if t >= k.t and t <= k.t + k.up), undefined), None)
            apart = min(bodyRoom(figure, client.figure), feetRoom(figure, client.figure, plan.seat))
            worst.apart = min(worst.apart, apart)
            if apart < L.apart:
                add("BODIES_MEET", t, apart, L.apart,
                    f"the two bodies, or the feet and the seat, are {f"{fixed(-1000 * apart, 0)} mm inside each other" if apart < 0 else f"only {fixed(1000 * apart, 0)} mm apart"} at {fixed(t, 2)} s")
            for h in [0, 1]:
                rig = figure.arms[h].rig
                readHandShape(rig.shape, joints, contact)
                solveHandFrame(joints, frame[h])
                strain = wristStrain(armAngles(figure, h, angles))
                worst.wrist = max(worst.wrist, strain)
                if strain > L.wrist:
                    add("WRIST_STRAIN", t, strain, L.wrist,
                        f"the {"left" if h else "right"} wrist is bent beyond its range at {fixed(t, 2)} s")
                mirror = -1 if h else 1
                size = a.setFromMatrixColumn(rig.root.matrixWorld, 0).length()
                B = frame[h].balls
                for i in range(80):
                    p.set(B[4 * i] * mirror, B[4 * i + 1], B[4 * i + 2]).applyMatrix4(rig.root.matrixWorld)
                    gap = offHead(p) - B[4 * i + 3] * size
                    checked.skin += 1
                    worst.head = min(worst.head, gap)
                    if gap < L.head:
                        add("HAND_IN_HEAD", t, gap, L.head,
                            f"the {"left" if h else "right"} hand is {f"{fixed(-1000 * gap, 1)} mm inside" if gap < 0 else f"only {fixed(1000 * gap, 1)} mm off"} the head at {fixed(t, 2)} s")
                def at(digit=undefined, k=undefined, out=undefined, *_):
                    o = digit * 12 + 3 * k
                    P = frame[h].points
                    return out.set(P[o] * mirror, P[o + 1], P[o + 2]).applyMatrix4(rig.root.matrixWorld)
                if h == 0:
                    for k, digit, name in [[0, 3, "ring finger"], [1, 0, "thumb"]]:
                        half = next((o for o in scissors.children if o.name.endswith(f".half.{text(k)}")), undefined)
                        p.fromArray(cut.rings[k]).applyMatrix4(half.matrixWorld)
                        off = min([toSegment(p, at(digit, seg, a), at(digit, seg + 1, b)) for seg in [1, 2]],
                            default=math.inf)
                        checked.rings += 1
                        worst.ring = max(worst.ring, off)
                        if off > L.ring:
                            add("FINGER_OUT_OF_RING", t, off, L.ring,
                                f"the {text(name)} is {fixed(1000 * off, 1)} mm beside the middle of its ring at {fixed(t, 2)} s")
                else:
                    # The handle between the tips of thumb and forefinger.
                    a.set(-row.row / 2 - row.handle + 0.004, row.grip[1], 0).applyMatrix4(comb.matrixWorld)
                    b.set(-row.row / 2, row.grip[1], 0).applyMatrix4(comb.matrixWorld)
                    from2, to2 = a.clone(), b.clone()
                    for digit_2 in [0, 1]:
                        gap = math.inf
                        i = 16 * digit_2
                        while i < 16 * (digit_2 + 1):
                            p.set(B[4 * i] * mirror, B[4 * i + 1], B[4 * i + 2]).applyMatrix4(rig.root.matrixWorld)
                            gap = min(gap, toSegment(p, from2, to2) - B[4 * i + 3] * size - 0.0055)
                            i += 1
                        worst.comb = max(worst.comb, abs(gap))
                        if abs(gap) > L.comb:
                            add("COMB_NOT_HELD", t, gap, L.comb,
                                f"{"the forefinger" if digit_2 else "the thumb"} is {fixed(1000 * gap, 1)} mm off the comb at {fixed(t, 2)} s")
            # The middle of the row of teeth lies in the hair; the head is round, so the ends stand off it.
            if stroke:
                deep = math.inf
                for k_2 in range(-4, 4 + 1):
                    p.set(div(k_2, 8) * row.row, 0, 0).applyMatrix4(comb.matrixWorld)
                    deep = min(deep, offHead(p))
                checked.teeth += 1
                worst.deep = min(worst.deep, deep)
                worst.off = max(worst.off, deep)
                if deep < L.teeth[0] or deep > L.teeth[1]:
                    add("COMB_OFF_HAIR", t, deep, L.teeth[0] if deep < 0 else L.teeth[1],
                        f"the teeth of the comb are {fixed(1000 * abs(deep), 1)} mm {"deep in" if deep < 0 else "off"} the hair at {fixed(t, 2)} s")
            snipping = stroke and t > stroke.snips[0] - 0.05 and t < from_end(stroke.snips, -1) + 0.05
            for half in scissors.children:
                if Regex("\\.half\\.\\d$").test(half.name):
                    for k_2 in range(6 + 1):
                        p.set(0, 0, div(k_2, 6) * cut.blade).applyMatrix4(half.matrixWorld)
                        gap = offHead(p)
                        checked.blades += 1
                        worst.blades = min(worst.blades, gap)
                        if gap < L.blades:
                            add("BLADE_IN_HEAD", t, gap, L.blades,
                                f"a blade is {f"{fixed(-1000 * gap, 1)} mm inside the hair that stays" if gap < 0 else "too close to the head"} at {fixed(t, 2)} s")
                        if snipping and k_2 == 3 and half.name.endswith(".0"):
                            # Beside the comb: distance of the still blade to the face of the teeth.
                            q.copy(p).applyMatrix4(_m1.copy(comb.matrixWorld).invert())
                            side = math.hypot(max(0, abs(q.x) - row.row / 2), max(0, q.y - 0.004, -q.y - row.teeth),
                                abs(q.z))
                            worst.along = max(worst.along, side)
                            if side > L.along:
                                add("BLADES_OFF_COMB", t, side, L.along,
                                    f"the blades are {fixed(1000 * side, 1)} mm off the comb while they cut at {fixed(t, 2)} s")
            # The angle between the blades as they are posed.
            halves = [o for o in scissors.children if Regex("\\.half\\.\\d$").test(o.name)]
            open = abs(halves[0].rotation.y - halves[1].rotation.y)
            for i, k_2 in pairs(strokes):
                for n, c in pairs(k_2.snips):
                    if abs(t - c) > 0.5 * k_2.beat:
                        continue
                    key = f"{text(i)}.{text(n)}"
                    was = Obj(least=math.inf, most=0, t=c, all=c - 0.5 * k_2.beat >= from_ and c + 0.5
                        * k_2.beat <= to) if nil(got := opened.get(key)) else got
                    was.least = min(was.least, open)
                    was.most = max(was.most, open)
                    opened.set(key, was)
    restClothes([figure, client.figure], fn)
    for k in opened.values():
        if not k.all:
            continue
        checked.snips += 1
        if k.least > L.snip[0] or k.most < L.snip[1]:
            add("NO_SNIP", k.t, k.least, L.snip[0],
                f"the blades go from {fixed(k.most * 180 / PI, 0)} to {fixed(k.least * 180 / PI, 0)} degrees only at {fixed(k.t, 2)} s")
    if not checked.teeth:
        add("NOTHING_CHECKED", None, 0, 1, "no hair is cut in the checked time")
    return Obj(ok=violations.size == 0, violations=[*violations.values()], checked=checked, worst=worst)

_m1 = T.Matrix4()
