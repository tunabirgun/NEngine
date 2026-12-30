# SPDX-License-Identifier: MIT
# Translated from src/characters/stick_handling.js. Do not edit.
"""NEngine Stick, Cane & Staff Choreography

Two groups of controllers. The first handles a stick on the spot: standing with a cane, leaning
on a staff, fetching and returning it, hooking, tucking, tapping, pointing, sitting down and
getting up with it. The second, `planStickWalk`, lays a stick over any walk plan of the engine.

The overlay reads only public plan data (`pose`, `footholds`, `windows`, `startFrame`,
`endFrame`, `curve`) and never changes the steps. Each plant is a fixed point on the floor. While
it holds, the stick turns about that point and the hand rides on the handle, so the ferrule
cannot slide; between plants the tip is lifted and swung to the next point.

Clinical facts behind the support gait: the cane goes in the hand opposite the weak leg and is
planted with it, once per stride (Bradley & Hernandez 2011); it stays down for 40 to 47% of the
stride (Sprint et al. 2016), up to 60% in slow walkers on film; it stands about 0.31 m to the
side (Kawase et al. 2024) and carries 11 to 22% of body weight in trained users. Rhythms of
dress sticks and long staffs have no measured source and are design values.
"""
import math
from ..js import (Obj, RangeError, assign, at as js_at, default, div, fields, fold, freeze_data, get, includes, irange,
    is_finite, is_integer, join, keys as js_keys, length, map_with, merge, nil, put as js_put, rem, text, truthy,
    undefined)
from ..core import three as T
from ..core.math import clamp, lerp, DEG
from ..kinematics.springs import minJerk
from ..library.anchors import anchorsOf
from ..library.sticks import fitStickLength
from .figures import resolveHandShape
from .hand_model import handShapeFromJoints
from .pose_schema import createPoseBuffer
from .motions import poseSitStand, setStageTransform
from .prop_choreography import (armAngles, baseKey, copyPose, createBodyFrames, createHold, createScore,
    definePropController, easiestKey, evalBodyFrames, leanToReach, placeKey, poseKey, rootSpace, wristStrain)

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
UP = V(0, 1, 0)
PI = math.pi

STICK_REFERENCES = freeze_data(Obj(BRADLEY2011="Bradley, S. M. & Hernandez, C. R. (2011), Geriatric assistive devices, American Family Physician",
    KUMAR1995="Kumar, R. et al. (1995), Methods for estimating the proper length of a cane",
    SPRINT2016="Sprint, G., Cook, D. & Weeks, D. (2016), Assessment of lower limb and cane movement with wearable inertial sensors",
    KAWASE2024="Kawase, K. et al. (2024), Upper limb joint mechanics with increased cane dependence",
    CHOI2020="Choi, E. P. et al. (2020), Muscle activation and weight support by type of cane-supported gait",
    PELLEGRINI2018="Pellegrini, B. et al. (2018), Muscular and metabolic responses to Nordic walking techniques"))

# Ranges checked by `auditStickWalk`. Shares are of one stride of the paired leg.
STICK_LIMITS = freeze_data(Obj(slip=0.001,  # m while planted
floor=0.0005,  # m the tip may sink
legClearance=0.01,  # m between shaft and trousers
sync=1,  # frames between a support plant and its footfall
stance=freeze_data([0.4, 0.62]), lean=26 * DEG, elbow=freeze_data([10 * DEG, 48 * DEG]),  # support cane, while loaded
lateral=freeze_data([0.2, 0.42]),  # m from the midline at 1.72 m
))

def stickOf(stick, name):
    info = get(get(stick, "userData"), "info")

    if get(info, "kind") != "stick":
        raise RangeError(f"{text(name)}: expected a stick from createStick")

    return info

def holdStick(figure, hand, stick, grip=undefined, opts=undefined, *_):
    """Hold on one of a stick's grips: `'handle'` for bars, knobs and poles, `'high'`, `'mid'`, `'low'`
    or `'balance'` on a shaft. On a bar the hand may roll about the handle; `spin` sets how far.
    """
    if grip is undefined:
        grip = "handle"
    if opts is undefined:
        opts = Obj()
    info = stickOf(stick, "holdStick")
    names = [g.name for g in anchorsOf(stick).grips]
    name = grip if includes(names, grip) else "high" if grip == "handle" else grip
    knob = name == "handle" and info.handleKind == "knob"
    bar = name == "handle" and info.handleKind == "bar"
    return createHold(figure, hand, stick, name, merge(Obj(sphere=knob, tilt=24 if bar else 12), opts))

_x = V()
_y = V()
_z = V()
_basis = T.Matrix4()

# Stick orientation from the direction tip-to-handle and the heading of its front.
def stickQuat(axis, heading, out=undefined):
    if out is undefined:
        out = Q()
    y = _y.copy(axis).normalize()
    x = _x.copy(heading).addScaledVector(y, -heading.dot(y)).normalize()
    z = _z.crossVectors(x, y)
    return out.setFromRotationMatrix(_basis.makeBasis(x, y, z))

# Spin of a hand about a bar or shaft that suits several stick poses `[{ position, quaternion }]`.
def settleSpin(figure, base, hold, places, opts=undefined):
    range_, step, prefer = fields(opts, range=[-1.1, 1.1], step=0.12, prefer=None)
    spins = []
    a = range_[0]
    while a <= range_[1] + 1e-9:
        spins.append(-a if hold.hand else a)
        a += step
    best = None
    for spin in spins:
        hold.setSpin(spin)
        cost = prefer(spin) if prefer else 0
        for p in places:
            cost += easiestKey(figure, base, hold.hand, [placeKey(hold, p.position, p.quaternion)]).strain
        if not best or cost < best.cost:
            best = Obj(cost=cost, spin=spin)
    hold.setSpin(best.spin)
    return hold

def placeAt(tip, axis, heading, *_):
    return freeze_data(Obj(position=tip.clone(), quaternion=stickQuat(axis, heading)))

def easy(figure, base, hold, place):
    return easiestKey(figure, base, hold.hand, [placeKey(hold, place.position, place.quaternion)])

def standingPlace(figure, base, hand, stick, opts=undefined, *_):
    """Where a stick stands when its owner stands with it: tip beside the foot, shaft close to plumb."""
    out, ahead, lean = fields(opts, out=None, ahead=None, lean=None)
    info = stickOf(stick, "standingPlace")
    s = figure.dims.scale
    sp = rootSpace(base, hand)
    use = info.use
    long = length(info) > 1.25
    lateral = (0.33 if long else 0.32 if use == "dress" else 0.285) if nil(out) else out
    front = (0.2 if long else 0.22 if use == "dress" else 0.1) if nil(ahead) else ahead
    tip = sp.point(lateral * s, 0, front * s)
    tilt = (-0.03 if long else -0.06 if use == "dress" else -0.045) if nil(lean) else lean
    axis = V(*sp.dir(tilt, 1, -0.02)).normalize()
    return placeAt(tip, axis, V(*sp.dir(0, 0, 1)))

def stander(figure, base, opts, name):
    hand = default(opts.hand, 0)
    stick = opts.stick
    info = stickOf(stick, name)
    if hand != 0 and hand != 1:
        raise RangeError(f"{text(name)}: hand must be 0 or 1")
    place = standingPlace(figure, base, hand, stick, opts) if nil(opts.place) else opts.place
    hold = settleSpin(figure, base, holdStick(figure, hand, stick, default(opts.grip, "handle")), [place],
        Obj(prefer=lambda a, *_: 0.15 * a * a))
    return Obj(hand=hand, stick=stick, info=info, place=place, hold=hold, key=easy(figure, base, hold, place),
        s=figure.dims.scale, sp=rootSpace(base, hand))

def fromStand(w):
    from_ = [None, None]
    js_put(from_, w.hand, w.key)
    return from_

# ── Standing ─────────────────────────────────────────────────────────────────
def planCaneStand(figure=undefined, base=undefined, opts=undefined, *_):
    """Stands with a cane taking part of the weight: the pelvis settles toward it, away from the weak
    leg, and drifts back. The tip stays put. `load` is the share of body weight, 0 to 0.25.
    """
    if opts is undefined:
        opts = Obj()
    w = stander(figure, base, opts, "planCaneStand")
    duration = default(opts.duration, 12)
    load = clamp(default(opts.load, 0.15), 0, 0.25) / 0.15
    side = 1 if w.hand else -1
    s = w.s
    if not duration >= 4:
        raise RangeError("planCaneStand: duration must be at least 4 s")
    score = createScore(figure, base, Obj({"from": fromStand(w)}))
    score.prop(w.stick, 0, Obj(hold=w.hold))
    score.wait(w.hand, duration)
    shift = 0.026 * s * load
    t1 = 0.3
    on = 1.7
    back = max(on + t1 + 0.4, duration - 2)
    for name, v in [["hips.dx", side * shift], ["hips.dy", -0.007 * s * load], ["hips.roll", side * 0.022 * load],
            ["spine.roll", -side * 0.017 * load], ["spine.pitch", 0.03 * load], ["head.roll", -side * 0.006 * load]]:
        score.body(name, v, t1, t1 + on)
        if back - t1 - on > 2.4:
            score.body(name, v * 0.72, t1 + on + 0.5, min(back - 0.2, t1 + on + 3.4))
        score.body(name, 0, back, duration - 0.1)
    score.body("head.yaw", -side * 0.22, duration * 0.35, duration * 0.35 + 0.9)
    score.body("head.yaw", 0, duration * 0.7, duration * 0.7 + 0.9)
    return score.finish("poseCaneStand", Obj(duration=duration, info=merge(w)))

