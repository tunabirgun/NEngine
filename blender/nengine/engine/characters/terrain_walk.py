# SPDX-License-Identifier: MIT
# Translated from src/characters/terrain_walk.js. Do not edit.
"""NEngine Terrain Walk — figures on stairs, slopes and uneven ground

`planTerrainWalk` walks a figure along a path over any ground given as `heightAt(x, z)`. The gait
itself, with its sources, is in `kinematics/terrain_gait.js`; this file adds trunk, head, arms,
smooth handrail sliding contact, dressed-garment clearance, and loads. Poses are frame-pure:
`plan.pose(frame)` depends on the frame alone.
"""
import math
from ..js import (Float64Array, JsTypeError, Map, Obj, RangeError, assign, at, default, div, fields, fixed, fold,
    for_each, freeze_data, get, irange, iround, is_finite, length as js_length, map_with, merge, nil, pairs, put, same,
    sign, slice_of, take, text, truthy, undefined)
from ..kinematics.springs import clamp, minJerk
from ..kinematics.terrain_gait import (TRACK_RATE, createTerrainGait, denseTrack, settleShoe, smoothTrack)
from ..kinematics.ik_spine_foot import distributeSpine
from .cloth_swing import clothSwingForFigure
from ..core import three as T
from .figures import RIG, blendHandShape, resolveHandShape
from .hand_model import (createHandFrame, createHandJoints, createHandPose, readHandShape, solveHandFrame, HAND_FORM,
    NATURAL_HAND_SCALE)
from .hand_grasp import fitCylinderGrasp
from .body_outline import planSmoothHandClearance
from .motions import buildWalkCurve, rootPoint

DEG = math.pi / 180

def lerp(a=undefined, b=undefined, u=undefined):
    return a + (b - a) * u

def rigOf(figure):
    """Leg and shoe geometry of a figure for `createTerrainGait`."""
    d = figure.dims
    s = d.scale
    return Obj(leg=Obj(thigh=RIG.thigh * s, shin=RIG.shin * s, hipX=RIG.hipX * s, stance=d.stance,
        rest=d.hipStand - 0.0005 * s, stand=d.hipRest, scale=s), foot=Obj(ankle=d.ankle, heel=RIG.heel * s,
        ball=RIG.ball * s, toeTip=0.073 * s))

def groundOf(ground):
    """Ground function from a function, a setting, or its `api`; nothing there counts as a deep drop."""
    f = ground if callable(ground) else get(get(get(ground, "userData"), "api"), "heightAt") if nil(got := get(ground,
        "heightAt")) else got
    if not callable(f):
        raise RangeError("groundOf: expected heightAt(x, z), a setting or its api")
    def fn(x, z, *_):
        y = f(x, z)
        return y if y > -1e6 else -1e3
    return fn

def flightGround(opts):
    """Height function of a flight `{ base, yaw, treads | rise, run, steps }` with level ground around it."""
    base, yaw, treads, rise, run, steps = fields(opts, base=[0, 0, 0], yaw=0, treads=None, rise=0.17, run=0.28, steps=4)
    list_ = [Obj({"y": base[1] + (k + 1) * rise, "from": k * run, "to": math.inf if k == steps - 1 else (k + 1) * run})
        for k in irange(steps)] if nil(treads) else treads
    sn = math.sin(yaw)
    cs = math.cos(yaw)
    def fn(x=undefined, z=undefined, *_):
        s = (x - base[0]) * sn + (z - base[2]) * cs
        y = base[1]
        for t in list_:
            if s < t["from"]:
                break
            y = t.y
        return y
    return fn

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)
_m = T.Matrix4()
_x = V()
_y = V()
_z = V()
_q = T.Quaternion()

def handTurn(fingers, back):
    """Hand orientation from the directions of the fingers and out of the back of the hand."""
    _z.copy(fingers).normalize()
    _y.copy(back).addScaledVector(_z, -back.dot(_z)).normalize()
    _x.crossVectors(_y, _z)
    return _q.setFromRotationMatrix(_m.makeBasis(_x, _y, _z))

CARRY = resolveHandShape("power_10")
# Relaxed sliding palm-on-rail hand pose: palm & softly curved fingers conform flush along rail top.
ON_RAIL = createHandPose(Obj(thumb=[14, 16, 6, 8], index=[6, 8, 4], middle=[7, 8, 5], ring=[8, 9, 5], little=[8, 8, 4],
    arch=4))

_railFrame = createHandFrame(HAND_FORM)
_railJoints = createHandJoints()
_railOffsetCache = Map()

def railGraspHeight(opts):
    """Exact height of the hand's `grasp` point above a cylindrical rail axis (along rail `up`) so the
    lowest palm/finger sphere clears the rail cylinder by `gap` metres (zero penetration, <= 4 mm gap).
    Accounts for `shape.contact` offset so the palm sits squarely centered over the rail axis.
    """
    shape, radius, scale, yawOff, articulated, natural, gap = fields(opts, shape=undefined, radius=undefined,
        scale=undefined, yawOff=0, articulated=True, natural=False, gap=0.0022)
    handScale = NATURAL_HAND_SCALE if natural else 1
    key = f"{fixed(radius, 4)}|{fixed(scale, 4)}|{iround(yawOff * 100)}|{1 if articulated else 0}|{fixed(handScale, 3)}|{fixed(gap, 4)}"
    cached = _railOffsetCache.get(key)
    if not nil(cached):
        return cached

    s = scale * handScale
    c = (shape.contact if truthy(shape.contact) else shape.grasp) or [0, -0.015, 0.062]
    result = undefined
    if articulated:
        solveHandFrame(readHandShape(shape, _railJoints, [0, 0, 0]), _railFrame)
        balls = _railFrame.balls
        cx = c[0] * s
        cy = c[1] * s
        cz = c[2] * s
        # In right-hand canonical space (-side = +1), when fingers yaw outward by `yawOff > 0` across the rail,
        # the rail axis runs along `(+sin(yawOff), 0, +cos(yawOff))`, perpendicular horizontal normal is `(cos, 0, -sin)`.
        # Left hand mirrors both ball X and rail axis X by -1, so this single formula is exact for BOTH hands!
        cs = math.cos(yawOff)
        sn = math.sin(yawOff)
        def minSignedDist(gh):
            best = math.inf
            for i in range(0, len(balls), 4):
                dx = balls[i] * s - cx
                dy = balls[i + 1] * s - (cy - gh)
                dz = balls[i + 2] * s - cz
                br = balls[i + 3] * s
                perpX = dx * cs - dz * sn
                d = math.hypot(perpX, dy) - br - radius
                if d < best:
                    best = d
            return best
        lo = radius * 0.5
        hi = radius + 0.12 * scale
        for k in range(26):
            mid = 0.5 * (lo + hi)
            if minSignedDist(mid) < gap:
                lo = mid
            else:
                hi = mid
        result = hi
    else:
        result = radius + 0.015 * s + gap
    if _railOffsetCache.size > 64:
        _railOffsetCache.clear()
    _railOffsetCache.set(key, result)
    return result

def blendTo(hand, point, turn, w, opts):
    """Moves a free hand toward a held place by `w`, lifting vertically onto/off the target first so it never clips horizontally into a rail."""
    swivel, shape, arcOut, liftFirst = fields(opts, swivel=undefined, shape=undefined, arcOut=None, liftFirst=False)
    if w <= 0:
        return hand
    bell = math.sin(math.pi * w) ** 2 if w < 1 else 0
    wY = 1 - (1 - w) * (1 - w) if liftFirst else w
    ox = arcOut.x * bell if arcOut else 0
    oy = arcOut.y * bell if arcOut else 0
    oz = arcOut.z * bell if arcOut else 0
    hand.pos = [lerp(hand.pos[0], point.x, w) + ox, lerp(hand.pos[1], point.y, wY) + oy, lerp(hand.pos[2], point.z,
        w) + oz]
    hand.quat = [turn.x, turn.y, turn.z, turn.w]
    hand.hold = w
    hand.swivel = lerp(hand.swivel, swivel, w)
    hand.roll *= 1 - w
    if shape:
        hand.shape = shape if w >= 1 else blendHandShape(hand.shape, shape, w)
    return hand

