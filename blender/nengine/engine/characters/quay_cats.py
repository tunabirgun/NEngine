# SPDX-License-Identifier: MIT
# Translated from src/characters/quay_cats.js. Do not edit.
"""Absolute seconds, metres in the waterfront bank's local frame."""
import math
from ..js import (Obj, RangeError, assign, default, div, fields, find_with, fold, from_end, iround, is_finite, merge,
    nil, pairs, put, take, truthy, undefined)
from ..core import three as T
from ..core.math import (glide, hash01, held, lerp, tau, wrapAngle)
from .motions import rootPoint
from .pets import (blendPetPose, createCat, planPetWalk, posePetCurlSleep, posePetIdle, posePetSit, posePetStretch)

coping = 0.0875

# The common seated pose plants the front paws and tucks the rear pair.
settle = posePetSit

def bow(cat, root=undefined, t=undefined):
    p = posePetStretch(cat, root, 0.67 * held(0.32, 3.72, 1.16, t))
    # Reach one paw at a time, then step back under the rising chest.
    for i in range(2, 4):
        side = -1 if i == 2 else 1
        reach = held(0.63 + side * 0.18, 3.44 - side * 0.18, 0.36, t)
        lift = 0.022 * math.sin(math.pi * reach)
        foot = p.feet[i]
        foot.pos = rootPoint(root, side * cat.dims.shoulderX, lift, cat.dims.bodyLen * (0.5 + 0.32 * reach))
        foot.planted = lift < 1e-8
        foot.contact = 1 if foot.planted else 0
    return p

def promenade(cat, fps, *_):
    walk = planCatWalk(cat, Obj(fps=fps, startFrame=4.2 * fps, endFrame=17.8 * fps, liftRatio=0.112, waypoints=[[-46.78,
        coping, -0.696], [-40.86, coping, -0.696]]))
    start = walk.startPose().root
    end = walk.endPose().root
    def fn(t, *_):
        sit = glide(18.45, 19.87, t)
        base = bow(cat, start, t) if t < 4.2 else walk.pose(t * fps) if t < 17.8 else settle(cat, end, sit)
        p = posePetIdle(cat, base, "calm", t, Obj(amp=0.3, gazeStabilize=0))
        # Look down at the water, then turn toward a sound over the left shoulder.
        glance = held(18.1, 24.8, 1.35, t) + held(39, 46, 1.2, t)
        turn = held(29, 32.4, 0.69, t) + held(51.4, 56, 0.86, t)
        p.neck.yaw += 0.45 * turn - 0.5 * glance
        p.head.yaw += 0.61 * turn - 0.73 * glance
        p.head.pitch += 0.31 * glance - 0.13 * turn
        p.ears.left.yaw += 0.42 * turn
        p.tail[2].pitch += 0.43 * held(4.1, 17.6, 1.7, t)
        if t > 4.2 and t < 17.8:
            strideTail(p, walk, t * fps, 0.35)
        swingTail(cat, p, t, Obj(sweep=0.85 * sit, flick=lerp(0.25, 0.75, sit), slot=6.3, span=3.3))
        cat.applyPose(p)
    return fn

def watch(cat, bank=undefined, t=undefined, *_):
    root = Obj(x=-31.16, y=coping, z=-0.32, yaw=-0.4)
    sit = held(5.4, 32.2, 1.36, t) + glide(46.3, 47.76, t)
    base = settle(cat, root, sit)
    # Follow the western orbit in quay_gulls with a short visual response delay.
    a = 0.55 * (t - 0.13) + 2.1
    target = [-43.5 + 9.2 * math.cos(a), 10.8 + 2.1 * math.sin(0.79 * a + 2.1) - bank.position.y, 35 + 19 * math.sin(a)]
    focus = posePetIdle(cat, base, "alert", t, Obj(amp=0.42, lookAt=target))
    pause = held(11.3, 17.2, 0.94, t) + held(31.4, 38, 1.28, t) + held(49, 55, 0.87, t)
    p = blendPetPose(focus, posePetIdle(cat, base, "calm", t, Obj(amp=0.25, lookAt=[-29.1, -0.7, 1.85])), pause)
    p.head.roll += 0.14 * held(12.8, 15, 0.48, t)
    # Short, quick beats of the tip while a gull holds its attention.
    p.tail[2].yaw += 0.34 * math.sin(6.4 * t) * held(32.2, 34.3, 0.43, t)
    swingTail(cat, p, t, Obj(sweep=0.7 * sit, flick=1, slot=4.6, span=2.3))
    cat.applyPose(p)

