# SPDX-License-Identifier: MIT
# Translated from src/characters/sweeping.js. Do not edit.
"""NEngine Sweeping

Both hands on an upright broom: the upper hand steers near the chest, the lower one draws the bristles over the
ground and lifts them on the way back. No two strokes have the same length or width. The bristles stay on the
ground while they sweep, bend against the way and take the litter with them.

The plan is a function of time in seconds and may be sampled in any order. The base pose may move: pass a function
to sweep on while the figure steps along.
"""
import math
from ..js import (JsTypeError, Map, Obj, RangeError, Set, assign, at as js_at, default, div, fields, fixed, flat, fold,
    freeze_data, from_end, get, irange, iround, length, map_with, merge, nil, pairs, put, take, text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, hash01, hashSeed, lerp
from ..kinematics.springs import minJerk
from .figures import clonePose
from .pose_schema import createPoseBuffer
from .prop_choreography import (armAngles, comfortSpin, copyPose, createBodyFrames, createHold, placeKey, rootSpace,
    tryPoses, wristStrain, writeKey)
from .motions import setStageTransform
from ..validation.proof import withChecked
from .arm_posture import ARM_POSTURE_LIMITS, readArmPosture
from .body_outline import armDepth, bodyOutlineOf

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)

def step(t, a=undefined, d=undefined):
    return minJerk(clamp(div(t - a, d)))

def at(r=undefined, a=undefined, b=undefined, *_):
    return lerp(a, b, r)

# Seconds in which the broom comes from its place of rest before a bout, and goes back there after it.
LEAD = 0.85
TAIL = 1.0
# How far the bristles are pressed onto the ground, in metres.
PRESS = 0.017

# Step in metres for central differences of a sloped `ground(x, z)` surface (E: own estimate, about a sixth of head width).
SLOPE_STEP = 0.05

def groundNormalAt(ground, x, z, out):
    gx = (ground(x + SLOPE_STEP, z) - ground(x - SLOPE_STEP, z)) / (2 * SLOPE_STEP)
    gz = (ground(x, z + SLOPE_STEP) - ground(x, z - SLOPE_STEP)) / (2 * SLOPE_STEP)
    return out.set(-gx, 1, -gz).normalize()

# Limits of `auditSweep()`. E: own estimate.
SWEEP_LIMITS = freeze_data(Obj(grip=0.0015,  # m between hand and handle, as for every grip of the engine
under=0.003,  # m the bristles may go under the ground
bearing=0.5,  # share of the bundles that touch the ground while they sweep
lift=0.012,  # m the tips come up at least on the way back
legs=0.012,  # m between handle or bristles and the trousers
wrist=1.25,  # share of the range of the wrist that is used, 1 at its edge
tipSpeed=2.2,  # m/s of the bristles over the ground; faster sweeping throws the dust up
litterUnder=0.005,  # m a leaf may go under the ground
litterOver=0.020,  # m a leaf may float over the ground
groundUneven=0.005,  # m the ground under the head may dip below a single plane (upward uses `under`: 3 mm) (E)
))

def planStrokes(bouts, seed=1, opts=undefined):
    """Plans the strokes of one or more bouts. `bouts`: `[[start, strokes]]` in seconds. Every third stroke or so is
    shorter, and after some of them there is a moment of rest.
    """
    opts = default(opts, Obj())
    pace = opts.pace
    if pace is undefined:
        pace = 1
    if not pace > 0:
        raise RangeError("planStrokes: expected a positive pace")
    out = []
    n = 0
    for t0, count, *_ in bouts:
        if not count >= 1:
            raise RangeError("planStrokes: a bout needs at least one stroke")
        t = t0
        if len(out) and t < from_end(out, -1).until + LEAD + TAIL:
            raise RangeError(f"planStrokes: the bout at {text(t0)} s has to begin at {fixed(from_end(out, -1).until + LEAD + TAIL, 2)} s or later")
        k = 0
        while k < count:
            def r(q=undefined, *_):
                return hash01(hashSeed(seed, n), q)
            short = r(1) < 0.34
            pull = div(at(r(2), 0.52, 0.62) if short else at(r(2), 0.70, 0.88), pace)
            back = div(at(r(3), 0.46, 0.54) if short else at(r(3), 0.58, 0.70), pace)
            wide = at(r(4), 0.55, 0.72) if short else at(r(4), 0.82, 1)
            out.append(freeze_data(Obj(bout=next((i_ for i_, b in enumerate(bouts) if js_at(b, 0) == t0), -1), t=t,
                pull=pull, back=back, wide=wide, near=at(r(5), -0.05, 0.05), until=t + pull + back)))
            t += pull + back + div(at(r(7), 0.12, 0.42) if r(6) < 0.3 else 0.02, pace)
            k += 1
            n += 1
    return freeze_data(out)

