# SPDX-License-Identifier: MIT
# Translated from src/kinematics/leaf_dynamics.js. Do not edit.
"""NEngine Kinematics — Leaf, Sash, Slider, Wing and Button Dynamics

How operable parts of a building move, from their mass and from the hand, spring or friction
that acts on them. A `plan*` function does all the work once and returns a frozen plan; the
matching `eval*` reads it at any time `t` in seconds, in any order, without allocating.

  planLeafSwing    evalLeaf        a person opens or closes a hinged leaf, lid or casement
  planSlide        evalLeaf        a person moves a sliding leaf, sash, drawer or curtain
  planCloserSwing  evalLeaf        a door closer or spring hinge shuts the leaf on its own
  planRelease      evalLeaf        the hand lets go and friction, then a stop, ends the motion
  planRevolve      evalLeaf        a revolving door is walked round, then coasts
  planDoorAction   evalDoorAction  handle turn, unlatching, swing and handle return on one clock
  planPress        evalPress       buttons, rockers and toggles with a snap-over point
  auditLeafMotion                  checks any sampled motion against the measured limits

Speed follows smoothstep ramps between constant stretches, so a leaf starts and stops with
zero speed and zero acceleration. A ramp lasts as long as the hand force needs to bring the
inertia up to speed: a bronze leaf takes seconds, a cupboard door a quarter of one. Angles are
radians, slides metres, moments newton metres. `T` in comments is a duration.
"""
import math
from ..js import (Float64Array, Obj, RangeError, Set, Uint8Array, at as js_at, default, div, fields, freeze_data,
    is_finite, is_number, merge, nil, number, omit, sign as js_sign, take, text, undefined)
PI = math.pi
GRAVITY = 9.80665  # m/s^2
DEG = PI / 180

# Citations for the timing table, to be passed as `sources` wherever its rows are resolved.
OPERATION_SOURCES = freeze_data(Obj(FILM1941="I Want to Be a Secretary (1941), educational film, door actions timed frame by frame",
    FILM1951="Social Courtesy (1951), educational film, door action timed frame by frame",
    FILM1952="Office Courtesy (1952), educational film, door action timed frame by frame",
    FILMSTOCK="Licensed stock footage of handles, casements, curtains and lift buttons, timed frame by frame",
    ADA404="US Access Board (2010), ADA Standards, section 404.2 (door hardware, force and closing speed)",
    KALLIO2016="Kalliomaki, P. et al. (2016), Airflow patterns through single hinged and sliding doors",
    CHANG2007="Chang, S. K. & Drury, C. G. (2007), Task demands and human capabilities in door use",
    APEM="APEM, lift push-button data sheet (force, travel and actuation)",
    MOTIONEST="Working value placed between measured door, drawer and window actions"))

def time(value, lo=undefined, hi=undefined, basis=undefined, src=undefined):
    return freeze_data(Obj(value=value, lo=lo, hi=hi, basis=basis, src=src))

# Recommended real durations in seconds, with their spread. `swingOpen` covers 85 to 90 degrees,
# `pullOpen` about 60, `drawer` 0.3 m, `slideDoor` one leaf width, `closerSweep` 90 to 12 degrees.
OPERATION_TIMES = freeze_data(Obj(handleTurn=time(0.5, 0.4, 0.75, "rec", "FILMSTOCK"), handleTurnCareful=time(1.3, 1.1,
    1.5, "rec", "FILMSTOCK"), knobTurn=time(0.6, 0.45, 0.8, "assumed", "MOTIONEST"), unlatchLag=time(0.15, 0.1, 0.2,
    "rec", "FILM1951"), swingOpen=time(1.5, 1.37, 1.7, "rec", "FILM1941"), pullOpen=time(1.2, 1, 1.5, "rec",
    "FILM1951"), handleReturn=time(0.6, 0.4, 0.9, "rec", "FILMSTOCK"), passThrough=time(1.2, 0.8, 1.6, "rec",
    "FILM1952"), closeBrisk=time(1, 0.8, 1.2, "rec", "FILM1952"), closeTrailing=time(2.5, 2, 3, "rec", "FILM1941"),
    pushEntry=time(3.5, 3, 4, "rec", "FILM1952"), pullExit=time(4.3, 3.8, 4.8, "rec", "FILM1941"), closerSweep=time(5.5,
    5, 8, "spec", "ADA404"), springClose=time(1.8, 1.5, 3, "spec", "ADA404"), slideDoor=time(1.1, 0.8, 1.5, "assumed",
    "MOTIONEST"), cabinetDoor=time(0.7, 0.5, 0.9, "assumed", "MOTIONEST"), drawer=time(0.8, 0.6, 1, "assumed",
    "MOTIONEST"), sashLift=time(1.5, 1, 2, "assumed", "MOTIONEST"), casementLatch=time(3.5, 2, 4, "rec", "FILMSTOCK"),
    casementSwing=time(1.6, 1.2, 2, "rec", "FILMSTOCK"), curtainSweep=time(1.9, 1.45, 2.4, "rec", "FILMSTOCK"),
    halfTurn=time(3.6, 3, 5, "assumed", "MOTIONEST"), press=time(0.15, 0.1, 0.2, "assumed", "MOTIONEST"),
    pressHold=time(0.6, 0.3, 1, "rec", "FILMSTOCK"), pressRelease=time(0.25, 0.2, 0.3, "rec", "FILMSTOCK")))