def thighHand(opts, t):
    """Hand that pushes on the thigh of its own side while that leg takes the weight and lifts the body.
    The place follows the solved leg, a little above the knee.
    """
    gait, side, hand, root, scale, shoulder, reach, cloth = opts.gait, opts.side, opts.hand, opts.root, opts.scale, opts.shoulder, opts.reach, opts.cloth
    i = 1 if side > 0 else 0
    w = 0
    for k in range(js_length(gait.steps)):
        st = gait.steps[k]
        next_ = at(gait.steps, k + 1)
        if st.foot != i or st.kind != "up" and st.kind != "slopeUp":
            continue
        end = next_.strike if next_ else st.strike + st.T
        w = max(w, minJerk(clamp(div(t - st.strike + 0.5 * st.T, 0.5 * st.T))) * (1 - minJerk(clamp(div(t
            - lerp(st.strike + st.hold, end, 0.5), 0.55 * st.T)))))
    if w <= 0:
        return hand
    h = gait.hipAt(i, t, [0, 0, 0])
    a = gait.footAt(i, t).anklePos
    H = V(*h)
    A = V(*a)
    axis = A.clone().sub(H)
    d = min(axis.length(), 0.859 * scale)
    th = RIG.thigh * scale
    sh = RIG.shin * scale
    axis.normalize()
    fwd = V(math.sin(root.yaw), 0, math.cos(root.yaw))
    out = V(math.cos(root.yaw) * side, 0, -math.sin(root.yaw) * side)
    along = div(th * th - sh * sh + d * d, 2 * d)
    bend = fwd.clone().addScaledVector(axis, -fwd.dot(axis)).normalize()
    knee = H.clone().addScaledVector(axis, along).addScaledVector(bend, math.sqrt(max(0, th * th - along * along)))
    bone = knee.clone().sub(H).normalize()
    normal = V(0, 1, 0).addScaledVector(bone, -bone.y).addScaledVector(fwd, 0.25)
    normal.addScaledVector(bone, -normal.dot(bone)).addScaledVector(out, 0.35).normalize()
    # As near the knee as a slightly bent arm reaches; the hand slides up as the leg straightens.
    point = V()
    def place(f=undefined, *_):
        return point.copy(H).lerp(knee, f).addScaledVector(normal, 0.088 * scale + cloth).distanceTo(shoulder)
    lo = 0.15
    hi = 0.66
    if place(hi) > reach:
        for k in range(18):
            m = (lo + hi) / 2
            if place(m) > reach:
                hi = m
            else:
                lo = m
    place(hi if hi == 0.66 else lo)
    fingers = bone.clone().addScaledVector(out, -0.45)
    return blendTo(hand, point, handTurn(fingers, normal), w, Obj(swivel=-0.55, shape=resolveHandShape("rest_flat")))

def normalizeHandrail(spec):
    """Normalize a handrail spec into `{ line: [A, B], radius, side, mode, lead }`."""
    if not truthy(spec):
        return None
    if isinstance(spec, list) and len(spec) == 2:
        return Obj(line=[slice_of(spec[0], 0, 3), slice_of(spec[1], 0, 3)], radius=0.022, side="auto", mode="glide",
            lead=None)
    line = get(spec, "line") or ([get(spec, "start"), get(spec, "end")] if truthy(get(spec,
        "start")) and truthy(get(spec, "end")) else None)
    if not isinstance(line, list) or len(line) < 2:
        raise JsTypeError("handrail: expected { line: [p0, p1], radius? } or [p0, p1]")
    radius = default(get(spec, "radius"), 0.022)
    if not is_finite(radius) or radius <= 0 or radius > 0.12:
        raise RangeError(f"handrail: radius must be in (0, 0.12] m (got {text(radius)})")
    return Obj(line=[slice_of(line[0], 0, 3), slice_of(line[1], 0, 3)], radius=radius, side=default(get(spec, "side"),
        "auto"), mode=default(get(spec, "mode"), "glide"), lead=default(get(spec, "lead"), None))

