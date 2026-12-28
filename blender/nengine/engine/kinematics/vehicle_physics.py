# SPDX-License-Identifier: MIT
# Translated from src/kinematics/vehicle_physics.js. Do not edit.
"""NEngine Frame-Pure Vehicle Dynamics & Physics Validation (`src/kinematics/vehicle_physics.js`)

Seek-safe, stateless, deterministic dynamics planners for all 10 NEngine vehicle classes:
  - Road 4-wheelers (`planRoadVehicleMotion`): Ackermann steering, exact non-slip wheel
    roll (omega = v / R), acceleration squat & braking nose-dive (deg/g), lateral curve
    body roll (deg/g), damped brake-stop pitch settle, and optional carriage C-spring trot.
  - Two-wheelers (`planTwoWheelerMotion`): centripetal curve lean phi = -atan(v^2*k / g),
    braking fork dive, non-slip wheel roll, bicycle crank cadence vs coast, kickstand
    retract before roll-off & deploy after full stop.
  - Watercraft (`planWatercraftMotion`): hydrodynamic bow pitch-up on acceleration,
    quadratic water-drag coast-down, gentle wave heave/roll, synced oar stroke & propeller.
  - Rail tram (`planTramMotion`): comfortable electric traction ramp (0.9..1.2 m/s^2) and
    service brake settle (-1.1..1.6 m/s^2) with exact bogie wheel roll.
  - Handcart (`planHandcartMotion`): rear drop-leg lift pitch before rolling, cobble micro-
    vibration while moving, smooth set-down to y = 0 at stop.
  - Physics audit gate (`auditVehiclePhysics`): verifies finite states, non-slip wheel
    rolling, longitudinal accel/brake bounds, pitch squat/dive signs, curve lean/roll
    signs, and kickstand/door safety locks while moving (supports `proveAudit`).

Units: SI (metres, seconds, radians). Right-handed Y-up, vehicle forward +Z, left +X.
Pitch sign (about +X): pitch < 0 = nose UP (squat / bow-rise), pitch > 0 = nose DOWN (dive).
Roll sign (about +Z):  roll < 0 = lean LEFT (+X), roll > 0 = lean RIGHT (-X).
"""
import math
from ..js import (Float64Array, Obj, RangeError, at as js_at, call, default, div, every, fields, fixed, freeze_data,
    get, is_finite, length, merge, nil, number, rem, text, truthy, undefined)
from ..core.math import (clamp, lerp, cosEase, sin, cos, pi)
from ..validation.proof import withChecked

G_ACCEL = 9.80665
DEG = pi / 180

VEHICLE_PHYSICS_DEFAULTS = freeze_data(Obj(parked_car=freeze_data(Obj(category="road", wheelbase=2.52, trackWidth=1.27,
    wheelRadius=0.310, maxAccel=2.8, maxBrake=4.5, cruiseSpeed=5.5, pitchDegPerG=2.2, rollDegPerG=4.6, settleHz=1.8)),
    delivery_van=freeze_data(Obj(category="road", wheelbase=2.88, trackWidth=1.49, wheelRadius=0.340, maxAccel=2.2,
    maxBrake=3.8, cruiseSpeed=5.0, pitchDegPerG=2.4, rollDegPerG=5.4, settleHz=1.6)),
    city_bus=freeze_data(Obj(category="road", wheelbase=3.98, trackWidth=1.88, wheelRadius=0.450, maxAccel=1.35,
    maxBrake=1.95, cruiseSpeed=4.8, pitchDegPerG=1.8, rollDegPerG=5.0, settleHz=1.3)),
    horse_carriage=freeze_data(Obj(category="road", wheelbase=2.08, trackWidth=1.49, wheelRadius=0.540, maxAccel=1.25,
    maxBrake=1.80, cruiseSpeed=3.2, pitchDegPerG=3.2, rollDegPerG=6.2, settleHz=1.5, trotHz=2.2)),
    bicycle=freeze_data(Obj(category="two_wheeler", wheelbase=1.08, trackWidth=0, wheelRadius=0.340, maxAccel=1.8,
    maxBrake=3.2, cruiseSpeed=3.8, diveDegPerG=2.4, maxLeanRad=32 * DEG, hasKickstand=True)),
    motor_scooter=freeze_data(Obj(category="two_wheeler", wheelbase=1.18, trackWidth=0, wheelRadius=0.220, maxAccel=2.5,
    maxBrake=4.0, cruiseSpeed=5.2, diveDegPerG=2.8, maxLeanRad=34 * DEG, hasKickstand=True)),
    tram_car=freeze_data(Obj(category="tram", wheelbase=3.12, trackWidth=1.435, wheelRadius=0.340, maxAccel=1.30,
    maxBrake=1.75, cruiseSpeed=4.6, pitchDegPerG=1.0, settleHz=1.4)), handcart=freeze_data(Obj(category="handcart",
    wheelbase=0.58, trackWidth=0.87, wheelRadius=0.330, maxAccel=1.10, maxBrake=1.60, cruiseSpeed=1.25,
    liftPitchRad=0.145, liftY=0.042)), rowboat=freeze_data(Obj(category="watercraft", length=3.53, wheelRadius=0,
    maxAccel=0.95, maxBrake=1.20, cruiseSpeed=1.45, bowRiseDegPerG=18.0, waveHeave=0.016, waveRollDeg=1.9, waveHz=0.42,
    dragCoeff=0.35)), harbor_launch=freeze_data(Obj(category="watercraft", length=5.10, wheelRadius=0, maxAccel=1.35,
    maxBrake=1.60, cruiseSpeed=3.4, bowRiseDegPerG=14.0, waveHeave=0.022, waveRollDeg=1.6, waveHz=0.36,
    dragCoeff=0.12))))