# Measured speeds and the limits an audit holds a hand-driven leaf to.
LEAF_LIMITS = freeze_data(Obj(measuredPeak=freeze_data([65 * DEG, 100 * DEG]),  # rad/s, room doors opened by hand
maxSpeed=130 * DEG,  # rad/s
maxAcceleration=500 * DEG,  # rad/s^2
maxHandleSpeed=180 * DEG,  # rad/s
maxSlideSpeed=1.6,  # m/s
maxSlideAcceleration=14,  # m/s^2
handleShare=0.9,  # of the release angle, before the leaf may leave its latch
closerSeconds=5,  # least time from 90 to 12 degrees under a closer
springSeconds=1.5,  # least time from 70 degrees to shut on a spring hinge
))

# Working values behind the plans; none is a measurement of its own.
HAND = freeze_data(Obj(speed=1.15,  # m/s at the handle; gives 65-100 deg/s on room doors, as filmed
force=45,  # N for one relaxed hand
strong=120,  # N for two hands and body weight on a heavy leaf
maxAngular=100 * DEG,  # rad/s on leaves at least half a metre wide
maxAngularSmall=200 * DEG))

# Largest speed and acceleration of a leaf: measured for room doors, and for anything the hand
# holds closer to its hinge than 0.45 m, the angles that the same hand speed gives.
def angularLimits(arm):
    return [div(LEAF_LIMITS.maxSlideSpeed, arm), div(LEAF_LIMITS.maxSlideAcceleration,
        arm)] if arm and arm < 0.45 else [LEAF_LIMITS.maxSpeed, LEAF_LIMITS.maxAcceleration]

def clamp(v, lo=undefined, hi=undefined):
    return lo if v < lo else hi if v > hi else v

def jerkless(u):
    return u * u * u * (10 - 15 * u + 6 * u * u)

def jerklessRate(u):
    return 30 * u * u * (1 - u) * (1 - u)

def positive(value, label, fn=undefined, *_):
    if not is_number(value) or not is_finite(value) or value <= 0:
        raise RangeError(f"{text(fn)}: {text(label)} must be finite and positive (got {text(value)})")
    return value

def finite(value, label=undefined, fn=undefined, *_):
    if not is_number(value) or not is_finite(value):
        raise RangeError(f"{text(fn)}: {text(label)} must be finite (got {text(value)})")
    return value

def leafInertia(mass, width):
    """Moment of inertia of a uniform leaf about its hinge line (kg m^2)."""
    return positive(mass, "mass", "leafInertia") * positive(width, "width", "leafInertia") ** 2 / 3

def handForceFor(mass):
    """Comfortable push of the hand (N): one relaxed hand up to 60 kg, body weight on heavier leaves."""
    return clamp(HAND.force + 0.3 * (mass - 60), HAND.force, HAND.strong)

def hingeFriction(opts):
    """Friction moment (N m) of two butt hinges or pintles carrying a leaf: the pins take the couple
    of the overhanging weight, the lowest knuckle its thrust.
    """
    mass, width, height, pinRadius, mu = fields(opts, mass=undefined, width=undefined, height=undefined,
        pinRadius=0.006, mu=0.3)
    weight = positive(mass, "mass", "hingeFriction") * GRAVITY
    spacing = 0.75 * positive(height, "height", "hingeFriction")
    side = div(weight * positive(width, "width", "hingeFriction") / 2, spacing)
    return mu * pinRadius * (2 * side + 1.3 * weight)

# ── Speed schedules ──────────────────────────────────────────────────────────
RAMP = 0  # smoothstep from one speed to the next, or a constant stretch
COAST = 1  # constant plus viscous deceleration

# A plan holds knots of time, travelled distance and speed. Distance never decreases; `from` and
# `sign` map it onto the axis. A coast stops when its speed reaches zero, never earlier or later.
def makePlan(fn, from_, sign, segments, extra):
    n = len(segments)
    t = Float64Array(n + 1)
    x = Float64Array(n + 1)
    v = Float64Array(n + 1)
    mode = Uint8Array(n)
    span = Float64Array(n)
    goal = Float64Array(n)
    decel = Float64Array(n)
    drag = Float64Array(n)
    v[0] = default(segments[0].v0, 0)
    for i in range(n):
        s = segments[i]
        if not s.T >= 0 or not is_finite(s.T):
            raise RangeError(f"{text(fn)}: the motion has no finite duration")
        mode[i] = COAST if s.coast else RAMP
        # A ramp cut short by a release keeps the length and end speed it was heading for.
        span[i] = s.T if nil(s.span) else s.span
        goal[i] = s.v if nil(s.goal) else s.goal
        decel[i] = s.decel if s.coast else 0
        drag[i] = s.drag if s.coast else 0
        t[i + 1] = t[i] + s.T
        v[i + 1] = s.v
        x[i + 1] = x[i] + (coastDistance(v[i], decel[i], drag[i], s.T) if s.coast else rampDistance(v[i], goal[i],
            span[i], s.T))
    peakSpeed = 0
    for i in range(n + 1):
        peakSpeed = max(peakSpeed, v[i])
    return freeze_data(merge(Obj({"from": from_, "sign": sign, "count": n, "t": t, "x": x, "v": v, "mode": mode,
        "span": span, "goal": goal, "decel": decel, "drag": drag, "phases": freeze_data([s.phase for s in segments]),
        "distance": x[n], "to": from_ + sign * x[n], "duration": t[n], "peakSpeed": peakSpeed}), extra))