britishWashes = [Obj({"from": 3, "to": 10.8, "side": -1, "wipes": [6.4, 7.7]}), Obj({"from": 25.7, "to": 32, "side": 1,
    "wipes": [28.9]}), Obj({"from": 43, "to": 51, "side": -1, "wipes": [46, 47.3, 48.5]})]

def wash(cat, t, drowse):
    root = Obj(x=5.25, y=0, z=-16.3, yaw=-0.67)
    bout = from_end(britishWashes, -1) if nil(got := next((w for w in britishWashes if t < w.to + 1),
        undefined)) else got
    busy = held(bout["from"] - 0.6, bout.to + 0.6, 1.1, t)
    p = seated(cat, root, 1, t, "sleepy", Obj(amp=0.42, gazeStabilize=0), Obj(sweep=0.6 * (1 - 0.85 * busy) * (1 - 0.7
        * drowse), flick=0.8 * (1 - 0.6 * busy), slot=7.4, span=3.7))
    p.neck.pitch += 0.32 * drowse
    p.head.pitch += 0.21 * drowse
    p.ears.right.roll += 0.22 * drowse
    p.ears.left.roll -= 0.22 * drowse
    washFace(cat, p, t, bout)

def createQuayCats(K, bank, opts=undefined):
    opts = default(opts, Obj())
    fps = opts.fps
    if fps is undefined:
        fps = 60
    if not is_finite(fps) or fps <= 0:
        raise RangeError("Expected positive finite fps")
    angora = createCat(K, bank, Obj(variant="turkish_angora", name="İpek"))
    van = createCat(K, bank, Obj(variant="turkish_van", name="Tarçın"))
    british = createCat(K, bank, Obj(variant="british_shorthair", name="Duman"))
    cats = [angora, van, british]
    stroll = promenade(angora, fps)

    def update(t=undefined, *_):
        if not is_finite(t):
            raise RangeError("Expected finite time in seconds")
        drowse = held(13, 24, 3.2, t) + glide(53, 59, t)
        stroll(t)
        watch(van, bank, t)
        wash(british, t, drowse)

    update(0)
    return Obj(cats=cats, update=update)

def planCatWalk(cat, options):
    """A cat's stride is longer than the walk planner's default reach allows."""
    reach = merge(cat, dims=merge(cat.dims, legReach=1.5 * cat.dims.legReach))
    plan = planPetWalk(reach, merge(Obj(cruise=0.16), options))
    pawLen = cat.dims.pawLen
    def pose(frame=undefined, *_):
        p = plan.pose(frame)
        for i, f in pairs(p.feet):
            def fn(item):
                a, b = take(item, 2)
                return frame > a and frame < b
            swing = find_with(plan.windows[i], fn)
            if not truthy(swing):
                continue
            # The heel peels off first and the toes leave last. The paw levels out
            # and lands on the pads with the toes slightly raised.
            v = div(frame - swing[0], swing[1] - swing[0])
            rise = max(0, f.pos[1] - p.root.y)
            def bend(most=undefined, length=undefined, *_):
                return math.asin(div(most * rise, rise + most * length))
            f.pitch = bend(0.62, 0.6 * pawLen) * (1 - glide(0.24, 0.63, v)) - bend(0.17, 0.4 * pawLen) * glide(0.55,
                0.86, v)
        return p
    return merge(plan, pose=pose)