def ackermannAngles(steerRad, wheelbase, trackWidth):
    """Exact Ackermann steering angles `{ inner, outer, left, right }` for a given center
    bicycle-model steering angle `steerRad` (+left / -right), `wheelbase`, and `trackWidth`.
    """
    tanD = math.tan(steerRad)
    if abs(tanD) < 1e-7:
        return Obj(left=0, right=0, inner=0, outer=0)
    left = math.atan(wheelbase * tanD / max(0.25, wheelbase - 0.5 * trackWidth * tanD))
    right = math.atan(wheelbase * tanD / max(0.25, wheelbase + 0.5 * trackWidth * tanD))
    inner = left if steerRad >= 0 else right
    outer = right if steerRad >= 0 else left
    return Obj(left=left, right=right, inner=inner, outer=outer)

# ── Frame-Pure Smooth C^2 Speed & Trajectory Integrator ──────────────────────
def buildMotionTable(opts):
    """Builds a deterministic, seek-safe longitudinal speed profile from sequential segments:
      each segment: `{ duration, fromSpeed, toSpeed, mode?: 'hold'|'accel'|'brake'|'drag', dragCoeff? }`.
    Pre-tabulates cumulative arc-length `s(t)`, world `(x, z, yaw)` along curvature `kappa(s)`
    at 240 Hz with exact cubic-Hermite/linear interpolation so `at(t)` is O(1) and bit-exact
    under any seek order!
    """
    segments, startX, startZ, startYaw, curvature, steerEaseSec, hz = fields(opts, segments=undefined, startX=0,
        startZ=0, startYaw=0, curvature=0, steerEaseSec=0.9, hz=240)
    # number or (s, t) => kappa (1/m; >0 turns left toward +X)
    # D6: smooth >= 0.8 s steering curvature ramp-in / ramp-out (ZERO 1-frame snap!)
    if not isinstance(segments, list) or len(segments) == 0:
        raise RangeError("buildMotionTable: segments must be a non-empty array")
    segs = []
    tAcc = 0
    for seg in segments:
        dur = max(1e-4, number(seg.duration))
        segs.append(Obj(t0=tAcc, t1=tAcc + dur, dur=dur, v0=number(default(seg.fromSpeed, 0)),
            v1=number(default(seg.fromSpeed if nil(seg.toSpeed) else seg.toSpeed, 0)),
            mode=seg.mode or ("accel" if seg.toSpeed > seg.fromSpeed else "brake" if seg.toSpeed < seg.fromSpeed
            else "hold"), dragCoeff=default(seg.dragCoeff, 0)))
        tAcc += dur
    duration = tAcc
    def evalVelAccel(tRaw):
        t = clamp(tRaw, 0, duration)
        seg = segs[len(segs) - 1]
        for i in range(len(segs)):
            if t <= segs[i].t1 + 1e-12:
                seg = segs[i]
                break
        u = clamp(div(t - seg.t0, seg.dur), 0, 1)
        if seg.mode == "drag" and seg.v0 > 1e-5 and seg.dragCoeff > 0:
            # Smooth C^1 quadratic hydrodynamic water-drag (tau=0.25s throttle-off/oar-finish onset, tapered gently to v1)!
            dtLoc = u * seg.dur
            tau = 0.25
            expTerm = math.exp(-dtLoc / tau)
            rDt = dtLoc - tau * (1 - expTerm)
            drDt = 1 - expTerm
            vNat = div(seg.v0, 1 + seg.dragCoeff * seg.v0 * rDt)
            aNat = -seg.dragCoeff * vNat * vNat * drDt
            w = clamp((u - 0.45) / 0.55, 0, 1)
            taper = 1 - cosEase(w)
            v_2 = lerp(seg.v1, vNat, taper)
            dvEnd = -(vNat - seg.v1) * div(pi, 2 * 0.55 * seg.dur) * sin(pi * w) if u > 0.45 else 0
            return Obj(v=v_2, a=aNat * taper + dvEnd, mode=seg.mode)
        # Raised-cosine smooth C^1/C^2 velocity ramp: zero jerk impulses at segment boundaries!
        s = cosEase(u)
        dsdt = div(pi, 2 * seg.dur) * sin(pi * u)
        v = lerp(seg.v0, seg.v1, s)
        a = (seg.v1 - seg.v0) * dsdt
        return Obj(v=v, a=a, mode=seg.mode)

    steps = max(2, math.ceil(duration * hz))
    dt = duration / steps
    sArr = Float64Array(steps + 1)
    xArr = Float64Array(steps + 1)
    zArr = Float64Array(steps + 1)
    yawArr = Float64Array(steps + 1)
    vArr = Float64Array(steps + 1)
    aArr = Float64Array(steps + 1)
    kArr = Float64Array(steps + 1)

    # D6: Find moving time span [tMoveStart, tMoveEnd] so constant curvature eases in & out smoothly over >= 0.8 s!
    tMoveStart = 0
    tMoveEnd = duration
    for seg in segs:
        if seg.v0 > 1e-4 or seg.v1 > 1e-4:
            tMoveStart = seg.t0
            break
    for i in range(len(segs) - 1, -1, -1):
        if segs[i].v0 > 1e-4 or segs[i].v1 > 1e-4:
            tMoveEnd = segs[i].t1
            break
    easeDur = max(0.8, steerEaseSec)
    rawKappa = curvature if callable(curvature) else (lambda *_: curvature)
    def evalKappa(sVal, tVal):
        base = rawKappa(sVal, tVal)
        if callable(curvature) or abs(base) < 1e-9:
            return base
        if tVal <= tMoveStart or tVal >= tMoveEnd:
            return 0
        span = max(0.1, tMoveEnd - tMoveStart)
        e = min(easeDur, span * 0.45)
        wIn = cosEase(clamp((tVal - tMoveStart) / e, 0, 1))
        wOut = cosEase(clamp((tMoveEnd - tVal) / e, 0, 1))
        return base * wIn * wOut
    s = 0
    x = startX
    z = startZ
    yaw = startYaw
    for i in range(steps + 1):
        t = i * dt
        src = evalVelAccel(t)
        v, a = src.v, src.a
        kap = evalKappa(s, t)
        sArr[i] = s
        xArr[i] = x
        zArr[i] = z
        yawArr[i] = yaw
        vArr[i] = v
        aArr[i] = a
        kArr[i] = kap
        if i < steps:
            # Midpoint RK2 integration for exact path & wheel-roll consistency!
            vMid = evalVelAccel(t + dt * 0.5).v
            ds = vMid * dt
            kMid = evalKappa(s + ds * 0.5, t + dt * 0.5)
            yawMid = yaw + 0.5 * ds * kMid
            s += ds
            x += math.sin(yawMid) * ds
            z += math.cos(yawMid) * ds
            yaw += ds * kMid

    def sample(tRaw, *_):
        t = clamp(tRaw, 0, duration)
        fx = div(t, dt)
        i0 = min(steps - 1, math.floor(fx))
        f = fx - i0
        src = evalVelAccel(t)
        v, a, mode = src.v, src.a, src.mode
        return Obj(t=t, s=lerp(sArr[i0], sArr[i0 + 1], f), x=lerp(xArr[i0], xArr[i0 + 1], f), z=lerp(zArr[i0],
            zArr[i0 + 1], f), yaw=lerp(yawArr[i0], yawArr[i0 + 1], f), speed=v, accel=a, curvature=lerp(kArr[i0],
            kArr[i0 + 1], f), mode=mode)

    return Obj(duration=duration, sample=sample, segments=segs)