def railHand(opts=undefined):
    """Hand on a rail: `line` is the rail centerline as two points `[x, y, z]`, `radius` its radius.
    By default (`mode: 'glide'`), the hand smoothly reaches over the rail top and glides continuously
    ahead of the shoulder with `<= 4 mm` gap, `0` penetration, and a relaxed wrist.
    Pass `mode: 'regrip'` for discrete step-by-step regrips.
    """
    line, radius, mode, lead = fields(opts, line=undefined, radius=0.022, mode="glide", lead=None)
    A = V(*line[0])
    B = V(*line[1])
    dir = B.clone().sub(A)
    length = dir.length()
    if not length > 1e-4:
        raise RangeError("railHand: rail line must have nonzero length")
    dir.normalize()
    horizLenSq = max(1e-6, dir.x * dir.x + dir.z * dir.z)
    margin = min(0.08, 0.10 * length)
    railUp = V(0, 1, 0).addScaledVector(dir, -dir.y).normalize()

    # Cache smooth time-domain rail tracks per `(gait, side)` so `g(t)` and `w(t)` are C² smooth
    # with zero spatial-clamp kinks or one-frame arm jumps.
    trackCache = Map()

    def tracksFor(gait, side, scale, figure):
        bySide = trackCache.get(gait)
        if not truthy(bySide):
            bySide = Obj()
            trackCache.set(gait, bySide)
        key = 1 if side > 0 else 0
        if at(bySide, key):
            return bySide[key]

        count = math.ceil(gait.duration * TRACK_RATE) + 1
        gRaw = Float64Array(count)
        wRaw = Float64Array(count)
        q = Obj()
        build = default(get(figure, "build"), 1)
        maxArm = 0.92 * default(get(get(figure, "dims"), "armReach"), 0.66 * scale)
        articulated = bool(get(get(get(get(figure, "arms"), key), "rig"), "articulated"))
        natural = get(figure, "proportions") == "natural"

        # Determine travel sense along the rail from the midpoint of the walk.
        gait.pelvisAt(0.5 * gait.duration, q)
        midTravel = V(math.sin(q.yaw), 0, math.cos(q.yaw))
        sense = 1 if dir.dot(midTravel) >= 0 else -1
        climbSlope = dir.y * sense
        # Rest palm near the top crest of the round rail (slight 10° inboard on ascent, 22° on descent)
        # with fingers angled ~32° outward across the rail top: keeps `along.y` aligned with the forearm
        # (relaxed wrist <= 32° across all statures!) AND shifts the wrist ~36 mm inboard so the forearm
        # sleeve clears the rail cylinder with 0.0 mm penetration!
        tiltIn = 0.36 if climbSlope < -0.08 else 0.16
        travelDir0 = dir.clone().multiplyScalar(sense)
        railSide0 = V().crossVectors(railUp, travelDir0).normalize()
        out0 = V(math.cos(q.yaw) * side, 0, -math.sin(q.yaw) * side)
        sideAlign0 = 1 if railSide0.dot(out0) >= 0 else -1
        contactNormal = railUp.clone().multiplyScalar(math.cos(tiltIn)).addScaledVector(railSide0,
            -sideAlign0 * math.sin(tiltIn)).normalize()
        tangOut0 = V().crossVectors(travelDir0, contactNormal).normalize()
        if tangOut0.dot(out0) < 0:
            tangOut0.negate()

        shMid = V(q.x + side * RIG.shoulderX * build * scale * math.cos(q.yaw), q.y + RIG.shoulderY * scale,
            q.z - side * RIG.shoulderX * build * scale * math.sin(q.yaw))
        gShMid = ((shMid.x - A.x) * dir.x + (shMid.z - A.z) * dir.z) / horizLenSq
        baseLead = undefined
        if not nil(lead):
            baseLead = lead * scale
        elif climbSlope > 0.08:
            # Scale ascending reach smoothly with stature: shorter figures (~0.30 * s) keep elbow above rail;
            # taller figures (~0.50 * s) reach further up the rising rail so the wrist stays relaxed <= 34°!
            baseLead = clamp(0.30 + (scale - 0.88) * 1.15, 0.28, 0.52) * scale
        elif climbSlope < -0.08:
            baseLead = 0.18 * scale
        else:
            baseLead = 0.22 * scale

        gMid = clamp(gShMid + sense * baseLead, margin, length - margin)
        approxRail = A.clone().addScaledVector(dir, gMid).addScaledVector(contactNormal, radius + 0.025 * scale)
        approxElbow = shMid.clone().lerp(approxRail, 0.45)
        approxElbow.y -= 0.17 * scale
        foreApprox = approxRail.clone().sub(approxElbow).normalize()
        foreProj = foreApprox.clone().addScaledVector(contactNormal, -foreApprox.dot(contactNormal))
        rawYaw = math.atan2(foreProj.dot(tangOut0), foreProj.dot(travelDir0))
        yawOut = clamp(rawYaw, 0.56 if climbSlope > 0.08 else 0.56, 0.72)

        # Solve exact grasp height for `yawOut` with target ball gap ~2.6 mm (0.0 mm skin clip & <= 3.8 mm gap).
        graspH = railGraspHeight(Obj(shape=ON_RAIL, radius=radius, scale=scale, yawOff=yawOut, articulated=articulated,
            natural=natural, gap=0.0026))
        def railPt(g):
            return A.clone().addScaledVector(dir, clamp(g, margin, length - margin)).addScaledVector(contactNormal,
                graspH)

        # First find the clean contiguous time window where the figure is comfortably beside the rail.
        tEnter = None
        tLeave = None
        for k in range(count):
            t = div(k, TRACK_RATE)
            gait.pelvisAt(t, q)
            sn = math.sin(q.yaw)
            cs = math.cos(q.yaw)
            shX = q.x + side * RIG.shoulderX * build * scale * cs
            shY = q.y + RIG.shoulderY * scale
            shZ = q.z - side * RIG.shoulderX * build * scale * sn
            sh = V(shX, shY, shZ)
            gSh = ((shX - A.x) * dir.x + (shZ - A.z) * dir.z) / horizLenSq
            gWant = gSh + sense * baseLead

            # Clamp gWant cleanly onto the rail AND within comfortable flexed-elbow reach.
            gUse = clamp(gWant, margin, length - margin)
            pt = railPt(gUse)
            if pt.distanceTo(sh) > maxArm:
                gNear = clamp(gSh, margin, length - margin)
                lo = 0
                hi = 1
                for iter_ in range(14):
                    mid = 0.5 * (lo + hi)
                    if railPt(lerp(gNear, gUse, mid)).distanceTo(sh) <= maxArm:
                        lo = mid
                    else:
                        hi = mid
                gUse = lerp(gNear, gUse, lo)
            gRaw[k] = gUse

            dFinal = railPt(gUse).distanceTo(sh)
            inSpan = gWant >= margin and gWant <= length - margin - 0.06
            ok = inSpan and dFinal <= maxArm + 0.02 * scale
            if ok:
                if nil(tEnter):
                    tEnter = t
                tLeave = t

        # Smooth entry/exit fade over ~0.82 s so HAND_SPEED, ARM_RATE, and ARM_JUMP stay strictly within everyday limits.
        fadeSec = 0.82
        for k in range(count):
            t = div(k, TRACK_RATE)
            if nil(tEnter) or nil(tLeave) or tLeave - tEnter < 0.25:
                wRaw[k] = 0
            else:
                wIn = minJerk(clamp((t - (tEnter - 0.50 * fadeSec)) / fadeSec, 0, 1))
                wOut = 1 - minJerk(clamp((t - (tLeave - 0.58 * fadeSec)) / fadeSec, 0, 1))
                wRaw[k] = wIn * wOut

        res = Obj(sense=sense, climbSlope=climbSlope, yawOut=yawOut, tiltIn=tiltIn, graspH=graspH,
            gAt=denseTrack(smoothTrack(gRaw, 0.14)), wAt=denseTrack(smoothTrack(wRaw, 0.05)))
        bySide[key] = res
        return res

    def fn(opts=undefined, t=undefined, *_):
        gait, side, hand, root, scale, pathAt, figure = opts.gait, opts.side, opts.hand, opts.root, opts.scale, opts.pathAt, opts.figure
        travel = V(math.sin(root.yaw), 0, math.cos(root.yaw))
        sense = 1 if dir.dot(travel) >= 0 else -1
        travelDir = dir.clone().multiplyScalar(sense)
        outVec = V(math.cos(root.yaw) * side, 0, -math.sin(root.yaw) * side)
        railSide = V().crossVectors(railUp, travelDir).normalize()
        sideAlign = 1 if railSide.dot(outVec) >= 0 else -1

        if mode == "regrip":
            articulated = bool(get(get(undefined if nil(got := get(figure, "arms")) else at(got, 1 if side > 0 else 0),
                "rig"), "articulated"))
            natural = get(figure, "proportions") == "natural"
            climbSlope = travelDir.y
            yawOut = 0.14 * side if climbSlope > 0.08 else 0.08 * side
            graspH = railGraspHeight(Obj(shape=ON_RAIL, radius=radius, scale=scale, yawOff=yawOut,
                articulated=articulated, natural=natural, gap=0.0022))
            fingersDir_2 = travelDir.clone().multiplyScalar(math.cos(abs(yawOut))).addScaledVector(railSide,
                sideAlign * math.sin(abs(yawOut))).normalize()
            turn_2 = handTurn(fingersDir_2, railUp)
            reachAlong = default(lead, 0.28) * scale
            def along(s, *_):
                p = pathAt(s)
                return ((p.x - A.x) * dir.x + (p.z - A.z) * dir.z) / horizLenSq + sense * reachAlong
            moves = []
            paired = any(st.kind == "close" and st.tread for st in gait.steps)
            for k, st in pairs(gait.steps):
                if (st.kind == "close" or not st.tread if paired else st.foot == (1 if side > 0
                        else 0)) and at(gait.steps, k + 1):
                    moves.append(Obj(t=st.strike + 0.6 * st.hold, T=0.75 * st.T, s=along(gait.steps[k + 1].s)))
            def on(g, *_):
                return g > margin and g < length - margin
            for k, m in enumerate(moves):
                if on(m.s) != (on(at(moves, k - 1).s) if k else on(along(0))):
                    m.t -= 0.3 * m.T
                    m.T *= 1.75
            g_2 = along(0)
            w_2 = 1 if on(g_2) else 0
            lift = 0
            for m in moves:
                u = clamp(div(t - m.t, m.T))
                e = minJerk(u)
                if u <= 0:
                    break
                g_2 = lerp(g_2, m.s, e)
                w_2 = lerp(w_2, 1 if on(m.s) else 0, e)
                if u < 1:
                    lift = 0.016 * scale * math.sin(math.pi * u) ** 2
            if w_2 <= 1e-4:
                return hand
            point_2 = A.clone().addScaledVector(dir, clamp(g_2, margin, length - margin)).addScaledVector(railUp,
                graspH + lift)
            arcOut_2 = outVec.clone().multiplyScalar(0.05 * scale)
            arcOut_2.y += 0.08 * scale
            return blendTo(hand, point_2, turn_2, w_2, Obj(swivel=-0.22, shape=ON_RAIL, arcOut=arcOut_2))

        tr = tracksFor(gait, side, scale, figure)
        w = clamp(tr.wAt(t), 0, 1)
        if w <= 1e-4:
            return hand

        g = clamp(tr.gAt(t), margin, length - margin)
        contactNormal = railUp.clone().multiplyScalar(math.cos(tr.tiltIn)).addScaledVector(railSide,
            -sideAlign * math.sin(tr.tiltIn)).normalize()
        # Tangent axis on the cylinder surface perpendicular to `travelDir` and `contactNormal`, pointing outward:
        tangOut = V().crossVectors(travelDir, contactNormal).normalize()
        if tangOut.dot(outVec) < 0:
            tangOut.negate()
        fingersDir = travelDir.clone().multiplyScalar(math.cos(tr.yawOut)).addScaledVector(tangOut,
            math.sin(tr.yawOut)).normalize()
        point = A.clone().addScaledVector(dir, g).addScaledVector(contactNormal, tr.graspH)
        turn = handTurn(fingersDir, contactNormal)

        # Lift vertically above the rail first (`liftFirst: true`) and clear slightly inboard during
        # entry/exit blend (0 < w < 1) so the hand sets down onto and lifts off the rail cleanly.
        arcOut = outVec.clone().multiplyScalar(-0.022 * scale)
        arcOut.y += 0.15 * scale
        # Keep elbow clear of coats/overcoats (-0.26 up, -0.10 down) while keeping forearm cleanly aligned.
        railSwivel = -0.10 if tr.climbSlope < -0.08 else -0.26
        return blendTo(hand, point, turn, w, Obj(swivel=railSwivel, shape=ON_RAIL, arcOut=arcOut, liftFirst=True))
    return fn