def planStaffLean(figure=undefined, base=undefined, opts=undefined, *_):
    """Leans on a long staff planted in front, with one hand high or with both hands stacked. The
    pelvis moves toward it, the trunk gives a little and one knee eases.
    """
    if opts is undefined:
        opts = Obj()
    hand = default(opts.hand, 0)
    stick = opts.stick
    info = stickOf(stick, "planStaffLean")
    both = default(opts.both, True)
    duration = default(opts.duration, 12)
    s = figure.dims.scale
    sp = rootSpace(base, hand)
    side = 1 if hand else -1
    if not length(info) > 1.05:
        raise RangeError("planStaffLean: a staff of at least 1.05 m is required")
    place = placeAt(sp.point((0.05 if both else 0.2) * s, 0, 0.37 * s), V(*sp.dir(0 if both else -0.05, 1,
        -0.085)).normalize(), V(*sp.dir(0, 0, 1))) if nil(opts.place) else opts.place
    # Hands go near the breastbone whatever the length of the staff.
    reach = base.hips.dy + (0.33 if both else 0.36) * s
    def at(y=undefined, *_):
        return clamp(div(y, length(info)), 0.3, 0.94)
    names = [g for g in anchorsOf(stick).grips if g.name != "handle"]
    def near(y, *_):
        return fold(names, lambda a, g: g if abs(div(g.node.position.y, length(info))
            - at(y)) < abs(div(a.node.position.y, length(info)) - at(y)) else a)
    top = near(reach)
    hold = settleSpin(figure, base, holdStick(figure, hand, stick, top.name), [place], Obj(range=[-PI, PI], step=0.2))
    key = easy(figure, base, hold, place)
    score = createScore(figure, base, Obj())
    take = max(1, score.paceTo(hand, key))
    score.prop(stick, 0, Obj(rest=place, held=True))
    score.move(hand, key, Obj(grasp=True, duration=take, lift=0.03))
    if both:
        o = 1 - hand
        second = holdStick(figure, o, stick, top.name)
        up = V(0, 0.098 * s, 0).applyQuaternion(place.quaternion)
        lower = freeze_data(Obj(position=place.position.clone().sub(up), quaternion=place.quaternion))
        settleSpin(figure, base, second, [lower], Obj(range=[-PI, PI], step=0.2))
        score.move(o, easy(figure, base, second, lower), Obj(grasp=True, at=0.35, lift=0.03))
        score.wait(o, max(0, duration - 1.3 - score.time(o)))
        score.move(o, baseKey(base, o), Obj(release=True, duration=1.2))
    on = max(score.time(hand), 1.7)
    off = max(on + 2.5, duration - 2.2)
    dz = 0.048 * s
    lean = [["hips.dz", dz], ["hips.dy", -0.016 * s], ["spine.pitch", 0.1 if both else 0.05], ["head.pitch",
        -0.05 if both else -0.02], ["hips.roll", side * 0.03], ["hips.dx", side * 0.024 * s], ["spine.roll",
        -side * 0.024]]
    for name, v in lean:
        score.body(name, v, on - 0.4, on + 1.3)
        score.body(name, 0, off, duration - 0.3)
    score.body("head.yaw", side * 0.3, on + 1.4, on + 2.3)
    score.body("head.yaw", 0, off - 0.6, off + 0.4)
    score.wait(hand, max(0, duration - 1.3 - score.time(hand)))
    score.move(hand, baseKey(base, hand), Obj(release=True, duration=1.2))
    return score.finish("poseStaffLean", Obj(duration=duration, info=Obj(place=place, hold=hold, stick=stick,
        hand=hand)))

# ── Fetching, hooking, tucking ───────────────────────────────────────────────
def restingPlace(figure=undefined, stick=undefined, opts=undefined, *_):
    """Stage place of a stick in a slot of a cane stand, or leaning against a wall or chair point."""
    stand, slot, tip, top, front = fields(opts, stand=None, slot=0, tip=None, top=None, front=[0, 0, 1])
    stickOf(stick, "restingPlace")
    if stand:
        e = stand.userData.info.slots[slot]
        stage = figure.root.parent
        stand.updateWorldMatrix(True, False)
        p = V(*e.at).applyMatrix4(stand.matrixWorld)
        d = V(*e.lean).transformDirection(stand.matrixWorld)
        if stage:
            stage.worldToLocal(p)
            d.applyQuaternion(stage.getWorldQuaternion(Q()).invert())
        return placeAt(p, d, V(*front))
    if not tip or not top:
        raise RangeError("restingPlace: give a stand, or the tip and a point the shaft leans on")
    return placeAt(V(*tip), V(*top).sub(V(*tip)), V(*front))

def planStickFetch(figure=undefined, base=undefined, opts=undefined, *_):
    """Picks a stick up from `from` (see `restingPlace`) and brings it to its standing place, or takes
    it back there with `direction: 'return'`.
    """
    if opts is undefined:
        opts = Obj()
    w = stander(figure, base, opts, "planStickFetch")
    h = w.hand
    s = w.s
    from_ = opts["from"]
    if not from_:
        raise RangeError("planStickFetch: from is required")
    back = opts.direction == "return"
    bend = leanToReach(figure, base, lambda b: easiestKey(figure, b, h, [placeKey(w.hold, from_.position,
        from_.quaternion)]))
    there = bend.key
    lean = bend.lean
    score = createScore(figure, base, Obj({"from": fromStand(w)}) if back else Obj())
    clear = easiestKey(figure, base, h, [placeKey(w.hold, from_.position.clone().add(V(0, 0.2 * s,
        0)).addScaledVector(V(*w.sp.dir(-1, 0, 0)), 0.05 * s), from_.quaternion)])
    if back:
        score.prop(w.stick, 0, Obj(hold=w.hold))
        score.move(h, clear, Obj(lift=0.04, duration=max(1.4, score.paceTo(h, clear))))
        t0 = score.time(h)
        score.move(h, there, Obj(duration=1))
        t = score.time(h)
        if lean:
            score.bow(lean, t0 - 0.35, t - 0.05)
            score.bow(0, t + 0.3, t + 1.35)
        score.wait(h, 0.2)
        score.prop(w.stick, t + 0.1, Obj(rest=from_))
        score.move(h, baseKey(base, h), Obj(release=True, lift=0.02, duration=1.2))
        score.body("head.pitch", 0.2, 0.1, 1.1)
        score.body("head.pitch", 0, t + 0.2, t + 1.2)
    else:
        score.prop(w.stick, 0, Obj(rest=from_))
        reach = max(1.05, score.paceTo(h, there))
        score.move(h, there, Obj(grasp=True, lift=0.03, duration=reach))
        t = score.time(h)
        if lean:
            score.bow(lean, 0.05, max(0.95, t - 0.05))
            score.bow(0, t + 0.25, t + 1.35)
        score.wait(h, 0.22)
        score.prop(w.stick, t + 0.1, Obj(hold=w.hold))
        score.move(h, clear, Obj(duration=1))
        score.move(h, w.key, Obj(lift=0.04, duration=max(1.4, score.paceTo(h, w.key))))
        score.mark("plant", score.time(h), 0)
        score.wait(h, 0.2)
        score.body("head.pitch", 0.2, 0.1, 1.1)
        score.body("head.pitch", 0, t + 0.5, t + 1.6)
    return score.finish("poseStickFetch", Obj(info=merge(w, lean=lean)))