def brakeStopSettle(t, segs, settleHz=undefined, amp=0.008):
    """Smooth damped-spring brake settle impulse right after a brake segment terminates."""
    if settleHz is undefined:
        settleHz = 1.6
    out = 0
    for seg in segs:
        if seg.mode == "brake" and seg.v1 < 0.05 and t >= seg.t1 and t <= seg.t1 + 1.4:
            dt = t - seg.t1
            out += amp * math.exp(-3.4 * dt) * math.sin(2 * pi * settleHz * dt)
    return out

# ── 1. Four-Wheel Road Vehicles (Car, Delivery Van, City Bus, Horse Carriage)
def planRoadVehicleMotion(opts=undefined):
    if opts is undefined:
        opts = Obj()
    kind = get(opts, "kind") if truthy(get(opts, "kind")) else "parked_car"
    def_ = js_at(VEHICLE_PHYSICS_DEFAULTS, kind) or VEHICLE_PHYSICS_DEFAULTS.parked_car
    wheelbase = def_.wheelbase if nil(get(opts, "wheelbase")) else get(opts, "wheelbase")
    trackWidth = def_.trackWidth if nil(get(opts, "trackWidth")) else get(opts, "trackWidth")
    wheelRadius = def_.wheelRadius if nil(get(opts, "wheelRadius")) else get(opts, "wheelRadius")
    pitchDegPerG = def_.pitchDegPerG if nil(get(opts, "pitchDegPerG")) else get(opts, "pitchDegPerG")
    rollDegPerG = def_.rollDegPerG if nil(get(opts, "rollDegPerG")) else get(opts, "rollDegPerG")
    settleHz = def_.settleHz if nil(get(opts, "settleHz")) else get(opts, "settleHz")
    trotHz = default(def_.trotHz if nil(get(opts, "trotHz")) else get(opts, "trotHz"), 0)

    accelDur = max(2.6, div(pi / 2 * def_.cruiseSpeed, def_.maxAccel * 0.80))
    brakeDur = max(2.4, div(pi / 2 * def_.cruiseSpeed, def_.maxBrake * 0.80))
    segments = get(opts, "segments") if truthy(get(opts, "segments")) else [Obj(duration=0.8, fromSpeed=0, toSpeed=0,
        mode="hold"), Obj(duration=accelDur, fromSpeed=0, toSpeed=def_.cruiseSpeed, mode="accel"), Obj(duration=2.0,
        fromSpeed=def_.cruiseSpeed, toSpeed=def_.cruiseSpeed, mode="hold"), Obj(duration=brakeDur,
        fromSpeed=def_.cruiseSpeed, toSpeed=0, mode="brake"), Obj(duration=1.65 if kind == "horse_carriage" else 1.0,
        fromSpeed=0, toSpeed=0, mode="hold")]
    table = buildMotionTable(Obj(segments=segments, startX=default(get(opts, "startX"), 0), startZ=default(get(opts,
        "startZ"), 0), startYaw=default(get(opts, "startYaw"), 0), curvature=default(get(opts, "curvature"), 0)))

    def at(t=undefined, *_):
        m = table.sample(t)
        latAccel = m.speed * m.speed * m.curvature  # >0 on left turn
        # Acceleration (+a) squats rear -> nose UP (pitch < 0). Braking (-a) dives nose DOWN (pitch > 0).
        pitchBase = -(m.accel / G_ACCEL) * pitchDegPerG * DEG
        pitchSettle = brakeStopSettle(m.t, table.segments, settleHz, 0.007)
        trot = 0.0025 * min(1, m.speed / 2.0) * sin(2 * pi * trotHz * m.t) if trotHz > 0 and m.speed > 0.15 else 0
        pitch = pitchBase + pitchSettle + trot
        # Outward suspension roll away from turn center: left turn (latAccel > 0) rolls right (+roll)!
        roll = latAccel / G_ACCEL * rollDegPerG * DEG
        steer = math.atan(wheelbase * m.curvature)
        ack = ackermannAngles(steer, wheelbase, trackWidth)
        wheelRoll = div(m.s, wheelRadius)
        heave = 0.009 * min(1, m.speed / 2.0) * abs(sin(pi * trotHz * m.t)) if trotHz > 0 and m.speed > 0.15 else 0
        return merge(m, kind=kind, category="road", y=heave, pitch=pitch, roll=roll, steer=steer, ackermann=ack,
            wheelRoll=wheelRoll, wheelRadius=wheelRadius, latAccel=latAccel, kickstand=0, doorOpen=0)

    horse = None
    if kind == "horse_carriage":
        moving = [g for g in table.segments if g.v0 > 1e-4 or g.v1 > 1e-4]
        last = js_at(moving, len(moving) - 1)
        stop = last.t1 - 0.05 if last and last.v1 < 1e-4 else math.inf
        total = table.sample(table.duration).s
        path = [table.sample(i / 160 * table.duration) for i in range(161)]
        def along(key, d=undefined, *_):
            i = 1
            while i < 160 and path[i].s < d:
                i += 1
            a = js_at(path, i - 1)
            b = path[i]
            return a[key] if b.s - a.s < 1e-6 else lerp(a[key], b[key], clamp(div(d - a.s, b.s - a.s), 0, 1))
        def yawAt(d, *_):
            return along("yaw", d)
        def ease(x, *_):
            c = clamp(x, 0, 1)
            return c * c * (3 - 2 * c)
        ramp = min(2.2, max(0.5, total * 0.35))
        steerAt = (lambda d=undefined, *_: math.atan(wheelbase * along("curvature", d))) if callable(get(opts,
            "curvature")) else (lambda d=undefined, *_: math.atan(wheelbase * default(get(opts, "curvature"),
            0)) * ease(d / ramp) * ease((total - d) / ramp))
        horse = Obj(stop=stop, yawAt=yawAt, steerAt=steerAt, settle=min(1.6, max(0.3, table.duration - stop)))

    def apply(vehicle, t=undefined, *_):
        st = at(t)
        # D10: Keep root planted flat at y = 0 so ALL 4 tires stay 0.00 mm on ground; pitch/roll ONLY sprung body!
        vehicle.position.set(st.x, 0, st.z)
        vehicle.rotation.order = "YXZ"
        if get(get(vehicle.userData, "api"), "setSuspension"):
            vehicle.rotation.set(0, st.yaw, 0)
            vehicle.userData.api.setSuspension(st.pitch, st.roll, st.y)
        else:
            vehicle.position.y = st.y
            vehicle.rotation.set(st.pitch, st.yaw, st.roll)
        call(get(get(vehicle.userData, "api"), "setRoll"), st.wheelRoll)
        call(get(get(vehicle.userData, "api"), "setSteer"), st.steer)
        if kind == "horse_carriage":
            steer = horse.steerAt(st.s)
            call(get(get(vehicle.userData, "api"), "setSteer"), steer)
            undefined if nil(got := get(get(vehicle.userData, "api"),
                "setHorseGait")) else vehicle.userData.api.setHorseGait(st.s, st.speed,
                Obj(stopSettle=div(st.t - horse.stop, horse.settle), curvature=st.curvature, yaw=st.yaw,
                yawAt=horse.yawAt, steer=steer, steerAt=horse.steerAt))
        return st

    return Obj(kind=kind, category="road", duration=table.duration, at=at, apply=apply, spec=merge(def_,
        wheelbase=wheelbase, trackWidth=trackWidth, wheelRadius=wheelRadius))