def planTerrainWalk(figure, opts=undefined):
    """Plans a walk over real ground.

      ground     `heightAt(x, z)`, a setting, or its api; `flightGround()` makes one from a flight
      waypoints  [[x, z], ...]; heights come from the ground
      feet       places [{ x, z, yaw }, { x, z, yaw }] of right and left foot at the start
      places     [{ foot, x, z, yaw }] footholds to use as given instead of `waypoints`: turning on the
                 spot, shuffling, stepping round something or sideways across a slope
      startFrame, endFrame   leave `endFrame` out for the natural pace
      steps      number of steps on ground without risers
      pace       1 calm, up to about 1.35 hurried, 0.7 old and careful
      together   both feet on every tread, as older people and small children do on steep stairs
      lead       foot that goes first, 0 right or 1 left
      pauses     [{ after, seconds }] stops to breathe after that foothold
      stoop      trunk lean added throughout, radians
      handrail   optional rail `{ line: [p0, p1], radius = 0.022, side = 'auto' | 'right' | 'left' | 0 | 1, mode = 'glide' }`
                 (or `[p0, p1]`): auto-selects the near-side hand and slides smoothly along the rail top
      hands      per hand: null for a free swing; 'carry', or a hanging load `{ carry: drop, height,
                 width, depth, kg, grip }` in a hand closed round handles of radius `grip`, that reaches `drop` metres below the grip, `width` along the way
                 and `depth` across it: held clear of the legs, lifted over the treads, with the trunk
                 leaning away and the arm swinging less the heavier it is; 'front' holding a load
                 before the waist; 'thigh' pushing on the thigh of its own side while that leg lifts;
                 `railHand(...)` sliding along a rail; or any `(state, t) => handPose`
      cloth      thickness of a skirt or coat over the thigh, for the hand that pushes there
      gaze       share of looking down at the steps, 0..1
    """
    ground, waypoints, feet, places, startFrame, endFrame, fps, steps, pace, together, lead, pauses, stoop, cloth, hands, handrail, gaze, lift, startYaw, endYaw, step = fields(opts,
        ground=undefined, waypoints=None, feet=None, places=None, startFrame=0, endFrame=None, fps=60, steps=None,
        pace=1, together=False, lead=0, pauses=[], stoop=0, cloth=None, hands=[None, None], handrail=None, gaze=1,
        lift=1, startYaw=None, endYaw=None, step=None)
    heightAt = groundOf(ground)
    d = figure.dims
    s = d.scale
    if not truthy(waypoints) and not (truthy(feet) and places):
        raise RangeError("planTerrainWalk: expected waypoints, or feet and places")
    flat = undefined if nil(waypoints) else [p if len(p) == 2 else [p[0], p[2]] for p in waypoints]
    here = Obj(x=0.5 * (feet[0].x + feet[1].x), z=0.5 * (feet[0].z + feet[1].z),
        yaw=0.5 * (feet[0].yaw + feet[1].yaw)) if truthy(feet) else feet
    curve = buildWalkCurve(flat, startYaw, endYaw) if flat else Obj(totalLen=0.01, sample=lambda *_: here)
    def path(q, out, *_):
        c = curve.sample(q)
        out.x = c.x
        out.z = c.z
        out.yaw = c.yaw
        return out
    gait = createTerrainGait(merge(rigOf(figure), ground=heightAt, path=path, length=curve.totalLen,
        seconds=None if nil(endFrame) else div(endFrame - startFrame, fps), count=steps, pace=pace, together=together,
        lead=lead, pauses=pauses, lift=lift, step=step, stand=feet, places=None if flat else places))

    # Resolve optional `handrail` option: auto-pick the near-side hand so the arm never crosses the trunk.
    effectiveHands = [default(get(hands, 0), None), default(get(hands, 1), None)]
    railSpec = None
    if handrail:
        norm = normalizeHandrail(handrail)
        handIdx = undefined
        if norm.side == 0 or norm.side == "right":
            handIdx = 0
        elif norm.side == 1 or norm.side == "left":
            handIdx = 1
        else:
            midRailX = 0.5 * (norm.line[0][0] + norm.line[1][0])
            midRailZ = 0.5 * (norm.line[0][2] + norm.line[1][2])
            midPath = curve.sample(0.5 * curve.totalLen)
            lat = (midRailX - midPath.x) * math.cos(midPath.yaw) - (midRailZ - midPath.z) * math.sin(midPath.yaw)
            handIdx = 1 if lat >= 0 else 0
        put(effectiveHands, handIdx, railHand(Obj(line=norm.line, radius=norm.radius, mode=norm.mode, lead=norm.lead)))
        railSpec = Obj(line=norm.line, radius=norm.radius, hand=handIdx, mode=norm.mode)

    # Hanging loads with their sizes filled in.
    loads = [Obj(hand=i, drop=mode.carry, height=0.55 * mode.carry if nil(mode.height) else mode.height,
        width=default(mode.width, 0.28), depth=default(mode.depth, 0.12), kg=default(mode.kg, 3),
        grip=default(mode.grip, 0.009), shape=fitCylinderGrasp(Obj(radius=default(mode.grip, 0.009),
        figure=figure)).shape) if get(mode, "carry") else None for i, mode in enumerate(effectiveHands)]
    # Trunk lean away from a load, about half a degree a kilogram; two loads cancel out.
    listing = clamp(fold(loads, lambda sum, l: sum + ((1 if l.hand else -1) * 0.0095 * l.kg if l else 0), 0), -0.1, 0.1)
    last = startFrame + math.ceil(gait.duration * fps)
    rest = d.hipRest
    p = Obj()
    follow = Obj()
    cover = (0.022 * s if figure.root.getObjectByName(f"{text(figure.name)}.garment") else 0) if nil(cloth) else cloth

    # Which foot swings, as a signed wave for the arms: +1 when the right foot has just landed.
    strikes = [Obj(t=st.strike, v=-1 if st.foot else 1, close=st.kind == "close") for st in gait.steps]
    def wave(t):
        a = Obj(t=gait.first * 0.6, v=0)
        b = strikes[0]
        for k in range(len(strikes)):
            if t < strikes[k].t:
                break
            a = strikes[k]
            b = Obj(t=gait.duration, v=0) if nil(got := at(strikes, k + 1)) else got
        va = 0.25 * a.v if a.close else a.v
        vb = 0.25 * b.v if b.close else b.v
        return lerp(va, vb, minJerk(clamp((t - a.t) / max(1e-6, b.t - a.t))))
    # One lean pulse a step: deepest as the weight goes over, straighter once the leg has lifted.
    def pulse(t, *_):
        v = 0
        for st in gait.steps:
            if st.kind == "up" or st.kind == "slopeUp":
                u = div(t - st.strike + 0.35 * st.T, 1.2 * st.T)
                if u > 0 and u < 1:
                    v += math.sin(math.pi * u) ** 2
        return v

    # Eyes: down at the first tread on the way to it, then ahead; a glance at each end of a flight.
    looks = [Obj({"from": st.strike - 2.1 * st.T, "to": st.strike + (0.9 if st.kind == "down" else 0.1) * st.T,
        "by": 0.36 if st.kind == "down" else 0.3}) for st in [st for k, st in enumerate(gait.steps) if (st.kind == "up"
        or st.kind == "down") and not same(get(at(gait.steps, k - 1), "kind"), st.kind) and get(at(gait.steps, k - 1),
        "kind") != "close"]]
    def glance(t):
        v = 0.06 * p.moving + 0.05 * abs(p.climb) + 0.12 * max(0, -p.climb)
        for l in looks:
            v += l.by * minJerk(clamp((t - l["from"]) / 0.55)) * (1 - minJerk(clamp((t - l.to) / 0.7)))
        return v

    # Highest ground under a hanging load, eased in time so the arm lifts it early.
    def fn(load, i):
        if not load:
            return None
        q = Obj()
        side = 1 if i else -1
        reach = 0.5 * load.width + 0.09
        count = math.ceil(gait.duration * TRACK_RATE) + 1
        win = iround(0.2 * TRACK_RATE)
        def fn(_, k):
            gait.pelvisAt(div(k, TRACK_RATE), q)
            sn = math.sin(q.yaw)
            cs = math.cos(q.yaw)
            lat = side * 0.25 * s
            top = -math.inf
            e = -reach
            while e <= reach + 0.12:
                top = max(top, heightAt(q.x + lat * cs + e * sn, q.z - lat * sn + e * cs))
                e += 0.03
            return top
        values = Float64Array([fn(undefined, i) for i in range(count)])
        # Window maxima first, so easing never takes away height that is needed.
        def fn_2(_, k):
            m = -math.inf
            for e in range(-win, win + 1):
                m = max(m, at(values, clamp(k + e, 0, count - 1)))
            return m
        held = Float64Array(map_with(values, fn_2))
        return denseTrack(smoothTrack(held, 0.1))
    underLoad = map_with(loads, fn)

    def rawPose(frame, *_):
        t = clamp(div(frame - startFrame, fps), 0, gait.duration)
        gait.pelvisAt(t, p)
        hipY = rest
        r = Obj(x=p.x, y=p.y - hipY, z=p.z, yaw=p.yaw)
        base = figure.restPose(r)
        up = max(0, p.climb)
        down = max(0, -p.climb)
        short = clamp((1.8 - d.height) / 0.25, 0, 1)
        # Ascending stairs: clear 12–18 deg forward trunk lean across all adult statures;
        # descending stairs: upright and controlled (~3–4 deg lean) with downward gaze onto upcoming treads.
        lean = stoop + p.moving * (0.03 + up * (0.232 + 0.032 * short) + down * 0.035 + 0.64 * max(0,
            p.slope) - 0.12 * max(0, -p.slope)) + 0.065 * pulse(t) * max(up, min(0.5, 2 * max(0, p.slope)))
        w = wave(t) * p.moving
        turn = 0.055 * w
        reachArm = (0.125 - 0.055 * up - 0.03 * down) * s * min(1, s)
        look = gaze * glance(t)
        for i in range(2):
            side = 1 if i else -1
            hand = base.hands[i]
            load = at(loads, i)
            mode = "carry" if load else effectiveHands[i]
            # Arms go against the legs and hang from shoulders that lean with the trunk.
            calm = div(0.4, 1 + 0.45 * default(get(load, "kg"), 3)) if mode == "carry" else 1
            swing = calm * reachArm * w * side
            fore = math.sin(lean) * (RIG.shoulderY + 0.02) * s
            # A load is held clear of the knee, which moves out as the hip comes over its foot.
            outward = 0.5 * (p.sway * side + math.hypot(p.sway, 0.01 * s))
            # When climbing stairs, lift and slightly widen a free swinging hand so it clears the rising knee/thigh naturally.
            climbLift = 0.052 * up * s if not load and not mode else 0
            climbOut = 0.022 * up * s if not load and not mode else 0
            # Preserve `restPose`'s garment-cleared lateral distance on one-piece dressed figures so even non-free hands
            # (before rail entry / after rail exit) stay clear of coat/trunk without jumping.
            restLat = abs((hand.pos[0] - r.x) * math.cos(r.yaw) - (hand.pos[2] - r.z)
                * math.sin(r.yaw)) if figure.garments else 0
            baseLat = max(restLat, (0.206 * figure.build + (0.02 if mode == "carry" else 0.035 * down)) * s)
            # Soft slight elbow relaxation (+18 mm lift on dressed figures) keeps free arms away from full-extension singularity.
            softHang = 0.018 * s if figure.garments and not load and mode != "carry" else 0
            hand.pos = rootPoint(r, side * (max(0.226 * s, 0.226 * s + 0.5 * load.depth + 0.8 * outward) if load
                else baseLat + climbOut), hipY - 0.246 * s + softHang + climbLift - (1 - math.cos(lean)) * 0.46 * s
                + div(swing * swing, 1.05 * s) + 0.03 * s * max(0, div(swing, 0.15 * s)), 0.052 * s + fore + swing)
            hand.swivel -= 0.1 * p.moving + 0.12 * up * (1 if not load and not mode else 0)
            hand.roll = -1.32
            state = Obj(root=r, pelvis=p, lean=lean, side=side, gait=gait, hand=hand, scale=s, figure=figure,
                pathAt=curve.sample, cloth=cover, reach=0.93 * d.armReach, shoulder=V(*rootPoint(r,
                side * RIG.shoulderX * figure.build * s, hipY + math.cos(lean) * RIG.shoulderY * s,
                math.sin(lean) * RIG.shoulderY * s)))
            if mode == "carry":
                hand.shape = default(get(load, "shape"), CARRY)
                need = underLoad[i](t) + load.drop + 0.056 - hand.pos[1] if load else -1
                e = 0.05
                if need > -e:
                    hand.pos[1] += min(0.3 * s, need if need >= e else (need + e) * (need + e) / (4 * e))
            elif mode == "front":
                # Held against the front of the waist; it hardly swings, only rocks with the steps.
                hand.pos = rootPoint(r, side * 0.085 * s, hipY + 0.085 * s + 0.004 * s * w, 0.215 * s + 0.6 * fore)
                hand.swivel = -0.5
                hand.roll = 0
                hand.shape = CARRY
            elif mode == "thigh":
                thighHand(state, t)
            elif callable(mode):
                assign(hand, mode(state, t))
        def fn(q=undefined, out=undefined, *_):
            gait.pelvisAt(clamp(q, 0, gait.duration), follow)
            fyaw = follow.yaw
            cs = math.cos(fyaw)
            sn = math.sin(fyaw)
            o = out or Obj(x=0, y=0, z=0, yaw=0)
            o.x = follow.x + (follow.sway or 0) * cs
            o.y = follow.y
            o.z = follow.z - (follow.sway or 0) * sn
            o.yaw = fyaw + (follow.turn or 0)
            if truthy(o.pos):
                put(o.pos, 0, o.x)
                put(o.pos, 1, o.y)
                put(o.pos, 2, o.z)
            return o
        garmentLag = clothSwingForFigure(figure, fn, t, Obj(dt=div(1, fps)))
        roll = -p.list * 0.55 + listing
        return merge(base, feet=[gait.footAt(0, t), gait.footAt(1, t)], hips=Obj(dx=p.sway, dy=hipY, dz=0,
            pitch=0.35 * lean, yaw=turn, roll=p.list), spine=Obj(pitch=0.65 * lean, yaw=-2 * turn, roll=roll),
            head=Obj(pitch=look - 0.75 * lean, yaw=0.8 * turn, roll=0), spineDistribution=distributeSpine(0.65 * lean,
            -2 * turn, roll, Obj(gazeStabilize=0.72)), garmentLag=garmentLag)

    # Smooth garment clearance for free arms AND smoothly faded `(1 - hold)` clearance on rail hands
    # before rail entry / after rail exit (zero jump across `hold = 0 <-> >0`, zero coat clip!).
    clearable = [not at(loads, i) and at(effectiveHands, i) != "carry" and at(effectiveHands,
        i) != "front" and at(effectiveHands, i) != "thigh" for i in [0, 1]]
    def fn_2(f=undefined, *_):
        q = rawPose(f)
        for i in range(2):
            if not at(clearable, i) or (q.hands[i].hold or 0) > 0.05:
                q.hands[i].hold = max(q.hands[i].hold or 0, 1)
        return q
    smoothClear = planSmoothHandClearance(figure, fn_2, startFrame, last, Obj(step=4, gap=0.015,
        ramp=0.012)) if figure.garments and (at(clearable, 0) or at(clearable, 1)) else None
    def fn_3(frame=undefined, *_):
        f = clamp(frame, startFrame, last)
        q = rawPose(f)
        saved = [None, None]
        holds = [q.hands[0].hold or 0, q.hands[1].hold or 0]
        for i in range(2):
            put(saved, i, Obj(pos=slice_of(q.hands[i].pos), swivel=q.hands[i].swivel, hold=q.hands[i].hold,
                quat=q.hands[i].quat))
            # Temporarily expose partial-hold rail hands so `smoothClear.apply` can compute their push, then scale by `(1 - hold)^2`.
            if at(clearable, i) and holds[i] > 0 and holds[i] < 1:
                q.hands[i].hold = 0
                q.hands[i].quat = None
        smoothClear.apply(q, f, 1)
        for i in range(2):
            q.hands[i].hold = saved[i].hold
            q.hands[i].quat = saved[i].quat
            if not at(clearable, i) or holds[i] >= 1:
                put(q.hands[i].pos, 0, saved[i].pos[0])
                put(q.hands[i].pos, 1, saved[i].pos[1])
                put(q.hands[i].pos, 2, saved[i].pos[2])
                q.hands[i].swivel = saved[i].swivel
            elif holds[i] > 0:
                fade = (1 - holds[i]) ** 2
                put(q.hands[i].pos, 0, lerp(saved[i].pos[0], q.hands[i].pos[0], fade))
                put(q.hands[i].pos, 1, lerp(saved[i].pos[1], q.hands[i].pos[1], fade))
                put(q.hands[i].pos, 2, lerp(saved[i].pos[2], q.hands[i].pos[2], fade))
                q.hands[i].swivel = lerp(saved[i].swivel, q.hands[i].swivel, fade)
        return q
    pose = fn_3 if smoothClear else rawPose

    return Obj(pose=pose, gait=gait, startFrame=startFrame, endFrame=last, curve=curve, heightAt=heightAt,
        loads=[v for v in loads if truthy(v)], handrail=railSpec, footholds=[Obj(pos=[st.place.x, st.place.y,
        st.place.z], yaw=st.place.yaw, foot=st.foot, kind=st.kind) for st in gait.steps],
        startPose=lambda *_: pose(startFrame), endPose=lambda *_: pose(last))