def planHookCane(figure=undefined, base=undefined, opts=undefined, *_):
    """Hangs a crook cane over a chair back, a table edge or the other forearm, and leaves it there.
    `over` is `'forearm'`, or a stage point on top of the edge with `along`, the direction the edge
    runs (default straight ahead: stand beside a chair, not behind it). `direction: 'unhook'` takes
    it down again.
    """
    if opts is undefined:
        opts = Obj()
    w = stander(figure, base, opts, "planHookCane")
    h = w.hand
    o = 1 - h
    s = w.s
    hook = w.info.hook
    sp = w.sp
    over = default(opts.over, "forearm")
    unhook = opts.direction == "unhook"
    if not hook:
        raise RangeError("planHookCane: only a crook can be hooked")
    point = undefined
    along = undefined
    armKey = None
    if over == "forearm":
        # Hold the other forearm across the waist so the cane lifts only ~15 cm and hooks cleanly
        # without forcing the cane hand into chest-height wrist twist.
        so = rootSpace(base, o)
        at = so.point(-0.08 * s, base.hips.dy - 0.1 * s, 0.3 * s)
        armKey = easiestKey(figure, base, o, [poseKey(at, so.dir(-0.85, -0.05, 0.52), so.dir(-0.2, -0.94, -0.25),
            Obj(shape=resolveHandShape("relaxed")))])
        pose = createPoseBuffer()
        before = figure.pose
        copyPose(pose, base)
        assign(pose.hands[o], Obj(pos=[*armKey.pos], quat=[*armKey.quat], hold=1, swivel=armKey.swivel, elbowCarry=0,
            shape=armKey.shape))
        figure.applyPose(pose)
        st = figure.state.hands[o]
        f = st.wrist.clone().sub(st.elbow)
        point = st.elbow.clone().addScaledVector(f, 0.65)
        along = f.normalize()
        point.y += 0.048 * s
        figure.applyPose(before)
    else:
        point = V(*over)
        along = V(*(sp.dir(0, 0, 1) if nil(opts.along) else opts.along)).normalize()
    # The shaft hangs plumb on one side of the edge, the hook closing over it.
    def fn(k):
        q = stickQuat(UP, across.clone().multiplyScalar(k))
        return freeze_data(Obj(position=point.clone().sub(V(*hook.at).applyQuaternion(q)), quaternion=q))
    across = V().crossVectors(UP, along).normalize()
    hangs = [fn(v) for v in [1, -1]]
    hung = None
    least = math.inf
    for place in hangs:
        settleSpin(figure, base, w.hold, [place, w.place], Obj(prefer=lambda a, *_: 0.1 * a * a))
        strain = easy(figure, base, w.hold, place).strain + easy(figure, base, w.hold, w.place).strain
        if strain < least:
            least = strain
            hung = place
    settleSpin(figure, base, w.hold, [hung, w.place], Obj(prefer=lambda a, *_: 0.1 * a * a))
    q = hung.quaternion
    start = easy(figure, base, w.hold, w.place)
    raised = freeze_data(Obj(position=hung.position.clone().add(V(0, 0.085 * s, 0)), quaternion=q))
    high = easy(figure, base, w.hold, raised)
    low = easy(figure, base, w.hold, hung)
    stay = default(opts.stay, 3)
    if not unhook:
        def fn_2():
            f = [None, None]
            js_put(f, h, start)
            return f
        s2 = createScore(figure, base, Obj({"from": fn_2()}))
        s2.prop(w.stick, 0, Obj(hold=w.hold))
        if armKey:
            s2.move(o, armKey, Obj(lift=0.02))
        s2.move(h, high, Obj(lift=0.06, duration=max(1.5, s2.paceTo(h, high, Obj(spinRate=140)))))
        s2.move(h, low, Obj(duration=0.7))
        t_2 = s2.time(h)
        s2.wait(h, 0.2)
        s2.prop(w.stick, t_2 + 0.1, Obj(rest=hung))
        s2.move(h, baseKey(base, h), Obj(release=True, lift=0.05))
        if armKey:
            s2.wait(o, stay)
        s2.body("head.pitch", 0.18, 0.2, 1.2)
        s2.body("head.pitch", 0, t_2 + 0.2, t_2 + 1.2)
        s2.mark("hook", t_2, 0)
        return s2.finish("poseHookCane", Obj(info=merge(w, hung=hung, start=start)))
    armFrom = [None, None]
    if armKey:
        js_put(armFrom, o, armKey)
    score = createScore(figure, base, Obj({"from": armFrom}))
    score.prop(w.stick, 0, Obj(rest=hung))
    score.move(h, low, Obj(grasp=True, lift=0.05))
    t = score.time(h)
    score.wait(h, 0.2)
    score.prop(w.stick, t + 0.1, Obj(hold=w.hold))
    score.move(h, high, Obj(duration=0.7))
    score.move(h, start, Obj(lift=0.05, duration=max(1.4, score.paceTo(h, start, Obj(spinRate=140)))))
    score.mark("plant", score.time(h), 0)
    if armKey:
        score.wait(o, max(0, t + 1 - score.time(o)))
        score.move(o, baseKey(base, o), Obj(release=True))
    score.body("head.pitch", 0.18, 0.1, 1)
    score.body("head.pitch", 0, t + 0.5, t + 1.5)
    return score.finish("poseHookCane", Obj(info=merge(w, hung=hung, start=start)))

def tuckHold(figure, hand, stick, name, alongGrip=0):
    articulated = figure.hands[hand].articulated
    # The thumb meets a bend on the crook. Seat the bar slightly behind its
    # crown and angle the grip toward the fingertips to clear the returning leg.
    crook = name == "handle" and stick.userData.info.form == "crook"
    scale = figure.scale * figure.dims.handScale
    # A larger mitt leaves more space under its thumb at the same shaft
    # diameter. Bring the thumb end of the bar nearer the wrist to compensate.
    mittTilt = clamp(10 + 30 * (div(1, scale) - 1), 6, 16) if crook else 16
    hold = holdStick(figure, hand, stick, name, Obj(tilt=(-8 if crook else 14) if articulated else mittTilt,
        alongGrip=-0.006 if crook and articulated else alongGrip, radius=stick.userData.info.shaftRadius
        if name == "balance" and articulated else undefined, fit=Obj(seat=0.092 if crook and articulated else 0.08,
        thumbSeed=[0, 10, 0, 22])))
    if not articulated:
        # A mitt wraps as one tapered blade, with a separate shorter thumb.
        grasp = freeze_data([0, -(0.0135 + hold.object.radius), 0.072])
        hold.shape = freeze_data(merge(hold.shape, grasp=grasp, curl=1.65, thumbAbduct=0.15,
            thumbOppose=0.65 if crook else 0.4))
    return hold

# Clear a bar along the palm normal before the wrist swings across it.
def clearGrip(key, scale):
    thumb = [0, 0.14, 0, 0.18]
    joints = [thumb[i] if i < 4 else q * 0.2 for i, q in enumerate(key.shape.joints)]
    shape = handShapeFromJoints(joints, key.shape.contact, Obj(grasp=key.shape.grasp))
    offset = V(0, 0.072 * scale, 0).applyQuaternion(Q().fromArray(key.quat))
    pos = V(*key.pos).add(offset).toArray()
    return freeze_data(merge(key, pos=freeze_data(pos), shape=shape))