def rampDistance(v0, v1, T, tau):
    u = tau / T if T > 0 else 0
    return v0 * tau + (v1 - v0) * T * u * u * u * (1 - u / 2)

def coastSpeed(v0, a, c, T):
    return (v0 + a / c) * math.exp(-c * T) - a / c if c > 1e-9 else v0 - a * T

def coastDistance(v0, a, c, T):
    return (v0 + a / c) * (1 - math.exp(-c * T)) / c - a / c * T if c > 1e-9 else v0 * T - a * T * T / 2

def coastTime(v0, a, c):
    return math.log(1 + div(v0 * c, a)) / c if c > 1e-9 else div(v0, a)

def leafState():
    """Reused result of `evalLeaf`."""
    return Obj(position=0, velocity=0, acceleration=0, phase="", done=False)

def evalLeaf(t, plan, out=None):
    """Position (rad or m), velocity and acceleration of a planned motion at time `t`. Before zero the
    part rests at the start, after `plan.duration` at the end.
    """
    res = out or leafState()
    n = plan.count
    if not t > 0 or t >= plan.duration:
        end = t > 0
        res.position = plan.to if end else plan["from"]
        res.velocity = 0
        res.acceleration = 0
        res.phase = "end" if end else "start"
        res.done = end
        return res
    i = 0
    while i < n - 1 and t >= plan.t[i + 1]:
        i += 1
    tau = t - plan.t[i]
    v0 = plan.v[i]
    dx = undefined
    v = undefined
    a = undefined
    if js_at(plan.mode, i) == COAST:
        dx = coastDistance(v0, plan.decel[i], plan.drag[i], tau)
        v = coastSpeed(v0, plan.decel[i], plan.drag[i], tau)
        a = -plan.decel[i] - plan.drag[i] * v
    else:
        T = plan.span[i]
        dv = plan.goal[i] - v0
        u = div(tau, T)
        v = v0 + dv * u * u * (3 - 2 * u)
        a = div(dv * 6 * u * (1 - u), T)
        dx = rampDistance(v0, plan.goal[i], T, tau)
    res.position = plan["from"] + plan.sign * (plan.x[i] + dx)
    res.velocity = plan.sign * v
    res.acceleration = plan.sign * a
    res.phase = plan.phases[i]
    res.done = False
    return res

def timeAtPosition(plan, position):
    """First time at which a plan has reached `position`, or `null` if it never does."""
    want = plan.sign * (position - plan["from"])
    if want <= 0:
        return 0
    if want > plan.distance + 1e-12:
        return None
    lo = 0
    hi = plan.duration
    s = leafState()
    for k in range(60):
        mid = (lo + hi) / 2
        if plan.sign * (evalLeaf(mid, plan, s).position - plan["from"]) < want:
            lo = mid
        else:
            hi = mid
    return hi

# Rest-to-rest drive over `distance`: ramp up, cruise, ramp down. A smoothstep ramp to speed V in
# T peaks at an acceleration of 1.5 V / T, so the drive that is left after resistance fixes T.
# Short travels never reach the cruising speed and lower V instead.
def driveSegments(opts):
    distance, load, drive, resist, cruise, startT, brakeT = opts.distance, opts.load, opts.drive, opts.resist, opts.cruise, opts.startT, opts.brakeT
    up = max(drive - resist, drive / 2)
    down = drive + resist
    def riseOf(V):
        return max(startT, div(1.5 * V * load, up))
    def fallOf(V):
        return max(brakeT, div(1.5 * V * load, down))
    def ramps(V):
        return V * (riseOf(V) + fallOf(V)) / 2
    V = cruise
    if ramps(V) > distance:
        lo = 0
        hi = V
        k = 0
        while k < 80:
            mid = (lo + hi) / 2
            if ramps(mid) > distance:
                hi = mid
            else:
                lo = mid
            k += 1
        V = lo
    rise = riseOf(V)
    fall = fallOf(V)
    cruiseT = max(0, div(distance - ramps(V), V))
    return Obj(segments=[Obj(T=rise, v=V, phase="accelerate"), Obj(T=cruiseT, v=V, phase="cruise"), Obj(T=fall, v=0,
        phase="brake")], peakPush=div(1.5 * V * load, rise) + resist)