# ── 2. Two-Wheelers (Bicycle & Motor Scooter) ────────────────────────────────
def planTwoWheelerMotion(opts=undefined):
    if opts is undefined:
        opts = Obj()
    kind = opts.kind if truthy(opts.kind) else "bicycle"
    def_ = js_at(VEHICLE_PHYSICS_DEFAULTS, kind) or VEHICLE_PHYSICS_DEFAULTS.bicycle
    wheelbase = def_.wheelbase if nil(opts.wheelbase) else opts.wheelbase
    wheelRadius = def_.wheelRadius if nil(opts.wheelRadius) else opts.wheelRadius
    diveDegPerG = def_.diveDegPerG if nil(opts.diveDegPerG) else opts.diveDegPerG
    maxLeanRad = def_.maxLeanRad if nil(opts.maxLeanRad) else opts.maxLeanRad
    standRetractEnd = default(opts.standRetractEnd, 0.65)
    standDeployStart = default(opts.standDeployStart, None)

    accelDur = max(2.6, div(pi / 2 * def_.cruiseSpeed, def_.maxAccel * 0.80))
    brakeDur = max(2.2, div(pi / 2 * def_.cruiseSpeed, def_.maxBrake * 0.80))
    segments = opts.segments if truthy(opts.segments) else [Obj(duration=0.9, fromSpeed=0, toSpeed=0, mode="hold"),
        Obj(duration=accelDur, fromSpeed=0, toSpeed=def_.cruiseSpeed, mode="accel"), Obj(duration=2.0,
        fromSpeed=def_.cruiseSpeed, toSpeed=def_.cruiseSpeed, mode="hold"), Obj(duration=brakeDur,
        fromSpeed=def_.cruiseSpeed, toSpeed=0, mode="brake"), Obj(duration=1.0, fromSpeed=0, toSpeed=0, mode="hold")]
    table = buildMotionTable(Obj(segments=segments, startX=default(opts.startX, 0), startZ=default(opts.startZ, 0),
        startYaw=default(opts.startYaw, 0), curvature=default(opts.curvature, 0)))

    # Automatically determine safe kickstand deploy window after final stop if not specified.
    autoDeployStart = max(table.duration - 0.85, table.segments[length(table.segments) - 1].t0
        + 0.10) if nil(standDeployStart) else standDeployStart

    def at(t=undefined, *_):
        m = table.sample(t)
        latAccel = m.speed * m.speed * m.curvature
        # Centripetal lean INTO the turn: left turn (latAccel > 0) leans LEFT (roll < 0)!
        rawLean = -math.atan(latAccel / G_ACCEL)
        roll = clamp(rawLean, -maxLeanRad, maxLeanRad)
        # Braking fork dive (a < 0 -> pitch > 0 nose down); gentle rear squat under accel (a > 0 -> pitch < 0).
        pitch = -(m.accel / G_ACCEL) * diveDegPerG * DEG
        steer = math.atan(wheelbase * m.curvature)
        wheelRoll = div(m.s, wheelRadius)
        # Kickstand smoothly retracts BEFORE roll-off and deploys ONLY AFTER full stop (v = 0)!
        kickstand = 0
        if m.speed < 0.01:
            if m.t < standRetractEnd:
                kickstand = 1 - cosEase(clamp(m.t / max(0.1, standRetractEnd), 0, 1))
            elif m.t >= autoDeployStart and m.t <= table.duration:
                kickstand = cosEase(clamp((m.t - autoDeployStart) / 0.55, 0, 1))
        return merge(m, kind=kind, category="two_wheeler", y=0, pitch=pitch, roll=roll, steer=steer,
            wheelRoll=wheelRoll, wheelRadius=wheelRadius, latAccel=latAccel, kickstand=kickstand, doorOpen=0)

    def apply(vehicle, t=undefined, *_):
        st = at(t)
        # D10: Lean around tire ground line (y = 0) with rounded-crown lift; braking fork dive moves sprung frame while tires stay flush at y = 0!
        vehicle.position.set(st.x, 0, st.z)
        vehicle.rotation.order = "YXZ"
        if get(get(vehicle.userData, "api"), "setSuspension"):
            vehicle.rotation.set(0, st.yaw, st.roll)
            vehicle.userData.api.setSuspension(st.pitch, st.roll, 0)
        else:
            vehicle.rotation.set(st.pitch, st.yaw, st.roll)
        call(get(get(vehicle.userData, "api"), "setRoll"), st.wheelRoll)
        call(get(get(vehicle.userData, "api"), "setSteer"), st.steer)
        call(get(get(vehicle.userData, "api"), "setKickstand"), st.kickstand)
        return st

    return Obj(kind=kind, category="two_wheeler", duration=table.duration, at=at, apply=apply, spec=merge(def_,
        wheelbase=wheelbase, wheelRadius=wheelRadius))