def planTuckStick(figure=undefined, base=undefined, opts=undefined, *_):
    """Tucks a stick under the arm that held it, shaft clamped at the ribs and sloping gently down in front, for `stay` seconds."""
    if opts is undefined:
        opts = Obj()
    side = div(figure.dims.shoulderX, figure.dims.scale)
    w = stander(figure, base, merge(Obj(out=side + 0.155), opts), "planTuckStick")
    h = w.hand
    s = w.s
    sp = w.sp
    stay = default(opts.stay, 5)
    L = length(w.info)
    if L > 1.25:
        raise RangeError("planTuckStick: a staff is too long to tuck")
    o = 1 - h
    grip = tuckHold(figure, h, w.stick, "balance")
    support = tuckHold(figure, o, w.stick, "balance", -min(0.18 * s, grip.at.y / 2))
    if w.info.handleKind == "bar" and default(opts.grip, "handle") == "handle":
        w.hold = tuckHold(figure, h, w.stick, "handle")
    def point(x, y=undefined, z=undefined, *_):
        return sp.point(x * s, base.hips.dy + y * s, z * s)
    def atBalance(p, q):
        return Obj(position=p.clone().sub(grip.at.clone().applyQuaternion(q)), quaternion=q)
    outward = V(*sp.dir(1, 0, 0))
    # Present the shaft across the front, with the lower section on the supporting hand's side.
    carry = atBalance(point(0.08, 0.16, 0.38), stickQuat(V(*sp.dir(0.78, 0.61, 0.09)), outward.clone().negate()))
    def fitKey(hold, place):
        # Keep the loaded wrist at the same angle to the handle throughout
        # the lift. A straight shaft admits free rotation around its axis.
        bar = hold == w.hold and w.info.handleKind == "bar"
        turns = [(-1 if h else 1) * (-35 if figure.hands[h].articulated else -30) * DEG] if bar else [(i - 12) * PI / 12
            for i in range(24)]
        keys = [placeKey(hold.setSpin(a), place.position, place.quaternion) for a in turns]
        # Leave room for the sleeve when the gripping arm crosses the chest.
        def solved(fig, hand, *_):
            src = fig.state.hands[hand]
            elbow, shoulder = src.elbow, src.shoulder
            width = (1 if hand == h else -1) * (elbow.dot(outward) - shoulder.dot(outward))
            return 90 * max(0, 0.085 * s - width)
        k = easiestKey(figure, base, hold.hand, keys, Obj(body=True, solved=solved))
        hold.setSpin(turns[k.index])
        return k
    hand2 = fitKey(support, carry)
    balanceAt = fitKey(grip, carry)
    start = fitKey(w.hold, w.place)
    initialTurn = w.hold.toProp
    lifted = placeAt(sp.point(0.32 * s, 0.32 * s, 0.46 * s), V(*sp.dir(0, 1, -0.09)), V(*sp.dir(0, 0, 1)))
    raise_ = fitKey(w.hold, lifted)
    hand1 = fitKey(w.hold, carry)

    # Once the balance is in hand the cane can roll freely about its shaft. Keep the same
    # hand-to-stick transform so the ferrule follows the wrist all the way around the elbow.
    def turnTo(p, axis, heading):
        places = [atBalance(p, stickQuat(axis, heading.clone().applyAxisAngle(axis, i * PI / 12))) for i in range(24)]
        key = easiestKey(figure, base, h, [placeKey(grip, t.position, t.quaternion) for t in places], Obj(body=True))
        return Obj(key=key, place=places[key.index])
    outside = turnTo(point(side + 0.17, 0.12, 0.34), UP, outward)
    front = point(side + 0.025, -0.065, 0.26)
    pit = point(side + 0.02, 0.16, -0.02)
    src = turnTo(front, front.clone().sub(pit).normalize(), UP)
    key, tucked = src.key, src.place
    score = createScore(figure, base, Obj({"from": fromStand(merge(w, key=start))}))
    score.prop(w.stick, 0, Obj(hold=w.hold, turn=initialTurn))
    up = score.move(h, raise_, Obj(duration=max(0.8, score.paceTo(h, raise_)), out=0.03))
    duration = max(1, score.paceTo(h, hand1))
    score.prop(w.stick, up, Obj(hold=w.hold, regrip=Obj({"from": initialTurn, "duration": duration})))
    t1 = score.move(h, hand1, Obj(duration=duration, ahead=0.08))
    score.move(o, clearGrip(hand2, s), Obj(at=t1 - 0.15, ahead=0.08, out=0.13, lift=0.1))
    score.move(o, hand2, Obj(duration=0.5))
    t2 = max(score.time(o), t1) + 0.15
    score.wait(h, t2 - t1)
    score.wait(o, t2 - score.time(o))
    score.prop(w.stick, t2, Obj(hold=support))
    # Withdraw toward the body and clear the shaft before closing on its balance.
    score.move(h, clearGrip(hand1, s), Obj(duration=0.5))
    approach = clearGrip(balanceAt, s)
    score.move(h, approach, Obj(duration=max(0.9, score.paceTo(h, approach)), out=0.12, ahead=-0.16))
    score.move(h, balanceAt, Obj(duration=0.5))
    t3 = score.wait(h, 0.15)
    score.wait(o, t3 - t2)
    score.mark("transfer", t2, t3 - t2, Obj({"from": h, "support": o}))
    score.prop(w.stick, t3, Obj(hold=grip))
    score.move(o, clearGrip(hand2, s), Obj(duration=0.5))
    score.wait(h, score.time(o) - t3)
    score.move(o, baseKey(base, o), Obj(release=True, ahead=0.09, out=0.085))
    score.move(h, outside.key, Obj(duration=max(0.9, score.paceTo(h, outside.key, Obj(spinRate=130))), ahead=0.05))
    score.move(h, key, Obj(duration=max(1, score.paceTo(h, key, Obj(spinRate=130))), out=0.13))
    score.wait(h, stay)
    score.body("head.pitch", 0.15, 0.2, 1.1)
    score.body("head.pitch", 0, t3, t3 + 1)
    return score.finish("poseTuckStick", Obj(info=merge(w, key=start, start=start, tucked=tucked, grip=grip,
        support=support)))

# ── Small actions ────────────────────────────────────────────────────────────
def planStickTap(figure=undefined, base=undefined, opts=undefined, *_):
    """Taps the ferrule on the floor `taps` times while thinking, head bowed, then stands still."""
    if opts is undefined:
        opts = Obj()
    w = stander(figure, base, opts, "planStickTap")
    taps = default(opts.taps, 3)
    every = default(opts.every, 0.72)
    height = default(opts.height, 0.035) * w.s
    side = 1 if w.hand else -1
    if not (is_integer(taps) and taps >= 1 and taps <= 8):
        raise RangeError("planStickTap: one to eight taps")
    if not every >= 0.5:
        raise RangeError("planStickTap: taps closer than 0.5 s are not a thinking rhythm")
    score = createScore(figure, base, Obj({"from": fromStand(w)}))
    t0 = 1.1
    score.prop(w.stick, 0, Obj(hold=w.hold))
    score.wait(w.hand, t0)
    # Lifted slowly, let down faster: the peak sits past the middle of each beat.
    def rise(v, *_):
        return minJerk(v / 0.58) if v < 0.58 else 1 - minJerk((v - 0.58) / 0.42)
    def overlay(u, t=undefined, p=undefined, *_):
        p.y += height * rise(rem(div(t, every), 1)) * (1 if t < taps * every else 0)
    score.wait(w.hand, taps * every, Obj(overlay=overlay))
    for i in irange(1, taps, last=True):
        score.mark("tap", t0 + i * every, 0)
    score.wait(w.hand, 1.3)
    end = t0 + taps * every
    score.body("head.pitch", 0.24, 0.1, 1)
    score.body("head.roll", side * 0.05, 0.1, 1)
    score.body("head.pitch", 0, end + 0.3, end + 1.2)
    score.body("head.roll", 0, end + 0.3, end + 1.2)
    return score.finish("poseStickTap", Obj(info=merge(w)))

def planStickPoint(figure=undefined, base=undefined, opts=undefined, *_):
    """Points with the stick at `target` (a stage point, default ahead of the hand), holds, and lowers it."""
    if opts is undefined:
        opts = Obj()
    w = stander(figure, base, opts, "planStickPoint")
    h = w.hand
    s = w.s
    sp = w.sp
    holdFor = default(opts.stay, 1.6)
    if length(w.info) > 1.25:
        raise RangeError("planStickPoint: a long staff is not raised to point")
    at = sp.point(0.2 * s, base.hips.dy + 0.27 * s, 0.38 * s)
    aim = V(*opts.target).sub(at).normalize() if truthy(opts.target) else V(*sp.dir(0.12, 0.13, 1)).normalize()
    # Tip leads: the shaft runs from the hand out along the aim.
    grip = holdStick(figure, h, w.stick, "handle", Obj(tilt=24)) if w.info.handleKind == "bar" else w.hold
    places = []
    for i in range(16):
        q = stickQuat(aim.clone().negate(), V(0, 1, 0).applyAxisAngle(aim, i * PI / 8))
        places.append(freeze_data(Obj(position=at.clone().sub(grip.at.clone().applyQuaternion(q)), quaternion=q)))
    settleSpin(figure, base, grip, [w.place], Obj(prefer=lambda a, *_: 0.15 * a * a))
    out = easiestKey(figure, base, h, [placeKey(grip, p.position, p.quaternion) for p in places])
    start = easy(figure, base, grip, w.place)
    def fn():
        f = [None, None]
        js_put(f, h, start)
        return f
    score = createScore(figure, base, Obj({"from": fn()}))
    go = max(1.5, score.paceTo(h, out))
    score.prop(w.stick, 0, Obj(hold=grip))
    score.move(h, out, Obj(duration=go, ahead=0.03))
    def overlay(u, t=undefined, p=undefined, *_):
        p.addScaledVector(aim, 0.018 * s * math.sin(PI * clamp(t / 0.9)) ** 2)
    score.wait(h, holdFor, Obj(overlay=overlay))
    score.move(h, start, Obj(duration=max(1.5, go)))
    score.mark("plant", score.time(h), 0)
    score.wait(h, 0.2)
    c = math.cos(base.root.yaw)
    n = math.sin(base.root.yaw)
    yaw = clamp(math.atan2(aim.x * c - aim.z * n, aim.x * n + aim.z * c), -0.9, 0.9)
    score.body("head.yaw", yaw * 0.7, 0.05, 0.75)
    score.body("spine.pitch", 0.03, 0.4, go)
    score.body("head.yaw", 0, go + holdFor + 0.2, go + holdFor + 1)
    score.body("spine.pitch", 0, go + holdFor, go + holdFor + 1.2)
    return score.finish("poseStickPoint", Obj(info=merge(w, hold=grip, start=start, aim=aim)))

def planShiftGrip(figure=undefined, base=undefined, opts=undefined, *_):
    """Shifts the grip. On a staff the hand moves to another grip (`to`, default `'mid'`) while the staff
    stands on its ferrule; on a cane the fingers open and settle again, rolled a little on the handle.
    """
    if opts is undefined:
        opts = Obj()
    long = length(stickOf(opts.stick, "planShiftGrip")) > 1.25
    w = stander(figure, base, merge(Obj(grip="high" if long else "handle"), opts), "planShiftGrip")
    h = w.hand
    to = ("mid" if long else None) if nil(opts.to) else opts.to
    grip = ("high" if long else "handle") if nil(opts.grip) else opts.grip
    next_ = holdStick(figure, h, w.stick, default(to, grip))
    if to:
        settleSpin(figure, base, next_, [w.place], Obj(range=[-PI, PI], step=0.2))
    else:
        next_.setSpin(w.hold.spin + (0.2 if h else -0.2))
    key = easy(figure, base, next_, w.place)
    score = createScore(figure, base, Obj({"from": fromStand(w)}))
    if key.reach > 0.985:
        raise RangeError(f"planShiftGrip: the \"{text(to)}\" grip is out of reach without bending")
    score.prop(w.stick, 0, Obj(hold=w.hold))
    score.wait(h, 0.35)
    # The stick stands on its tip meanwhile, so it does not move at all.
    score.prop(w.stick, 0.35, Obj(rest=w.place, held=True))
    if to:
        score.move(h, key, Obj(grasp=True, out=0.035, duration=max(0.9, score.paceTo(h, key))))
    else:
        open = freeze_data(merge(w.key, shape=resolveHandShape("open_gesture"), pos=freeze_data([w.key.pos[0],
            w.key.pos[1] + 0.012 * w.s, w.key.pos[2]])))
        score.move(h, open, Obj(duration=0.55))
        score.move(h, key, Obj(grasp=True, duration=0.65))
    t = score.time(h)
    score.wait(h, 0.35)
    score.prop(w.stick, t + 0.1, Obj(hold=next_))
    score.body("head.pitch", 0.16, 0.05, 0.75)
    score.body("head.pitch", 0, t, t + 0.8)
    return score.finish("poseShiftGrip", Obj(duration=t + 0.9, info=merge(w, next=next_)))