# ── A person at work ─────────────────────────────────────────────────────────
def planLeafSwing(opts):
    """Swing of a hinged leaf by hand from `from` to `to`. Give `width` and either `inertia` or
    `mass`; `arm` is the hinge line to the hand and defaults to 0.07 m inside the free edge.
    `resist` is the moment against the motion: hinge friction, plus a closer while opening. `pace`
    scales the whole motion in time, 0.7 careful to 1.35 brisk, and the hand force with its square,
    as moving the same mass faster takes. `peakForce` on the plan is what the hand
    has to supply at its worst moment.
    """
    mass = opts.mass
    if mass is undefined:
        mass = None
    width = opts.width
    inertia = opts.inertia
    if inertia is undefined:
        inertia = None
    arm = opts.arm
    if arm is undefined:
        arm = width - 0.07
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    to = opts.to
    resist = opts.resist
    if resist is undefined:
        resist = 0
    pace = opts.pace
    if pace is undefined:
        pace = 1
    force = opts.force
    if force is undefined:
        force = None
    peakSpeed = opts.peakSpeed
    if peakSpeed is undefined:
        peakSpeed = None
    fn = "planLeafSwing"
    positive(width, "width", fn)
    positive(arm, "arm", fn)
    positive(pace, "pace", fn)
    angle = finite(to, "to", fn) - finite(from_, "from", fn)
    I = leafInertia(mass, width) if nil(inertia) else inertia
    positive(I, "inertia", fn)
    positive(abs(angle), "angle", fn)
    push = positive(handForceFor(default(mass, div(3 * I, width ** 2))) * pace * pace if nil(force) else force, "force",
        fn)
    cap = HAND.maxAngular if width >= 0.5 else HAND.maxAngularSmall
    cruise = min(min(cap, div(HAND.speed, arm)) * pace, cap * 1.25) if nil(peakSpeed) else peakSpeed
    # Long enough for the body behind the hand, and for the limits an audit will apply.
    topAcc = angularLimits(arm)[1]
    startT = max(div(0.15 + 0.27 * arm, pace), div(1.5 * cruise, 0.9 * topAcc))
    src = driveSegments(Obj(distance=abs(angle), load=I, drive=push * arm, resist=max(0, resist), cruise=cruise,
        startT=startT, brakeT=startT * 1.1))
    segments, peakPush = src.segments, src.peakPush
    return makePlan(fn, from_, js_sign(angle), segments, Obj(to=to, unit="rad", driver="hand", arm=arm, inertia=I,
        peakForce=div(peakPush, arm)))

def planSlide(opts):
    """Travel of a sliding part by hand, in metres: `mass` includes any counterweights that move with
    it. `friction` is a force in newtons, or give `mu` for a part whose weight rests on its track.
    """
    mass = opts.mass
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    to = opts.to
    mu = opts.mu
    if mu is undefined:
        mu = 0
    friction = opts.friction
    if friction is undefined:
        friction = None
    pace = opts.pace
    if pace is undefined:
        pace = 1
    force = opts.force
    if force is undefined:
        force = None
    peakSpeed = opts.peakSpeed
    if peakSpeed is undefined:
        peakSpeed = None
    fn = "planSlide"
    positive(mass, "mass", fn)
    positive(pace, "pace", fn)
    travel = finite(to, "to", fn) - finite(from_, "from", fn)
    positive(abs(travel), "travel", fn)
    resist = default(friction, mu * mass * GRAVITY)
    push = positive(max(handForceFor(mass) * pace * pace, resist * 1.6) if nil(force) else force, "force", fn)
    cruise = min(1.1, 0.5 + 0.5 * abs(travel)) * pace if nil(peakSpeed) else peakSpeed
    src = driveSegments(Obj(distance=abs(travel), load=mass, drive=push, resist=resist, cruise=cruise, startT=div(0.25,
        pace), brakeT=div(0.3, pace)))
    segments, peakPush = src.segments, src.peakPush
    return makePlan(fn, from_, js_sign(travel), segments, Obj(to=to, unit="m", driver="hand", mass=mass,
        friction=resist, peakForce=peakPush))