def applyTerrainWalk(figure, plan, frame):
    return figure.applyPose(plan.pose(frame))

# ── Audit ────────────────────────────────────────────────────────────────────
# Limits of `auditTerrainWalk`: metres, or shares.
TERRAIN_LIMITS = freeze_data(Obj(drift=0.0025, through=0.005, nosing=0.012, support=0.74, behind=0.02, pulse=1.45,
    rest=0.12, reach=0.002, load=0.048, legs=0.004, grip=0.004, wrist=28, railGap=0.004, railPenetration=0.0005,
    railWrist=38))

_hand = [createHandFrame(HAND_FORM), createHandJoints()]

def gripOf(figure, load):
    """How far the loosest of the four fingers is from closing round the handles: the gap to a bar through
    the grip along the knuckles, or the way the fingertip still has to go past it. `wrist` is the angle
    between forearm and hand in degrees.
    """
    arm = figure.arms[load.hand]
    s = figure.dims.scale
    forearm = V().copy(arm.end.position).sub(arm.mid).normalize()
    along = V(0, 0, 1).applyQuaternion(arm.end.quaternion)
    wrist = forearm.angleTo(along) / DEG
    if not arm.rig.articulated:
        return Obj(open=0, wrist=wrist)
    shape = resolveHandShape(figure.pose.hands[load.hand].shape)
    frame, joints = take(_hand, 2)
    c = shape.contact
    r = div(load.grip, s)
    solveHandFrame(readHandShape(shape, joints, [0, 0, 0]), frame)
    open = 0
    for d in range(1, 5):
        gap = math.inf
        for i in range(d * 64, d * 64 + 64, 4):
            gap = min(gap, math.hypot(frame.balls[i + 1] - c[1], frame.balls[i + 2] - c[2]) - frame.balls[i + 3] - r)
        # Closed means the tip has come round below the bar, on the far side from the back of the hand.
        tip = 4 * (16 * d + 15)
        under = frame.balls[tip + 1] - (c[1] - 0.4 * r)
        open = max(open, gap * s, under * s)
    return Obj(open=open, wrist=wrist)