# ── Sitting down and standing up ─────────────────────────────────────────────
TRANSFER_SECONDS = freeze_data(Obj(stand=2.9, sit=3))

def planCaneSitStand(figure=undefined, base=undefined, opts=undefined, *_):
    """Chair transfer with a cane in one hand (`direction` 'stand' or 'sit'). The cane stands beside
    the front foot throughout and takes the push; the free hand presses on the thigh or armrest. The
    body follows `poseSitStand`, slowed to the pace of someone who needs the cane.
    """
    if opts is undefined:
        opts = Obj()
    seat, stick, hand, direction = fields(opts, seat=undefined, stick=undefined, hand=0, direction="stand")
    info = stickOf(stick, "planCaneSitStand")
    s = figure.dims.scale
    duration = js_at(TRANSFER_SECONDS, direction) if nil(opts.duration) else opts.duration
    if not seat:
        raise RangeError("planCaneSitStand: seat is required")
    if not duration or length(info) > 1.25:
        raise RangeError("planCaneSitStand: a cane and direction \"stand\" or \"sit\" are required")
    ff = default(opts.footForward, 0.36 * s)
    r = Obj(x=seat.x, y=default(seat.floorY, 0), z=seat.z, yaw=seat.yaw)
    sp = rootSpace(Obj(root=r), hand)
    def body(u, *_):
        return poseSitStand(figure, Obj(seat=seat, u=u, direction=direction, footForward=ff))
    hold = holdStick(figure, hand, stick, "handle")
    stops = [copyPose(createPoseBuffer(), body(u)) for u in [0, 0.3, 0.55, 0.8, 1]]
    # One cane position and one grip have to serve the whole movement.
    place = None
    best = None
    for out_2 in [0.25, 0.31, 0.37]:
        for ahead in [-0.06, 0.04, 0.14]:
            spot = placeAt(sp.point(out_2 * s, 0, ff + ahead * s), V(*sp.dir(-0.03, 1, -0.03)).normalize(), V(*sp.dir(0,
                0, 1)))
            a = -1.1
            while a <= 1.1:
                hold.setSpin(-a if hand else a)
                cost = 0.1 * a * a
                for b in stops:
                    cost = max(cost, easiestKey(figure, b, hand, [placeKey(hold, spot.position, spot.quaternion)],
                        Obj(swivels=[-0.95, -0.6, -0.25])).strain)
                if not best or cost < best.cost:
                    best = Obj(cost=cost, spin=hold.spin)
                    place = spot
                a += 0.22
    hold.setSpin(best.spin)
    ends = [stops[0], stops[4]]
    keys = [easy(figure, b, hold, place) for b in ends]
    out = createPoseBuffer()
    frames = createBodyFrames()
    def at(t=undefined, *_):
        u = clamp(div(t, duration))
        pose = copyPose(out, body(u))
        h = pose.hands[hand]
        k = keys[0]
        js_put(h.pos, 0, k.pos[0])
        js_put(h.pos, 1, k.pos[1])
        js_put(h.pos, 2, k.pos[2])
        q = pose._pool.handQuat[hand]
        q[0] = k.quat[0]
        q[1] = k.quat[1]
        q[2] = k.quat[2]
        q[3] = k.quat[3]
        h.quat = q
        h.hold = 1
        h.roll = 0
        h.elbowCarry = 0
        h.floor = None
        h.swivel = lerp(keys[0].swivel, keys[1].swivel, minJerk(u))
        h.shape = hold.shape
        return pose
    stage = figure.root.parent
    qs = Q()
    def apply(t, *_):
        figure.applyPose(at(t))
        if get(stick.userData.nx, "prop"):
            stick.userData.nx.prop.held = True
        hold.attach(qs.copy(figure.root.quaternion).multiply(figure.arms[hand].end.quaternion).multiply(hold.toProp))
        return out
    def propAt(obj, t, p, q, *_):
        p.copy(place.position)
        q.copy(place.quaternion)
        return p
    def seat_2(*_):
        setStageTransform(stick, stage, place.position, place.quaternion)
    return freeze_data(Obj(name="poseCaneSitStand", figure=figure, base=ends[0], duration=duration, info=Obj(hold=hold,
        place=place, strain=best.cost, hand=hand, stick=stick, direction=direction), events=freeze_data([]),
        props=[stick], frames=frames, at=at, apply=apply, propAt=propAt, seat=seat_2))

# ── Walking ──────────────────────────────────────────────────────────────────
# Styles of `planStickWalk`. `every` counts footfalls of the paired leg between plants, `stance` is
# the share of that interval the tip stays down, `out` and `ahead` place it relative to the body's
# path and the paired foot (m at `RIG.height`), `lift` is the height of the swing, `flick` how far a
# dress stick is thrown forward, and `sway` the share of the tip's travel that the hand follows.
STICK_GAITS = freeze_data(Obj(support=freeze_data(Obj(every=1, stance=0.43, out=0.315, ahead=-0.06, lift=0.026, flick=0,
    sway=0.17, load=0.15, use="support", basis="BRADLEY2011, SPRINT2016, KAWASE2024")), dress=freeze_data(Obj(every=2,
    stance=0.26, out=0.29, ahead=0.04, lift=0.055, flick=0.38, sway=0.26, load=0, use="dress", basis="design value")),
    pole=freeze_data(Obj(every=1, stance=0.52, out=0.31, ahead=-0.06, lift=0.042, flick=0, sway=0.38, load=0.06,
    use="pole", basis="PELLEGRINI2018")), staff=freeze_data(Obj(every=1, stance=0.56, out=0.33, ahead=0.12, lift=0.05,
    flick=0, sway=0.32, load=0.04, use="staff", basis="design value"))))

def softClamp(x, lo, hi=undefined):
    """Smooth C1 saturation into `[lo, hi]` with no hard derivative corner."""
    mid = 0.5 * (lo + hi)
    half = 0.5 * (hi - lo)
    return mid + half * math.tanh((x - mid) / half) if half > 1e-9 else mid

def softCap(x, cap):
    """Smooth C1 upper cap: approaches `cap` smoothly without a slope discontinuity."""
    return cap * math.tanh(x / cap) if cap > 1e-9 else 0