# ── 3. Watercraft (Rowboat & Harbor Launch) ──────────────────────────────────
def planWatercraftMotion(opts=undefined):
    if opts is undefined:
        opts = Obj()
    kind = opts.kind if truthy(opts.kind) else "rowboat"
    def_ = js_at(VEHICLE_PHYSICS_DEFAULTS, kind) or VEHICLE_PHYSICS_DEFAULTS.rowboat
    bowRiseDegPerG = def_.bowRiseDegPerG if nil(opts.bowRiseDegPerG) else opts.bowRiseDegPerG
    waveHeave = def_.waveHeave if nil(opts.waveHeave) else opts.waveHeave
    waveRollRad = (def_.waveRollDeg if nil(opts.waveRollDeg) else opts.waveRollDeg) * DEG
    waveHz = def_.waveHz if nil(opts.waveHz) else opts.waveHz
    dragCoeff = def_.dragCoeff if nil(opts.dragCoeff) else opts.dragCoeff

    accelDur = max(2.8, div(pi / 2 * def_.cruiseSpeed, def_.maxAccel * 0.78))
    dragDur = max(3.6, div(pi / 2 * def_.cruiseSpeed, def_.maxBrake * 0.65))
    segments = opts.segments if truthy(opts.segments) else [Obj(duration=0.8, fromSpeed=0, toSpeed=0, mode="hold"),
        Obj(duration=accelDur, fromSpeed=0, toSpeed=def_.cruiseSpeed, mode="accel"), Obj(duration=2.0,
        fromSpeed=def_.cruiseSpeed, toSpeed=def_.cruiseSpeed, mode="hold"), Obj(duration=dragDur,
        fromSpeed=def_.cruiseSpeed, toSpeed=0, mode="drag", dragCoeff=dragCoeff), Obj(duration=0.8, fromSpeed=0,
        toSpeed=0, mode="hold")]
    table = buildMotionTable(Obj(segments=segments, startX=default(opts.startX, 0), startZ=default(opts.startZ, 0),
        startYaw=default(opts.startYaw, 0), curvature=default(opts.curvature, 0)))

    # D4: Find rowing window (active during accel & cruise, stopping smoothly before drag coast!)
    strokePeriod = 2.5  # 24 strokes/min (40% drive, 60% recovery!)
    driveFrac = 0.40
    tRowStart = 0
    tRowEnd = 0
    for seg in table.segments:
        if seg.mode == "accel" or seg.mode == "hold" and seg.v0 > 0.25:
            if tRowEnd == 0:
                tRowStart = seg.t0
            tRowEnd = seg.t1

    def at(t=undefined, *_):
        m = table.sample(t)
        # D4: Time-driven rowing stroke (24 strokes/min, 40% drive in water, 60% lifted recovery, stops in coast!).
        oarStroke = 0
        oarLift = 0
        strokeSurge = 0
        if kind == "rowboat":
            rowEnv = cosEase(clamp((m.t - tRowStart) / 0.45, 0, 1)) * cosEase(clamp((tRowEnd - m.t) / 0.55, 0,
                1)) if tRowEnd > tRowStart else 0
            if rowEnv > 1e-4:
                cyc = rem(rem(m.t - tRowStart, strokePeriod) + strokePeriod, strokePeriod) / strokePeriod
                if cyc < driveFrac:
                    # Drive phase (0..0.40): blades buried in water (lift = 0), sweeping smoothly catch (-0.38) -> finish (+0.38)!
                    ud = cyc / driveFrac
                    oarStroke = lerp(-0.38, 0.38, cosEase(ud)) * rowEnv
                    oarLift = 0
                    strokeSurge = 0.14 * sin(pi * ud) * rowEnv
                else:
                    # Recovery phase (0.40..1.00): blades lifted clear of water (lift peaks at 1.0), returning finish -> catch!
                    ur = div(cyc - driveFrac, 1 - driveFrac)
                    oarStroke = lerp(0.38, -0.38, cosEase(ur)) * rowEnv
                    oarLift = sin(pi * ur) ** 2 * rowEnv
        effSpeed = m.speed + strokeSurge
        # Hydrodynamic bow pitch-up on acceleration & planing speed (pitch < 0 = bow UP!).
        accelPitch = -(m.accel / G_ACCEL) * bowRiseDegPerG * DEG
        speedTrim = -0.022 * min(1, (effSpeed / max(0.5, def_.cruiseSpeed)) ** 2)
        # Smooth dock envelope so boat rests level (y=0, pitch=0, roll=0) at boarding (t=0) & disembark (t=duration)!
        dockEnv = cosEase(clamp(m.t / 0.50, 0, 1)) * cosEase(clamp((table.duration - m.t) / 0.50, 0, 1))
        wavePitch = 0.010 * sin(2 * pi * waveHz * m.t + 0.6) * dockEnv
        pitch = accelPitch + speedTrim + wavePitch
        heave = waveHeave * sin(2 * pi * waveHz * m.t) * dockEnv
        roll = waveRollRad * sin(2 * pi * waveHz * 0.85 * m.t + 1.1) * dockEnv + clamp(effSpeed * effSpeed * m.curvature
            * 0.08, -0.14, 0.14)
        propellerSpin = m.s * 14.0 if kind == "harbor_launch" else 0
        rudder = clamp(-m.curvature * 2.5, -0.55, 0.55)
        return merge(m, speed=effSpeed, kind=kind, category="watercraft", y=heave, pitch=pitch, roll=roll, steer=rudder,
            wheelRoll=0, wheelRadius=0, latAccel=effSpeed * effSpeed * m.curvature, oarStroke=oarStroke,
            oarLift=oarLift, strokeSurge=strokeSurge, propellerSpin=propellerSpin, rudder=rudder, kickstand=0,
            doorOpen=0)

    def apply(vehicle, t=undefined, *_):
        st = at(t)
        vehicle.position.set(st.x, st.y, st.z)
        vehicle.rotation.order = "YXZ"
        vehicle.rotation.set(st.pitch, st.yaw, st.roll)
        call(get(get(vehicle.userData, "api"), "setOarStroke"), st.oarStroke, st.oarLift, 0)
        call(get(get(vehicle.userData, "api"), "setPropellerSpin"), st.propellerSpin)
        call(get(get(vehicle.userData, "api"), "setRudder"), st.rudder)
        return st

    return Obj(kind=kind, category="watercraft", duration=table.duration, at=at, apply=apply, spec=merge(def_))