def measureHandrailContact(figure, handrail, stageInv=None):
    """Measures signed distance between the solved handrail hand (all palm/finger spheres or mitt palm)
    and the handrail cylinder segment, plus wrist flexion/extension angle in degrees.
    """
    arm = figure.arms[handrail.hand]
    s = figure.dims.scale
    handScale = NATURAL_HAND_SCALE if figure.proportions == "natural" else 1
    ballScale = s * handScale
    A = V(*handrail.line[0])
    B = V(*handrail.line[1])
    AB = B.clone().sub(A)
    lenSq = max(1e-9, AB.lengthSq())
    r = handrail.radius

    forearm = V().copy(arm.end.position).sub(arm.mid).normalize()
    along = V(0, 0, 1).applyQuaternion(arm.end.quaternion)
    wrist = forearm.angleTo(along) / DEG

    def distToRail(worldPt):
        pt = worldPt.clone().applyMatrix4(stageInv) if stageInv else worldPt
        tSeg = clamp(pt.clone().sub(A).dot(AB) / lenSq, 0, 1)
        closest = A.clone().addScaledVector(AB, tSeg)
        return pt.distanceTo(closest) - r

    minSigned = math.inf
    if arm.rig.articulated:
        shape = resolveHandShape(figure.pose.hands[handrail.hand].shape)
        frame, joints = take(_hand, 2)
        solveHandFrame(readHandShape(shape, joints, [0, 0, 0]), frame)
        balls = frame.balls
        xSign = -1 if handrail.hand else 1
        pt = V()
        for i in range(0, len(balls), 4):
            pt.set(xSign * balls[i] * handScale, balls[i + 1] * handScale, balls[i + 2]
                * handScale).applyMatrix4(arm.end.matrixWorld)
            d = distToRail(pt) - balls[i + 3] * ballScale
            if d < minSigned:
                minSigned = d
    else:
        grasp = figure.state.hands[handrail.hand].grasp
        minSigned = distToRail(grasp) - 0.015 * ballScale
    return Obj(gap=max(0, minSigned), penetration=max(0, -minSigned), signed=minSigned, wrist=wrist)