def planStickWalk(figure=undefined, opts=undefined, *_):
    """Lays a stick over a walk plan. The result is a plan of the same shape, so a second overlay can
    take the other hand (two poles).

      walk      plan from `planWalk` or `planPaceLoop`
      style     key of `STICK_GAITS`
      hand      0 right, 1 left
      weakSide  support gait: the leg that is spared, 0 or 1; default opposite the hand
      loadShare support gait: share of body weight on the cane, up to 0.25
    """
    walk, stick, hand, style, weakSide, loadShare, grip, fps = fields(opts, walk=undefined, stick=undefined, hand=0,
        style=None, weakSide=None, loadShare=None, grip=None, fps=60)
    info = stickOf(stick, "planStickWalk")
    kind = info.use if nil(style) else style
    G = js_at(STICK_GAITS, kind)
    s = figure.dims.scale
    side = 1 if hand else -1
    if not G:
        raise RangeError(f"planStickWalk: unknown style \"{text(kind)}\" (expected {join(js_keys(STICK_GAITS), ", ")})")
    if not get(walk, "footholds") or not truthy(get(walk, "windows")) or not callable(get(walk, "pose")):
        raise RangeError("planStickWalk: walk must be a plan with pose, footholds and windows")
    paired = default(weakSide, 1 - hand)
    f0, f1, footholds, windows = walk.startFrame, walk.endFrame, walk.footholds, walk.windows
    load = clamp(G.load if nil(loadShare) else loadShare, 0, 0.25)
    falls = [_ for i, _ in enumerate([k for k in [k if f.foot == paired else -1 for k,
        f in enumerate(footholds)] if k >= 0]) if rem(i, G.every) == 0]
    if not len(falls):
        raise RangeError("planStickWalk: the walk has no step of the paired leg")
    # Snapshot the body root per query so stacked overlays (which reuse a pose buffer) never alias.
    def rootAt(frame):
        p = walk.pose(clamp(frame, f0, f1))
        r = p.root
        return Obj(x=r.x, y=r.y if truthy(r.y) else 0, z=r.z, yaw=r.yaw or 0, hy=(r.y if truthy(r.y) else 0)
            + (p.hips.dy or 0))
    slot = div(f1 - f0, len(footholds))

    # Plants: standing start, one per chosen footfall, and the stop beside the last foot.
    plants = []
    def floorOf(f, *_):
        return f.pos[1]
    def put(r=undefined, along=undefined, y=undefined, *_):
        c = math.cos(r.yaw)
        n = math.sin(r.yaw)
        o = side * G.out * s
        return V(r.x + o * c + along * n, y, r.z - o * n + along * c)
    begin = rootAt(f0)
    finish = rootAt(f1)
    idleAhead = (0.12 if kind == "pole" else 0.1) * s
    firstStrike = js_at(windows, falls[0])[1]
    firstOff = max(f0 + 2, min(js_at(windows, falls[0])[0] - 0.1 * slot, firstStrike - 0.95 * slot))
    plants.append(Obj({"from": -math.inf, "to": firstOff, "tip": put(begin, idleAhead,
        begin.y if truthy(begin.y) else 0), "start": True}))
    for i in range(len(falls)):
        k = falls[i]
        strike = windows[k][1]
        foot = footholds[k]
        r = rootAt(strike)
        next_ = js_at(windows, falls[i + 1])[1] if i + 1 < len(falls) else math.inf
        # Distance along the path from body to foot, then a little further.
        along = (foot.pos[0] - r.x) * math.sin(r.yaw) + (foot.pos[2] - r.z) * math.cos(r.yaw) + G.ahead * s
        stride = 2 * slot * G.every if next_ == math.inf else next_ - strike
        last = i == len(falls) - 1
        nearEnd = f1 - strike < 1.3 * slot
        tip = put(finish, min(along, idleAhead), floorOf(foot)) if last and nearEnd else put(r, along, floorOf(foot))
        plants.append(Obj({"from": strike, "to": math.inf if last else strike + G.stance * stride, "tip": tip,
            "foothold": k, "last": last}))
    if plants[1]["from"] - plants[0].to < 6:
        plants[0].to = max(f0 + 1, plants[1]["from"] - 6)

    def spanOf(frame):
        i = len(plants) - 1

        while i > 0 and frame < plants[i]["from"]:
            i -= 1

        return i
    def down(frame=undefined, *_):
        return frame <= plants[spanOf(frame)].to

    # Pick a natural walking grip: `handle` for canes and poles; on long staffs, the shaft grip
    # nearest chest/elbow height (~0.58 of stature) so the forearm never crowds the shoulder.
    gripFrames = anchorsOf(stick).grips
    names = [g.name for g in gripFrames]
    chosenGrip = grip
    if not chosenGrip:
        if includes(names, "handle"):
            chosenGrip = "handle"
        else:
            targetY = 0.58 * figure.dims.height
            chosenGrip = fold(gripFrames, lambda a, b: b if abs(b.node.position.y - targetY) < abs(a.node.position.y
                - targetY) else a).name
    hold = holdStick(figure, hand, stick, chosenGrip)
    at = hold.at
    rise = at.y
    back = at.x
    tipNow = V()
    handNow = V()
    axis = V()
    ahead = V()
    seat = V()
    q = Q()
    tmp = V()
    swingH0 = V()
    swingH1 = V()
    swingA0 = V()
    swingA1 = V()
    swingPitchAxis = V()
    scratch = createPoseBuffer()
    frames = createBodyFrames()

    # Hand position and shaft direction for a tip at `tipPt` relative to root `r`.
    leanCap = 0.55 * rise if kind == "pole" else 0.4 * rise

    def plantedHand(tipPt, r, outHand, outAxis):
        c = math.cos(r.yaw)
        n = math.sin(r.yaw)
        along = (tipPt.x - r.x) * n + (tipPt.z - r.z) * c
        lateral = side * ((tipPt.x - r.x) * c - (tipPt.z - r.z) * n)
        fwdMax = 0.18 * s if kind == "support" else 0.22 * s if kind == "dress" else 0.32 * s
        fwdBase = 0.035 * s if kind == "support" else 0.065 * s
        fwd = softClamp(fwdBase + G.sway * (along - 0.02 * s) + (0.1 * s if kind == "pole" else 0), -0.09 * s, fwdMax)
        wide = lerp((0.275 if kind == "pole" else 0.223 if kind == "support" else 0.24) * s, lateral,
            0.82 if kind == "staff" or kind == "pole" else 0.62 if kind == "dress" else 0.68)
        outHand.set(r.x + side * wide * c + fwd * n, 0, r.z - side * wide * n + fwd * c)
        dx = outHand.x - tipPt.x
        dz = outHand.z - tipPt.z
        flat = math.hypot(dx, dz)
        lean = softCap(flat, leanCap)
        if flat > 1e-6:
            outHand.x = tipPt.x + dx * lean / flat
            outHand.z = tipPt.z + dz * lean / flat
        outHand.y = tipPt.y + math.sqrt(max(1e-6, rise * rise - lean * lean))
        outAxis.subVectors(outHand, tipPt).normalize()

    # Express a stage XZ offset in a root frame (side-signed lateral, forward).
    def toRootLocal(pt, r):
        c = math.cos(r.yaw)
        n = math.sin(r.yaw)
        dx = pt.x - r.x
        dz = pt.z - r.z
        return [side * (dx * c - dz * n), dx * n + dz * c]

    # Cubic Hermite interpolation matching exact value AND velocity at both endpoints.
    def hermite(u, T, x0, v0=undefined, x1=undefined, v1=undefined):
        u2 = u * u
        u3 = u2 * u
        return (2 * u3 - 3 * u2 + 1) * x0 + (u3 - 2 * u2 + u) * (v0 * T) + (-2 * u3 + 3 * u2) * x1 + (u3 - u2) * (v1
            * T)

    # Precompute planted-boundary hand positions, local velocities and shaft states for every swing
    # so lift-off and plant join C1 smoothly with zero velocity corner.
    def fn(P, idx):
        next_ = js_at(plants, idx + 1)
        if not next_ or not is_finite(P.to):
            return None
        eps = 0.5
        t0 = P.to
        t1 = next_["from"]
        r0 = rootAt(t0)
        r0p = rootAt(max(f0, t0 - eps))
        r1 = rootAt(t1)
        r1n = rootAt(min(f1, t1 + eps))
        h0 = V()
        a0 = V()
        h0p = V()
        a0p = V()
        h1 = V()
        a1 = V()
        h1n = V()
        a1n = V()
        plantedHand(P.tip, r0, h0, a0)
        plantedHand(P.tip, r0p, h0p, a0p)
        plantedHand(next_.tip, r1, h1, a1)
        plantedHand(next_.tip, r1n, h1n, a1n)
        l0 = toRootLocal(h0, r0)
        l0p = toRootLocal(h0p, r0p)
        l1 = toRootLocal(h1, r1)
        l1n = toRootLocal(h1n, r1n)
        hy0 = h0.y - r0.hy
        hy0p = h0p.y - r0p.hy
        hy1 = h1.y - r1.hy
        hy1n = h1n.y - r1n.hy
        dt0 = max(1e-6, t0 - max(f0, t0 - eps))
        dt1 = max(1e-6, min(f1, t1 + eps) - t1)
        vl0 = [(l0[0] - l0p[0]) / dt0, (l0[1] - l0p[1]) / dt0]
        vl1 = [(l1n[0] - l1[0]) / dt1, (l1n[1] - l1[1]) / dt1]
        T = max(1e-6, t1 - t0)
        maxVhy = 0.065 * s / T
        vhy0 = clamp((hy0 - hy0p) / dt0, -maxVhy, maxVhy)
        vhy1 = clamp((hy1n - hy1) / dt1, -maxVhy, maxVhy)
        # Express shaft axis in root-local (side-signed lateral, up, forward) so swings follow curves naturally.
        def axLocal(a, r):
            c = math.cos(r.yaw)
            n = math.sin(r.yaw)
            return [side * (a.x * c - a.z * n), a.y, a.x * n + a.z * c]
        al0 = axLocal(a0, r0)
        al0p = axLocal(a0p, r0p)
        al1 = axLocal(a1, r1)
        al1n = axLocal(a1n, r1n)
        val0 = [(al0[0] - al0p[0]) / dt0, (al0[1] - al0p[1]) / dt0, (al0[2] - al0p[2]) / dt0]
        val1 = [(al1n[0] - al1[0]) / dt1, (al1n[1] - al1[1]) / dt1, (al1n[2] - al1[2]) / dt1]
        return Obj(h0=h0, a0=a0, h1=h1, a1=a1, l0=l0, l1=l1, vl0=vl0, vl1=vl1, hy0=hy0, hy1=hy1, vhy0=vhy0, vhy1=vhy1,
            al0=al0, al1=al1, val0=val0, val1=val1, T=T)
    swingEnds = map_with(plants, fn)

    def solve(frame, pose=undefined, out=undefined):
        """Tip and handle for a frame, given the walking pose of that frame."""
        i = spanOf(frame)
        P = plants[i]
        N = js_at(plants, i + 1)
        r = pose.root
        c = math.cos(r.yaw)
        n = math.sin(r.yaw)
        held = frame <= P.to
        ahead.set(n, 0, c)
        swing = 0
        if held:
            tipNow.copy(P.tip)
            plantedHand(tipNow, r, handNow, axis)
        else:
            # Unified C1 Hermite swing in the body-local frame: hand and shaft match exact planted
            # position and velocity at lift-off and touchdown, follow curves cleanly outside the leg,
            # and keep `tipNow.y = floor + G.lift * s * hump >= floor` without ever dropping the hand.
            swing = clamp(div(frame - P.to, N["from"] - P.to))
            w = minJerk(swing)
            hump = math.sin(PI * swing) ** 2
            ends = swingEnds[i]
            wide0 = hermite(swing, ends.T, ends.l0[0], ends.vl0[0], ends.l1[0], ends.vl1[0])
            extraOut = max(0, 0.30 * s - wide0) + 0.045 * s if G.flick else 0.014 * s if kind == "support" else max(0,
                (G.out + 0.025) * s - wide0) + 0.025 * s
            wide = wide0 + extraOut * hump
            fwd = hermite(swing, ends.T, ends.l0[1], ends.vl0[1], ends.l1[1], ends.vl1[1]) - (0.035 * s * hump * swing
                if kind == "support" else 0)
            handNow.set(r.x + side * wide * c + fwd * n, 0, r.z - side * wide * n + fwd * c)
            axLat = hermite(swing, ends.T, ends.al0[0], ends.val0[0], ends.al1[0], ends.val1[0])
            axUp = hermite(swing, ends.T, ends.al0[1], ends.val0[1], ends.al1[1], ends.val1[1])
            axFwd = hermite(swing, ends.T, ends.al0[2], ends.val0[2], ends.al1[2], ends.val1[2])
            axis.set(side * axLat * c + axFwd * n, max(0.2, axUp), -side * axLat * n + axFwd * c).normalize()
            if G.flick:
                throwAmp = G.flick * clamp((div(N["from"] - P.to, fps) - 0.65) / 0.8) * hump
                # Rotate top backward around right = (-c, 0, n), swinging the bottom ferrule forward (+ahead).
                swingPitchAxis.set(-c, 0, n)
                axis.applyAxisAngle(swingPitchAxis, throwAmp).normalize()
            # Carry the swinging hand relative to the vaulting pelvis/shoulder so mid-swing vaulting
            # lifts the stick naturally instead of pulling the arm into reach lock.
            hy = (r.y if truthy(r.y) else 0) + (pose.hips.dy or 0) + hermite(swing, ends.T, ends.hy0, ends.vhy0,
                ends.hy1, ends.vhy1)
            handNow.y = hy + G.lift * s * hump
            tipNow.copy(handNow).addScaledVector(axis, -rise)
            minTipY = lerp(P.tip.y, N.tip.y, w) + 0.002 * hump
            if tipNow.y < minTipY:
                liftUp = minTipY - tipNow.y
                handNow.y += liftUp
                tipNow.y = minTipY
            # Keep the swinging ferrule clear of the leg on tight curves.
            tipLat = ((tipNow.x - r.x) * c - (tipNow.z - r.z) * n) * side
            minLat = (G.out + 0.025) * s
            if tipLat < minLat:
                tipNow.addScaledVector(tmp.set(side * c, 0, -side * n), (minLat - tipLat) * hump)
                axis.subVectors(handNow, tipNow).normalize()
        # Level the handle's setback with the shaft, then seat the stick on its tip.
        stickQuat(axis, ahead, q)
        seat.set(back, 0, 0).applyQuaternion(q)
        handNow.add(seat)
        out.held = held
        out.swing = swing
        out.index = i
        return out

    # One hand position on the handle for the whole walk, chosen over a stride.
    state = Obj(held=False, swing=0, index=0)
    stickQ = Q()
    places = []
    mid = js_at(plants, min(len(plants) - 1, 1 + (1 if len(plants) > 3 else 0)))
    look = [plants[0].to, mid["from"], f1 if mid.to == math.inf else lerp(mid["from"], mid.to, 0.5),
        f1 if mid.to == math.inf else mid.to]
    for f in look:
        pose_2 = walk.pose(clamp(f, f0, f1))
        copyPose(scratch, pose_2)
        solve(clamp(f, f0, f1), scratch, state)
        places.append(Obj(base=copyPose(createPoseBuffer(), scratch), position=tipNow.clone(), quaternion=q.clone()))
    round = info.handleKind == "shaft" or not includes(names, "handle") or info.handleKind == "knob"
    best = None
    a = -PI if round else -1.2
    while a <= (PI if round else 1.2):
        hold.setSpin(a)
        for swivel in [-0.95, -0.72, -0.5, -0.28]:
            cost = 0 if round else 0.1 * a * a
            for p in places:
                cost += easiestKey(figure, p.base, hand, [placeKey(hold, p.position, p.quaternion)],
                    Obj(swivels=[swivel], elbow=26 * DEG if kind == "support" else None)).strain
            if not best or cost < best.cost:
                best = Obj(cost=cost, spin=a, swivel=swivel)
        a += 0.21 if round else 0.12
    hold.setSpin(best.spin)

    # A round knob turns inside the fingers, so the hand follows only part of the swing of the shaft.
    loose = 0.45 if info.handleKind == "knob" and hold.frame.name == "handle" else 1
    restQ = Q()
    buffer = createPoseBuffer()
    handQ = Q()
    shape = hold.shape
    weight = clamp(load / 0.15, 0, 1.6)

    def pose(frameRaw=undefined, *_):
        frame = clamp(frameRaw, f0, f1)
        p = copyPose(buffer, walk.pose(frame))
        # Posture first, since the shoulder carries the hand.
        if weight > 0:
            # Walking speed gates the posture in and out at both ends of the path.
            env = minJerk(clamp(div(frame - f0, 1.4 * slot))) * minJerk(clamp(div(f1 - frame, 1.4 * slot)))
            i = spanOf(frame)
            P = plants[i]
            len_ = (P.to if is_finite(P.to) else f1) - (P["from"] if is_finite(P["from"]) else f0)
            press = 0 if truthy(P.start) or P.last else math.sin(PI * clamp((frame - P["from"]) / max(1, len_))) ** 2
            bow = 0.05 * weight * env
            # Upright trunk, eyes a little ahead, pelvis held level over the spared leg.
            p.spine.pitch += bow
            p.head.pitch -= 0.35 * bow
            p.hips.roll *= 1 - 0.45 * min(1, weight) * press
            p.hips.dx += side * 0.01 * s * weight * press * env
            if p.spineDistribution:
                p.spineDistribution.lumbar.pitch += 0.42 * bow
                p.spineDistribution.thoracic.pitch += 0.58 * bow
        solve(frame, p, state)
        h = p.hands[hand]
        js_put(h.pos, 0, handNow.x)
        js_put(h.pos, 1, handNow.y)
        js_put(h.pos, 2, handNow.z)
        if loose < 1:
            restQ.copy(stickQuat(UP, ahead, restQ)).slerp(q, loose)
        else:
            restQ.copy(q)
        handQ.copy(restQ).multiply(hold.toHand)
        stickQ.copy(q)
        b = p._pool.handQuat[hand]
        b[0] = handQ.x
        b[1] = handQ.y
        b[2] = handQ.z
        b[3] = handQ.w
        h.quat = b
        h.hold = 1
        h.roll = 0
        h.elbowCarry = 0
        h.floor = None
        h.swivel = best.swivel
        h.shape = shape
        return p

    def attach(*_):
        if get(stick.userData.nx, "prop"):
            stick.userData.nx.prop.held = True
        hold.attach(stickQ)
    def apply(frame, *_):
        p = pose(frame)
        figure.applyPose(p)
        own.attach()
        return p
    return freeze_data((own := merge(walk, pose=pose, startPose=lambda *_: pose(f0), endPose=lambda *_: pose(f1),
        stick=stick, hand=hand, style=kind, paired=paired, hold=hold, loadShare=load, slot=slot, fps=fps, walk=walk, 
# Plants in order: frames `from` and `to`, the floor point `tip`, and the footfall they go with.
plants=freeze_data([freeze_data(merge(p, tip=freeze_data(p.tip.toArray()), strike=None if p.foothold is undefined
    else windows[p.foothold][1])) for p in plants]), planted=down, 
# Seats the stick in the solved hand, as the last `pose` left it; call after `applyPose`.
attach=attach, apply=apply)))