# ── 4. Rail Tram Motion ──────────────────────────────────────────────────────
def planTramMotion(opts=undefined):
    if opts is undefined:
        opts = Obj()
    def_ = VEHICLE_PHYSICS_DEFAULTS.tram_car
    wheelRadius = def_.wheelRadius if nil(opts.wheelRadius) else opts.wheelRadius
    accelDur = max(3.6, div(pi / 2 * def_.cruiseSpeed, def_.maxAccel * 0.78))
    brakeDur = max(3.4, div(pi / 2 * def_.cruiseSpeed, def_.maxBrake * 0.78))
    segments = opts.segments if truthy(opts.segments) else [Obj(duration=0.8, fromSpeed=0, toSpeed=0, mode="hold"),
        Obj(duration=accelDur, fromSpeed=0, toSpeed=def_.cruiseSpeed, mode="accel"), Obj(duration=1.8,
        fromSpeed=def_.cruiseSpeed, toSpeed=def_.cruiseSpeed, mode="hold"), Obj(duration=brakeDur,
        fromSpeed=def_.cruiseSpeed, toSpeed=0, mode="brake"), Obj(duration=1.0, fromSpeed=0, toSpeed=0, mode="hold")]
    table = buildMotionTable(Obj(segments=segments, startX=default(opts.startX, 0), startZ=default(opts.startZ, 0),
        startYaw=default(opts.startYaw, 0), curvature=default(opts.curvature, 0)))

    def at(t=undefined, *_):
        m = table.sample(t)
        pitch = -(m.accel / G_ACCEL) * def_.pitchDegPerG * DEG + brakeStopSettle(m.t, table.segments, def_.settleHz,
            0.004)
        wheelRoll = div(m.s, wheelRadius)
        return merge(m, kind="tram_car", category="tram", y=0, pitch=pitch, roll=0, steer=0, wheelRoll=wheelRoll,
            wheelRadius=wheelRadius, latAccel=m.speed * m.speed * m.curvature, pantograph=default(opts.pantograph,
            0.78), kickstand=0, doorOpen=0)

    def apply(vehicle, t=undefined, *_):
        st = at(t)
        # D10 & D12: Wheelsets stay planted on rail tread y = 0; pitch ONLY sprung car body!
        vehicle.position.set(st.x, 0, st.z)
        vehicle.rotation.order = "YXZ"
        if get(get(vehicle.userData, "api"), "setSuspension"):
            vehicle.rotation.set(0, st.yaw, 0)
            vehicle.userData.api.setSuspension(st.pitch, st.roll, 0)
        else:
            vehicle.rotation.set(st.pitch, st.yaw, st.roll)
        call(get(get(vehicle.userData, "api"), "setRoll"), st.wheelRoll)
        call(get(get(vehicle.userData, "api"), "setPantograph"), st.pantograph)
        return st

    return Obj(kind="tram_car", category="tram", duration=table.duration, at=at, apply=apply, spec=merge(def_,
        wheelRadius=wheelRadius))