def spell(cat, t, slot, span, salt, chance=0.72):
    """One slow movement in some stretches of time and rest in the others."""
    n = math.floor(div(t, slot))
    key = 31 * n + salt
    if hash01(cat.name, key) > chance:
        return 0
    u = div(t - n * slot - (slot - span) * hash01(cat.name, key + 401), span)
    return (0.6 + 0.4 * hash01(cat.name, key + 877)) * glide(0, 0.44, u) * (1 - glide(0.53, 1, u))

def strideTail(p, plan, frame, amount=1):
    """The tail swings against the hips once in every stride."""
    u = div(frame - plan.startFrame, plan.endFrame - plan.startFrame)
    for i in range(3):
        p.tail[i].yaw += amount * (0.11 + 0.075 * i) * held(0, 1, 0.16, u) * math.sin(tau * u * (plan.numCycles + 1)
            - 0.4 - 0.75 * i)

def swingTail(cat, p, t, opts=undefined):
    """Sweeps start at the root and run out along the tail. Flicks stay in the tip."""
    sweep, flick, slot, span = fields(opts, sweep=0, flick=0, slot=5.7, span=2.9)
    for i, width in enumerate([0.37, 0.53, 0.61]):
        p.tail[i].yaw -= width * sweep * spell(cat, t - 0.17 * i, slot, span, 7)
    tip = flick * spell(cat, t, 0.71 * slot, 0.44 * span, 53) * math.sin(1.62 * tau * t)
    p.tail[1].yaw += 0.09 * tip
    p.tail[2].yaw += 0.41 * tip

def seated(cat, root, u, t, preset, options, tail):
    """Seated idle. The tail has its own rhythm, separate from the breathing."""
    base = posePetSit(cat, root, u)
    p = posePetIdle(cat, base, preset, t, options)
    p.tail = base.tail
    sway = u * math.sin(0.39 * t + tau * hash01(cat.name, 5))
    p.body.dx += 0.004 * sway
    p.body.roll += 0.011 * sway
    swingTail(cat, p, t, tail)
    return p

def headSkin(cat, turn, y):
    """Point and outward normal on the furred head, in the head's own frame."""
    r = 1.12 * cat.spec.headR
    s = math.sin(turn)
    c = math.cos(turn)
    # Below the nose the drawn muzzle runs back to the chin in a straight line.
    z = lerp(0.035 + 1.09 * (1 - 0.55 * (y + 0.1) ** 2) * c, 1.27 + 0.45 * y, glide(0.71, 1, c))
    return Obj(point=T.Vector3(1.03 * (1 - 0.58 * (y - 0.05) ** 2) * s, y, z).multiplyScalar(r), normal=T.Vector3(s,
        0.9 * y, c).normalize())

def stroke(u, *_):
    return glide(0, 0.5, u) * (1 - glide(0.54, 1.18, u))