def poseStickWalk(plan=undefined, frame=undefined, *_):
    return plan.pose(frame)

def applyStickWalk(figure=undefined, plan=undefined, frame=undefined, *_):
    if plan.hold.attach and figure:
        return plan.apply(frame)
    raise RangeError("applyStickWalk: expected a figure and a stick walk plan")

# Lowest gap between the shaft and both legs, from capsules along thigh and shin.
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

def stickLegGap(figure, stick, *_):
    """Smallest distance in metres between a stick's shaft and the trousers of a posed figure."""
    info = stickOf(stick, "stickLegGap")
    s = figure.dims.scale
    stick.updateWorldMatrix(True, False)
    _a.set(0, info.tipRadius, 0).applyMatrix4(stick.matrixWorld)
    _b.set(0, length(info) * 0.93, 0).applyMatrix4(stick.matrixWorld)
    gap = math.inf
    for leg in figure.legs:
        leg.start.getWorldPosition(_c)
        figure.body.localToWorld(_d.copy(leg.mid))
        gap = min(gap, segmentGap(_a, _b, _c, _d) - 0.093 * s)
        figure.body.localToWorld(_c.copy(leg.end.position))
        gap = min(gap, segmentGap(_a, _b, _d, _c) - 0.078 * s)
    return gap - info.shaftRadius

