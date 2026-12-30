# SPDX-License-Identifier: MIT
# Translated from src/characters/pass_grips.js. Do not edit.
"""Grips for a thing that goes from one hand to another. A grip is given by where the hand comes from, the way
its fingers and its palm point; the fingers then close onto the thing with the fitters of `hand_grasp.js`.
"""
import math
from ..js import (Float64Array, Obj, RangeError, Regex, assign, at as js_at, default, div, fields, filter_with, fixed,
    flat as js_flat, freeze_data, get, irange, map_with, merge, nil, omit, rem, sign, sort, take, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, DEG
from .hand_motion import gripAperture
from .hand_model import (HAND_FORM, HAND_JOINT_LIMITS, clampHandJoints, clearThumb, createHandFrame, fingertipPadTo,
    handShapeFromJoints, palmDistanceTo, solveHandFrame)
from .hand_grasp import (fitGrasp, fitPinchGrasp, graspCylinder, graspGap, graspSlab)
from .motions import createGripBinding
from .prop_choreography import handQuat

def deg(list_, *_):
    return freeze_data([v * DEG for v in list_])
# Hands of the pass, in joint order: half open after letting go, and cupped to receive.
OPEN_HAND = deg([8, 13, 10, 16, 20, 3, 28, 14, 27, 1, 34, 18, 32, -1, 38, 20, 34, -4, 36, 18, 11])
FOLDED = deg([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 46, 0, 62, 32, 50, -3, 60, 30, 0])
THUMB_OUT = deg([-14, 42, -4, -6])
CUPPED = deg([8, 28, 14, 20, 22, 4, 28, 14, 29, 1, 33, 16, 35, -1, 36, 18, 40, -4, 34, 18, 18])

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

def layThumb(joints, solid, goal, normal, form=undefined, opts=undefined, *_):
    """Lays the thumb on `goal`, facing against `normal`, without entering `solid`.
    Records `{ dist, normalErr, gap, pad, ok }` on `layThumb.lastMiss`; throws if `strict` and the pad misses.
    """
    if form is undefined:
        form = HAND_FORM
    strict, maxMiss, maxGap = fields(opts, strict=False, maxMiss=0.015, maxGap=0.0025)
    frame = createHandFrame(form)
    pad = [0, 0, 0]
    n = normal
    def miss(j=undefined):
        solveHandFrame(j, frame)
        fingertipPadTo(frame, 0, pad)
        dx = pad[0] - goal[0]
        dy = pad[1] - goal[1]
        dz = pad[2] - goal[2]
        nErr = dx * n[0] + dy * n[1] + dz * n[2]
        tSq = max(0, dx * dx + dy * dy + dz * dz - nErr * nErr)
        return abs(nErr - 0.0005) * 3.0 + 18 * max(0, -0.002 - nErr) + math.sqrt(tSq) * 0.70 + 0.007 * (1
            + frame.pads[6] * n[0] + frame.pads[7] * n[1] + frame.pads[8] * n[2]) + 45 * max(0, 0.0003 - graspGap(frame,
            0, solid))
    seeds = [list(memoryview(joints)[0:4])] if get(solid, "radius") else [list(memoryview(joints)[0:4]), [-32 * DEG,
        46 * DEG, 42 * DEG, 12 * DEG], [-20 * DEG, 44 * DEG, 44 * DEG, 22 * DEG], [4 * DEG, 38 * DEG, 36 * DEG,
        16 * DEG], [35 * DEG, 26 * DEG, 12 * DEG, 12 * DEG], [45 * DEG, 16 * DEG, 6 * DEG, -12 * DEG]]
    bestAll = math.inf
    bestJ = None
    work = Float64Array(joints)
    for seed in seeds:
        for k in range(4):
            work[k] = clamp(seed[k], HAND_JOINT_LIMITS[k][0], HAND_JOINT_LIMITS[k][1])
        best = miss(work)
        step = 14 * DEG
        while step > 0.1 * DEG:
            for round in range(6):
                for k in range(4):
                    for d in [step, -step]:
                        was = work[k]
                        work[k] = clamp(was + d, HAND_JOINT_LIMITS[k][0], HAND_JOINT_LIMITS[k][1])
                        now = miss(work)
                        if now < best:
                            best = now
                        else:
                            work[k] = was
            step *= 0.6
        if best < bestAll:
            bestAll = best
            bestJ = list(memoryview(work)[0:4])
    for k in range(4):
        joints[k] = bestJ[k]
    solveHandFrame(joints, frame)
    fingertipPadTo(frame, 0, pad)
    dx = pad[0] - goal[0]
    dy = pad[1] - goal[1]
    dz = pad[2] - goal[2]
    normalErr = dx * n[0] + dy * n[1] + dz * n[2]
    dist = math.hypot(dx, dy, dz)
    gap = graspGap(frame, 0, solid)
    ok = abs(normalErr) <= 0.004 and dist <= maxMiss and gap >= -0.0005 and gap <= maxGap
    layThumb.lastMiss = Obj(dist=dist, normalErr=normalErr, gap=gap, pad=[*pad], ok=ok)
    if strict and not ok:
        raise RangeError(f"layThumb: thumb missed target (dist {fixed(dist * 1000, 1)} mm, normalErr {fixed(normalErr * 1000, 1)} mm, gap {fixed(gap * 1000, 2)} mm)")
    return joints

layThumb.lastMiss = Obj(dist=0, normalErr=0, gap=0, pad=[0, 0, 0], ok=True)

def gripFrom(figure, hand, prop, turn, opts):
    """Grip on `prop`, which stands turned by `turn`. In the same axes: `at` is the held point from the origin of the
    prop, `fingers` and `palm` say where they point, `solid` is what the fingers close on. `seat` is the place of
    `at` in the hand (metres, right hand, wrist origin, +Z fingers, -Y palm). `thumb: { to, normal }` lays the thumb.
    """
    at = opts.at
    fingers = opts.fingers
    palm = opts.palm
    seat = opts.seat
    solid = opts.solid
    thumb = opts.thumb
    if thumb is undefined:
        thumb = None
    joints = opts.joints
    if joints is undefined:
        joints = None
    kind = opts.kind
    if kind is undefined:
        kind = "round"
    leave = opts.leave
    if leave is undefined:
        leave = 0.06
    away = opts.away
    wide = opts.wide
    if wide is undefined:
        wide = False
    palmClear = opts.palmClear
    if palmClear is undefined:
        palmClear = 0.0084
    fitting = omit(opts, "at", "fingers", "palm", "seat", "solid", "thumb", "joints", "kind", "leave", "away", "wide",
        "palmClear")
    s = figure.scale
    form = figure.arms[0].rig.form or HAND_FORM
    mirror = -1 if hand else 1
    held = handQuat(fingers, palm)
    back = held.clone().invert()
    origin = V(*at)
    def dir(v=undefined, *_):
        p = V(*v).applyQuaternion(back)
        return [p.x * mirror, p.y, p.z]
    def point(v, *_):
        p = V(*v).sub(origin).applyQuaternion(back).divideScalar(s)
        return [p.x * mirror + seat[0], p.y + seat[1], p.z + seat[2]]
    j = undefined
    lifted = None
    object_ = None
    thumbInfo = None
    seat = [*seat]
    # A round thing or flat slab lies on the palm, not in it, however it crosses or rolls across the hand.
    def clearSlabPalm():
        if not get(solid, "normal") or not get(solid, "size"):
            return
        gap = [0]
        for iter_ in range(8):
            cL = point(solid.center)
            nL = dir(solid.normal)
            aL = dir(solid.axis)
            wL = [nL[1] * aL[2] - nL[2] * aL[1], nL[2] * aL[0] - nL[0] * aL[2], nL[0] * aL[1] - nL[1] * aL[0]]
            hA = div(0.5 * solid.size[0], s)
            hW = div(0.5 * solid.size[1], s)
            hT = div(0.5 * solid.size[2], s)
            least = math.inf
            for u in [-1.0, -0.85, -0.65, -0.4, -0.15, 0.1]:
                for v in [-0.5, -0.25, 0, 0.25, 0.5]:
                    px = cL[0] + aL[0] * u * hA + wL[0] * v * hW - nL[0] * hT
                    py = cL[1] + aL[1] * u * hA + wL[1] * v * hW - nL[1] * hT
                    pz = cL[2] + aL[2] * u * hA + wL[2] * v * hW - nL[2] * hT
                    if abs(px) > 0.046 or pz < -0.015 or pz > 0.095:
                        continue
                    palmDistanceTo(form, OPEN_HAND, [px, py, pz], 0, gap)
                    if gap[0] < least:
                        least = gap[0]
            if least >= palmClear:
                break
            seat[1] -= palmClear + 0.0004 - least
    if get(solid, "radius"):
        n = 0
        axis = dir(solid.axis)
        gap = [0]
        while n < 4:
            least = math.inf
            k = -0.05
            while k <= 0.051:
                palmDistanceTo(form, OPEN_HAND, [v + axis[i] * k for i, v in enumerate(seat)], 0, gap)
                least = min(least, gap[0] - div(solid.radius, s))
                k += 0.01
            if least > 0.0025:
                break
            seat[1] -= 0.003 - least
            n += 1
    else:
        clearSlabPalm()
    if joints:
        j = Float64Array(joints)
    else:
        # Closed on the thing; the ball of the thumb may not sink into it, then the hand sits farther off.
        for n in range(5):
            object_ = graspCylinder(Obj(center=point(solid.center), axis=dir(solid.axis), radius=div(solid.radius, s),
                half=div(solid.half, s))) if solid.radius else graspSlab(Obj(center=point(solid.center),
                normal=dir(solid.normal), axis=dir(solid.axis), size=[div(v, s) for v in solid.size]))
            j = Float64Array(fitGrasp(object_, merge(Obj(figure=figure, rest=OPEN_HAND),
                Obj(thumb="rest") if thumb else Obj(), fitting)).shape.joints)
            sunk = graspGap(solveHandFrame(j, createHandFrame(form)), 0, object_) if solid.radius else 0
            if sunk > (0.004 if solid.radius > 0.045 else -0.012):
                break
            seat[1] -= max(0.003, -sunk)
        # A finger that finds nothing to touch stays half open beside the others.
        frame_2 = solveHandFrame(j, createHandFrame(form))
        for d in default(fitting.digits, [1, 2, 3, 4]):
            if graspGap(frame_2, d, object_) > 0.012 or j[4 * d] + j[4 * d + 2] > 140 * DEG:
                k_2 = 4 * d
                while k_2 < 4 * d + 4:
                    j[k_2] = OPEN_HAND[k_2]
                    k_2 += 1
        if thumb:
            thumbGoal = point(thumb.to)
            layThumb(j, object_, thumbGoal, dir(thumb.normal), form)
            thumbInfo = merge(get(layThumb, "lastMiss"))
            liftedJ = layThumb(Float64Array(j), object_, point(list_(mix([thumb.to, 1], [thumb.normal, 0.022]))),
                dir(thumb.normal), form)
            # If the thumb is already near its abduction limit on a thick book, open the thumb outward so release always clears >= 12 mm.
            if gripAperture(Obj(joints=liftedJ)) - gripAperture(Obj(joints=j)) < 0.014:
                alt = Float64Array(j)
                step = 0
                while step < 3 and gripAperture(Obj(joints=alt)) - gripAperture(Obj(joints=j)) < 0.018:
                    alt[0] = clamp(alt[0] - 5 * DEG, HAND_JOINT_LIMITS[0][0], HAND_JOINT_LIMITS[0][1])
                    alt[2] = clamp(alt[2] - 7 * DEG, HAND_JOINT_LIMITS[2][0], HAND_JOINT_LIMITS[2][1])
                    alt[3] = clamp(alt[3] - 10 * DEG, HAND_JOINT_LIMITS[3][0], HAND_JOINT_LIMITS[3][1])
                    step += 1
                clearThumb(alt, form)
                lifted = list(memoryview(alt)[0:4])
            else:
                lifted = list(memoryview(liftedJ)[0:4])
    if wide and object_:
        pad = [0, 0, 0]
        tip = [0, 0, 0]
        frame_2 = createHandFrame(form)
        axis_2 = V(*object_.axis)
        solveHandFrame(j, frame_2)
        fingertipPadTo(frame_2, 0, pad)
        fingertipPadTo(frame_2, 1, tip)
        off = V(*pad).sub(V(*object_.center))
        out = list_(off.addScaledVector(axis_2,
            -off.dot(axis_2)).normalize().add(V(*pad).sub(V(*tip)).normalize()).normalize())
        # Off the thing if the thumb has room there, else out to the side.
        tries = [layThumb(Float64Array(j), object_, [v + 0.022 * out[i] for i, v in enumerate(pad)], out, form),
            *[[v + (THUMB_OUT[i] - v) * w if i < 4 else v for i, v in enumerate(j)] for w in [0.35, 0.6]]]
        for t in tries:
            clearThumb(t, form)
        lifted = list(memoryview(js_at(tries, 1) if nil(got := next((t for t in tries
            if gripAperture(Obj(joints=t)) > gripAperture(Obj(joints=j)) - 0.004), undefined)) else got)[0:4])
    # Joints of the five digits, from the wrist, to keep the fingers of two hands apart.
    bones = [(v if truthy(rem(i, 3)) else v * mirror) * s for i, v in enumerate(solveHandFrame(j,
        createHandFrame(form)).points)]
    node = turn.clone().invert()
    local = origin.clone().applyQuaternion(node).divide(prop.scale)
    frame = Obj(node=prop, origin=local.toArray(), radius=default(get(solid, "radius"), 0.01), name=kind)
    toHand = node.clone().multiply(held)
    hold = Obj(prop=prop, hand=hand, frame=frame, at=local, shape=handShapeFromJoints(j, seat), kind=kind, bones=bones,
        leave=leave, wide=wide, lifted=lifted, spread=THUMB_OUT if wide else lifted, idle=[3,
        4] if kind == "dish" else [], solid=object_, thumbMiss=thumbInfo,
        exit=V(*away).applyQuaternion(back).normalize(), role=True, spin=0, toHand=toHand,
        toProp=toHand.clone().invert(), setSpin=lambda *_: hold)
    hold.attach = createGripBinding(figure, hand, prop, frame)
    return hold

def rotateGripY(baseHold, deltaYaw, opts=undefined):
    """Rotates an already-fitted grip by `+deltaYaw` in `heading(a)` convention (which is `-deltaYaw` about `+Y`)."""
    moveAnchor, cx, cz, turn = fields(opts, moveAnchor=False, cx=0, cz=0, turn=None)
    if abs(deltaYaw) < 1e-6:
        return baseHold
    qRot = turnBy(UP, -deltaYaw)
    qLocal = turn.clone().invert().multiply(qRot).multiply(turn) if turn else qRot
    newToHand = qLocal.clone().multiply(baseHold.toHand)
    at = baseHold.at
    frame = baseHold.frame
    attach = baseHold.attach
    if moveAnchor:
        ox = baseHold.at.x * baseHold.prop.scale.x - cx
        oz = baseHold.at.z * baseHold.prop.scale.z - cz
        if math.hypot(ox, oz) > 1e-4:
            rotated = V(ox, 0, oz).applyQuaternion(qLocal)
            at = V(div(cx + rotated.x, baseHold.prop.scale.x), baseHold.at.y, div(cz + rotated.z,
                baseHold.prop.scale.z))
            frame = merge(baseHold.frame, origin=at.toArray())
            attach = createGripBinding(baseHold._figure, baseHold.hand, baseHold.prop,
                frame) if baseHold.attach else None
    hold = merge(baseHold, at=at, frame=frame, attach=attach, toHand=newToHand, toProp=newToHand.clone().invert())
    hold.setSpin = lambda *_: hold
    return hold

# ── Roles ────────────────────────────────────────────────────────────────────
# Real pairs do not hold a thing alike: one hand takes the lower body to expose the upper half,
# or pinches a tiny item from above, while the other opens underneath or takes the free end,
# close by and at an angle with relaxed wrists.
# Axes of the pass: +X from the giver to the taker, +Y up, +Z to the right of the giver.
UP = freeze_data([0, 1, 0])

def turnBy(axis, a):
    return Q().setFromAxisAngle(V(*axis), a)

def list_(v):
    return [v.x, v.y, v.z]

def mix(*parts):
    parts = list(parts)
    out = V()
    for v, k, *_ in parts:
        out.addScaledVector(V(*v) if isinstance(v, list) else v, k)
    return out

def heading(a, *_):
    return V(math.cos(a), 0, math.sin(a))
ROUND_ABOUT = [30 * i for i in range(12)]

def anchorIn(prop, frame):
    """Origin and axes of a grip anchor in the axes of the prop, in metres."""
    at = V(*frame.origin)
    y = V(*frame.y)
    z = V(*frame.z)
    o = frame.node
    while o and o != prop:
        at.applyQuaternion(o.quaternion).add(o.position)
        y.applyQuaternion(o.quaternion)
        z.applyQuaternion(o.quaternion)
        o = o.parent
    return Obj(at=at.multiply(prop.scale), y=y, z=z, radius=frame.radius, pose=frame.handPose)

def palmOver(f, n, roll, hand):
    """Palm for fingers along `f` on a face with the outward normal `n`, rolled so that the thumb side comes up."""
    return mix([n, math.cos(roll)], [V().crossVectors(n, f).normalize(), math.sin(roll) * (-1 if hand else 1)])

def girthAt(prop, at, h, fallback):
    """Half width of `prop` round the vertical through `at`, near height `h`, in metres; where a hand goes that no anchor names."""
    r = 0
    p = V()
    toProp = T.Matrix4()
    own = T.Matrix4()
    prop.updateWorldMatrix(True, True)
    own.copy(prop.matrixWorld).invert()
    def fn(o, *_):
        nonlocal r
        list_ = get(o, "isMesh") and get(get(o.geometry, "attributes"), "position")
        if not list_:
            return
        toProp.multiplyMatrices(own, o.matrixWorld)
        for i in irange(list_.count):
            p.fromBufferAttribute(list_, i).applyMatrix4(toProp).multiply(prop.scale)
            if abs(p.y - h) < 0.045:
                r = max(r, math.hypot(p.x - at.x, p.z - at.z))
    prop.traverse(fn)
    return r if r > 0.004 and r < 0.09 else fallback

def roundRoles(opts):
    gig, tak, box, spill, rise, sides, add, yaw, around = opts.gig, opts.tak, opts.box, opts.spill, opts.rise, opts.sides, opts.add, opts.yaw, opts.around
    lo = box.min.y
    tall = box.max.y - lo
    small = tall < 0.15
    long = tall > 0.6
    hg = gig.at.y
    ht = tak.at.y
    rg = gig.radius
    rt = tak.radius
    minSep = 0.036 if small else 0.055
    if abs(hg - ht) < minSep:
        # Giver holds lower third so the upper half is open and unobstructed for the receiver.
        hg = lo + tall * (0.30 if small else 0.34)
        ht = lo + tall * (0.76 if small else 0.78)
        rg = girthAt(gig.prop, gig.at, hg, rg)
        rt = girthAt(gig.prop, gig.at, ht, rt)
    def makeRoundFamily(who, h, r, over, phis, slopeRolls):
        out = []
        for slopeDeg, rollDeg, *_ in slopeRolls:
            slope = slopeDeg * DEG
            roll = rollDeg * DEG
            basePhi = phis[0]
            f = mix([heading(basePhi + yaw), math.cos(slope)], [UP, math.sin(slope)])
            side = V().crossVectors(V(*UP), f).normalize().multiplyScalar(-1 if who.hand else 1)
            riseV = V(*UP).addScaledVector(f, -f.y).normalize()
            palm = mix([side, math.cos(roll)], [riseV, math.sin(roll)])
            base = add(who, Obj(at=[who.at.x, h, who.at.z], fingers=list_(f), palm=list_(palm), seat=[0, -0.024 - div(r,
                who.figure.scale), 0.088], solid=Obj(center=[who.at.x, h, who.at.z], axis=UP, radius=r, half=0.25),
                digits=([1, 2, 3] if over else [1, 2, 3, 4]) if small else [1, 2, 3, 4], curl=22, away=list_(mix([palm,
                -0.85], [f, -0.55], [UP, 0.08]) if over else mix([f, -0.6], [palm, -0.9])),
                leave=0.08 if over else 0.07, wide=True))
            base._figure = who.figure
            for phi in phis:
                out.append(rotateGripY(base, phi - basePhi))
        return out
    over = hg >= ht
    # Natural gentle slopes & forearm rolls keep wrists straight across standing, seated, and short figures.
    giverSR = ([[-12, -8], [-2, 6]] if long else [[-34, -4], [-22, 4], [-10, 12], [0, 18]] if rise < 0 else [[-18, -4],
        [-6, 8], [6, 16]]) if over else [[-34, 0], [-22, 8], [-10, 16], [2, 22]] if rise < 0 else [[-8, 10], [2, 18],
        [12, 26]]
    def takerSRFor(tOver):
        return ([[32, 22], [20, 16], [8, 8], [-4, 2]] if rise < 0 else [[-12, -6], [0, 6]] if long else [[-18, -6], [-6,
            6], [6, 16], [16, 22]]) if tOver else [[-12, 10], [0, 18], [10, 24]] if rise > 0 else [[-8, 10], [2, 18],
            [12, 26]]
    gPhis = [-a * DEG * sides[0] for a in [-42, -28, -14, 0, 14, 28]]
    tPhis = [math.pi + a * DEG * sides[1] for a in (ROUND_ABOUT if around else [-14, 2, 18, 34, 50, 66])]
    tilt = [0] if spill else [0, 10 if over else -7]
    def taker(held, *_):
        h = clamp(held.y + (-1 if held.y > lo + tall / 2 else 1) * min(0.11, tall * 0.44), lo + tall * 0.20,
            lo + tall * 0.86) if held and abs(held.y - ht) < minSep else ht
        r = rt if h == ht else girthAt(gig.prop, gig.at, h, rt)
        tOver = h > (held.y if held else hg)
        return makeRoundFamily(tak, h, r, tOver, tPhis, takerSRFor(tOver))
    return Obj(mid=V(gig.at.x, 0.5 * (hg + ht), gig.at.z), lifts=[-0.24, -0.16, -0.08, 0.0] if rise < 0 else [-0.12,
        -0.05, 0.02, 0.09], turns=[turnBy([0, 0, 1], (0.5 if long else 1) * a * DEG) for a in tilt], base=Q(),
        giver=lambda *_: makeRoundFamily(gig, hg, rg, over, gPhis, giverSR), taker=taker)

def dishRoles(opts):
    gig, tak, box, rise, sides, add, yaw, around = opts.gig, opts.tak, opts.box, opts.rise, opts.sides, opts.add, opts.yaw, opts.around
    rim = math.hypot(gig.at.x, gig.at.z)
    y = gig.at.y
    deep = y - box.min.y
    def grip(who, f, d, giver, rollDeg, *_):
        # The fingers carry the dish by its foot; what lies above their plane is in the way of every one of them.
        into = d.clone().negate()
        th = deep + 0.003
        h = add(who, merge(Obj(kind="dish", at=list_(mix([d, rim], [UP, y])), fingers=list_(f), palm=list_(palmOver(f,
            V(*UP), rollDeg * DEG, who.hand)), seat=[0.016, -0.050, 0.101] if giver else [0.006, -0.044, 0.092],
            solid=Obj(center=[0, y + 0.001 - th / 2, 0], axis=list_(into), normal=UP, size=[rim * 2.1, rim * 2.1, th])),
            Obj(digits=[1, 2], rest=FOLDED) if giver else Obj(), curl=40 if giver else 28, arch=14,
            thumb=Obj(to=list_(mix([d, rim * 0.96], [UP, y + 0.0025])), normal=UP), away=list_(mix([heading(yaw + 0.25
            * sides[1]), -1], [UP, 0.05]) if giver else mix([d, 1], [UP, -0.45])), leave=0.06))
        h._figure = who.figure
        return h
    def giver(*_):
        def fn(item):
            rollDeg, fy = take(item, 2)
            base = grip(gig, heading(yaw - 22 * DEG * sides[0]).setY(fy).normalize(),
                heading(yaw - 45 * DEG * sides[0]).negate(), True, rollDeg)
            return [rotateGripY(base, da * DEG * sides[0], Obj(moveAnchor=True)) for da in [-24, -12, 0, 12, 24]]
        return js_flat([fn(v) for v in ([[22, -0.44], [24, -0.34], [18, -0.22], [30, -0.10]] if rise < 0 else [[38,
            -0.06], [22, 0.04], [28, -0.14]])])
    def taker(*_):
        def fn(item):
            rollDeg, fy = take(item, 2)
            base = grip(tak, heading(yaw + math.pi + 34 * DEG * sides[1]).setY(fy).normalize(),
                heading(yaw + math.pi).negate(), False, rollDeg)
            return [rotateGripY(base, k * DEG * sides[1], Obj(moveAnchor=True)) for k in (ROUND_ABOUT if around
                else [-36, -20, -6, 8, 22, 36])]
        return js_flat([fn(v) for v in ([[10, 0.24], [20, 0.14], [12, 0.02]] if rise < 0 else [[10, -0.08], [22, 0.04],
            [16, -0.16]])])
    return Obj(mid=V(0, y, 0), lifts=[-0.16, -0.08, 0.0, 0.08] if rise < 0 else [-0.08, 0, 0.08], turns=[Q()], base=Q(),
        
# Giver at one side of the dish, taker opposite; gentle pitch & roll variations keep wrists straight.
giver=giver, taker=taker)

def sheetRoles(opts=undefined, *_):
    gig, tak, e, n, a, half, mid, sides, spill, rise, add, around, keepEdge, isBulky = fields(opts, gig=undefined,
        tak=undefined, e=undefined, n=undefined, a=undefined, half=undefined, mid=undefined, sides=undefined,
        spill=undefined, rise=undefined, add=undefined, around=undefined, keepEdge=False, isBulky=False)
    # Hold rectangular books, loaves, and flat slabs by their LONG edges (reaching across the SHORTER width)
    # so all four fingers extend past CoM and the thumb rests squarely on the top cover (unless a fixed
    # lay orientation explicitly targets authored grips on the other edge).
    swapLong = not keepEdge and half.e > half.a * 1.12 and half.a >= 0.032
    eW = a.clone() if swapLong else e.clone()
    aL = e.clone().negate() if swapLong else a.clone()
    halfW = half.a if swapLong else half.e
    halfL = half.e if swapLong else half.a
    isLoaf = Regex("Bread|Loaf|Baguette|Roll", "i").test(get(gig.prop, "name") or "") or isBulky or half.n >= 0.025
    slabW = max(0.06, 2 * halfW)
    slabL = max(0.08, 2 * halfL)
    sheetAxes = freeze_data(Obj(n=list_(n), e=list_(eW), a=list_(aL), halfN=half.n, halfW=halfW, halfL=halfL,
        isLoaf=isLoaf, isBulky=isBulky, midN=mid.dot(n)))

    def grip(who, u, w, hu, s, swing=undefined, roll=undefined, pitch=undefined):
        if pitch is undefined:
            pitch = 0
        f = mix([u, -math.cos(swing)], [w, math.sin(swing)], [n, pitch]).normalize()
        at = mix([mid, 1], [u, hu], [w, s])
        into = u.clone().negate()
        if isLoaf:
            # Cup thick soft loaves and bulky base rims cleanly from underneath so palm & four spread fingers cradle the base.
            # A rigid, flat-bottomed case needs clearance for the full depth of its walls.
            rigidBase = get(gig.prop.userData.info, "rigidBase") is True
            seatDepth = div(half.n, who.figure.scale) if rigidBase else min(0.022, half.n * 0.68)
            thickness = 2 * half.n if rigidBase else min(0.044, 2 * half.n)
            loafInset = min(0.042, max(0.024, hu * 0.65))
            cupNormal = mix([n, 0.74], [u, 0.67]).normalize()
            loafLat = V().crossVectors(into, n).normalize().multiplyScalar(-1 if who.hand else 1)
            h_2 = add(who, Obj(kind="sheet", at=list_(at), fingers=list_(f), palm=list_(palmOver(f, n, roll * 0.5 * DEG,
                who.hand)), seat=[0.004, -0.018 - seatDepth, 0.046], solid=Obj(center=list_(mix([at, 1], [into, hu])),
                axis=list_(into), normal=list_(n), size=[slabW, slabL, thickness]), curl=20, arch=14,
                thumb=Obj(to=list_(mix([at, 1], [into, loafInset], [n, min(0.022, half.n * 0.60)], [loafLat, 0.020])),
                normal=list_(cupNormal)), away=list_(mix([u, 1], [n, -0.18])), leave=0.11))
            h_2.sheetAxes = sheetAxes
            return h_2
        # Balanced book / flat-slab hold: bottom long edge nestled at the palm web, four spread fingers
        # reaching 50-62% across the width under the CoM, abducted thumb pad resting flush on the top cover.
        thickBook = half.n >= 0.012
        isGiver = who == gig
        fPitch = clamp(pitch - (0.38 if isGiver else 0.22), -0.48, -0.16 if isGiver else -0.08) if thickBook else pitch
        fUse = mix([u, -math.cos(swing)], [w, math.sin(swing)], [n, fPitch]).normalize()
        rollUse = max(14, roll * 0.9) if thickBook else roll * 0.7
        thumbInset = min(0.056, max(0.042, hu * 0.54)) if thickBook else min(0.030, max(0.016, hu * 0.42))
        clampedInset = min(thumbInset, max(0.014, hu * 0.85))
        thumbLatDir = V().crossVectors(into, n).normalize().multiplyScalar(-1 if who.hand else 1)
        thumbLat = 0.036 if thickBook else 0.018
        botAt = mix([at, 1], [n, -half.n])
        sheetSeatZ = 0.044 if thickBook else clamp(0.128 - hu, 0.046, 0.072)
        h = add(who, Obj(kind="sheet", at=list_(botAt), fingers=list_(fUse), palm=list_(palmOver(fUse, n, rollUse * DEG,
            who.hand)), seat=[0.004, -0.020, sheetSeatZ], solid=Obj(center=list_(mix([at, 1], [into, hu])),
            axis=list_(into), normal=list_(n), size=[slabW, slabL, 2 * half.n]), curl=6 if thickBook else 12, arch=8,
            thumb=Obj(to=list_(mix([at, 1], [into, clampedInset], [n, half.n], [thumbLatDir, thumbLat])),
            normal=list_(n)), away=list_(mix([u, 1], [n, -0.15])), leave=0.115, palmClear=0.0106 if thickBook
            else 0.0084))
        h.thick = thickBook
        h.sheetAxes = sheetAxes
        return h
    back = Q().setFromRotationMatrix(T.Matrix4().makeBasis(eW, n, V().crossVectors(eW, n))).invert()
    base = Q().setFromRotationMatrix(T.Matrix4().makeBasis(V(-1, 0, 0), V(0, 1, 0), V(0, 0, -1))).multiply(back)
    def outer(side, *_):
        return aL.clone().multiplyScalar(sign(aL.clone().applyQuaternion(base).z) * side)
    # Tilted 15-24 deg cleanly toward the receiver (level/gentle for bread loaves) with distinct hand angles, never mirrored.
    tilts = [0] if spill else [-18 * DEG, -10 * DEG, 0] if isLoaf else [-22 * DEG, -12 * DEG, 0,
        12 * DEG] if rise < 0 else [22 * DEG, 14 * DEG] if rise > 0 else [20 * DEG, 12 * DEG, 2 * DEG]
    turns = js_flat([[turnBy(UP, yaw * DEG * sides[0]).multiply(turnBy([0, 0, 1], p)).multiply(turnBy([1, 0, 0],
        0 if spill else 4 * DEG * sides[0])).multiply(base) for yaw in [6, 18, 32]] for p in tilts])
    minSep = min(0.075, max(0.032, max(halfW, halfL) * 0.65))
    def filterThumb(list_):
        if isLoaf:
            return list_
        good = [h for h in list_ if not h.thumbMiss or abs(h.thumbMiss.normalErr) <= 0.0020
            and h.thumbMiss.gap >= -0.0005 and h.thumbMiss.gap <= 0.0022]
        return good if len(good) else list_
    def giver(*_):
        def fn_2(item_2, idx):
            swing, roll, pit = take(item_2, 3)
            return grip(gig, eW, outer(sides[0]), halfW, (0.04 + 0.02 * rem(idx, 3)) * halfL, swing, roll, pit)
        return filterThumb(map_with(([[-0.24, 16, -0.10], [-0.14, 18, 0.0], [0.16, 20, 0.08], [0.28, 22, 0.14], [-0.18,
            18, 0.12], [0.20, 22, -0.04]] if isLoaf else [[-0.18, 16, -0.16], [0.0, 18, -0.06], [0.16, 20, 0.04],
            [-0.10, 20, 0.12], [0.12, 22, 0.18], [0.26, 24, 0.08]] if rise < 0 else [[-0.22, 16, -0.10], [-0.06, 18,
            0.0], [0.10, 20, 0.08], [0.24, 22, 0.18], [-0.12, 18, 0.20], [0.16, 22, -0.04]]), fn_2))
    def taker(held, *_):
        oppE = eW.clone().negate()
        oppW = outer(sides[1])
        baseEdges = [[oppE, oppW, halfW, halfL], [outer(1), eW, halfL, halfW], [outer(-1), eW, halfL,
            halfW]] if around else [[oppE, oppW, halfW, halfL]]
        bases = js_flat([[[u, w, hu, k * hl] for k in [0.22, 0.0, -0.22]] for u, w, hu, hl, *_ in baseEdges])
        def fn(item):
            u, w, hu, s = take(item, 4)
            return mix([mid, 1], [u, hu], [w, s]).distanceTo(held) > minSep
        filtered = filter_with(bases, fn)
        if not len(filtered):
            filtered = [sort(bases, lambda p, q: mix([mid, 1], [q[0], q[2]], [q[1], q[3]]).distanceTo(held) - mix([mid,
                1], [p[0], p[2]], [p[1], p[3]]).distanceTo(held))[0]]
        def fn_2(item):
            u, w, hu, s = take(item, 4)
            def fn_2(swing):
                def fn_6(item_6):
                    roll, pit = take(item_6, 2)
                    return grip(tak, u, w, hu, s, swing, roll, pit)
                return [fn_6(v) for v in ([[12, 0.0], [18, 0.12], [24, 0.22]] if rise < 0 else [[12, -0.04], [18, 0.10],
                    [24, 0.20]])]
            return js_flat([fn_2(v) for v in ([0.15, -0.25, 0.42] if around else [-0.42, -0.24, -0.06, 0.14, 0.36])])
        return filterThumb(js_flat([fn_2(v) for v in filtered]))
    return Obj(mid=mid, lifts=[-0.12, -0.04, 0.04, 0.10] if rise < 0 else [-0.12, -0.04, 0.04, 0.10], turns=turns,
        base=base, 
# Giver holds one long edge near its middle with elbow near body; fingers support CoM from below.
giver=giver, 
# Receiver takes the opposite free long edge at a distinct offset & angle (or adjacent side when `around` is set).
taker=taker)

def fitSmallRestFist(figure, halfE, halfA, halfN):
    """Fits a closed hand cleanly around a flat/compact small object without palm or finger penetration (<= 1 mm)."""
    s = figure.scale
    form = figure.arms[0].rig.form or HAND_FORM
    # Object lies across the palm: length along local X (2*halfE), width along local Z (2*halfA), thickness along Y (2*halfN).
    len_ = div(max(0.025, 2 * halfE), s)
    wid = div(max(0.008, 2 * halfA), s)
    thk = div(max(0.003, 2 * halfN), s)
    axis = [math.cos(8 * DEG), 0, math.sin(8 * DEG)]
    across = [-axis[2], 0, axis[0]]
    # Seat the slab centre so every corner of the slab sits clear of the palm surface (+1.8 mm margin).
    seat = [0, -0.026 - thk * 0.5, 0.078]
    gap = [0]
    for iter_ in range(8):
        least = math.inf
        for u in [-0.45, 0, 0.45]:
            for v in [-0.45, 0, 0.45]:
                pt = [seat[0] + axis[0] * u * len_ + across[0] * v * wid, seat[1] + thk * 0.5,
                    seat[2] + axis[2] * u * len_ + across[2] * v * wid]
                palmDistanceTo(form, OPEN_HAND, pt, 0, gap)
                if gap[0] < least:
                    least = gap[0]
        if least >= 0.0022:
            break
        seat[1] -= 0.0028 - least
    slab = graspSlab(Obj(center=[seat[0], seat[1], seat[2]], normal=[0, 1, 0], axis=axis, size=[len_, wid,
        thk + 0.0024]))
    fit = fitGrasp(slab, Obj(figure=figure, rest=OPEN_HAND, curl=34, arch=12, thumb="rest", thumbSeed=[10, 26, 12, 18]))
    j = Float64Array(fit.shape.joints)
    # Ensure every digit has positive clearance from the actual slab (zero sinking into the key).
    frame = createHandFrame(form)
    for d in range(5):
        for k in range(20):
            solveHandFrame(j, frame)
            if graspGap(frame, d, slab) >= 0.0008:
                break
            if d == 0:
                j[0] -= 1.5 * DEG
                j[1] += 1.5 * DEG
            else:
                j[4 * d] -= 2 * DEG
                j[4 * d + 2] -= 1.5 * DEG
            clampHandJoints(j)
    clearThumb(j, form)
    return Obj(joints=j, center=seat, axis=axis, slab=slab)

def smallRoles(opts=undefined, *_):
    gig, tak, e, n, half, mid, rise, sides, add = opts.gig, opts.tak, opts.e, opts.n, opts.half, opts.mid, opts.rise, opts.sides, opts.add
    # It hangs from thumb and fingertips over the open palm, is let down into it and lies flat across the palm without sinking in.
    f0 = V(0.95, -0.30, 0)
    palm0 = V(-0.30, -0.95, 0)
    held0 = handQuat(list_(f0), list_(palm0))
    fit = fitPinchGrasp(Obj(thickness=max(0.002, 2 * half.n), style="chuck", offset=0.002, figure=gig.figure))
    m = -1 if gig.hand else 1
    face = V(fit.object.normal[0] * m, fit.object.normal[1], fit.object.normal[2]).applyQuaternion(held0).normalize()
    plumb = Q().setFromUnitVectors(face, V(face.x, 0, face.z).normalize())
    top = V(0, 1, 0)
    f0.applyQuaternion(plumb)
    palm0.applyQuaternion(plumb)
    face.applyQuaternion(plumb)
    roll0 = Q().setFromAxisAngle(face, 34 * DEG * m * (1 if face.x > 0 else -1))
    f0.applyQuaternion(roll0)
    palm0.applyQuaternion(roll0)
    own = Q().setFromRotationMatrix(T.Matrix4().makeBasis(e, n, V().crossVectors(e, n))).invert()
    hang = Q().setFromRotationMatrix(T.Matrix4().makeBasis(top, face, V().crossVectors(top, face))).multiply(own)
    def place(k=undefined, *_):
        return list_(mix([mid, 1], [e, k]).applyQuaternion(hang))
    fist = fitSmallRestFist(tak.figure, half.e, half.a, half.n)
    inFist = [v - div(fist.axis[i] * half.e, tak.figure.scale) for i, v in enumerate(fist.center)]

    def giver(*_):
        # Pitch the pinch hand around the horizontal transverse axis so the hanging item stays plumb
        # while the wrist aligns with the forearm across both standing and seated meeting heights.
        pitchAxis = V().crossVectors(top, V(f0.x, 0, f0.z).normalize()).normalize()
        pitches = [-48, -36, -24, -12, 0, 12] if rise < 0 else [-16, -4, 8, 18]
        yaws = [-14, 0, 14]
        def fn(dp):
            def fn_2(dy):
                qPitch = Q().setFromAxisAngle(pitchAxis, dp * DEG)
                qYaw = turnBy(UP, dy * DEG * sides[0])
                f = f0.clone().applyQuaternion(qPitch).applyQuaternion(qYaw)
                p = palm0.clone().applyQuaternion(qPitch).applyQuaternion(qYaw)
                return add(gig, Obj(kind="small", at=place(half.e - 0.006), fingers=list_(f), palm=list_(p),
                    seat=fit.shape.contact, joints=fit.shape.joints, away=[-0.45, 0.8, 0], leave=0.05), hang)
            return [fn_2(v) for v in yaws]
        return js_flat([fn(v) for v in pitches])
    def taker(*_):
        pitches = [0.24, 0.12] if rise < 0 else [0.12, 0.0, 0.22]
        out = []
        for py in pitches:
            for i in range(18):
                d = heading(i * 20 * DEG)
                g = Obj(kind="small", at=place(-half.e), fingers=[d.x, py, d.z], palm=[0, 1, 0], seat=inFist,
                    joints=CUPPED, away=[-d.x * 0.6, -0.8, -d.z * 0.6], leave=0.05)
                hold = add(tak, g, hang)
                grown = handQuat(g.fingers, g.palm)
                over = V(fist.axis[0] * (-1 if tak.hand else 1), fist.axis[1], fist.axis[2]).applyQuaternion(grown)
                flat = V(0, 1, 0).addScaledVector(over, -over.y).normalize()
                lie = js_at(sort([Q().setFromRotationMatrix(T.Matrix4().makeBasis(over, flat.clone().multiplyScalar(k),
                    V().crossVectors(over, flat).multiplyScalar(k))).multiply(own) for k in [1, -1]], lambda p,
                    q: p.angleTo(hang) - q.angleTo(hang)), 0)
                rest = gripFrom(tak.figure, tak.hand, tak.prop, lie, merge(g, at=list_(mix([mid, 1], [e,
                    -half.e]).applyQuaternion(lie)), joints=fist.joints))
                out.append(assign(hold, Obj(rest=rest, lie=lie)))
        return out
    return Obj(mid=mix([mid, 1], [e, -half.e]), lifts=[-0.22, -0.14, -0.06, 0.02] if rise < 0 else [-0.12, -0.06, 0.0,
        0.06], base=hang, turns=[turnBy(UP, a * DEG * sides[0]).multiply(hang) for a in [6, 18, 32, 46]], giver=giver,
        taker=taker)

def rodRoles(opts):
    """Roles for a slender horizontal rod/tool (pen, cigar, drumstick, comb, remote): stands upright/slanted for clean shaft handover."""
    gig, tak, spill, rise, sides, add = opts.gig, opts.tak, opts.spill, opts.rise, opts.sides, opts.add
    shaft = gig.y.clone().normalize()
    upV = V(0, 1, 0)
    # Rotate the rod's shaft axis to vertical `+Y` so the two hands hold lower and upper shaft sections cleanly.
    stand = Q().setFromUnitVectors(shaft, upV)
    pG = gig.at.clone().applyQuaternion(stand)
    pT = tak.at.clone().applyQuaternion(stand)
    if pT.y < pG.y:
        # Flip 180 deg around horizontal axis so giver holds the lower end and taker takes the upper end.
        perp = V(1, 0, 0) if abs(shaft.x) < 0.8 else V(0, 0, 1)
        flipAxis = V().crossVectors(shaft, perp).normalize()
        stand.multiply(Q().setFromAxisAngle(flipAxis, math.pi))
        pG.copy(gig.at).applyQuaternion(stand)
        pT.copy(tak.at).applyQuaternion(stand)
    mid = gig.at.clone().add(tak.at).multiplyScalar(0.5)
    rG = clamp(gig.radius, 0.004, 0.032)
    rT = clamp(tak.radius, 0.004, 0.032)
    def makeRodFamily(who, pt, r, over, phis, slopeRolls):
        out = []
        for slopeDeg, rollDeg, *_ in slopeRolls:
            slope = slopeDeg * DEG
            roll = rollDeg * DEG
            basePhi = phis[0]
            f = mix([heading(basePhi), math.cos(slope)], [UP, math.sin(slope)])
            side = V().crossVectors(V(*UP), f).normalize().multiplyScalar(-1 if who.hand else 1)
            riseV = V(*UP).addScaledVector(f, -f.y).normalize()
            palm = mix([side, math.cos(roll)], [riseV, math.sin(roll)])
            base = add(who, Obj(kind="round", at=list_(pt), fingers=list_(f), palm=list_(palm), seat=[0, -0.024 - div(r,
                who.figure.scale), 0.086], solid=Obj(center=list_(pt), axis=UP, radius=r, half=0.16), digits=[1, 2, 3,
                4], curl=24, away=list_(mix([palm, -0.8], [f, -0.55], [UP, 0.1])), leave=0.075, wide=True), stand)
            base._figure = who.figure
            for phi in phis:
                out.append(rotateGripY(base, phi - basePhi, Obj(turn=stand)))
        return out
    gPhis = [-a * DEG * sides[0] for a in [-32, -16, 0, 16]]
    tPhis = [math.pi + a * DEG * sides[1] for a in [-12, 8, 28, 48]]
    gSR = [[-26, 4], [-12, 12], [0, 18]] if rise < 0 else [[-8, 10], [4, 18], [14, 24]]
    tSR = [[22, 16], [10, 10], [-2, 4]] if rise < 0 else [[-14, -4], [-2, 6], [10, 16]]
    tilts = [0] if spill else [0, -14, 12]
    return Obj(mid=mid, lifts=[-0.20, -0.12, -0.04] if rise < 0 else [-0.10, -0.02, 0.06], base=stand, turns=[turnBy([0,
        0, 1], a * DEG).multiply(stand) for a in tilts], giver=lambda *_: makeRodFamily(gig, pG, rG, False, gPhis, gSR),
        taker=lambda *_: makeRodFamily(tak, pT, rT, True, tPhis, tSR))

def passRoles(opts):
    """Hands for passing `prop`: `null` for a thing that offers only its own two handles. Otherwise the ways to turn it
    in the axes of the pass, how it stands at rest (`base`), the point the hands meet round (`mid`) and the grips of both,
    `taker(held)` clear of the point where the giver holds it. `yaw` is how far a round thing already stands turned,
    `around` asks for the taker's hand from every side. `rise` is 1 when it goes up to a standing person.
    """
    prop, box, giver, taker, spill, rise, yaw, around, keepEdge = fields(opts, prop=undefined, box=undefined,
        giver=undefined, taker=undefined, spill=False, rise=0, yaw=0, around=False, keepEdge=False)
    own = merge(Obj(prop=prop), giver, anchorIn(prop, giver.frame))
    other = merge(Obj(prop=prop), taker, anchorIn(prop, taker.frame))
    size = box.getSize(V()).multiply(prop.scale)
    def wide(v):
        return abs(size.x * v.x) + abs(size.y * v.y) + abs(size.z * v.z)
    bounds = Obj(min=box.min.clone().multiply(prop.scale), max=box.max.clone().multiply(prop.scale))
    sides = [-1 if giver.hand else 1, 1 if taker.hand else -1]
    def add(who=undefined, g=undefined, turn=undefined, *_):
        if turn is undefined:
            turn = Q()
        return gripFrom(who.figure, who.hand, prop, turn, g)
    common = Obj(gig=own, tak=other, box=bounds, spill=spill, sides=sides, rise=rise, add=add, yaw=yaw, around=around,
        keepEdge=keepEdge)
    if own.pose == "book_hold" or own.pose == "pinch":
        e = own.z
        a = own.y
        n = V().crossVectors(a, e).normalize()
        if wide(a) < wide(n) and abs(a.y) > 0.9:
            return merge(Obj(kind="dish"), dishRoles(common))
        if n.y < -0.01:
            n.negate()
        scaleN = math.hypot(prop.scale.x * n.x, prop.scale.y * n.y, prop.scale.z * n.z)
        thickN = wide(n)
        isBulky = thickN > 0.085
        half = Obj(e=wide(e) / 2, a=wide(a) / 2, n=max(own.radius * scaleN if isBulky else thickN / 2, 0.0008))
        mid = own.at.clone().addScaledVector(e, -half.e)
        mid.addScaledVector(a, bounds.min.clone().add(bounds.max).multiplyScalar(0.5).sub(mid).dot(a))
        kind = "small" if not spill and max(wide(e), wide(a)) < 0.14 else "sheet"
        return merge(Obj(kind=kind), (smallRoles if kind == "small" else sheetRoles)(merge(common, e=e, n=n, a=a,
            half=half, mid=mid, isBulky=isBulky)))
    if own.y.y ** 2 > 0.9 and other.y.y ** 2 > 0.9 and math.hypot(own.at.x - other.at.x,
            own.at.z - other.at.z) < 0.02 and own.radius < 0.06:
        return merge(Obj(kind="round"), roundRoles(common))
    if abs(own.y.dot(other.y)) > 0.92 and own.at.distanceTo(other.at) >= 0.035 and own.radius < 0.036 and other.radius < 0.036:
        diff = other.at.clone().sub(own.at)
        along = abs(diff.dot(own.y))
        if along > 0.85 * diff.length():
            return merge(Obj(kind="round"), rodRoles(common))
    return None