# ── Springs, closers and friction ────────────────────────────────────────────
def planCloserSwing(opts):
    """A leaf shut by its closer. The sweep runs at the speed that takes `sweepSeconds` from 90 to 12
    degrees, then the leaf picks up to its latching speed, which the last `latchAngle` needs to
    push the bolt home, and meets the stop at rest. `moment` is what the closer supplies (N m), the
    least closing moment of its size. `spring: true` is a spring hinge, which has no hydraulic
    sweep and is only held to 1.5 s from 70 degrees.
    """
    from_ = opts["from"]
    inertia = opts.inertia
    moment = opts.moment
    if moment is undefined:
        moment = 18
    latchAngle = opts.latchAngle
    if latchAngle is undefined:
        latchAngle = 12 * DEG
    sweepSeconds = opts.sweepSeconds
    if sweepSeconds is undefined:
        sweepSeconds = None
    latchSeconds = opts.latchSeconds
    if latchSeconds is undefined:
        latchSeconds = None
    spring = opts.spring
    if spring is undefined:
        spring = False
    fn = "planCloserSwing"
    positive(from_, "from", fn)
    positive(inertia, "inertia", fn)
    positive(latchAngle, "latchAngle", fn)
    positive(moment, "moment", fn)
    sweep = div(78 * DEG, positive((OPERATION_TIMES.springClose.value if spring else OPERATION_TIMES.closerSweep.value)
        if nil(sweepSeconds) else sweepSeconds, "sweepSeconds", fn))
    latch = div(latchAngle, positive((0.42 if spring else 0.8) if nil(latchSeconds) else latchSeconds, "latchSeconds",
        fn))
    # The closer has to supply the acceleration as well, however slow it is.
    riseT = max(0.35 if spring else 0.7, div(1.5 * sweep * inertia, moment))
    blendT = 0.35
    landing = min(latchAngle * 0.25, 2.5 * DEG)
    landT = div(2 * landing, latch)
    early = sweep * riseT / 2
    blend = (sweep + latch) / 2 * blendT
    inLatch = latchAngle - landing - blend / 2
    inSweep = from_ - latchAngle - early - blend / 2
    if inSweep >= 0 and inLatch >= 0:
        return makePlan(fn, from_, -1, [Obj(T=riseT, v=sweep, phase="release"), Obj(T=div(inSweep, sweep), v=sweep,
            phase="sweep"), Obj(T=blendT, v=latch, phase="latching"), Obj(T=div(inLatch, latch), v=latch,
            phase="latching"), Obj(T=landT, v=0, phase="land")], Obj(to=0, unit="rad",
            driver="spring" if spring else "closer", moment=moment, sweepSpeed=sweep, latchSpeed=latch))
    # Let go close to the frame: one slow motion straight into the latch.
    segments = driveSegments(Obj(distance=from_, load=inertia, drive=moment, resist=0, cruise=min(sweep, latch),
        startT=0.35, brakeT=0.3)).segments
    return makePlan(fn, from_, -1, segments, Obj(to=0, unit="rad", driver="spring" if spring else "closer",
        moment=moment, sweepSpeed=sweep, latchSpeed=latch))

def planRelease(plan, opts):
    """Cuts a hand-driven plan at time `at` and lets the part run on under friction: `decel` is
    friction over inertia (`mu * g` for a slider, moment over inertia for a leaf), `drag` a rate
    for grease, brushes and air. The part may travel to `limit`; a `cushion` before it brings
    the part to rest there instead of letting it strike.
    """
    at, decel, drag, limit, cushion = fields(opts, at=undefined, decel=undefined, drag=0, limit=None, cushion=None)
    fn = "planRelease"
    positive(decel, "decel", fn)
    if not drag >= 0:
        raise RangeError(f"{fn}: drag must be zero or positive")
    if not (at > 0 and at < plan.duration):
        raise RangeError(f"{fn}: at must lie inside the driven motion")
    i = 0
    while i < plan.count - 1 and at >= plan.t[i + 1]:
        i += 1
    if js_at(plan.mode, i) == COAST:
        raise RangeError(f"{fn}: the part has already been released")
    s = evalLeaf(at, plan)
    v0 = abs(s.velocity)
    gone = plan.sign * (s.position - plan["from"])
    positive(v0, "speed at release", fn)
    segments = []
    for k in range(i):
        segments.append(Obj(T=plan.t[k + 1] - plan.t[k], v=plan.v[k + 1], phase=plan.phases[k]))
    segments.append(Obj(T=at - plan.t[i], v=v0, span=plan.span[i], goal=plan.goal[i], phase=plan.phases[i]))
    free = coastTime(v0, decel, drag)
    reach = gone + coastDistance(v0, decel, drag, free)
    room = math.inf if limit is None else plan.sign * (limit - plan["from"])
    if room < gone:
        raise RangeError(f"{fn}: the limit lies behind the release point")
    if reach <= room:
        segments.append(Obj(T=free, v=0, coast=True, decel=decel, drag=drag, phase="coast"))
    else:
        # Long enough to stop within the acceleration limit, as far as the room allows.
        gentle = div(0.95 * v0 * v0, LEAF_LIMITS.maxAcceleration if plan.unit == "rad"
            else LEAF_LIMITS.maxSlideAcceleration)
        soft = min(max(gentle, 4 * DEG if plan.unit == "rad" else 0.02) if nil(cushion) else cushion,
            (room - gone) * 0.98)
        lo = 0
        hi = free
        for k in range(60):
            mid = (lo + hi) / 2
            if gone + coastDistance(v0, decel, drag, mid) < room - soft:
                lo = mid
            else:
                hi = mid
        vc = coastSpeed(v0, decel, drag, lo)
        left = room - gone - coastDistance(v0, decel, drag, lo)
        segments.extend([Obj(T=lo, v=vc, coast=True, decel=decel, drag=drag, phase="coast"), Obj(T=div(2 * left, vc),
            v=0, phase="cushion")])
    return makePlan(fn, plan["from"], plan.sign, segments, Obj(unit=plan.unit, driver="friction", releasedAt=at))