def auditStickWalk(figure=undefined, plan=undefined, opts=undefined, *_):
    """Checks a walk with a stick frame by frame: the tip fixed while planted and never under the
    floor, plants in step with the paired foot, the cane in the hand opposite the weak leg, one plant
    per stride, stance share, shaft lean, elbow and wrist, and room for the legs. `observe(frame)`
    may replace `plan.apply` to audit altered motion.
    """
    limits, observe, weakSide, step = fields(opts, limits=STICK_LIMITS, observe=None, weakSide=None, step=1)
    violations = []
    info = plan.stick.userData.info
    support = plan.style == "support"
    tip = V()
    first = V()
    top = V()
    stage = figure.root.parent
    angles = Obj(flex=0, dev=0, twist=0, elbow=0)
    def add(code=undefined, frame=undefined, measured=undefined, required=undefined, note=undefined, *_):
        twin = next((v for v in violations if v.code == code), undefined)
        if twin:
            twin.count += 1
            if abs(measured) > abs(twin.measured):
                twin.measured = measured
                twin.frame = frame
        else:
            violations.append(Obj(code=code, frame=frame, measured=measured, required=required, note=note, count=1))
    measured = Obj(slip=0, sink=0, legGap=math.inf, lean=0, strain=0, elbow=[math.inf, -math.inf], residual=0)
    weak = (plan.paired if support else None) if nil(weakSide) else weakSide
    if support and weak == plan.hand:
        add("CANE_ON_WEAK_SIDE", plan.startFrame, plan.hand, 1 - weak,
            "the cane belongs in the hand opposite the weak leg")
    index = -1
    def local(v, *_):
        return stage.worldToLocal(v) if stage else v
    f = plan.startFrame
    while f <= plan.endFrame + 1e-9:
        if observe:
            observe(f)
        else:
            plan.apply(f)
        plan.stick.updateWorldMatrix(True, False)
        local(tip.set(0, 0, 0).applyMatrix4(plan.stick.matrixWorld))
        local(top.set(0, length(info), 0).applyMatrix4(plan.stick.matrixWorld))
        i = length(plan.plants) - 1
        while i > 0 and f < plan.plants[i]["from"]:
            i -= 1
        P = plan.plants[i]
        on = f <= P.to
        if on and i != index:
            index = i
            first.copy(tip)
        floor = P.tip[1]
        if on:
            slip = tip.distanceTo(first)
            measured.slip = max(measured.slip, slip)
            if slip > limits.slip:
                add("FERRULE_SLIP", f, slip, limits.slip, "the tip moves while it carries weight")
            off = abs(tip.y - floor)
            if off > limits.slip:
                add("FERRULE_OFF_FLOOR", f, off, limits.slip, "a planted tip hovers or sinks")
            lean = math.acos(clamp(div(top.y - tip.y, length(info)), -1, 1))
            measured.lean = max(measured.lean, lean)
            if lean > limits.lean * (1.6 if plan.style == "pole" else 1):
                add("SHAFT_LEAN", f, lean, limits.lean, "the shaft leans too far under load")
            if support and not truthy(P.start) and not P.last:
                armAngles(figure, plan.hand, angles)
                measured.elbow[0] = min(measured.elbow[0], angles.elbow)
                measured.elbow[1] = max(measured.elbow[1], angles.elbow)
                if angles.elbow < limits.elbow[0] or angles.elbow > limits.elbow[1]:
                    add("CANE_ELBOW", f, angles.elbow, limits.elbow,
                        "the elbow is too straight or too bent for a fitted cane")
        low = tip.y - min(floor, js_at(plan.plants, min(i + 1, length(plan.plants) - 1)).tip[1])
        measured.sink = max(measured.sink, -low)
        if low < -limits.floor:
            add("FERRULE_BELOW_FLOOR", f, low, -limits.floor, "the tip passes through the floor")
        gap = stickLegGap(figure, plan.stick)
        measured.legGap = min(measured.legGap, gap)
        if gap < limits.legClearance:
            add("STICK_HITS_LEG", f, gap, limits.legClearance, "the shaft runs into a leg")
        measured.residual = max(measured.residual, figure.state.hands[plan.hand].residual)
        measured.strain = max(measured.strain, wristStrain(armAngles(figure, plan.hand, angles)))
        f += step
    # Rhythm, from the plants themselves.
    steps = [x for x in [Obj(foot=h.foot, strike=plan.windows[k][1]) for k, h in enumerate(plan.footholds)]
        if x.foot == (plan.paired if nil(weak) else weak)]
    plants = [p for p in plan.plants if not truthy(p.start)]
    for p in plants:
        off = min([abs(x.strike - p["from"]) for x in steps], default=math.inf)
        if support and off > limits.sync:
            add("PLANT_OUT_OF_STEP", p["from"], off, limits.sync, "the cane lands apart from the weak foot")
    if support and len(plants) != len(steps):
        add("PLANTS_PER_STRIDE", plan.startFrame, len(plants), len(steps), "one plant per stride of the weak leg")
    shares = []
    i = 0
    while i + 1 < len(plants):
        shares.append(div(plants[i].to - plants[i]["from"], plants[i + 1]["from"] - plants[i]["from"]))
        i += 1
    if support:
        for x in shares:
            if x < limits.stance[0] or x > limits.stance[1]:
                add("CANE_STANCE", plan.startFrame, x, limits.stance, "time on the floor is outside the measured share")
    measured.stance = shares
    return Obj(ok=len(violations) == 0, violations=violations, measured=measured, plants=len(plants))

# ── Controllers ──────────────────────────────────────────────────────────────
stand = definePropController("poseCaneStand", planCaneStand)
leaning = definePropController("poseStaffLean", planStaffLean)
fetching = definePropController("poseStickFetch", planStickFetch)
hooking = definePropController("poseHookCane", planHookCane)
tucking = definePropController("poseTuckStick", planTuckStick)
tapping = definePropController("poseStickTap", planStickTap)
aiming = definePropController("poseStickPoint", planStickPoint)
shifting = definePropController("poseShiftGrip", planShiftGrip)
transfer = definePropController("poseCaneSitStand", planCaneSitStand)

poseCaneStand = stand.pose
applyCaneStand = stand.apply
poseStaffLean = leaning.pose
applyStaffLean = leaning.apply
poseStickFetch = fetching.pose
applyStickFetch = fetching.apply
poseHookCane = hooking.pose
applyHookCane = hooking.apply
poseTuckStick = tucking.pose
applyTuckStick = tucking.apply
poseStickTap = tapping.pose
applyStickTap = tapping.apply
poseStickPoint = aiming.pose
applyStickPoint = aiming.apply
poseShiftGrip = shifting.pose
applyShiftGrip = shifting.apply
poseCaneSitStand = transfer.pose
applyCaneSitStand = transfer.apply

STICK_MOTION_CATALOG = freeze_data(Obj(fitStickLength=fitStickLength, holdStick=holdStick, standingPlace=standingPlace,
    restingPlace=restingPlace, stickLegGap=stickLegGap, auditStickWalk=auditStickWalk, planCaneStand=planCaneStand,
    poseCaneStand=poseCaneStand, applyCaneStand=applyCaneStand, planStaffLean=planStaffLean,
    poseStaffLean=poseStaffLean, applyStaffLean=applyStaffLean, planStickFetch=planStickFetch,
    poseStickFetch=poseStickFetch, applyStickFetch=applyStickFetch, planHookCane=planHookCane,
    poseHookCane=poseHookCane, applyHookCane=applyHookCane, planTuckStick=planTuckStick, poseTuckStick=poseTuckStick,
    applyTuckStick=applyTuckStick, planStickTap=planStickTap, poseStickTap=poseStickTap, applyStickTap=applyStickTap,
    planStickPoint=planStickPoint, poseStickPoint=poseStickPoint, applyStickPoint=applyStickPoint,
    planShiftGrip=planShiftGrip, poseShiftGrip=poseShiftGrip, applyShiftGrip=applyShiftGrip,
    planCaneSitStand=planCaneSitStand, poseCaneSitStand=poseCaneSitStand, applyCaneSitStand=applyCaneSitStand,
    planStickWalk=planStickWalk, poseStickWalk=poseStickWalk, applyStickWalk=applyStickWalk))