# ── 5. Handcart Push / Pull Motion ───────────────────────────────────────────
def planHandcartMotion(opts=undefined):
    if opts is undefined:
        opts = Obj()
    def_ = VEHICLE_PHYSICS_DEFAULTS.handcart
    wheelRadius = def_.wheelRadius if nil(opts.wheelRadius) else opts.wheelRadius
    liftEnd = default(opts.liftEnd, 0.55)
    segments = opts.segments if truthy(opts.segments) else [Obj(duration=0.7, fromSpeed=0, toSpeed=0, mode="hold"),
        Obj(duration=1.6, fromSpeed=0, toSpeed=def_.cruiseSpeed, mode="accel"), Obj(duration=2.0,
        fromSpeed=def_.cruiseSpeed, toSpeed=def_.cruiseSpeed, mode="hold"), Obj(duration=1.5,
        fromSpeed=def_.cruiseSpeed, toSpeed=0, mode="brake"), Obj(duration=0.8, fromSpeed=0, toSpeed=0, mode="hold")]
    table = buildMotionTable(Obj(segments=segments, startX=default(opts.startX, 0), startZ=default(opts.startZ, 0),
        startYaw=default(opts.startYaw, 0), curvature=default(opts.curvature, 0)))
    lowerStart = max(table.duration - 0.70, table.segments[length(table.segments) - 1].t0
        + 0.08) if nil(opts.lowerStart) else opts.lowerStart

    def at(t=undefined, *_):
        m = table.sample(t)
        # Lift rear drop-legs cleanly off cobbles before rolling; lower smoothly back to y=0 after stop!
        lift = 1
        if m.t < liftEnd:
            lift = cosEase(clamp(m.t / max(0.1, liftEnd), 0, 1))
        elif m.t >= lowerStart:
            lift = 1 - cosEase(clamp((m.t - lowerStart) / 0.55, 0, 1))
        vib = 0.0025 * min(1, m.speed / 0.8) * sin(m.s * 24.0) if m.speed > 0.05 else 0
        pitch = lift * def_.liftPitchRad + vib
        wheelRoll = div(m.s, wheelRadius)
        return merge(m, kind="handcart", category="handcart", y=lift * def_.liftY * 0.25, pitch=pitch, roll=0, steer=0,
            wheelRoll=wheelRoll, wheelRadius=wheelRadius, latAccel=m.speed * m.speed * m.curvature, lift=lift,
            kickstand=0, doorOpen=0)

    def apply(vehicle, t=undefined, *_):
        st = at(t)
        # D11: Rotate cart body cleanly about its axle (y = 0.330, z = 0.160) so wheels have 0.00 mm sink!
        vehicle.position.set(st.x, 0, st.z)
        vehicle.rotation.order = "YXZ"
        if get(get(vehicle.userData, "api"), "setSuspension"):
            vehicle.rotation.set(0, st.yaw, 0)
            vehicle.userData.api.setSuspension(st.pitch, 0, 0)
        else:
            axleY = default(get(get(vehicle.userData, "info"), "axleY"), 0.330)
            axleZ = default(get(get(vehicle.userData, "info"), "axleZ"), 0.160)
            yLift = axleY - (axleY * cos(st.pitch) - axleZ * sin(st.pitch))
            vehicle.position.y = yLift
            vehicle.rotation.set(st.pitch, st.yaw, st.roll)
        call(get(get(vehicle.userData, "api"), "setRoll"), st.wheelRoll)
        return st

    return Obj(kind="handcart", category="handcart", duration=table.duration, at=at, apply=apply, spec=merge(def_,
        wheelRadius=wheelRadius))

def planVehicleMotion(kind, opts=undefined):
    """Convenience dispatcher building the right physics motion plan for any of the 10 vehicles."""
    if opts is undefined:
        opts = Obj()
    def_ = js_at(VEHICLE_PHYSICS_DEFAULTS, kind)
    if not def_:
        raise RangeError(f"planVehicleMotion: unknown vehicle kind \"{text(kind)}\"")
    if def_.category == "road":
        return planRoadVehicleMotion(merge(opts, kind=kind))
    if def_.category == "two_wheeler":
        return planTwoWheelerMotion(merge(opts, kind=kind))
    if def_.category == "watercraft":
        return planWatercraftMotion(merge(opts, kind=kind))
    if def_.category == "tram":
        return planTramMotion(opts)
    return planHandcartMotion(opts)

# ── Vehicle Physics Validation Gate (`auditVehiclePhysics`) ──────────────────
VEHICLE_PHYSICS_CODES = freeze_data(["NON_FINITE_STATE", "WHEEL_SLIP", "EXCESS_ACCEL", "EXCESS_BRAKE",
    "WRONG_PITCH_SIGN", "WRONG_LEAN_SIGN", "KICKSTAND_MOVING", "DOOR_OPEN_MOVING"])