def planRevolve(opts):
    """A revolving door walked through `through` radians and left to coast. The walker's hand meets
    the wing at `arm`; `friction` is the moment of seals and bearing, `drag` their viscous part.
    """
    inertia = opts.inertia
    radius = opts.radius
    arm = opts.arm
    if arm is undefined:
        arm = radius * 0.72
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    through = opts.through
    if through is undefined:
        through = PI
    walkSpeed = opts.walkSpeed
    if walkSpeed is undefined:
        walkSpeed = 0.68
    maxSpeed = opts.maxSpeed
    if maxSpeed is undefined:
        maxSpeed = 1.2
    friction = opts.friction
    if friction is undefined:
        friction = 12
    drag = opts.drag
    if drag is undefined:
        drag = 0.08
    force = opts.force
    if force is undefined:
        force = 60
    fn = "planRevolve"
    positive(inertia, "inertia", fn)
    positive(arm, "arm", fn)
    positive(through, "through", fn)
    cruise = min(div(positive(walkSpeed, "walkSpeed", fn), arm), positive(maxSpeed, "maxSpeed", fn))
    net = max(force * arm - friction, 0.5 * force * arm)
    riseT = min(max(0.5, div(1.5 * cruise * inertia, net)), div(2 * through, cruise))
    steady = max(0, div(through, cruise) - riseT / 2)
    decel = div(positive(friction, "friction", fn), inertia)
    return makePlan(fn, from_, 1, [Obj(T=riseT, v=cruise, phase="push"), Obj(T=steady, v=cruise, phase="walk"),
        Obj(T=coastTime(cruise, decel, drag), v=0, coast=True, decel=decel, drag=drag, phase="coast")], Obj(unit="rad",
        driver="walker", arm=arm, inertia=inertia, releasedAt=riseT + steady, peakForce=div(div(1.5 * cruise * inertia,
        riseT) + friction, arm)))

# ── Handle and leaf on one clock ─────────────────────────────────────────────
def doorActionState():
    """Reused result of `evalDoorAction`."""
    return Obj(position=0, done=False, angle=0, velocity=0, acceleration=0, handle=0, handleVelocity=0, latched=True,
        phase="")

def planDoorAction(opts):
    """Opening or closing with the handle on the same clock. Opening turns the handle to `release`
    (the angle that frees the bolt), waits `lag`, then swings; the handle springs back once the
    leaf has left `latchAngle`. Closing swings to the stop and latches there. Pass `swing` (any
    leaf plan) or the options of `planLeafSwing`; `release: 0` is a leaf with no latch.
    """
    swing = opts.swing
    if swing is undefined:
        swing = None
    release = opts.release
    if release is undefined:
        release = 0
    latchAngle = opts.latchAngle
    if latchAngle is undefined:
        latchAngle = 3 * DEG
    handleSeconds = opts.handleSeconds
    if handleSeconds is undefined:
        handleSeconds = OPERATION_TIMES.handleTurn.value
    lag = opts.lag
    if lag is undefined:
        lag = OPERATION_TIMES.unlatchLag.value
    returnSeconds = opts.returnSeconds
    if returnSeconds is undefined:
        returnSeconds = OPERATION_TIMES.handleReturn.value
    leaf = omit(opts, "swing", "release", "latchAngle", "handleSeconds", "lag", "returnSeconds")
    fn = "planDoorAction"
    motion = swing or planLeafSwing(leaf)
    opening = motion.sign > 0
    turns = release != 0 and opening
    # A long turn takes as long as the wrist needs at its own top speed.
    wrist = div(1.875 * abs(release), 0.92 * LEAF_LIMITS.maxHandleSpeed)
    turnT = max(positive(handleSeconds, "handleSeconds", fn), wrist) if turns else 0
    start = turnT + (max(0, lag) if turns else 0)
    clear = start + default(timeAtPosition(motion, motion["from"] + latchAngle), 0) if turns else 0
    returnT = max(positive(returnSeconds, "returnSeconds", fn), wrist) if turns else 0
    return freeze_data(Obj(swing=motion, release=release if turns else 0, latchAngle=latchAngle, turnT=turnT,
        start=start, clear=clear, returnT=returnT, opening=opening, duration=max(start + motion.duration,
        clear + returnT)))

def evalDoorAction(t, plan, out=None):
    """Leaf angle and handle rotation at time `t`; allocates nothing when `out` is given."""
    res = out or doorActionState()
    tau = t - plan.start
    evalLeaf(tau, plan.swing, res)
    res.angle = res.position
    handle = 0
    rate = 0
    if plan.release != 0 and t > 0:
        if t < plan.turnT:
            handle = jerkless(div(t, plan.turnT))
            rate = div(jerklessRate(div(t, plan.turnT)), plan.turnT)
        elif t < plan.clear:
            handle = 1
        elif t < plan.clear + plan.returnT:
            u = div(t - plan.clear, plan.returnT)
            handle = 1 - jerkless(u)
            rate = div(-jerklessRate(u), plan.returnT)
    res.handle = plan.release * handle
    res.handleVelocity = plan.release * rate
    res.latched = t < plan.turnT and plan.release != 0 if plan.opening else res.done and plan.swing.to <= 1e-9
    if t > 0 and tau <= 0:
        res.phase = "handle" if t < plan.turnT else "unlatch"
    return res