def washFace(cat, p, t, opts):
    """Wash the face with one forepaw. The tongue passes over the raised paw, then
    the paw draws forward over the cheek. `wipes` holds the start of each pass.
    """
    from_ = opts["from"]
    to = opts.to
    side = opts.side
    wipes = opts.wipes
    lift = held(from_, to, 1.05, t)
    lean = held(from_ - 0.42, to + 0.47, 0.9, t)
    wipe = fold(wipes, lambda sum, at: sum + stroke(t - at), 0)
    lick = lift * max(0, 1 - 1.6 * wipe) * math.sin(tau * 1.69 * t + 0.38 * math.sin(2.4 * t))
    p.body.dx -= side * 0.014 * lean
    p.neck.yaw += side * 0.13 * lift
    p.head.yaw += side * 0.1 * lift
    p.neck.pitch += 0.38 * lift + 0.035 * lick
    p.head.pitch += 0.27 * lift + 0.13 * wipe + 0.06 * lick
    p.head.roll -= side * (0.07 * lift + 0.21 * wipe)
    p.ears["right" if side < 0 else "left"].pitch -= 0.23 * wipe
    # The tail reaches out a little as a prop while three paws carry the weight.
    p.tail[0].yaw -= 0.16 * lean
    p.tail[1].yaw -= 0.27 * lean
    cat.applyPose(p)
    if not lift:
        return

    src = cat.dims
    pawH, pawR, pawLen = src.pawH, src.pawR, src.pawLen
    parent = cat.root.parent
    # The head nods and the paw stays, so the contact slides along the fur.
    src_2 = headSkin(cat, side * 1.17 * wipe, lerp(-0.35, 0.18, wipe) + 0.055 * lick)
    point, normal = src_2.point, src_2.normal
    forward = cat.stagePoint(cat.head).negate().add(parent.worldToLocal(cat.head.localToWorld(T.Vector3(0, 0, 1))))
    tip = parent.worldToLocal(cat.head.localToWorld(point.addScaledVector(normal, 0.001 + 0.021 * wipe * (1 - wipe))))
    # The tongue meets the top of the paw. The cheek meets the inside of the paw.
    # The wrist turns with the muzzle, which also looks about while washing.
    pitch = lerp(-1.02, -1.24, wipe)
    foot = p.feet[2 if side < 0 else 3]
    turn = wrapAngle(math.atan2(forward.x, forward.z) - p.root.yaw) * (1 - wipe)
    pad = T.Vector3(-side * pawR * wipe, pawH * lerp(1.25, 0.7, wipe), pawLen * lerp(0.33, 0.35,
        wipe)).applyEuler(T.Euler(pitch, p.root.yaw + turn, 0, "YXZ"))
    for i, v in pairs(tip.sub(pad).toArray()):
        put(foot.pos, i, lerp(foot.pos[i], v, lift))
    foot.pitch = pitch * lift
    foot.yaw = p.root.yaw + turn * lift
    foot.planted = False
    foot.contact = 0
    cat.applyPose(p)

def terraceTabby(cat):
    root = Obj(x=-13.61, y=0, z=-13.638, yaw=math.pi)
    washes = [Obj({"from": 4.7, "to": 16.6, "side": 1, "wipes": [8.1, 9.36, 10.6, 13.2, 14.4]}), Obj({"from": 37.1,
        "to": 47.9, "side": -1, "wipes": [40.7, 41.9, 44.8, 46.02]})]
    def fn(t=undefined, *_):
        wash = washes[0 if t < 27 else 1]
        busy = held(wash["from"] - 0.6, wash.to + 0.6, 1.1, t)
        p = seated(cat, root, 1, t, "calm", Obj(amp=lerp(0.9, 0.22, busy)), Obj(sweep=1 - 0.85 * busy,
            flick=1 - 0.7 * busy))
        washFace(cat, p, t, wash)
    return fn