def auditVehiclePhysics(plan, opts=undefined):
    """Pure-CPU validation gate for vehicle dynamics trajectories. Accepts either a motion plan
    `{ kind, category, duration, at(t), spec }` or a pre-sampled array of states with `dt`.
    Wrapped in `withChecked` so `proveAudit()` planted-fault tests verify real coverage!
    """
    fps, slipLimit = fields(opts, fps=60, slipLimit=0.045)
    dt = div(1, fps)
    samples = plan if isinstance(plan, list) else [plan.at(min(get(plan, "duration"), i * dt)) for i in range(max(3,
        math.ceil(get(plan, "duration") * fps) + 1))]
    kind = (get(plan, "kind") if truthy(get(plan, "kind")) else get(js_at(samples, 0), "kind")) or "parked_car"
    def_ = js_at(VEHICLE_PHYSICS_DEFAULTS, kind) or VEHICLE_PHYSICS_DEFAULTS.parked_car
    category = get(plan, "category") or get(js_at(samples, 0), "category") or def_.category
    violations = []
    def add(code=undefined, frame=undefined, measured=undefined, required=undefined, message=undefined, *_):
        violations.append(Obj(code=code, frame=frame, kind=kind, measured=measured, required=required, message=message))

    slipChecked = 0
    pitchChecked = 0
    leanChecked = 0

    for i in range(len(samples)):
        s = samples[i]
        nums = [s.x, default(s.y, 0), s.z, s.yaw, default(s.pitch, 0), default(s.roll, 0), s.speed, s.accel,
            default(s.wheelRoll, 0)]
        if not every(nums, is_finite):
            add("NON_FINITE_STATE", i, nums, "finite", f"{text(kind)} frame {i} has non-finite state")
            continue

        # 1. Longitudinal acceleration & braking envelopes.
        if s.accel > def_.maxAccel * 1.15 + 0.05:
            add("EXCESS_ACCEL", i, number(fixed(s.accel, 3)), def_.maxAccel,
                f"{text(kind)} accel {fixed(s.accel, 2)} m/s^2 exceeds {text(def_.maxAccel)}")
        if s.accel < -(def_.maxBrake * 1.15 + 0.05):
            add("EXCESS_BRAKE", i, number(fixed(s.accel, 3)), -def_.maxBrake,
                f"{text(kind)} brake {fixed(s.accel, 2)} m/s^2 exceeds -{text(def_.maxBrake)}")

        # 2. Exact non-slip wheel roll (omega * R == speed) for all wheeled vehicles.
        if s.wheelRadius > 0 and i > 0 and i < len(samples) - 1:
            slipChecked += 1
            dTheta = div(samples[i + 1].wheelRoll - js_at(samples, i - 1).wheelRoll, 2 * dt)
            wheelV = dTheta * s.wheelRadius
            slip = abs(wheelV - s.speed)
            if slip > slipLimit:
                add("WHEEL_SLIP", i, number(fixed(slip, 4)), slipLimit,
                    f"{text(kind)} wheel slip {fixed(slip, 3)} m/s > {text(slipLimit)}")

        # 3. Longitudinal squat/dive sign check (except handcart whose pitch is porter handle-lift!).
        if category != "handcart" and abs(s.accel) > 0.35:
            pitchChecked += 1
            if s.accel > 0.35 and s.pitch > 0.004:
                add("WRONG_PITCH_SIGN", i, number(fixed(s.pitch, 4)), "< 0 (nose up)",
                    f"{text(kind)} pitched nose-down during acceleration")
            if s.accel < -0.35 and category != "watercraft" and s.pitch < -0.004:
                add("WRONG_PITCH_SIGN", i, number(fixed(s.pitch, 4)), "> 0 (nose down)",
                    f"{text(kind)} pitched nose-up during braking")

        # 4. Lateral curve lean/roll sign check.
        lat = s.speed * s.speed * default(s.curvature, 0) if nil(s.latAccel) else s.latAccel
        if abs(lat) > 0.35:
            leanChecked += 1
            if category == "two_wheeler":
                # Two-wheelers MUST lean INTO the turn (lat > 0 -> roll < 0).
                if lat * s.roll > 0.002:
                    add("WRONG_LEAN_SIGN", i, number(fixed(s.roll, 4)), "lean into turn",
                        f"{text(kind)} leaned outward on curve")
            elif category == "road":
                # Suspended 4-wheelers roll OUTWARD away from turn center (lat > 0 -> roll > 0).
                if lat * s.roll < -0.002:
                    add("WRONG_LEAN_SIGN", i, number(fixed(s.roll, 4)), "roll outward",
                        f"{text(kind)} rolled inward on curve")

        # 5. Kickstand & door safety interlocks while moving!
        if default(s.kickstand, 0) > 0.05 and s.speed > 0.08:
            add("KICKSTAND_MOVING", i, Obj(kickstand=s.kickstand, speed=s.speed), 0,
                f"{text(kind)} moving with kickstand deployed")
        if default(s.doorOpen, 0) > 0.05 and s.speed > 0.15:
            add("DOOR_OPEN_MOVING", i, Obj(doorOpen=s.doorOpen, speed=s.speed), 0,
                f"{text(kind)} moving with door open")

    # D13: Report true, honest checked counts without Math.max(1, ...) padding!
    checked = Obj(frames=len(samples))
    if slipChecked > 0:
        checked.wheelSlip = slipChecked
    if pitchChecked > 0:
        checked.pitch = pitchChecked
    if leanChecked > 0:
        checked.lean = leanChecked

    return withChecked(Obj(ok=len(violations) == 0, violations=violations, kind=kind, category=category), checked,
        Obj(name="auditVehiclePhysics"))