def auditTerrainWalk(figure, plan, opts=undefined):
    """Checks a walk on the solved figure, as a viewer would see it: planted feet that stay, shoes that
    never enter tread or riser, room over nosings, enough shoe on each tread, the weight over the
    leading foot before it lifts the body, a pelvis that climbs in pulses and not along a ramp,
    smooth handrail contact when `handrail` is supplied, and hanging loads that clear the treads and
    the legs, in a hand closed round their handles.
    `observe(frame)` may stand in for `figure.applyPose(plan.pose(frame))`.
    """
    observe, limits, fps = fields(opts, observe=None, limits=TERRAIN_LIMITS, fps=60)
    gait, heightAt = plan.gait, plan.heightAt
    s = figure.dims.scale
    bad = Map()
    n = plan.endFrame - plan.startFrame
    def note(code, t=undefined, measured=undefined, limit=undefined, *_):
        was = bad.get(code)
        if not was or abs(measured - limit) > abs(was.measured - was.limit):
            bad.set(code, Obj(code=code, t=t, measured=measured, limit=limit))
    show = (lambda f=undefined, *_: figure.applyPose(plan.pose(f))) if nil(observe) else observe
    pelvis = []
    stage = T.Matrix4()
    held = [None, None]
    p = V()
    chest = V()
    points = [[0, -RIG.ankleY, -RIG.heel], [0, -RIG.ankleY, 0.4 * RIG.ball], [0, -RIG.ankleY, RIG.ball]]
    def fn(e):
        c = plan.curve.sample(clamp(e.s, 0, plan.curve.totalLen))
        return Obj(x=c.x, z=c.z, fx=math.sin(c.yaw), fz=math.cos(c.yaw))
    riserAt = [fn(v) for v in gait.risers]
    for e in riserAt:
        e.top = max(heightAt(e.x + e.fx * 0.02, e.z + e.fz * 0.02), heightAt(e.x - e.fx * 0.02, e.z - e.fz * 0.02))
    passed = Map()
    nearest = math.inf
    maxSlip = 0
    railMaxGap = 0
    railMaxPen = 0
    railMaxWrist = 0
    railSamples = 0
    for k in irange(0, n, last=True):
        t = div(k, fps)
        show(plan.startFrame + k)
        figure.root.updateWorldMatrix(True, True)
        if figure.root.parent:
            stage.copy(figure.root.parent.matrixWorld).invert()
        else:
            stage.identity()
        figure.hips.getWorldPosition(p).applyMatrix4(stage)
        figure.thoracic.getWorldPosition(chest).applyMatrix4(stage)
        pelvis.append(Obj(t=t, x=p.x, y=p.y, z=p.z, cx=0.45 * p.x + 0.55 * chest.x, cz=0.45 * p.z + 0.55 * chest.z))
        if plan.handrail and figure.pose.hands[plan.handrail.hand].hold >= 0.999:
            rc = measureHandrailContact(figure, plan.handrail, stage)
            railSamples += 1
            if rc.gap > railMaxGap:
                railMaxGap = rc.gap
            if rc.penetration > railMaxPen:
                railMaxPen = rc.penetration
            if rc.wrist > railMaxWrist:
                railMaxWrist = rc.wrist
            if rc.gap > (TERRAIN_LIMITS.railGap if nil(limits.railGap) else limits.railGap):
                note("HANDRAIL_GAP", t, rc.gap, TERRAIN_LIMITS.railGap if nil(limits.railGap) else limits.railGap)
            if rc.penetration > (TERRAIN_LIMITS.railPenetration if nil(limits.railPenetration)
                    else limits.railPenetration):
                note("HANDRAIL_PENETRATION", t, rc.penetration, TERRAIN_LIMITS.railPenetration
                    if nil(limits.railPenetration) else limits.railPenetration)
            if rc.wrist > (TERRAIN_LIMITS.railWrist if nil(limits.railWrist) else limits.railWrist):
                note("HANDRAIL_WRIST_BENT", t, rc.wrist, TERRAIN_LIMITS.railWrist if nil(limits.railWrist)
                    else limits.railWrist)
        for l in default(plan.loads, []):
            held_ = gripOf(figure, l)
            if held_.open > limits.grip:
                note("HAND_NOT_CLOSED", t, held_.open, limits.grip)
            if held_.wrist > limits.wrist:
                note("WRIST_BENT_UNDER_LOAD", t, held_.wrist, limits.wrist)
            # The load hangs below the solved grip, square to the way the figure walks.
            g = figure.state.hands[l.hand].grasp
            yaw = figure.pose.root.yaw
            sn = math.sin(yaw)
            cs = math.cos(yaw)
            room = math.inf
            gap = math.inf
            for a in [-0.5, -0.25, 0, 0.25, 0.5]:
                for b in [-0.5, 0.5]:
                    room = min(room, g.y - l.drop - heightAt(g.x + a * l.width * sn + b * l.depth * cs,
                        g.z + a * l.width * cs - b * l.depth * sn))
            if room < limits.load:
                note("LOAD_NEAR_TREAD", t, room, limits.load)
            for leg in figure.legs:
                bones = [node.getWorldPosition(V()).applyMatrix4(stage) for node in [leg.start, leg.joint, leg.end]]
                for j in range(2):
                    u = 0
                    while u <= 1:
                        p.copy(bones[j]).lerp(bones[j + 1], u).sub(g)
                        x = abs(p.x * cs - p.z * sn) - 0.5 * l.depth
                        z = abs(p.x * sn + p.z * cs) - 0.5 * l.width
                        y = abs(p.y + l.drop - 0.5 * l.height) - 0.5 * l.height
                        gap = min(gap, math.hypot(max(0, x), max(0, y), max(0, z)) + min(0, max(x, y, z)) - (lerp(0.072,
                            0.056, u) if j else lerp(0.086, 0.068, u)) * s)
                        u += 0.125
            if gap < limits.legs:
                note("LOAD_IN_LEG", t, gap, limits.legs)
        for i in range(2):
            leg = figure.legs[i]
            foot = figure.pose.feet[i]
            sole = []
            for q in points:
                sole.append(V(*q).applyMatrix4(leg.end.matrixWorld).applyMatrix4(stage))
            sole.append((V(0, 0, 0.073).applyMatrix4(leg.toePivot.matrixWorld) if leg.toePivot else V(0, -RIG.ankleY,
                RIG.toe).applyMatrix4(leg.end.matrixWorld)).applyMatrix4(stage))
            if figure.state.feet[i].residual > limits.reach:
                note("FOOT_OUT_OF_REACH", t, figure.state.feet[i].residual, limits.reach)
            for q in sole:
                deep = heightAt(q.x, q.z) - q.y
                if deep > limits.through:
                    note("FOOT_THROUGH_GROUND", t, deep, limits.through)
            # Room over a nosing: height of each part of the shoe at the moment it passes above the edge.
            for r, e_2 in enumerate(riserAt):
                def fn_2(q, m):
                    nonlocal nearest
                    d = (q.x - e_2.x) * e_2.fx + (q.z - e_2.z) * e_2.fz
                    key = (r * 2 + i) * 4 + m
                    was = passed.get(key)
                    if was and not foot.planted and was.d * d < 0:
                        nearest = min(nearest, lerp(was.y, q.y, div(was.d, was.d - d)) - e_2.top)
                    passed.set(key, Obj(d=d, y=q.y))
                for_each(sole, fn_2)
            # The part that bears weight stays: heel at first contact, then the ball.
            bears = None if not foot.planted else 0 if foot.rocker == 1 else 3 if foot.rocker == 4 else 2
            was = at(held, i)
            if nil(bears):
                put(held, i, None)
            elif was and was.bears == bears:
                d = math.hypot(was.at.x - sole[bears].x, was.at.z - sole[bears].z)
                if d > maxSlip:
                    maxSlip = d
                if d > limits.drift:
                    note("PLANTED_FOOT_DRIFT", t, d, limits.drift)
            else:
                put(held, i, Obj(bears=bears, at=sole[bears].clone()))
    if nearest < limits.nosing:
        note("NOSING_CLEARANCE", 0, nearest, limits.nosing)
    shoe = RIG.heel + RIG.toe
    for k, st in pairs(gait.steps):
        h = st.place
        fx = math.sin(h.yaw)
        fz = math.cos(h.yaw)
        under = 0
        for j in range(20 + 1):
            d = (-RIG.heel + shoe * j / 20) * s
            flat = h.y - math.tan(h.tilt) * d
            if abs(heightAt(h.x + fx * d, h.z + fz * d) - flat) < 0.025:
                under += 1
        if under / 21 < limits.support:
            note("TREAD_SUPPORT", st.strike, div(under, 21), limits.support)
        if st.kind != "up" and st.kind != "down":
            continue
        before = at(gait.steps, k - 1)
        next_ = at(gait.steps, k + 1)
        dy = h.y - (before.place.y if before else gait.start.y)
        from_ = before.strike + before.hold if before else gait.first
        end = next_.strike + next_.hold if next_ else gait.duration
        if abs(dy) < 0.05:
            continue
        span = [q for q in pelvis if (q.t >= st.strike and q.t <= end if st.kind == "up" else q.t >= from_
            and q.t <= st.strike + st.hold)]
        if len(span) < 8:
            continue
        if st.kind == "up":
            lifted = next((q for q in span if q.y > span[0].y + 0.15 * dy), undefined)
            if lifted:
                ahead = (lifted.cx - h.x) * fx + (lifted.cz - h.z) * fz + RIG.heel * s
                if ahead < -limits.behind:
                    note("LIFT_BEFORE_WEIGHT", lifted.t, ahead, -limits.behind)
        # Pulse: fastest rise against the mean, and a share of the step almost level.
        speed = [(q.y - span[j].y) * fps * sign(dy) for j, q in enumerate(span[1:])]
        mean = div(fold(speed, lambda a, b: a + b, 0), len(speed))
        top = max(speed, default=-math.inf) / max(1e-6, mean)
        still = div(len([v for v in speed if v < 0.35 * mean]), len(speed))
        if mean > 0.02 and top < limits.pulse:
            note("PELVIS_RAMP", st.strike, top, limits.pulse)
        if mean > 0.02 and still < limits.rest:
            note("PELVIS_NEVER_RESTS", st.strike, still, limits.rest)
    violations = [*bad.values()]
    return Obj(ok=len(violations) == 0, violations=violations, nosing=nearest, maxSlip=maxSlip,
        handrail=Obj(samples=railSamples, maxGap=railMaxGap, maxPenetration=railMaxPen,
        maxWristDeg=railMaxWrist) if railSamples else None)