def planSweep(figure, base, opts=undefined):
    """Sweeping with `broom` (from `library.createBroom()`).

    `base`: a standing pose, or `(t) => pose` for a figure that steps along between the bouts; the feet have to stand
    still while a bout lasts, which `strokes` tells. `bouts`: see `planStrokes()`. `lower`: the hand further down, 0 is the right one; the
    strokes go from its side across. `span`: way of the tips in metres at full width. `litter` from
    `library.createLitter()` in the same stage is moved by the strokes.

    `ground: (x, z) => y` in stage metres makes broom, bristles and leaves follow sloped paving; omitted, the ground stays
    flat at `base.root.y`. Because `planSweep()` fits one tangent plane under the head per frame, smooth slopes work while
    kerbs, steps and rough cobbles (> 3 mm upward or > 5 mm downward departure) emit a `GROUND_UNEVEN` warning. `warnings` scans every 60 fps frame
    for wrist strain, reach gaps, tip speed, leg clearance and uneven ground so a plan that fails `auditSweep()` is never silent.

    Returns `{ duration, strokes, ground, warnings, sample(t), pose(t), apply(t), state(t) }`. `apply(t)` poses the figure and places
    broom and litter. `state(t)` tells `{ sweeping, tip, speed, bend, stroke }`; the times of the strokes are also those
    of the sounds.
    """
    broom, bouts, lower, seed, pace, span, litter, duration, ground = fields(opts, broom=undefined, bouts=undefined,
        lower=0, seed=undefined, pace=1, span=0.74, litter=None, duration=None, ground=None)
    if seed is undefined:
        seed = figure.name
    info = get(get(broom, "userData"), "info")
    if get(info, "kind") != "broom":
        raise RangeError("planSweep: expected a broom from createBroom")
    if lower != 0 and lower != 1:
        raise RangeError("planSweep: \"lower\" must be 0 or 1")
    if not nil(ground) and not callable(ground):
        raise JsTypeError("planSweep: expected ground to be a function (x, z) => y")
    strokes = planStrokes(bouts, hashSeed(seed), Obj(pace=pace))
    long = from_end(strokes, -1).until + 1.6 if nil(duration) else duration
    baseAt = base if callable(base) else (lambda *_: base)
    s = figure.dims.scale
    upper = 1 - lower
    def fn(_, i):
        own = [k for k in strokes if k.bout == i]
        return [own[0].t, from_end(own, -1).until]
    spans = map_with(bouts, fn)

    for a, b, *_ in spans:
        p, q_2 = clonePose(baseAt(a)), baseAt(b)
        if any(math.hypot(f.pos[0] - q_2.feet[i].pos[0], f.pos[2] - q_2.feet[i].pos[2]) > 0.002 for i,
                f in enumerate(p.feet)):
            raise RangeError(f"planSweep: the feet move while the bout from {fixed(a, 2)} to {fixed(b, 2)} s lasts")

    # Where the tips go in the frame of the figure: from the side of the lower hand across the front.
    stripShift = 0
    FROM = 0.40 * s
    work = Obj(x=0, z=0, up=0, along=0, sweeping=False, speed=0, stroke=-1, engaged=0)

    def wayAt(t, out=undefined):
        """Place of the tips in root axes, `x` towards the side of the lower hand."""
        if out is undefined:
            out = work
        AHEAD = 0.60 * s + stripShift
        restZ = 0.50 * s + stripShift
        engaged = 0
        for a, b, *_ in spans:
            engaged = max(engaged, step(t, a - LEAD, LEAD) * (1 - step(t, b, TAIL)))
        # Between two strokes the tips wait where the next one begins.
        i = -1
        for k_2 in range(len(strokes)):
            if t >= strokes[k_2].t:
                i = k_2
        # After a bout the broom comes to rest, and from there it goes to where the next bout begins.
        over = i >= 0 and t > strokes[i].until + TAIL and get(js_at(strokes, i + 1), "bout") != strokes[i].bout
        k = js_at(strokes, min(i + 1, len(strokes) - 1) if over else max(0, i))
        next_ = strokes[i + 1] if not over and js_at(strokes, i + 1) and strokes[i + 1].bout == k.bout else k
        def begin(q=undefined, *_):
            return FROM - 0.5 * (1 - q.wide) * span * s
        def end(q=undefined, *_):
            return begin(q) - q.wide * span * s
        v = t - k.t
        out.sweeping = not over and i >= 0 and v > 0 and v < k.pull
        out.stroke = i
        u = 0 if i < 0 or over else clamp(div(v, k.pull))
        w = 0 if i < 0 or over else clamp(div(v - k.pull, k.back))
        x = lerp(lerp(begin(k), end(k), minJerk(u)), begin(next_), minJerk(w))
        # A shallow arc in front of the feet.
        def bow(q, *_):
            return AHEAD + 0.05 * s * math.cos(div(math.pi * (q - (FROM - 0.5 * span * s)), span * s)) + lerp(k.near,
                next_.near, minJerk(w)) * s
        lift = 0.055 * s * math.sin(math.pi * minJerk(w))
        out.x = lerp(0.16 * s, x, engaged)
        out.z = lerp(restZ, bow(x), engaged)
        # On the way to and from the place of rest the broom is lifted a little as well.
        out.up = lift + 0.035 * s * 4 * engaged * (1 - engaged)
        out.engaged = engaged
        out.speed = div(k.wide * span * s, k.pull) * 30 * u * u * (1 - u) * (1 - u) if out.sweeping else 0
        out.along = clamp(div(begin(k) - x, span * s))
        return out

    # The worn side of the bristles looks to the figure, whichever hand is lower.
    face = -1 if lower else 1
    P = V()
    U = V()
    axis = V()
    way = V()
    X = V()
    Z = V()
    m = T.Matrix4()
    q = T.Quaternion()

    def broomAt(t, b, out):
        """Stage place and turn of the broom for a base pose."""
        w = wayAt(t)
        sp = rootSpace(b, lower)
        reach = info.grips.upper
        P.copy(sp.point(w.x, w.up, w.z))
        if ground:
            P.y = ground(P.x, P.z) + w.up
        # The upper hand stays near the chest, moves against the stroke and comes as high as the broom is long.
        c = clamp(div(w.x - (FROM - 0.5 * span * s), span * s), -0.6, 0.6)
        U.copy(sp.point(-0.07 * s - 0.065 * s * c * w.engaged, 0, lerp(0.30, 0.27, w.engaged) * s + stripShift))
        d2 = (U.x - P.x) ** 2 + (U.z - P.z) ** 2
        U.y = P.y + math.sqrt(max(0.05, reach * reach - d2))
        axis.subVectors(U, P).normalize()
        # Bristles give against the way, the more the faster they are drawn; the handle comes down by as much.
        bend = -face * min(0.085, 0.05 * w.speed)
        dir = sp.dir(-1, 0, 0)
        way.set(dir[0], 0, dir[2]).multiplyScalar(face)
        Z.copy(way).addScaledVector(axis, -way.dot(axis)).normalize()
        X.crossVectors(axis, Z)
        q.setFromRotationMatrix(m.makeBasis(X, axis, Z))
        out.quaternion.copy(q)
        # Pressed down a little, so that all the bristles bear.
        out.position.copy(P).y -= PRESS * (1 - minJerk(clamp(w.up / 0.045)))
        out.bend = bend
        return out

    place = Obj(position=V(), quaternion=T.Quaternion(), bend=0)

    # How the hands lie on the handle is chosen once, for the whole way of the strokes. On one-piece
    # figures, search strip distance (0..12 cm) and upper grip tilt against the dressed body outline
    # while keeping wrists inside `SWEEP_LIMITS.wrist` and rest elbows <= 45 deg; `panels` stays as before.
    holds = []
    upperHoldStandard = createHold(figure, upper, broom, "upper", Obj(tilt=4))
    put(holds, upper, upperHoldStandard)
    put(holds, lower, createHold(figure, lower, broom, "lower", Obj(tilt=-24)))
    swivels = [0, 0]
    spins = [i * math.pi / 12 - math.pi for i in range(24)]
    checkBody = bool(figure.garments)
    outline = bodyOutlineOf(figure) if checkBody else None
    REST_ELBOW_MAX = 45

    def bodyAt(t, out=undefined):
        """Trunk, pelvis and head of a sweeping figure over its base pose."""
        b = baseAt(t)
        copyPose(out, b)
        w = wayAt(t)
        side = 1 if lower else -1
        # The trunk is a little ahead of the bristles and turns after them; weight goes from one leg to the other.
        early = wayAt(t + 0.07, merge(work))
        c = clamp(div(early.x - (FROM - 0.5 * span * s), span * s), -0.6, 0.6)
        e = w.engaged
        out.spine.pitch += lerp(0.03, 0.20, e)
        out.spine.yaw += side * 0.30 * c * e
        out.spine.roll += side * -0.05 * c * e
        out.hips.dx += side * 0.035 * s * c * e
        out.hips.yaw += side * 0.07 * c * e
        out.hips.dy -= 0.012 * s * e
        if out.spineDistribution:
            for k, v in [["pitch", lerp(0.03, 0.20, e)], ["yaw", side * 0.30 * c * e], ["roll", side * -0.05 * c * e]]:
                out.spineDistribution.lumbar[k] += 0.3 * v
                out.spineDistribution.thoracic[k] += 0.7 * v
        # Eyes on the bristles, up and about between the bouts.
        out.head.pitch += lerp(0.05, 0.34, e)
        out.head.yaw += side * 0.42 * (c + 0.12) * e
        breath = math.sin(2 * math.pi * t / 3.7)
        out.chestLift += 0.004 * s * breath
        out.shoulderBreath += 0.002 * s * breath
        return out

    if not checkBody:
        probes = [spans[0][0] - 1.2, *flat([[k.t, k.t + 0.5 * k.pull, k.t + k.pull] for k in strokes[0:12]])]
        for hand in [upper, lower]:
            b0 = bodyAt(probes[1], createPoseBuffer())
            def fn_2(spin=undefined, *_, hand=hand):
                holds[hand].setSpin(spin)
                def fn(t):
                    p = broomAt(t, baseAt(t), place)
                    return placeKey(holds[hand], p.position, p.quaternion)
                return [fn(v) for v in probes]
            found = comfortSpin(figure, b0, hand, fn_2, Obj(spins=spins))
            holds[hand].setSpin(found.spin)
            put(swivels, hand, found.swivel)
    else:
        picked = Set()
        for bi in range(len(bouts)):
            own = [k for k in strokes if k.bout == bi][0:12]
            if not len(own):
                continue
            picked.add(own[0])
            widest = own[0]
            nearest = own[0]
            farthest = own[0]
            for k in own:
                if k.wide > widest.wide:
                    widest = k
                if k.near < nearest.near:
                    nearest = k
                if k.near > farthest.near:
                    farthest = k
            picked.add(widest)
            picked.add(nearest)
            picked.add(farthest)
        probeStrokes = [*picked][0:3]
        probes_2 = [max(0, spans[0][0] - LEAD - 0.15), *flat([[max(0, k.t - 0.10), k.t, k.t + 0.5 * k.pull,
            k.t + k.pull] if get(get(figure.hands, 0), "articulated") else [k.t, k.t + 0.5 * k.pull,
            k.t + k.pull] for k in probeStrokes])]
        probeFrames = createBodyFrames()
        probeAngles = Obj(flex=0, dev=0, twist=0, elbow=0)
        probePosture = Obj()
        probeBuf = createPoseBuffer()
        BODY_CLEAR_TARGET = 0.0020 * s
        def solvedPenalty(fig=undefined, hand=undefined, *_):
            w = wristStrain(armAngles(fig, hand, probeAngles))
            pen = 45 * (w - 1.08) ** 2 if w > 1.08 else 0
            upperD = armDepth(fig, hand, Obj(outline=outline, includeHand=False, from06=False, skipUpdate=True))
            if upperD > 0.001 * s:
                pen += 120 * (upperD - 0.001 * s)
            readArmPosture(fig, hand, probePosture)
            if probePosture.abduction > 46:
                pen += 2.5 * (probePosture.abduction - 46) ** 2
            return pen
        # Dense 20 fps scan across all strokes + rest so backswing wrist peaks never slip past candidate selection.
        checkTimes = [probes_2[0]]
        for a, b, *_ in spans:
            t = max(0, a - LEAD)
            while t <= b + TAIL + 1e-6:
                checkTimes.append(t)
                t += 0.05

        chosen = None
        def searchUpperHold(upperHold):
            nonlocal stripShift, chosen
            put(holds, upper, upperHold)
            for stepCm in range(0, 12 + 1, 2):
                stripShift = stepCm * 0.01
                bodies = [bodyAt(t, createPoseBuffer()) for t in probes_2]
                candSpins = [0, 0]
                candSwivels = [0, 0]
                for hand in [upper, lower]:
                    def fn(spin=undefined, *_, hand=hand):
                        holds[hand].setSpin(spin)
                        def fn(t):
                            p = broomAt(t, baseAt(t), place)
                            return placeKey(holds[hand], p.position, p.quaternion)
                        return [fn(v) for v in probes_2]
                    found = comfortSpin(figure, js_at(bodies, 0) if nil(js_at(bodies, 1)) else js_at(bodies, 1), hand,
                        fn, Obj(spins=spins, body=outline, bodies=bodies, solved=solvedPenalty))
                    holds[hand].setSpin(found.spin)
                    put(candSpins, hand, found.spin)
                    put(candSwivels, hand, found.swivel)
                maxWrist = 0
                maxBody = 0
                maxGrip = 0
                maxAbdRest = 0
                maxAbd = 0
                postureBad = False
                def fn_2(*_, candSwivels=candSwivels):
                    nonlocal maxWrist, maxGrip, maxBody, maxAbd, maxAbdRest, postureBad
                    before = clonePose(figure.pose) if figure.pose else None
                    for pi in range(len(checkTimes)):
                        t = checkTimes[pi]
                        bodyAt(t, probeBuf)
                        bp = broomAt(t, baseAt(t), place)
                        for hand in [0, 1]:
                            writeKey(probeBuf.hands[hand], placeKey(holds[hand], bp.position, bp.quaternion),
                                probeFrames)
                            probeBuf.hands[hand].swivel = candSwivels[hand]
                            probeBuf.hands[hand].shape = holds[hand].shape
                        figure.applyPose(probeBuf)
                        checkBodyHere = maxWrist <= SWEEP_LIMITS.wrist + 0.04
                        if checkBodyHere:
                            outline.update(None, Obj(unpressed=True))
                        for hand in [0, 1]:
                            maxWrist = max(maxWrist, wristStrain(armAngles(figure, hand, probeAngles)))
                            maxGrip = max(maxGrip, figure.state.hands[hand].residual)
                            if checkBodyHere:
                                maxBody = max(maxBody, armDepth(figure, hand, Obj(outline=outline, includeHand=False,
                                    from06=False, skipUpdate=True)))
                            readArmPosture(figure, hand, probePosture)
                            maxAbd = max(maxAbd, probePosture.abduction)
                            if pi == 0:
                                maxAbdRest = max(maxAbdRest, probePosture.abduction)
                            if probePosture.drawnIn > ARM_POSTURE_LIMITS.drawnIn and probePosture.goesOut > ARM_POSTURE_LIMITS.goesOut:
                                postureBad = True
                            if probePosture.behind > ARM_POSTURE_LIMITS.behind or probePosture.level > ARM_POSTURE_LIMITS.level and probePosture.raised < ARM_POSTURE_LIMITS.raised:
                                postureBad = True
                    if before:
                        figure.applyPose(before)
                        figure.root.updateWorldMatrix(True, True)
                tryPoses(figure, fn_2)
                okAll = maxWrist <= SWEEP_LIMITS.wrist - 0.01 and maxBody <= BODY_CLEAR_TARGET and maxGrip <= SWEEP_LIMITS.grip and maxAbdRest <= REST_ELBOW_MAX and maxAbd <= ARM_POSTURE_LIMITS.abduction and not postureBad
                score = max(0, maxBody - BODY_CLEAR_TARGET) * 120 + max(0, maxWrist - SWEEP_LIMITS.wrist) * 80 + max(0,
                    maxGrip - SWEEP_LIMITS.grip) * 200 + max(0, maxAbdRest - REST_ELBOW_MAX) * 0.1 + max(0,
                    maxAbd - ARM_POSTURE_LIMITS.abduction) * 0.1 + (2 if postureBad else 0)
                if okAll:
                    chosen = Obj(upperHold=upperHold, stripShift=stripShift, candSpins=candSpins,
                        candSwivels=candSwivels, score=score)
                    return True
                if not chosen or score < chosen.score:
                    chosen = Obj(upperHold=upperHold, stripShift=stripShift, candSpins=candSpins,
                        candSwivels=candSwivels, score=score)
            return False
        if not searchUpperHold(upperHoldStandard):
            searchUpperHold(createHold(figure, upper, broom, "upper", Obj(tilt=-10)))
        put(holds, upper, chosen.upperHold)
        stripShift = chosen.stripShift
        for hand_2 in [upper, lower]:
            holds[hand_2].setSpin(chosen.candSpins[hand_2])
            put(swivels, hand_2, chosen.candSwivels[hand_2])

    def inverse(f):
        """Share of its time at which a stroke has gone the share `f` of its way."""
        a = 0
        b = 1
        for n in range(30):
            c = 0.5 * (a + b)
            if minJerk(c) < f:
                a = c
            else:
                b = c
        return b

    # Litter: every piece is taken along from the moment the bristles reach it until the stroke ends, then slides on a little.
    def fn_3(p, i):
        x, z, turn = take(p, 3)
        out = []
        for n, k in enumerate(strokes):
            b = baseAt(k.t)
            sp = rootSpace(b, lower)
            a = wayAt(k.t + 1e-6, merge(work))
            e = wayAt(k.t + k.pull - 1e-6, merge(work))
            A = sp.point(a.x, 0, a.z)
            B = sp.point(e.x, 0, e.z)
            dir = B.clone().sub(A)
            far = dir.length()
            dir.divideScalar(far)
            along = (x - A.x) * dir.x + (z - A.z) * dir.z
            beside = abs(-(x - A.x) * dir.z + (z - A.z) * dir.x)
            if along < 0.03 or along > far or beside > 0.46 * info.width:
                continue
            def r(j=undefined, *_):
                return hash01(hashSeed(i, n), j)
            if r(1) > 0.93:
                continue  # now and then a piece is missed
            slide = at(r(2), 0.01, 0.10)
            goal = far + slide
            drift = at(r(3), -0.035, 0.035)
            t0 = k.t + k.pull * inverse(div(along, far))
            out.append(freeze_data(Obj(t0=t0, t1=k.t + k.pull + 0.34, k=k, far=far, along=along, goal=goal, x=x, z=z,
                dir=[dir.x, dir.z], drift=drift, turn=turn, spin=at(r(4), -2.4, 2.4))))
            x += dir.x * (goal - along) - dir.z * drift
            z += dir.z * (goal - along) + dir.x * drift
            turn += from_end(out, -1).spin
        return freeze_data(Obj(start=p, moves=freeze_data(out)))
    moves = map_with(litter.userData.info.start, fn_3) if litter else None

    def litterAt(i, t, out):
        src = moves[i]
        start, list_ = src.start, src.moves
        part, part_2, part_3 = take(start, 3)
        out[0] = part
        out[1] = part_2
        out[2] = part_3
        out[3] = 0
        for v in list_:
            if t <= v.t0:
                break
            u = clamp(div(t - v.k.t, v.k.pull))
            # With the bristles, and out of them with what is left of the speed.
            def slid(x):
                return 1 - (1 - clamp(div(x - v.k.t - 0.6 * v.k.pull, 0.4 * v.k.pull + 0.34))) ** 2
            go = max(v.along, v.far * minJerk(u)) + div((v.goal - v.far) * (slid(t) - slid(v.t0)), 1 - slid(v.t0))
            p = clamp(div(t - v.t0, v.t1 - v.t0))
            w = p * p * (3 - 2 * p)
            d = min(go, v.goal) - v.along
            out[0] = v.x + v.dir[0] * d - v.dir[1] * v.drift * w
            out[1] = v.z + v.dir[1] * d + v.dir[0] * v.drift * w
            out[2] = v.turn + v.spin * w
            out[3] = 0.012 * math.sin(math.pi * p) * (0.5 + abs(v.spin) / 4.8)
        return out

    buffer = createPoseBuffer()
    frames = createBodyFrames()

    def sample(t, *_):
        p = bodyAt(t, buffer)
        b = broomAt(t, baseAt(t), place)
        for hand in [0, 1]:
            writeKey(p.hands[hand], placeKey(holds[hand], b.position, b.quaternion), frames)
            p.hands[hand].swivel = swivels[hand]
            p.hands[hand].shape = holds[hand].shape
        return p

    warnings = []
    groundN = V()
    turned = T.Quaternion()
    def fn_4(*_):
        before = clonePose(figure.pose) if figure.pose else None
        angles = Obj(flex=0, dev=0, twist=0, elbow=0)
        worstWrist = [Obj(strain=0, t=0) for _ in [0, 1]]
        worstGrip = [Obj(gap=0, t=0) for _ in [0, 1]]
        worstBody = [Obj(depth=0, t=0) for _ in [0, 1]]
        worstRestAbd = [Obj(deg=0, t=0) for _ in [0, 1]]
        worstSpeed = Obj(speed=0, t=0)
        worstLegs = Obj(gap=math.inf, t=0)
        worstUp = Obj(dev=0, t=0)
        worstDown = Obj(dev=0, t=0)
        scanPosture = Obj()
        lastTip = V()
        hx = V()
        hy = V()
        hz = V()
        ln = V()
        headFoot = V()
        headTop = V()
        legA = V()
        legB = V()
        wProbe = merge(work)
        # Full tip span including the 7.5 mm outer bundle radius from createBroom() along both X and Z.
        fullW = info.width + 0.015
        headUs = [-0.5, -0.375, -0.25, -0.125, 0, 0.125, 0.25, 0.375, 0.5]
        headVs = [-0.031, 0, 0.031]
        hadTip = False
        fps = 60
        endFrame = iround(long * fps)
        for f in range(endFrame + 1):
            t = div(f, fps)
            figure.applyPose(sample(t))
            figure.root.updateWorldMatrix(True, True)
            w = wayAt(t, wProbe)
            checkBodyNow = checkBody and f % 3 == 0
            if checkBodyNow:
                outline.update(None, Obj(unpressed=True))
            for hand in [0, 1]:
                strain = wristStrain(armAngles(figure, hand, angles))
                if strain > worstWrist[hand].strain:
                    worstWrist[hand] = Obj(strain=strain, t=t)
                gap = figure.state.hands[hand].residual
                if gap > worstGrip[hand].gap:
                    worstGrip[hand] = Obj(gap=gap, t=t)
                if checkBodyNow:
                    bd = armDepth(figure, hand, Obj(outline=outline, includeHand=False, from06=False, skipUpdate=True))
                    if bd > worstBody[hand].depth:
                        worstBody[hand] = Obj(depth=bd, t=t)
                    if w.engaged < 0.05:
                        readArmPosture(figure, hand, scanPosture)
                        if scanPosture.abduction > worstRestAbd[hand].deg:
                            worstRestAbd[hand] = Obj(deg=scanPosture.abduction, t=t)
            if w.sweeping:
                if hadTip:
                    speed = place.position.distanceTo(lastTip) * fps
                    if speed > worstSpeed.speed:
                        worstSpeed.speed = speed
                        worstSpeed.t = t
                lastTip.copy(place.position)
                hadTip = True
            else:
                hadTip = False
            headFoot.set(0, 0.02, 0).applyQuaternion(place.quaternion).add(place.position)
            headTop.set(0, length(info) * 0.95, 0).applyQuaternion(place.quaternion).add(place.position)
            for leg in figure.legs:
                leg.start.getWorldPosition(legA)
                figure.body.localToWorld(legB.copy(leg.mid))
                thigh = segmentGap(headFoot, headTop, legA, legB) - 0.093 * s
                figure.body.localToWorld(legA.copy(leg.end.position))
                shin = segmentGap(headFoot, headTop, legB, legA) - 0.078 * s
                gap = min(thigh, shin) - info.shaftRadius
                if gap < worstLegs.gap:
                    worstLegs.gap = gap
                    worstLegs.t = t
            if ground:
                px = place.position.x
                py = place.position.y
                pz = place.position.z
                gy0 = ground(px, pz)
                groundNormalAt(ground, px, pz, groundN)
                gx = div(-groundN.x, groundN.y)
                gz = div(-groundN.z, groundN.y)
                d = groundN.y * (py - gy0)
                ln.copy(groundN).applyQuaternion(turned.copy(place.quaternion).invert())
                hx.set(1, 0, 0).applyQuaternion(place.quaternion)
                hy.set(0, 1, 0).applyQuaternion(place.quaternion)
                hz.set(0, 0, 1).applyQuaternion(place.quaternion)
                for iu in range(len(headUs)):
                    u = headUs[iu] * fullW
                    for iv in range(len(headVs)):
                        v = headVs[iv] + place.bend
                        yTip = clamp(div(-(d + ln.x * u + ln.z * v), ln.y), 0, 0.8 * info.bristles)
                        sx = px + u * hx.x + yTip * hy.x + v * hz.x
                        sz = pz + u * hx.z + yTip * hy.z + v * hz.z
                        diff = ground(sx, sz) - (gy0 + gx * (sx - px) + gz * (sz - pz))
                        if diff > worstUp.dev:
                            worstUp.dev = diff
                            worstUp.t = t
                        if -diff > worstDown.dev:
                            worstDown.dev = -diff
                            worstDown.t = t
        if before:
            figure.applyPose(before)
            figure.root.updateWorldMatrix(True, True)
        for hand in [0, 1]:
            side = "left" if hand else "right"
            if worstWrist[hand].strain > SWEEP_LIMITS.wrist:
                warnings.append(f"the {side} wrist is bent too far at {fixed(worstWrist[hand].t, 1)} s: size the broom with fitBroom() or build the figure with upperBody: 'articulated'")
            if worstGrip[hand].gap > SWEEP_LIMITS.grip:
                warnings.append(f"the {side} hand is {fixed(1000 * worstGrip[hand].gap, 1)} mm off the handle at {fixed(worstGrip[hand].t, 1)} s: size the broom with fitBroom() or reduce the slope")
            if checkBody and worstBody[hand].depth > 0.005 * s:
                warnings.append(f"BODY_CLEARANCE: the {side} arm passes {fixed(1000 * worstBody[hand].depth, 1)} mm into the body at {fixed(worstBody[hand].t, 1)} s even {fixed(stripShift * 100, 0)} cm out: size the broom with fitBroom() or use upperBody: 'articulated'")
            if checkBody and worstRestAbd[hand].deg > REST_ELBOW_MAX:
                warnings.append(f"ELBOW_REST_WIDE: the {side} upper arm stands {fixed(worstRestAbd[hand].deg, 1)} deg from the trunk at rest ({fixed(worstRestAbd[hand].t, 1)} s, limit {REST_ELBOW_MAX} deg)")
        if worstSpeed.speed > SWEEP_LIMITS.tipSpeed:
            warnings.append(f"bristles sweep at {fixed(worstSpeed.speed, 1)} m/s at {fixed(worstSpeed.t, 1)} s: lower pace or span")
        if worstLegs.gap < SWEEP_LIMITS.legs:
            warnings.append(f"the broom comes within {fixed(1000 * worstLegs.gap, 0)} mm of a leg at {fixed(worstLegs.t, 1)} s")
        if ground and (worstUp.dev > SWEEP_LIMITS.under or worstDown.dev > SWEEP_LIMITS.groundUneven):
            up = worstUp.dev > SWEEP_LIMITS.under and (worstDown.dev <= SWEEP_LIMITS.groundUneven or div(worstUp.dev,
                SWEEP_LIMITS.under) >= div(worstDown.dev, SWEEP_LIMITS.groundUneven))
            hit = worstUp if up else worstDown
            lim = SWEEP_LIMITS.under if up else SWEEP_LIMITS.groundUneven
            warnings.append(f"GROUND_UNEVEN: the ground under the broom head {"rises" if up else "dips"} {fixed(1000 * hit.dev, 1)} mm from a plane at {fixed(hit.t, 1)} s (limit {fixed(1000 * lim, 0)} mm); planSweep() fits one plane per frame and needs a smooth slope")
        if not ground and litter:
            rootY = got if truthy(got := baseAt(spans[0][0]).root.y) else 0
            dy = litter.position.y - rootY
            if dy < -SWEEP_LIMITS.litterUnder or dy > SWEEP_LIMITS.litterOver:
                warnings.append(f"LITTER_OFF_GROUND: litter sits {fixed(1000 * dy, 1)} mm from the base height; pass y or ground to createLitter()")
    tryPoses(figure, fn_4)
    spot = [0, 0, 0, 0]
    stage = figure.root.parent
    def apply(t, *_):
        p = sample(t)
        figure.applyPose(p)
        setStageTransform(broom, stage, place.position, place.quaternion)
        if ground:
            groundNormalAt(ground, place.position.x, place.position.z, groundN)
            d = groundN.y * (place.position.y - ground(place.position.x, place.position.z))
            groundN.applyQuaternion(turned.copy(place.quaternion).invert())
            broom.userData.api.settle([groundN.x, groundN.y, groundN.z, d], place.bend)
        else:
            groundN.set(0, 1, 0).applyQuaternion(turned.copy(place.quaternion).invert())
            broom.userData.api.settle([groundN.x, groundN.y, groundN.z, place.position.y - (p.root.y if truthy(p.root.y)
                else 0)], place.bend)
        if truthy(moves):
            if ground:
                for i, _ in pairs(moves):
                    litterAt(i, t, spot)
                    litter.userData.api.place(i, spot[0], spot[1], spot[2], spot[3], ground)
            else:
                for i, _ in pairs(moves):
                    litterAt(i, t, spot)
                    litter.userData.api.place(i, spot[0], spot[1], spot[2], spot[3])
        return p
    def state(t, *_):
        w = wayAt(t, merge(work))
        b = broomAt(t, baseAt(t), Obj(position=V(), quaternion=T.Quaternion(), bend=0))
        return Obj(sweeping=w.sweeping, stroke=w.stroke, speed=w.speed, bend=b.bend, position=b.position,
            quaternion=b.quaternion, up=w.up)
    plan = Obj(kind="sweep", broom=broom, litter=litter, holds=holds, lower=lower, strokes=strokes, duration=long,
        ground=default(ground, None), warnings=freeze_data(warnings), sample=sample, pose=lambda t=undefined,
        *_: clonePose(sample(t)), apply=apply, state=state, litterAt=(lambda i=undefined, t=undefined, *_: litterAt(i,
        t, [0, 0, 0, 0])) if truthy(moves) else None)
    return freeze_data(plan)