# ── Buttons, rockers and toggles ─────────────────────────────────────────────
def pressState():
    """Reused result of `evalPress`."""
    return Obj(position=0, acceleration=0, done=False, depth=0, velocity=0, actuated=False, phase="")

def planPress(opts):
    """A press through `travel` (metres, or radians for a toggle). A button follows the finger, stays
    down for `hold` and springs back. With `snapAt`, the contact is over-centre: past that point
    its spring throws it to the far side in a few hundredths of a second, where it stays. `stays`
    is a part with no spring at all, such as a dial.
    """
    travel, actuation, press, hold, release, snapAt, snapSeconds, stays = fields(opts, travel=undefined,
        actuation=undefined, press=undefined, hold=0.12, release=0.16, snapAt=None, snapSeconds=0.03, stays=False)
    if actuation is undefined:
        actuation = travel * 0.6
    if press is undefined:
        press = OPERATION_TIMES.press.value
    fn = "planPress"
    positive(travel, "travel", fn)
    positive(press, "press", fn)
    if not (actuation > 0 and actuation <= travel):
        raise RangeError(f"{fn}: actuation must lie inside the travel")
    if snapAt is None:
        if stays:
            return freeze_data(Obj(snap=None, travel=travel, actuation=actuation, press=press, hold=math.inf, release=1,
                duration=press))
        return freeze_data(Obj(snap=None, travel=travel, actuation=actuation, press=press, hold=max(0, hold),
            release=positive(release, "release", fn), duration=press + max(0, hold) + release))
    if not (number(snapAt) > 0 and number(snapAt) < travel):
        raise RangeError(f"{fn}: snapAt must lie inside the travel")
    v1 = div(2 * snapAt, press)
    a = snapSeconds * 0.4
    b = snapSeconds * 0.6
    v2 = max(v1, div(2 * (travel - snapAt) - a * v1, a + b))
    segments = [Obj(T=press, v=v1, phase="press"), Obj(T=a, v=v2, phase="snap"),
        Obj(T=div(2 * (travel - snapAt - a * (v1 + v2) / 2), v2), v=0, phase="snap")]
    snap = makePlan(fn, 0, 1, segments, Obj(unit="press", driver="finger"))
    return freeze_data(Obj(snap=snap, travel=travel, actuation=snapAt, press=press, hold=0, release=0,
        duration=snap.duration))

def evalPress(t, plan, out=None):
    """Depth of a press at time `t`; `actuated` follows the depth, never the clock."""
    res = out or pressState()
    if plan.snap:
        evalLeaf(t, plan.snap, res)
        res.depth = res.position
    else:
        back = t - plan.press - plan.hold
        if not t > 0 or back >= plan.release:
            res.depth = 0
            res.velocity = 0
            res.phase = "end" if t > 0 else "start"
        elif t < plan.press:
            res.depth = plan.travel * jerkless(div(t, plan.press))
            res.velocity = div(plan.travel * jerklessRate(div(t, plan.press)), plan.press)
            res.phase = "press"
        elif back <= 0:
            res.depth = plan.travel
            res.velocity = 0
            res.phase = "hold"
        else:
            res.depth = plan.travel * (1 - jerkless(div(back, plan.release)))
            res.velocity = div(-plan.travel * jerklessRate(div(back, plan.release)), plan.release)
            res.phase = "return"
    res.actuated = res.depth >= plan.actuation
    return res