# ── Standing ─────────────────────────────────────────────────────────────────
def groundStandPose(figure, opts=undefined):
    """Pose of someone standing on real ground: each foot flat at its own height, the knee of the higher
    foot bent, trunk vertical, as people keep it on a slope (Leroux et al. 2002, see `terrain_gait.js`).

      ground, x, z, yaw   where the figure stands; `feet` places both shoes as [{ x, z, yaw }, ...] instead
      width, stagger      distance between the ankles and how far the left foot is ahead, in metres
      weight              -1 on the right foot, 1 on the left, 0 shared; by default on the lower foot
    """
    ground, x, z, yaw, feet, width, stagger, weight = fields(opts, ground=undefined, x=0, z=0, yaw=0, feet=None,
        width=None, stagger=0, weight=None)
    heightAt = groundOf(ground)
    d = figure.dims
    s = d.scale
    rig = rigOf(figure)
    sn = math.sin(yaw)
    cs = math.cos(yaw)
    half = 0.5 * (2 * d.stance if nil(width) else width)
    spots = [Obj(x=x + side * half * cs + 0.5 * side * stagger * sn, z=z - side * half * sn + 0.5 * side * stagger * cs,
        yaw=yaw + side * 0.09) for side in [-1, 1]] if nil(feet) else feet
    shoes = [settleShoe(Obj(ground=heightAt, foot=rig.foot, scale=s), p.x, p.z, p.yaw, i) for i, p in enumerate(spots)]
    low = 0 if shoes[0].y <= shoes[1].y else 1
    gap = abs(shoes[0].y - shoes[1].y)
    lean = ((0.55 if low else -0.55) if gap > 0.02 * s else 0) if nil(weight) else weight
    heading = 0.5 * (feet[0].yaw + feet[1].yaw) if truthy(feet) else yaw
    cx = lerp(shoes[0].x, shoes[1].x, 0.5 + 0.32 * lean)
    cz = lerp(shoes[0].z, shoes[1].z, 0.5 + 0.32 * lean)
    hs = math.sin(heading)
    hc = math.cos(heading)
    # As high as the straighter leg allows with an easy knee.
    length = math.sqrt(rig.leg.thigh ** 2 + rig.leg.shin ** 2 + 2 * rig.leg.thigh * rig.leg.shin * math.cos(8.5 * DEG))
    top = math.inf
    for i, h in enumerate(shoes):
        a = V(h.x, h.y, h.z).add(V(math.sin(h.yaw) * rig.foot.ankle * math.sin(h.tilt),
            rig.foot.ankle * math.cos(h.tilt), math.cos(h.yaw) * rig.foot.ankle * math.sin(h.tilt)))
        side = 1 if i else -1
        h.ankle = a
        top = min(top, a.y + math.sqrt(max(0, length * length - (cx + side * rig.leg.hipX * hc - a.x) ** 2 - (cz - side
            * rig.leg.hipX * hs - a.z) ** 2)))
    pose = figure.restPose(Obj(x=cx, y=top - d.hipRest, z=cz, yaw=heading))
    for i, h in enumerate(shoes):
        assign(pose.feet[i], Obj(pos=[h.x, h.y, h.z], anklePos=h.ankle.toArray(), yaw=h.yaw, pitch=h.tilt, toeBend=0,
            roll=h.roll, planted=True, rocker=2))
    # The hip of the bent leg drops a little and the trunk evens it out.
    pose.hips.roll = 0.05 * lean
    pose.spine.roll = -0.05 * lean
    return pose