def terraceGinger(cat, fps):
    corner = [-30.19, -13.22]
    first = planCatWalk(cat, Obj(fps=fps, startFrame=iround(18 * fps), endFrame=iround(25.6 * fps), waypoints=[[-34.14,
        -12.39], [-32.45, -12.81], corner]))
    second = planCatWalk(cat, Obj(fps=fps, startFrame=iround(28.6 * fps), endFrame=iround(33.6 * fps),
        startYaw=first.endPose().root.yaw, waypoints=[corner, [-28.05, -13.46]]))
    start = first.startPose().root
    nest = second.endPose().root
    wash = Obj({"from": 43.4, "to": 54.6, "side": 1, "wipes": [46.9, 48.1, 49.34, 52.3]})
    def fn(t=undefined, *_):
        frame = t * fps
        walking = frame > first.startFrame and frame < second.endFrame
        if not walking:
            waiting = frame <= first.startFrame
            sit = 1 - glide(16.1, 17.6, t) if waiting else glide(34, 35.4, t)
            busy = held(wash["from"] - 0.6, wash.to + 0.6, 1.1, t)
            # Look up at whoever is talking about it, first one woman, then the other.
            heard = held(35.3, 41.4, 0.9, t)
            other = glide(37.9, 38.8, t)
            root = start if waiting else nest
            tail = Obj(sweep=sit * (1 - 0.85 * busy), flick=1 - 0.7 * busy, slot=5.1)
            calm = seated(cat, root, sit, t, "alert", Obj(amp=lerp(0.7, 0.2, busy)), tail)
            p_2 = blendPetPose(calm, seated(cat, root, sit, t, "alert", Obj(amp=0.7, lookAt=[lerp(-28.66, -27.78,
                other), 1.46, lerp(-12.65, -12.29, other)]), tail), heard) if heard else calm
            if not waiting:
                raiseTail(p_2, 1 - glide(33.7, 34.9, t))
            washFace(cat, p_2, t, wash)
            return
        plan = first if frame < second.startFrame else second
        step = plan.pose(min(frame, plan.endFrame))
        base = cat.restPose(step.root)
        # Keep the standing rhythm at either end of the walk. Crossfade the
        # two tip gestures, since changing a slot mid-flick would reset its phase.
        moving = held(div(first.startFrame, fps), div(second.endFrame, fps), 0.39, t)
        p = posePetIdle(cat, step, "alert", t, Obj(amp=lerp(0.7, 0.5, moving)))
        # The fishmonger calls. It stops, listens, smells the ground and goes on.
        listen = held(25.3, 27.2, 0.62, t)
        sniff = held(26.7, 28.7, 0.71, t)
        p.neck.yaw += 0.16 * listen
        p.head.yaw += 0.2 * listen
        p.neck.pitch += 0.9 * sniff - 0.12 * listen
        p.head.pitch += (0.37 + 0.022 * math.sin(tau * 3.3 * t)) * sniff
        p.head.yaw += 0.13 * sniff * math.sin(2.9 * t)
        p.body.pitch += 0.29 * sniff
        p.ears.left.pitch += 0.12 * listen
        p.ears.right.pitch += 0.12 * listen

        p.tail = base.tail
        strideTail(p, plan, frame)
        swingTail(cat, p, t, Obj(flick=0.8 * moving))
        if moving < 1:
            swingTail(cat, p, t, Obj(flick=1 - moving, slot=5.1))
        raiseTail(p, 0.34 * glide(18, 19.4, t) * (1 - glide(26.6, 27.5, t)) + glide(28.5, 30.1, t))
        cat.applyPose(p)
    return fn

def raiseTail(p, up):
    """Upright with a hooked tip, as a cat comes up to people it knows."""
    p.tail[0].pitch += 0.78 * up
    p.tail[1].pitch += 0.17 * up
    p.tail[2].pitch -= 0.52 * up

def terraceSleeper(cat):
    root = Obj(x=-36.14, y=0, z=-16.67, yaw=0.44)
    def fn(t=undefined, *_):
        p = posePetCurlSleep(cat, root, t)
        p.ears = posePetIdle(cat, p, "sleepy", t, Obj(amp=0.6)).ears
        # Chin down beside the forepaw, tail laid along the ground round the haunch.
        stir = held(26.1, 30.7, 1.4, t)
        assign(p.neck, Obj(pitch=1.2, yaw=0.65))
        assign(p.head, Obj(pitch=-0.4, yaw=0.65, roll=-0.25))
        for i, (pitch, yaw, *_) in enumerate([[-0.829, -0.645], [-0.265, -1.349], [-0.369, -0.769]]):
            assign(p.tail[i], Obj(pitch=pitch, yaw=yaw))
        # It half wakes at the fishmonger's call and lies down again.
        p.neck.pitch -= 0.52 * stir
        p.head.pitch -= 0.12 * stir
        p.head.roll += 0.1 * stir
        # Only the end of the tail moves, slowly and rarely.
        tip = spell(cat, t, 8.7, 3.4, 53, 0.8)
        p.tail[1].yaw += 0.07 * tip
        p.tail[2].yaw += 0.36 * tip
        cat.applyPose(p)
    return fn

def restaurantCatMotions(tabby, ginger, black, fps=undefined):
    """Three cats of the restaurant terrace. Returns an update for each, in this order."""
    if fps is undefined:
        fps = 60
    if not is_finite(fps) or fps <= 0:
        raise RangeError("Expected positive finite fps")
    return [terraceTabby(tabby), terraceGinger(ginger, fps), terraceSleeper(black)]