# ── Audit ────────────────────────────────────────────────────────────────────
def auditLeafMotion(sample, opts=undefined):
    """Samples a motion as a viewer would see it and reports what no real leaf does. `sample(t)`
    returns the position, or `{ position | angle, handle }`; it must rest before 0 and after
    `seconds`. A room door is held to the measured limits, a smaller leaf of hand radius `arm` to
    the same speed at the hand. Codes: `LEAF_START_SPEED`, `LEAF_END_SPEED`, `LEAF_OVERSPEED`,
    `LEAF_ACCELERATION`, `LEAF_BELOW_STOP`, `LEAF_BEFORE_HANDLE`, `HANDLE_OVERSPEED`,
    `CLOSER_TOO_FAST`. Options: `unit` 'rad' or 'm', `release` (handle angle that frees the
    bolt), `latchAngle`, `driver` ('closer' or 'spring' adds their closing-time rule).
    """
    seconds, fps, unit, release, latchAngle, arm, driver, maxSpeed, maxAcceleration = fields(opts, seconds=undefined,
        fps=120, unit="rad", release=0, latchAngle=undefined, arm=None, driver="hand", maxSpeed=None,
        maxAcceleration=None)
    if latchAngle is undefined:
        latchAngle = 1 * DEG
    positive(seconds, "seconds", "auditLeafMotion")
    speedLimit, accLimit = take([LEAF_LIMITS.maxSlideSpeed, LEAF_LIMITS.maxSlideAcceleration] if unit == "m"
        else angularLimits(arm), 2)
    topSpeed = default(maxSpeed, speedLimit)
    topAcc = default(maxAcceleration, accLimit)
    dt = div(1, fps)
    n = math.ceil(seconds * fps)
    violations = []
    seen = Set()
    def add(code=undefined, t=undefined, measured=undefined, required=undefined, message=undefined, *_):
        if seen.has(code):
            return
        seen.add(code)
        violations.append(Obj(code=code, t=t, measured=measured, required=required, message=message))
    def read(t=undefined, *_):
        r = sample(t)
        return Obj(x=r, h=None) if is_number(r) else Obj(x=r.position if nil(r.angle) else r.angle, h=default(r.handle,
            None))
    first = read(-dt)
    prev = first
    vPrev = 0
    peakSpeed = 0
    peakAcceleration = 0
    began = None
    ended = 0
    at90 = None
    at70 = None
    at12 = None
    shut = None
    for i in range(n + 2 + 1):
        t = i * dt
        s = read(t)
        if not is_finite(s.x):
            add("LEAF_START_SPEED", t, s.x, "finite", "the position is not a number")
            break
        v = div(s.x - prev.x, dt)
        a = div(v - vPrev, dt)
        if began is None and abs(s.x - first.x) > 1e-9:
            began = t
        if abs(v) > 1e-6:
            ended = t
        peakSpeed = max(peakSpeed, abs(v))
        peakAcceleration = max(peakAcceleration, abs(a))
        # One frame of the allowed acceleration is the most speed a first or last frame may show.
        step = topAcc * dt
        if vPrev == 0 and abs(v) > step:
            add("LEAF_START_SPEED", t, abs(v), step, "the leaf is already moving fast on its first frame")
        if abs(vPrev) > step and abs(v) < 1e-6:
            add("LEAF_END_SPEED", t, abs(vPrev), step, "the leaf stops dead from speed")
        if i == n + 2 and abs(v) > 1e-6:
            add("LEAF_END_SPEED", t, abs(v), 0, "the leaf is still moving at the end")
        if abs(v) > topSpeed:
            add("LEAF_OVERSPEED", t, abs(v), topSpeed, "the leaf moves faster than a hand can drive it")
        if abs(a) > topAcc * 1.02:
            add("LEAF_ACCELERATION", t, abs(a), topAcc, "the leaf changes speed too abruptly")
        if s.x < -1e-9:
            add("LEAF_BELOW_STOP", t, s.x, 0, "the leaf passes through its stop")
        if s.h is not None:
            hv = div(abs(s.h - (s.h if nil(prev.h) else prev.h)), dt)
            if hv > LEAF_LIMITS.maxHandleSpeed:
                add("HANDLE_OVERSPEED", t, hv, LEAF_LIMITS.maxHandleSpeed, "the handle turns faster than a wrist")
            if release != 0 and first.x < latchAngle and prev.x <= latchAngle and s.x > latchAngle * 0.2 and abs(s.h) < LEAF_LIMITS.handleShare * abs(release):
                add("LEAF_BEFORE_HANDLE", t, abs(s.h), LEAF_LIMITS.handleShare * abs(release),
                    "the leaf leaves its latch before the handle has turned")
        if at90 is None and s.x <= 90 * DEG:
            at90 = t
        if at70 is None and s.x <= 70 * DEG:
            at70 = t
        if at12 is None and s.x <= 12 * DEG:
            at12 = t
        if shut is None and s.x <= 1e-6:
            shut = t
        prev = s
        vPrev = v
    if driver == "closer" and first.x >= 90 * DEG - 1e-9 and at12 - at90 < LEAF_LIMITS.closerSeconds - dt:
        add("CLOSER_TOO_FAST", at12, at12 - at90, LEAF_LIMITS.closerSeconds,
            "the closer sweeps faster than access rules allow")
    if driver == "spring" and first.x >= 70 * DEG and shut - at70 < LEAF_LIMITS.springSeconds - dt:
        add("CLOSER_TOO_FAST", shut, shut - at70, LEAF_LIMITS.springSeconds,
            "the spring hinge shuts faster than access rules allow")
    return Obj(ok=len(violations) == 0, violations=violations, stats=Obj(peakSpeed=peakSpeed,
        peakAcceleration=peakAcceleration, began=began, duration=0 if began is None else ended - began + dt,
        sweepTime=at12 - at90 if at12 is not None and at90 is not None else None))


__all__ = ["OPERATION_SOURCES", "OPERATION_TIMES", "LEAF_LIMITS", "leafInertia", "handForceFor", "hingeFriction",
    "leafState", "evalLeaf", "timeAtPosition", "planLeafSwing", "planSlide", "planCloserSwing", "planRelease",
    "planRevolve", "doorActionState", "planDoorAction", "evalDoorAction", "pressState", "planPress", "evalPress",
    "auditLeafMotion"]