# ── Audit ────────────────────────────────────────────────────────────────────
_a = V()
_b = V()
_c = V()
_d = V()
_r = V()
_u = V()
_w = V()

def segmentGap(p1, q1, p2, q2):
    _u.subVectors(q1, p1)
    _w.subVectors(q2, p2)
    _r.subVectors(p1, p2)
    a = _u.dot(_u)
    e = _w.dot(_w)
    f = _w.dot(_r)
    c = _u.dot(_r)
    b = _u.dot(_w)
    den = a * e - b * b
    x = clamp((b * f - c * e) / den) if den > 1e-12 else 0
    y = div(b * x + f, e)
    if y < 0:
        y = 0
        x = clamp(div(-c, a))
    elif y > 1:
        y = 1
        x = clamp(div(b - c, a))
    return math.hypot(p1.x + _u.x * x - p2.x - _w.x * y, p1.y + _u.y * x - p2.y - _w.y * y,
        p1.z + _u.z * x - p2.z - _w.z * y)

def auditSweep(figure, plan, opts=undefined):
    """Measures a sweeping figure frame by frame from what is posed: both hands on the handle, bristles on the ground while
    they sweep and off it on the way back, room for the legs, wrists inside their range. `observe(t)` may replace
    `plan.apply`. Returns `{ ok, violations, checked, worst }`.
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
    groundY = opts.groundY
    if groundY is undefined:
        groundY = None
    ground = opts.ground
    if ground is undefined:
        ground = None
    if not nil(ground) and not callable(ground):
        raise JsTypeError("auditSweep: expected ground to be a function (x, z) => y")
    broom, litter, holds, strokes = plan.broom, plan.litter, plan.holds, plan.strokes
    surface = default(plan.ground if nil(ground) else ground, None)
    info = broom.userData.info
    L = SWEEP_LIMITS
    violations = Map()
    worst = Obj(grip=0, under=0, bearing=1, legs=math.inf, wrist=0, tipSpeed=0, lift=math.inf, litterUnder=0,
        litterOver=0)
    checked = merge(Obj(frames=0, hands=0, sweeping=0, strokes=0), Obj(litter=0) if litter else Obj())
    def add(code=undefined, t=undefined, value=undefined, limit=undefined, message=undefined, *_):
        twin = violations.get(code)
        if not twin:
            violations.set(code, Obj(code=code, at=t, value=value, limit=limit, count=1, message=message))
        else:
            twin.count += 1
            if abs(value - limit) > abs(twin.value - limit):
                assign(twin, Obj(at=t, value=value, limit=limit, message=message))
    litterMeshes = [o for o in litter.children if get(o, "isMesh") and get(get(get(o.geometry, "attributes"),
        "position"), "count") > 0] if litter else []
    litterVerts = fold(litterMeshes, lambda sum, o: sum + o.geometry.attributes.position.count, 0)
    litterStride = iround(div(litterVerts, litter.userData.info.count)) if litter and get(get(litter.userData, "info"),
        "count") else 0
    lifted = Map()
    angles = Obj(flex=0, dev=0, twist=0, elbow=0)
    last = V()
    had = False
    apply = (lambda t=undefined, *_: plan.apply(t)) if nil(observe) else observe
    for f in range(iround(from_ * fps), iround(to * fps) + 1):
        t = div(f, fps)
        apply(t)
        figure.root.updateWorldMatrix(True, True)
        broom.updateWorldMatrix(True, True)
        checked.frames += 1
        for hold in holds:
            hold.frame.node.getWorldPosition(_a)
            gap = figure.state.hands[hold.hand].grasp.distanceTo(_a)
            strain = wristStrain(armAngles(figure, hold.hand, angles))
            worst.grip = max(worst.grip, gap)
            worst.wrist = max(worst.wrist, strain)
            checked.hands += 1
            if gap > L.grip:
                add("HAND_OFF_HANDLE", t, gap, L.grip,
                    f"{"left" if hold.hand else "right"} hand is {fixed(1000 * gap, 1)} mm off the handle at {fixed(t, 2)} s")
            if strain > L.wrist:
                add("WRIST_STRAIN", t, strain, L.wrist,
                    f"{"left" if hold.hand else "right"} wrist is bent beyond its range at {fixed(t, 2)} s")
        w = plan.state(t)
        floor = (figure.pose.root.y if truthy(figure.pose.root.y) else 0) if nil(groundY) else groundY
        # The tips themselves: the lowest point of the bristles as they are bent now, measured against the ground below them.
        mesh = next((o for o in broom.children if o.name.endswith(".bristles")), undefined)
        p = mesh.geometry.attributes.position
        src = info.tips
        sides, rings, bundles = src.sides, src.rings, src.bundles
        low = math.inf
        bearing = 0
        for n in irange(bundles):
            foot = math.inf
            for k in irange(sides):
                _b.fromBufferAttribute(p, n * sides * rings + k).applyMatrix4(mesh.matrixWorld)
                overK = _b.y - (surface(_b.x, _b.z) if surface else floor)
                foot = min(foot, overK)
            low = min(low, foot)
            if foot < 0.004:
                bearing += 1
        over = low
        worst.under = max(worst.under, -over)
        if over < -L.under:
            add("BRISTLES_UNDER_GROUND", t, over, -L.under,
                f"bristles are {fixed(-1000 * over, 1)} mm under the ground at {fixed(t, 2)} s")
        if len(litterMeshes) and litterStride > 0:
            litter.updateWorldMatrix(True, True)
            for lm in litterMeshes:
                lp = lm.geometry.attributes.position
                j = 0
                while j < lp.count:
                    leafLow = math.inf
                    for k in range(litterStride):
                        _b.fromBufferAttribute(lp, j + k).applyMatrix4(lm.matrixWorld)
                        dy = _b.y - (surface(_b.x, _b.z) if surface else floor)
                        if dy < leafLow:
                            leafLow = dy
                    checked.litter += 1
                    worst.litterUnder = max(worst.litterUnder, -leafLow)
                    worst.litterOver = max(worst.litterOver, leafLow)
                    if leafLow < -L.litterUnder:
                        add("LITTER_OFF_GROUND", t, leafLow, -L.litterUnder,
                            f"litter is {fixed(-1000 * leafLow, 1)} mm under the ground at {fixed(t, 2)} s")
                    elif leafLow > L.litterOver:
                        add("LITTER_OFF_GROUND", t, leafLow, L.litterOver,
                            f"litter is {fixed(1000 * leafLow, 1)} mm over the ground at {fixed(t, 2)} s")
                    j += litterStride
        if w.sweeping:
            checked.sweeping += 1
            part = div(bearing, bundles)
            worst.bearing = min(worst.bearing, part)
            if part < L.bearing:
                add("BRISTLES_OFF_GROUND", t, part, L.bearing,
                    f"only {fixed(100 * part, 0)} percent of the bristles touch the ground at {fixed(t, 2)} s")
            broom.getWorldPosition(_c)
            if had:
                v = _c.distanceTo(last) * fps
                worst.tipSpeed = max(worst.tipSpeed, v)
                if v > L.tipSpeed:
                    add("TOO_FAST", t, v, L.tipSpeed, f"bristles sweep at {fixed(v, 1)} m/s at {fixed(t, 2)} s")
            last.copy(_c)
            had = True
        else:
            had = False
            if w.stroke >= 0:
                lifted.set(w.stroke, max(default(lifted.get(w.stroke), 0), over))
        _a.set(0, 0.02, 0).applyMatrix4(broom.matrixWorld)
        _b.set(0, length(info) * 0.95, 0).applyMatrix4(broom.matrixWorld)
        s = figure.dims.scale
        for leg in figure.legs:
            leg.start.getWorldPosition(_c)
            figure.body.localToWorld(_d.copy(leg.mid))
            thigh = segmentGap(_a, _b, _c, _d) - 0.093 * s
            figure.body.localToWorld(_c.copy(leg.end.position))
            shin = segmentGap(_a, _b, _d, _c) - 0.078 * s
            gap = min(thigh, shin) - info.shaftRadius
            worst.legs = min(worst.legs, gap)
            if gap < L.legs:
                add("BROOM_IN_LEGS", t, gap, L.legs,
                    f"the broom comes within {fixed(1000 * gap, 0)} mm of a leg at {fixed(t, 2)} s")
    for i, k in pairs(strokes):
        if k.t < from_ or k.until > to:
            continue
        checked.strokes += 1
        up = default(lifted.get(i), 0)
        worst.lift = min(worst.lift, up)
        if up < L.lift:
            add("NOT_LIFTED", k.t + k.pull, up, L.lift,
                f"the broom is drawn back over the ground after {fixed(k.t + k.pull, 2)} s")
    return withChecked(Obj(ok=violations.size == 0, violations=[*violations.values()], worst=worst), checked,
        Obj(name="auditSweep"))

