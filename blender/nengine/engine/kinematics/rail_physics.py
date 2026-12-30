# SPDX-License-Identifier: MIT
# Translated from src/kinematics/rail_physics.js. Do not edit.
"""NEngine Railway Kinematics, Longitudinal Traction/Braking Physics & Auditor

Pure-function-of-time railway motion planning and multi-car consist evaluation:
  - Longitudinal physics (`planTrainMotion`): Davis drag equation (A + Bv + Cv^2),
    Curtius-Kniffler steel-on-steel adhesion (`0.161 + 7.5 / (vKmh + 44)`),
    Röckl curve resistance (`0.65 * |kappa|`), grade resistance, curve speed limits,
    subtle 4-chuff/rev steam torque surge, smooth jerk-free pneumatic braking to exact
    station stops (`a = -v^2 / (2*dist)`, `<= 2 mm` snap, eased final 0.3 s), and door dwells.
  - Twin-bogie chord kinematics (`evalTrainConsist`): exact Newton-Raphson chord solver,
    independent bogie tangent yaw alignment, steam rigid-wheelbase half-versine curve
    centering (B4), compressible spring buffer sharing & fixed-length drawbars (B5),
    world-space track-following steam plumes (B7), exact pantograph wire tracking,
    and A4 tramway wheel-profile guard.
  - Strict auditor (`auditRailPhysics`): wheel vertical & lateral flange contact, bogie yaw,
    constant fixed rod lengths across 360 deg, pin closure across 360 deg, buffer overlap,
    stop deceleration & jump limits, `auditLooseParts` on every car, pantograph contact,
    and 3-order bit-exact seek parity (`Object.is`).
"""
import math
from ..js import (Float64Array, JsTypeError, Map, Obj, RangeError, Uint8Array, at, default, div, fields, fixed,
    freeze_data, get, irange, is_finite, is_number, is_object, length, merge, nil, number, reverse, same_value, sort,
    take, text, truthy, undefined)
from ..core import three as T
from .springs import clamp, minJerk
from ..library.railways import sampleRailway
from ..validation.proof import withChecked
from ..validation.connection_audit import auditLooseParts

GRAVITY = 9.80665
AIR_DENSITY = 1.204
DEG = math.pi / 180

RAIL_PHYSICS_VIOLATIONS = freeze_data(Obj(wheelContact="WHEEL_RAIL_CONTACT", wheelLateral="WHEEL_FLANGE_GAUGE",
    bogieYaw="BOGIE_TANGENT_ALIGNMENT", interpenetration="CAR_INTERPENETRATION", bufferOverlap="BUFFER_OVERLAP",
    rodClosure="ROD_PIN_CLOSURE", rodLength="ROD_LENGTH_STRETCH", rodBodyOverlap="ROD_BODY_OVERLAP",
    bogieBodyOverlap="BOGIE_BODY_OVERLAP", pantographContact="PANTOGRAPH_WIRE_CONTACT", stopJerk="STOP_DECEL_JUMP",
    loosePart="LOOSE_PART", seekParity="SEEK_PARITY", bogieChord="BOGIE_CHORD_ERROR"))

RAIL_PHYSICS_LIMITS = freeze_data(Obj(wheelContactM=0.001,  # <= 1.0 mm vertical tread-to-railhead error
wheelLateralM=0.025,  # <= 25.0 mm lateral wheelset offset (flange clearance ceiling 26.4 mm)
bogieYawDeg=0.5,  # <= 0.5 deg bogie forward axis yaw error
rodPinClosureM=0.0005,  # <= 0.5 mm steam linkage pin closure error across 360 deg
rodLengthDriftM=0.0005,  # <= 0.5 mm fixed rod length across full 360 deg (zero scaling!)
rodBodyOverlapMaxM=0.0005,  # <= 0.5 mm (0 mm) moving rod vs body/cylinder/gusset/bracket overlap across 72 angles
bogieBodyOverlapMaxM=0.0005,  # <= 0.5 mm (0 mm) pony bogie vs cylinder overlap on curves >= minCurveRadius
pantographWireM=0.002,  # <= 2.0 mm pantograph carbon-strip-to-catenary wire error
bogieChordM=0.0001,  # <= 0.1 mm bogie chord spacing error
carGapMinM=-0.002,  # zero car-end interpenetration
bufferOverlapMaxM=0.001,  # <= 1.0 mm buffer face overlap
stopMaxDecelMs2=2.0,  # <= 2.0 m/s^2 realistic service braking deceleration
stopMaxJumpM=0.002,  # <= 2.0 mm position discontinuity at stop snap
))

# ── Longitudinal Railway Resistance & Adhesion Laws ──────────────────────────
def adhesionCoeff(speedMs, opts=undefined):
    """B14: Exact Curtius-Kniffler steel-on-steel adhesion coefficient mu(v) = 0.161 + 7.5 / (vKmh + 44).
    Standstill dry adhesion = 0.3315.
    """
    opts = default(opts, Obj())
    dry = opts.dry
    if dry is undefined:
        dry = True
    vKmh = abs(speedMs) * 3.6
    base = 0.161 + 7.5 / (vKmh + 44)
    return base if dry else base * 0.62

def davisDragN(speedMs, massKg, opts=undefined):
    """Empirical Davis train running resistance R = (A + B*v)*M_tonnes + C*v^2 (Newtons)."""
    rollingNPerTonne, flangeNPerTonneMs, dragCoeff, frontalAreaM2 = fields(opts, rollingNPerTonne=14.0,
        flangeNPerTonneMs=0.28, dragCoeff=0.55, frontalAreaM2=10.2)
    v = abs(speedMs)
    tonnes = max(1, massKg) / 1000
    aeroC = 0.5 * AIR_DENSITY * dragCoeff * frontalAreaM2
    return (rollingNPerTonne + flangeNPerTonneMs * v) * tonnes + aeroC * v * v

def curveSpeedLimit(curvature, cantRad=undefined, opts=undefined):
    """Safe curve speed limit (m/s) given signed curvature `kappa` (1/m) and track cant `cantRad`."""
    if cantRad is undefined:
        cantRad = 0
    maxLatAccel, maxSpeed = fields(opts, maxLatAccel=0.65, maxSpeed=40)
    absK = abs(curvature)
    if absK < 1e-6:
        return maxSpeed
    effectiveLat = maxLatAccel + GRAVITY * math.tan(abs(cantRad))
    return min(maxSpeed, math.sqrt(max(0.2, div(effectiveLat, absK))))

# ── Longitudinal Motion Planner (Pre-Integrated Pure Function of Time) ───────
def planTrainMotion(track, opts=undefined):
    if opts is undefined:
        opts = Obj()
    trackData = get(get(track, "userData"), "track") or track
    if not trackData or not isinstance(trackData.samples, list):
        raise JsTypeError("planTrainMotion: expected a track created by createRailwayTrack")

    startS, duration, dt, cruiseSpeed, massKg, adhesiveMassKg, maxTractiveEffortN, maxPowerW, maxServiceBrakeDecel, brakeBuildUpSec, tractionType, driverRadius, dragCoeff, stops, initialSpeed, wind = fields(opts,
        startS=22, duration=32, dt=0.02, cruiseSpeed=12.0, massKg=190000, adhesiveMassKg=78000,
        maxTractiveEffortN=165000, maxPowerW=2200000, maxServiceBrakeDecel=0.85, brakeBuildUpSec=1.2,
        tractionType="electric", driverRadius=0.85, dragCoeff=undefined, stops=[], initialSpeed=0, wind=[1.4, 0, -0.5])
    if dragCoeff is undefined:
        dragCoeff = 0.92 if tractionType == "steam" else 0.36

    sortedStops = sort([Obj(s=st.s, dwellDuration=max(0.5, default(st.dwellDuration, 4.5)), doorRampSec=min(1.1,
        default(st.dwellDuration, 4.5) * 0.22), openDoors=st.openDoors is not False) for st in stops], lambda a,
        b: a.s - b.s)

    steps = max(2, math.ceil(div(duration, dt)))
    tArr = Float64Array(steps + 1)
    sArr = Float64Array(steps + 1)
    vArr = Float64Array(steps + 1)
    aArr = Float64Array(steps + 1)
    thrArr = Float64Array(steps + 1)
    brkArr = Float64Array(steps + 1)
    doorArr = Float64Array(steps + 1)
    phaseArr = Uint8Array(steps + 1)  # 0=accel, 1=cruise, 2=brake, 3=dwell

    probe = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(),
        binormal=T.Vector3())

    s = startS
    v = max(0, initialSpeed)
    a = 0
    brakePipe = 0
    throttle = 0
    stopIdx = 0
    while stopIdx < len(sortedStops) and sortedStops[stopIdx].s <= s + 0.05:
        stopIdx += 1
    dwelling = False
    dwellElapsed = 0
    activeStop = None
    doorOpen = 0

    mEff = massKg * 1.08

    for i in range(steps + 1):
        t = i * dt
        tArr[i] = t
        sArr[i] = s
        vArr[i] = v
        aArr[i] = a
        thrArr[i] = throttle
        brkArr[i] = brakePipe
        doorArr[i] = doorOpen
        phaseArr[i] = 3 if dwelling else 2 if brakePipe > 0.05 else 0 if throttle > 0.35 and v < cruiseSpeed * 0.96 else 1

        if i == steps:
            break

        if dwelling and activeStop:
            dwellElapsed += dt
            v = 0
            a = 0
            throttle = 0
            brakePipe = 0.65
            s = activeStop.s
            if activeStop.openDoors:
                ramp = activeStop.doorRampSec
                holdEnd = activeStop.dwellDuration - ramp
                if dwellElapsed < ramp:
                    doorOpen = minJerk(clamp(div(dwellElapsed, ramp), 0, 1))
                elif dwellElapsed <= holdEnd:
                    doorOpen = 1
                else:
                    doorOpen = 1 - minJerk(clamp(div(dwellElapsed - holdEnd, ramp), 0, 1))
            else:
                doorOpen = 0
            if dwellElapsed >= activeStop.dwellDuration:
                dwelling = False
                activeStop = None
                doorOpen = 0
                stopIdx += 1
            continue

        doorOpen = 0
        sampleRailway(trackData, s, probe)
        vCurve = curveSpeedLimit(probe.curvature, probe.cantRad, Obj(maxSpeed=cruiseSpeed))
        sampleRailway(trackData, s + 18, probe)
        vAhead = curveSpeedLimit(probe.curvature, probe.cantRad, Obj(maxSpeed=cruiseSpeed))
        vTarget = min(cruiseSpeed, vCurve, vAhead)

        # B6: Smooth kinematic final braking approach with exact `a = -v^2 / (2*dist)` and zero position jump!
        nextStop = sortedStops[stopIdx] if stopIdx < len(sortedStops) else None
        if nextStop:
            dist = nextStop.s - s
            # Snap strictly when remaining distance fits inside half a step (<= 1 mm) — ZERO 51 mm jump or 11 m/s^2 spike!
            if dist <= v * dt * 0.5 + 1e-4:
                s = nextStop.s
                v = 0
                a = 0
                throttle = 0
                brakePipe = 0.65
                dwelling = True
                dwellElapsed = 0
                activeStop = nextStop
                continue
            effDecel = maxServiceBrakeDecel * 0.72
            stopDistNeeded = v * v / max(0.1, 2 * effDecel)
            if dist <= stopDistNeeded + 2.0 and v > 0.01:
                # Exact smooth braking directly to stop.s: a_kin = -v^2 / (2 * dist), eased in the final 0.3 s!
                tRem = 2 * dist / max(0.05, v)
                aStop = -(v * v) / (2 * max(1e-4, dist))
                if tRem < 0.35:
                    # Smoothly ease deceleration in the last ~0.3 s without exceeding maxServiceBrakeDecel
                    easeU = clamp(tRem / 0.35, 0.25, 1.0)
                    aStop = clamp(aStop * (0.85 + 0.15 * easeU), -maxServiceBrakeDecel, -0.04)
                else:
                    aStop = clamp(aStop, -maxServiceBrakeDecel * 1.15, -0.05)
                throttle = 0
                brakePipe = clamp(div(-aStop, maxServiceBrakeDecel), 0.1, 1)
                a = aStop
                vNext_2 = max(0, v + a * dt)
                dsStep = 0.5 * (v + vNext_2) * dt
                if s + dsStep >= nextStop.s - 1e-4 or vNext_2 == 0 and nextStop.s - (s + dsStep) <= 0.0015:
                    s = nextStop.s
                    v = 0
                    a = 0
                    dwelling = True
                    dwellElapsed = 0
                    activeStop = nextStop
                else:
                    s += dsStep
                    v = vNext_2
                continue
            stopSpeedCap = math.sqrt(max(0, 2 * effDecel * dist))
            if stopSpeedCap < vTarget:
                vTarget = stopSpeedCap

        # Track end safety clamp for non-closed tracks
        if not trackData.closed:
            rem = trackData.totalLength - 2.0 - s
            if rem <= v * dt * 0.5 + 1e-4:
                v = 0
                a = 0
                throttle = 0
                brakePipe = 0.8
                continue
            endCap = math.sqrt(max(0, 2 * maxServiceBrakeDecel * 0.72 * rem))
            if endCap < vTarget:
                vTarget = endCap

        # Re-sample at current s for grade & B13 Röckl curve resistance (`0.65 * |kappa|`)
        sampleRailway(trackData, s, probe)
        rDavis = davisDragN(v, massKg, Obj(dragCoeff=dragCoeff))
        fGrade = massKg * GRAVITY * probe.grade
        rCurve = massKg * GRAVITY * 0.65 * abs(probe.curvature)
        fResist = (rDavis + rCurve if v > 1e-4 else 0) + fGrade

        vErr = vTarget - v
        desiredBrake = 0
        desiredThrottle = 0
        if vErr < -0.12:
            desiredBrake = clamp(div(-vErr * 0.55, maxServiceBrakeDecel), 0, 1)
            desiredThrottle = 0
        elif vErr > 0.02:
            desiredThrottle = clamp(vErr * 0.45 + (div(fResist, maxTractiveEffortN) if fResist > 0 else 0), 0.12, 1)
            desiredBrake = 0
        else:
            desiredThrottle = clamp(div(max(0, fResist), maxTractiveEffortN), 0, 0.5)
            desiredBrake = 0

        pipeRate = dt / max(0.15, brakeBuildUpSec)
        if desiredBrake > brakePipe:
            brakePipe = min(desiredBrake, brakePipe + pipeRate * 1.4)
        else:
            brakePipe = max(desiredBrake, brakePipe - pipeRate * 2.2)

        throttle += (desiredThrottle - throttle) * min(1, dt * 2.8)

        fAdhesion = adhesionCoeff(v) * adhesiveMassKg * GRAVITY
        fPower = maxPowerW / max(2.2, v)
        fTractMax = min(maxTractiveEffortN, fAdhesion, fPower)

        if tractionType == "steam" and v < 8.0:
            wheelPhase = s / max(0.3, driverRadius)
            chuffSurge = 1 + 0.045 * math.cos(4 * wheelPhase) * math.exp(-v / 4.2)
            fTractMax *= chuffSurge

        fTract = throttle * fTractMax
        fBrake = brakePipe * (mEff * maxServiceBrakeDecel)
        fNet = fTract - fResist - (fBrake if v > 1e-5 else 0)

        a = div(fNet, mEff)
        vNext = max(0, v + a * dt)
        if vNext == 0 and v == 0:
            a = 0
        s += 0.5 * (v + vNext) * dt
        v = vNext

    PHASE_NAMES = ["accel", "cruise", "brake", "dwell"]

    def sample(tInput, out=None, *_):
        t = clamp(tInput if is_finite(tInput) else 0, 0, duration)
        fIdx = div(t, dt)
        i0 = min(steps - 1, math.floor(fIdx))
        i1 = i0 + 1
        u = clamp(fIdx - i0, 0, 1)
        h = tArr[i1] - tArr[i0]

        u2 = u * u
        u3 = u2 * u
        h00 = 2 * u3 - 3 * u2 + 1
        h10 = u3 - 2 * u2 + u
        h01 = -2 * u3 + 3 * u2
        h11 = u3 - u2
        sVal = h00 * sArr[i0] + h10 * h * vArr[i0] + h01 * sArr[i1] + h11 * h * vArr[i1]
        vVal = vArr[i0] + (vArr[i1] - vArr[i0]) * u
        aVal = aArr[i0] + (aArr[i1] - aArr[i0]) * u
        thrVal = thrArr[i0] + (thrArr[i1] - thrArr[i0]) * u
        brkVal = brkArr[i0] + (brkArr[i1] - brkArr[i0]) * u
        doorVal = doorArr[i0] + (doorArr[i1] - doorArr[i0]) * u
        isDwell = at(phaseArr, i0) == 3 and (at(phaseArr, i1) == 3 or u == 0)
        phase = "dwell" if isDwell else PHASE_NAMES[phaseArr[i1] if at(phaseArr, i0) == 3 else phaseArr[i0]]

        res = out or Obj()
        res.t = t
        res.s = sVal
        res.v = vVal
        res.a = aVal
        res.throttle = thrVal
        res.brake = brkVal
        res.doorOpen = doorVal
        res.phase = phase
        res.wind = wind
        return res

    return freeze_data(Obj(duration=duration, dt=dt, steps=steps, startS=startS, endS=sArr[steps],
        cruiseSpeed=cruiseSpeed, massKg=massKg, tractionType=tractionType, stops=freeze_data(sortedStops),
        sample=sample))

# ── Exact Twin-Bogie Chord Kinematics Solver (Zero Steady-State GC) ──────────
_sF = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(), binormal=T.Vector3(),
    wirePos=T.Vector3())
_sR = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(), binormal=T.Vector3(),
    wirePos=T.Vector3())
_sP = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(), binormal=T.Vector3(),
    wirePos=T.Vector3())
_zBody = T.Vector3()
_xBody = T.Vector3()
_yBody = T.Vector3()
_nAvg = T.Vector3()
_mCar = T.Matrix4()
_mBogie = T.Matrix4()
_qCarInv = T.Quaternion()
_qBogieW = T.Quaternion()
_vA = T.Vector3()
_vB = T.Vector3()
_vDiff = T.Vector3()
_vUp = T.Vector3(0, 1, 0)
_mCoup = T.Matrix4()
_vCoupX = T.Vector3()
_vCoupY = T.Vector3()
_vCoupZ = T.Vector3()
_mCarInv = T.Matrix4()
_planOut = Obj()
_steamPlanScratch = Obj()

def solveBogieChord(track, sCenter, bogieFrontZ, bogieRearZ, out=None):
    L = bogieFrontZ - bogieRearZ
    midZ = 0.5 * (bogieFrontZ + bogieRearZ)
    sMid = sCenter + midZ
    halfArc = L * 0.5

    for iter_ in range(6):
        sampleRailway(track, sMid + halfArc, _sF)
        sampleRailway(track, sMid - halfArc, _sR)
        dx = _sF.pos.x - _sR.pos.x
        dy = _sF.pos.y - _sR.pos.y
        dz = _sF.pos.z - _sR.pos.z
        dist = math.hypot(dx, dy, dz)
        err = dist - L
        if abs(err) < 1e-7:
            break
        invD = 1 / dist if dist > 1e-9 else 1
        ux = dx * invD
        uy = dy * invD
        uz = dz * invD
        deriv = ux * (_sF.tangent.x + _sR.tangent.x) + uy * (_sF.tangent.y + _sR.tangent.y) + uz * (_sF.tangent.z
            + _sR.tangent.z)
        if abs(deriv) > 0.2:
            halfArc -= div(err, deriv)
        else:
            halfArc -= err * 0.5

    sFront = sMid + halfArc
    sRear = sMid - halfArc
    sampleRailway(track, sFront, _sF)
    sampleRailway(track, sRear, _sR)
    chordDist = _sF.pos.distanceTo(_sR.pos)

    res = out or Obj()
    res.sFront = sFront
    res.sRear = sRear
    res.chordError = abs(chordDist - L)
    return res

_chordScratch = Obj(sFront=0, sRear=0, chordError=0)

def evalTrainConsist(consist, track, planOrState, tOrOpts=undefined):
    """Evaluates a full train consist onto `track` at either `(plan, t)` or a direct motion state object.
    Implements B4 half-versine curve centering for rigid steam drivers, B5 compressible spring
    buffers & fixed-length drawbars, B7 world-space track-following steam plumes, and A4 tramway guard.
    """
    if tOrOpts is undefined:
        tOrOpts = 0
    cData = get(get(consist, "userData"), "consist")
    if not cData or not isinstance(cData.cars, list) or length(cData.cars) == 0:
        raise JsTypeError("evalTrainConsist: expected a consist created by createTrainConsist")
    trackData = get(get(track, "userData"), "track") or track
    if not trackData or not isinstance(trackData.samples, list):
        raise JsTypeError("evalTrainConsist: expected a track created by createRailwayTrack")

    # A4: Refuse mainline flanged rolling stock on street_grooved_tramway unless explicitly using tram wheel profile
    if trackData.type == "street_grooved_tramway" and cData.wheelProfile != "tram":
        err = RangeError("TRAMWAY_WHEEL_PROFILE_MISMATCH: mainline flanged train consists cannot run on street_grooved_tramway (pass wheelProfile: \"tram\" for grooved tramway stock)")
        err.code = "TRAMWAY_WHEEL_PROFILE_MISMATCH"
        raise err

    # Enforce consist rated minimum curve radius unless explicitly overridden
    allowTightCurve = bool(cData.allowTightCurve or tOrOpts and is_object(tOrOpts) and tOrOpts.allowTightCurve)
    reqMinR = default(cData.minCurveRadius, 0)
    if not allowTightCurve and reqMinR > 0 and isinstance(trackData.samples, list):
        maxAbsCurv = trackData._cachedMaxAbsCurv
        if maxAbsCurv is undefined:
            maxAbsCurv = 0
            for i in range(length(trackData.samples)):
                ak = abs(trackData.samples[i].curvature or 0)
                if ak > maxAbsCurv:
                    maxAbsCurv = ak
            trackData._cachedMaxAbsCurv = maxAbsCurv
        minTrackR = 1 / maxAbsCurv if maxAbsCurv > 1e-6 else math.inf
        if minTrackR < reqMinR - 0.5:
            err = RangeError(f"CURVE_RADIUS_TOO_TIGHT: track minimum curve radius {fixed(minTrackR, 1)} m is tighter than consist rated minimum {fixed(reqMinR, 1)} m")
            err.code = "CURVE_RADIUS_TOO_TIGHT"
            err.minTrackRadius = minTrackR
            err.requiredMinRadius = reqMinR
            raise err

    hasPlan = callable(get(planOrState, "sample"))
    state = undefined
    windOverride = None
    if hasPlan:
        tVal = tOrOpts if is_number(tOrOpts) else default(get(tOrOpts, "t"), 0)
        if tOrOpts and is_object(tOrOpts) and isinstance(tOrOpts.wind, list):
            windOverride = tOrOpts.wind
        state = planOrState.sample(tVal, _planOut)
    else:
        state = planOrState or Obj(s=20, v=0, a=0, throttle=0.5, brake=0, doorOpen=0, t=0)

    sLeadFront = state.s
    v = default(state.v, 0)
    throttle = default(state.throttle, 0.6)
    doorOpen = default(state.doorOpen, 0)
    t = (tOrOpts if is_number(tOrOpts) else default(get(tOrOpts, "t"), 0)) if nil(state.t) else state.t
    wind = windOverride or state.wind or [1.4, 0, -0.5]
    cars = cData.cars
    couplings = cData.couplings
    couplerGap = default(cData.couplerGap, 0.08)

    # Reset all telescoping spring buffers to zero compression before recomputing curve contact
    for i in range(len(cars)):
        bufs = cars[i].userData.buffers
        if not bufs:
            continue
        for b in [*(bufs.front if truthy(bufs.front) else []), *(bufs.rear or [])]:
            b.headNode.position.z = b.baseZ

    cursorFrontS = sLeadFront
    maxChordErr = 0

    for i in range(len(cars)):
        car = cars[i]
        info = car.userData.info
        bogies = car.userData.bogies
        bodyNode = car.userData.bodyNode
        api = car.userData.api

        len_ = info.coupledLength
        sCenter = cursorFrontS - len_ * 0.5
        leadToCarCenterOffset = sLeadFront - sCenter
        cursorFrontS = sCenter - len_ * 0.5 - couplerGap

        frontZ, rearZ, frontBogie, rearBogie = bogies.frontZ, bogies.rearZ, bogies.front, bogies.rear
        chord = solveBogieChord(trackData, sCenter, frontZ, rearZ, _chordScratch)
        if chord.chordError > maxChordErr:
            maxChordErr = chord.chordError

        if rearBogie.rigid:
            # B4: Authentic 4-6-0 rigid-wheelbase curve centering!
            # Outer drivers sit at +/- halfWB (2.0 m) from middle driver -> versine = halfWB^2 * kappa / 2.
            # Shift the main frame by HALF the versine toward the curve center (+binormal * halfVersine)
            # so middle and outer drivers share the lateral play equally (+/- 13.3 mm at R = 75 m, <= 25 mm!).
            halfWB = (rearBogie.wheelbase or 4.0) * 0.5
            halfVersine = 0.25 * halfWB * halfWB * _sR.curvature

            _mCar.makeBasis(_sR.binormal, _sR.normal, _sR.tangent)
            car.quaternion.setFromRotationMatrix(_mCar)
            car.position.set(_sR.pos.x - _sR.tangent.x * rearZ + _sR.binormal.x * halfVersine,
                _sR.pos.y - _sR.tangent.y * rearZ + _sR.binormal.y * halfVersine, _sR.pos.z - _sR.tangent.z * rearZ
                + _sR.binormal.z * halfVersine)
            _qCarInv.copy(car.quaternion).invert()

            rearBogie.node.position.set(0, 0, rearZ)
            rearBogie.node.quaternion.identity()

            # Leading swing-bolster inside-frame pony bogie tracks exact P_front on the rail centerline
            _vDiff.subVectors(_sF.pos, car.position).applyQuaternion(_qCarInv)
            frontBogie.node.position.copy(_vDiff)
            _mBogie.makeBasis(_sF.binormal, _sF.normal, _sF.tangent)
            _qBogieW.setFromRotationMatrix(_mBogie)
            frontBogie.node.quaternion.copy(_qCarInv).multiply(_qBogieW)

            bodyNode.position.set(0, 0, 0)
            bodyNode.rotation.set(0, 0, 0)

            driverPhase = div(sCenter, info.driverRadius)
            api.setWheelPhase(driverPhase)

            # B7: Supply world-space track history & inverse car matrix so smoke follows the real curved track
            # and world-space wind without collapsing under braking or cutting across curves!
            car.updateMatrixWorld(True)
            _mCarInv.copy(car.matrixWorld).invert()
            api.setSteam(t, Obj(speed=v, throttle=throttle, wind=wind, wheelPhase=driverPhase, track=trackData,
                carMatrixWorldInv=_mCarInv, sampleCenterS=(lambda tEmit=undefined, *_,
                leadToCarCenterOffset=leadToCarCenterOffset: planOrState.sample(max(0, tEmit),
                _steamPlanScratch).s - leadToCarCenterOffset) if hasPlan else (lambda tEmit=undefined, *_,
                sCenter=sCenter: sCenter - v * (t - tEmit))))
        else:
            _zBody.subVectors(_sF.pos, _sR.pos).normalize()
            _nAvg.addVectors(_sF.normal, _sR.normal).normalize()
            _xBody.crossVectors(_nAvg, _zBody).normalize()
            _yBody.crossVectors(_zBody, _xBody).normalize()

            _mCar.makeBasis(_xBody, _yBody, _zBody)
            car.quaternion.setFromRotationMatrix(_mCar)
            car.position.set(_sR.pos.x - _zBody.x * rearZ, _sR.pos.y - _zBody.y * rearZ, _sR.pos.z - _zBody.z * rearZ)
            _qCarInv.copy(car.quaternion).invert()

            frontBogie.node.position.set(0, 0, frontZ)
            _mBogie.makeBasis(_sF.binormal, _sF.normal, _sF.tangent)
            _qBogieW.setFromRotationMatrix(_mBogie)
            frontBogie.node.quaternion.copy(_qCarInv).multiply(_qBogieW)

            rearBogie.node.position.set(0, 0, rearZ)
            _mBogie.makeBasis(_sR.binormal, _sR.normal, _sR.tangent)
            _qBogieW.setFromRotationMatrix(_mBogie)
            rearBogie.node.quaternion.copy(_qCarInv).multiply(_qBogieW)

            midCurv = 0.5 * (_sF.curvature + _sR.curvature)
            midCant = 0.5 * (_sF.cantRad + _sR.cantRad)
            uncompLat = v * v * midCurv - GRAVITY * math.sin(midCant)
            suspRoll = clamp(uncompLat * 0.014, -0.022, 0.022)
            jointHeave = 0.0022 * math.sin(2 * math.pi * sCenter / 18.0) * clamp(v / 4.0, 0, 1)
            bodyNode.position.set(0, jointHeave, 0)
            bodyNode.rotation.set(0, 0, suspRoll)

            wheelPhase = div(sCenter, info.wheelRadius)
            api.setWheelPhase(wheelPhase)
            api.setDoorsOpen(doorOpen)

            pantos = car.userData.pantographs
            if isinstance(pantos, list) and len(pantos) > 0 and trackData.electrified:
                car.updateMatrixWorld(True)
                be = bodyNode.matrixWorld.elements
                bodyUpY = max(0.5, be[5])
                for p in range(len(pantos)):
                    panto = pantos[p]
                    sampleRailway(trackData, sCenter + panto.z, _sP)
                    if _sP.wireY is not None:
                        baseWorldY = be[13] + be[9] * panto.z
                        exactLocalH = (_sP.wireY - baseWorldY) / bodyUpY
                        panto.setHeight(exactLocalH)

        car.userData._evalS = sCenter
        car.userData._evalFrontS = chord.sFront
        car.userData._evalRearS = chord.sRear

    # Primary-spring axle equalization: lock every individual wheelset tread to the railhead plane
    consist.updateMatrixWorld(True)
    for i in range(len(cars)):
        car = cars[i]
        bogies = car.userData.bogies
        pairs = [[bogies.front, car.userData._evalFrontS], [bogies.rear, car.userData._evalRearS]]
        for p in range(len(pairs)):
            bogie, bS = take(pairs[p], 2)
            for wi in range(length(bogie.wheels)):
                w = bogie.wheels[wi]
                if w.baseY is undefined:
                    w.baseY = w.radius
                w.node.position.y = w.baseY
            bogie.node.updateMatrixWorld(True)
            for wi in range(length(bogie.wheels)):
                w = bogie.wheels[wi]
                w.node.getWorldPosition(_vA)
                sW = refineArcS(trackData, _vA, bS + w.z)
                sampleRailway(trackData, sW, _sP)
                _vDiff.subVectors(_vA, _sP.pos)
                curNormalH = _vDiff.dot(_sP.normal)
                corr = w.radius - curNormalH
                w.node.position.y = w.baseY + clamp(corr, -0.006, 0.006)

    # B5: Compressible spring buffers sharing curve overlap (up to 105 mm per buffer!) + fixed-length drawbars
    consist.updateMatrixWorld(True)
    for i in range(len(cars) - 1):
        carA = cars[i]
        carB = at(cars, i + 1)
        rearBufs = get(carA.userData.buffers, "rear")
        frontBufs = get(carB.userData.buffers, "front")
        if isinstance(rearBufs, list) and isinstance(frontBufs, list) and len(rearBufs) == 2 and len(frontBufs) == 2:
            eA = carA.userData.bodyNode.matrixWorld.elements
            _vCoupZ.set(eA[8], eA[9], eA[10]).normalize()
            for bi in range(2):
                bufA = rearBufs[bi]
                bufB = frontBufs[bi]
                bufA.faceAnchor.getWorldPosition(_vA)
                bufB.faceAnchor.getWorldPosition(_vB)
                signedSep = _vDiff.subVectors(_vA, _vB).dot(_vCoupZ)
                if signedSep < 0:
                    overlap = -signedSep
                    halfComp = min(default(bufA.maxCompression, 0.105), overlap * 0.5 + 0.0005)
                    # Push rear buffer of carA forward (+Z) and front buffer of carB backward (-Z)
                    bufA.headNode.position.z = bufA.baseZ - bufA.dirZ * halfComp
                    bufB.headNode.position.z = bufB.baseZ - bufB.dirZ * halfComp

    # Span inter-car flexible accordion gangway bellows & fixed-length drawbars between adjacent coupler pins
    consist.updateMatrixWorld(True)
    for i in range(len(couplings)):
        cp = couplings[i]
        cp.frontCar.userData.anchors.couplerRear.getWorldPosition(_vA)
        cp.rearCar.userData.anchors.couplerFront.getWorldPosition(_vB)
        _vDiff.subVectors(_vA, _vB)
        gapDist = _vDiff.length()
        if gapDist > 1e-5:
            _vCoupZ.copy(_vDiff).multiplyScalar(1 / gapDist)
        else:
            _vCoupZ.set(0, 0, 1)
        _vCoupX.crossVectors(_vUp, _vCoupZ)
        if _vCoupX.lengthSq() < 1e-6:
            _vCoupX.set(1, 0, 0)
        else:
            _vCoupX.normalize()
        _vCoupY.crossVectors(_vCoupZ, _vCoupX).normalize()
        _mCoup.makeBasis(_vCoupX, _vCoupY, _vCoupZ)
        cp.node.quaternion.setFromRotationMatrix(_mCoup)
        cp.node.position.lerpVectors(_vA, _vB, 0.5)
        if get(cp, "isGangway"):
            cp.node.position.y -= 1.05
            cp.node.scale.set(1, 1, max(0.55, gapDist + 0.52))
        else:
            # B5: Fixed-length drawbar on two pins — NEVER stretch/scale the steel drawbar!
            cp.node.scale.set(1, 1, 1)

    return Obj(s=sLeadFront, v=v, a=default(state.a, 0), throttle=throttle, doorOpen=doorOpen, maxChordErr=maxChordErr)

# ── Automated Railway Physics Audit Gate (Supports `proveAudit()`) ───────────
_wPos = T.Vector3()
_wPos2 = T.Vector3()
_wFwd = T.Vector3()
_wEndA = T.Vector3()
_wEndB = T.Vector3()
_wLatA = T.Vector3()
_wLatB = T.Vector3()
_auditSample = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(),
    binormal=T.Vector3(), wirePos=T.Vector3())

def refineArcS(trackData, pt, sGuess):
    s = sGuess
    for k in range(5):
        sampleRailway(trackData, s, _auditSample)
        ds = (pt.x - _auditSample.pos.x) * _auditSample.tangent.x + (pt.y
            - _auditSample.pos.y) * _auditSample.tangent.y + (pt.z - _auditSample.pos.z) * _auditSample.tangent.z
        s += ds
        if abs(ds) < 1e-6:
            break
    return s

def captureConsistSnapshot(consist):
    consist.updateMatrixWorld(True)
    vals = []
    def fn(o, *_):
        e = o.matrixWorld.elements
        for k in range(16):
            vals.append(e[k])
        if get(o, "isMesh") and get(o.userData, "nxAtmospheric"):
            vals.append(default(get(o.material, "opacity") if nil(got := get(get(get(o.material, "uniforms"),
                "uOpacity"), "value")) else got, 0))
            vals.append(1 if o.visible else 0)
    consist.traverse(fn)
    return vals

_obbA = Obj(c=T.Vector3(), u=[T.Vector3(), T.Vector3(), T.Vector3()], e=[0, 0, 0])
_obbB = Obj(c=T.Vector3(), u=[T.Vector3(), T.Vector3(), T.Vector3()], e=[0, 0, 0])
_satAxis = T.Vector3()
_satD = T.Vector3()
_cylInv = T.Matrix4()
_cylPt = T.Vector3()

def extractWorldOBB(mesh, out):
    geo = mesh.geometry
    if not geo:
        return False
    if not geo.boundingBox:
        geo.computeBoundingBox()
    bb = geo.boundingBox
    cx = 0.5 * (bb.min.x + bb.max.x)
    cy = 0.5 * (bb.min.y + bb.max.y)
    cz = 0.5 * (bb.min.z + bb.max.z)
    hx = 0.5 * (bb.max.x - bb.min.x)
    hy = 0.5 * (bb.max.y - bb.min.y)
    hz = 0.5 * (bb.max.z - bb.min.z)
    e = mesh.matrixWorld.elements
    out.c.set(cx, cy, cz).applyMatrix4(mesh.matrixWorld)
    sx = got if truthy(got := math.hypot(e[0], e[1], e[2])) else 1
    sy = got_2 if truthy(got_2 := math.hypot(e[4], e[5], e[6])) else 1
    sz = got_3 if truthy(got_3 := math.hypot(e[8], e[9], e[10])) else 1
    out.u[0].set(e[0] / sx, e[1] / sx, e[2] / sx)
    out.u[1].set(e[4] / sy, e[5] / sy, e[6] / sy)
    out.u[2].set(e[8] / sz, e[9] / sz, e[10] / sz)
    out.e[0] = hx * sx
    out.e[1] = hy * sy
    out.e[2] = hz * sz
    return True

def obbProjectRadius(obb, axis):
    return abs(axis.dot(obb.u[0])) * obb.e[0] + abs(axis.dot(obb.u[1])) * obb.e[1] + abs(axis.dot(obb.u[2])) * obb.e[2]

def meshPairOverlapM(meshA, meshB):
    """Exact 15-axis Separating Axis Theorem (SAT) OBB penetration depth in meters (0 if separated),
    with exact radial refinement when an obstacle or moving part is a CylinderGeometry.
    """
    if not extractWorldOBB(meshA, _obbA) or not extractWorldOBB(meshB, _obbB):
        return 0
    _satD.subVectors(_obbB.c, _obbA.c)

    minOverlap = math.inf
    def testAxis(axis):
        nonlocal minOverlap
        lenSq = axis.lengthSq()
        if lenSq < 1e-10:
            return True
        invLen = div(1, math.sqrt(lenSq))
        ax = axis.x * invLen
        ay = axis.y * invLen
        az = axis.z * invLen
        dist = abs(_satD.x * ax + _satD.y * ay + _satD.z * az)
        rA = abs(_obbA.u[0].x * ax + _obbA.u[0].y * ay + _obbA.u[0].z * az) * _obbA.e[0] + abs(_obbA.u[1].x * ax
            + _obbA.u[1].y * ay + _obbA.u[1].z * az) * _obbA.e[1] + abs(_obbA.u[2].x * ax + _obbA.u[2].y * ay
            + _obbA.u[2].z * az) * _obbA.e[2]
        rB = abs(_obbB.u[0].x * ax + _obbB.u[0].y * ay + _obbB.u[0].z * az) * _obbB.e[0] + abs(_obbB.u[1].x * ax
            + _obbB.u[1].y * ay + _obbB.u[1].z * az) * _obbB.e[1] + abs(_obbB.u[2].x * ax + _obbB.u[2].y * ay
            + _obbB.u[2].z * az) * _obbB.e[2]
        ov = rA + rB - dist
        if ov <= 0:
            return False
        if ov < minOverlap:
            minOverlap = ov
        return True

    for i in range(3):
        if not testAxis(_obbA.u[i]):
            return 0
    for j in range(3):
        if not testAxis(_obbB.u[j]):
            return 0
    for i in range(3):
        for j in range(3):
            _satAxis.crossVectors(_obbA.u[i], _obbB.u[j])
            if not testAxis(_satAxis):
                return 0
    if not is_finite(minOverlap) or minOverlap <= 0:
        return 0

    # Exact vertex-in-cylinder refinement when an obstacle is a CylinderGeometry
    # (eliminates rotated-wheel square-AABB corner artifacts while catching true millimeter overlaps!)
    def refineAgainstCylinder(otherMesh, cylMesh):
        geo = cylMesh.geometry
        if get(geo, "type") != "CylinderGeometry":
            return minOverlap
        bb = geo.boundingBox
        cylR = 0.5 * (bb.max.x - bb.min.x)
        cylHalfH = 0.5 * (bb.max.y - bb.min.y)
        _cylInv.copy(cylMesh.matrixWorld).invert()
        posAttr = get(get(otherMesh.geometry, "attributes"), "position")
        bestPen = 0
        if posAttr and posAttr.count > 0:
            for i in irange(posAttr.count):
                _cylPt.fromBufferAttribute(posAttr, i).applyMatrix4(otherMesh.matrixWorld).applyMatrix4(_cylInv)
                axialPen = cylHalfH - abs(_cylPt.y)
                radialPen = cylR - math.hypot(_cylPt.x, _cylPt.z)
                if axialPen > 0 and radialPen > 0:
                    p = min(axialPen, radialPen)
                    if p > bestPen:
                        bestPen = p
            return bestPen
        return minOverlap

    if get(meshB.geometry, "type") == "CylinderGeometry" and get(meshA.geometry, "type") != "CylinderGeometry":
        minOverlap = min(minOverlap, refineAgainstCylinder(meshA, meshB))
    elif get(meshA.geometry, "type") == "CylinderGeometry" and get(meshB.geometry, "type") != "CylinderGeometry":
        minOverlap = min(minOverlap, refineAgainstCylinder(meshB, meshA))
    elif get(meshA.geometry, "type") == "CylinderGeometry" and get(meshB.geometry, "type") == "CylinderGeometry":
        minOverlap = min(minOverlap, max(refineAgainstCylinder(meshA, meshB), refineAgainstCylinder(meshB, meshA)))

    return max(0, minOverlap)

def collectMeshes(root, out=undefined):
    if out is undefined:
        out = []
    def fn(o, *_):
        if get(o, "isMesh") and o.geometry and not get(o.userData, "nxAtmospheric"):
            out.append(o)
    root.traverse(fn)
    return out

def auditRailPhysics(consist, track, plan, opts=undefined):
    """Strict automated railway physics & mechanism auditor (B12, compatible with `proveAudit()`)."""
    if opts is undefined:
        opts = Obj()
    L = merge(RAIL_PHYSICS_LIMITS, opts)
    cData = get(get(consist, "userData"), "consist")
    trackData = get(get(track, "userData"), "track") or track
    violations = []
    counts = Obj()
    def add(code=undefined, data=undefined, *_):
        violations.append(merge(Obj(code=code, severity="hard"), data))
        counts[code] = (at(counts, code) or 0) + 1

    sampleCount = default(opts.samples, 16)
    times = []
    for i in irange(sampleCount):
        times.append(i / max(1, sampleCount - 1) * plan.duration)

    maxWheelContactErr = 0
    maxWheelLateralErr = 0
    maxBogieYawDeg = 0
    minCarEndGap = math.inf
    maxBufferOverlap = 0
    maxRodPinErr = 0
    maxRodLengthDrift = 0
    maxRodBodyOverlap = 0
    maxBogieBodyOverlap = 0
    maxPantoErr = 0
    maxChordErr = 0
    maxStopDecel = 0
    maxStopJump = 0
    loosePartCount = 0

    wheelChecks = 0
    lateralChecks = 0
    bogieChecks = 0
    gapChecks = 0
    bufferChecks = 0
    rodChecks = 0
    rodLenChecks = 0
    rodBodyChecks = 0
    bogieBodyChecks = 0
    pantoChecks = 0
    stopChecks = 0
    looseChecks = 0

    # 0. Check longitudinal plan continuity: max braking deceleration & step position jump
    if callable(get(plan, "sample")) and is_finite(plan.duration) and is_finite(plan.dt):
        planDt = plan.dt
        nSteps = max(2, math.floor(div(plan.duration, planDt)))
        stPrev = Obj()
        stCurr = Obj()
        plan.sample(0, stPrev)
        for k in range(1, nSteps + 1):
            plan.sample(k * planDt, stCurr)
            dv = stCurr.v - stPrev.v
            effDecel = div(-dv, planDt)
            expectedDs = 0.5 * (stPrev.v + stCurr.v) * planDt
            jump = abs(stCurr.s - stPrev.s - expectedDs)
            stopChecks += 1
            if effDecel > maxStopDecel:
                maxStopDecel = effDecel
            if jump > maxStopJump:
                maxStopJump = jump
            if effDecel > L.stopMaxDecelMs2:
                add(RAIL_PHYSICS_VIOLATIONS.stopJerk, Obj(t=stCurr.t, subcode="DECEL_SPIKE", measured=effDecel,
                    required=L.stopMaxDecelMs2,
                    message=f"Braking deceleration spike {fixed(effDecel, 2)} m/s^2 at t={fixed(stCurr.t, 2)}s exceeds {text(L.stopMaxDecelMs2)} m/s^2"))
            if jump > L.stopMaxJumpM:
                add(RAIL_PHYSICS_VIOLATIONS.stopJerk, Obj(t=stCurr.t, subcode="POSITION_JUMP", measured=jump,
                    required=L.stopMaxJumpM,
                    message=f"Longitudinal position jump {fixed(jump * 1000, 2)} mm at t={fixed(stCurr.t, 2)}s exceeds {fixed(L.stopMaxJumpM * 1000, 2)} mm"))
            stPrev.t = stCurr.t
            stPrev.s = stCurr.s
            stPrev.v = stCurr.v
            stPrev.a = stCurr.a

    cars = cData.cars
    forwardSnaps = Map()

    # 0B. Run auditLooseParts on each car (B10 + B12)
    if opts.checkLooseParts is not False:
        evalTrainConsist(consist, trackData, plan, 0)
        for ci in range(len(cars)):
            car = cars[ci]
            lp = auditLooseParts(car)
            looseChecks += get(lp.checked, "pieces") or 1
            if not lp.ok:
                loosePartCount += length(lp.violations)
                for v in lp.violations:
                    add(RAIL_PHYSICS_VIOLATIONS.loosePart, Obj(car=car.name, part=v.id if truthy(v.id) else v.part,
                        measured=v.measured if nil(v.gap) else v.gap, required=0.0015,
                        message=f"{text(car.name)}: {text(v.message)}"))

    # 1. Forward pass: bogie chord, yaw, wheel vertical + lateral contact, pantograph, inter-car gap & buffer overlap
    for ti in range(len(times)):
        t = times[ti]
        evalRes = evalTrainConsist(consist, trackData, plan, t)
        if evalRes.maxChordErr > maxChordErr:
            maxChordErr = evalRes.maxChordErr
        if evalRes.maxChordErr > L.bogieChordM:
            add(RAIL_PHYSICS_VIOLATIONS.bogieChord, Obj(t=t, measured=evalRes.maxChordErr, required=L.bogieChordM,
                message=f"Bogie chord error {fixed(evalRes.maxChordErr * 1000, 3)} mm exceeds {fixed(L.bogieChordM * 1000, 2)} mm"))

        consist.updateMatrixWorld(True)
        if ti == 0 or ti == math.floor(len(times) / 2) or ti == len(times) - 1:
            forwardSnaps.set(t, captureConsistSnapshot(consist))

        for ci in range(len(cars)):
            car = cars[ci]
            bogies = car.userData.bogies

            bogieList = [Obj(b=bogies.front, sGuess=car.userData._evalFrontS, label="front"), Obj(b=bogies.rear,
                sGuess=car.userData._evalRearS, label="rear")]

            for item in bogieList:
                b, sGuess, label = item.b, item.sGuess, item.label
                b.node.getWorldPosition(_wPos)
                sExact = refineArcS(trackData, _wPos, sGuess)
                sampleRailway(trackData, sExact, _auditSample)

                me = b.node.matrixWorld.elements
                _wFwd.set(me[8], me[9], me[10]).normalize()
                dot = clamp(_wFwd.dot(_auditSample.tangent), -1, 1)
                yawErrDeg = math.acos(dot) / DEG
                bogieChecks += 1
                if yawErrDeg > maxBogieYawDeg:
                    maxBogieYawDeg = yawErrDeg
                if yawErrDeg > L.bogieYawDeg:
                    add(RAIL_PHYSICS_VIOLATIONS.bogieYaw, Obj(t=t, car=car.name, bogie=label, measured=yawErrDeg,
                        required=L.bogieYawDeg,
                        message=f"{text(car.name)} {text(label)} bogie yaw error {fixed(yawErrDeg, 3)} deg exceeds {text(L.bogieYawDeg)} deg"))

                for wi in range(length(b.wheels)):
                    w = b.wheels[wi]
                    w.node.getWorldPosition(_wPos)
                    sW = refineArcS(trackData, _wPos, sExact + w.z)
                    sampleRailway(trackData, sW, _auditSample)
                    _vDiff.subVectors(_wPos, _auditSample.pos)
                    normalHeight = _vDiff.dot(_auditSample.normal)
                    contactErr = abs(normalHeight - w.radius)
                    wheelChecks += 1
                    if contactErr > maxWheelContactErr:
                        maxWheelContactErr = contactErr
                    if contactErr > L.wheelContactM:
                        add(RAIL_PHYSICS_VIOLATIONS.wheelContact, Obj(t=t, car=car.name, wheel=w.node.name,
                            measured=contactErr, required=L.wheelContactM,
                            message=f"{text(car.name)} wheel {text(w.node.name)} railhead contact error {fixed(contactErr * 1000, 3)} mm exceeds {fixed(L.wheelContactM * 1000, 2)} mm"))

                    # True wheel-rail contact point (bottom of tread at y = 0 in bogie frame) for lateral flange gauge check
                    _wLatB.set(me[4], me[5], me[6]).normalize()  # bogie +Y (normal)
                    _wPos2.copy(_wPos).addScaledVector(_wLatB, -w.radius)
                    _vDiff.subVectors(_wPos2, _auditSample.pos)
                    lateralOffset = abs(_vDiff.dot(_auditSample.binormal))
                    lateralChecks += 1
                    if lateralOffset > maxWheelLateralErr:
                        maxWheelLateralErr = lateralOffset
                    if lateralOffset > L.wheelLateralM:
                        add(RAIL_PHYSICS_VIOLATIONS.wheelLateral, Obj(t=t, car=car.name, wheel=w.node.name,
                            measured=lateralOffset, required=L.wheelLateralM,
                            message=f"{text(car.name)} wheel {text(w.node.name)} lateral flange offset {fixed(lateralOffset * 1000, 2)} mm exceeds {fixed(L.wheelLateralM * 1000, 1)} mm"))

            # Curve clearance: steam locomotive leading pony bogie vs steam cylinders & cylinder saddle
            obstacles = car.userData.steamBodyObstacles
            if isinstance(obstacles, list) and len(obstacles) > 0 and get(bogies.front, "node"):
                cylObs = [o for o in obstacles if o.category == "cylinder"]
                bogieMeshes = collectMeshes(bogies.front.node)
                for bi in range(len(bogieMeshes)):
                    for oi in range(len(cylObs)):
                        ov = meshPairOverlapM(bogieMeshes[bi], cylObs[oi].mesh)
                        bogieBodyChecks += 1
                        if ov > maxBogieBodyOverlap:
                            maxBogieBodyOverlap = ov
                        if ov > L.bogieBodyOverlapMaxM:
                            add(RAIL_PHYSICS_VIOLATIONS.bogieBodyOverlap, Obj(t=t, car=car.name,
                                obstacle=cylObs[oi].label, measured=ov, required=L.bogieBodyOverlapMaxM,
                                message=f"{text(car.name)} pony bogie overlaps {text(cylObs[oi].label)} by {fixed(ov * 1000, 2)} mm at t={fixed(t, 2)}s"))

            pantos = car.userData.pantographs
            if trackData.electrified and isinstance(pantos, list) and len(pantos) > 0:
                for pi in range(len(pantos)):
                    panto = pantos[pi]
                    panto.tipAnchor.getWorldPosition(_wPos)
                    sP = refineArcS(trackData, _wPos, car.userData._evalS + panto.z)
                    sampleRailway(trackData, sP, _auditSample)
                    if _auditSample.wireY is not None:
                        wireErr = abs(_wPos.y - _auditSample.wireY)
                        pantoChecks += 1
                        if wireErr > maxPantoErr:
                            maxPantoErr = wireErr
                        if wireErr > L.pantographWireM:
                            add(RAIL_PHYSICS_VIOLATIONS.pantographContact, Obj(t=t, car=car.name, measured=wireErr,
                                required=L.pantographWireM,
                                message=f"{text(car.name)} pantograph-to-wire vertical error {fixed(wireErr * 1000, 3)} mm exceeds {fixed(L.pantographWireM * 1000, 2)} mm"))

        for ci in range(len(cars) - 1):
            carA = cars[ci]
            carB = at(cars, ci + 1)
            lenA = carA.userData.info.bodyLength
            lenB = carB.userData.info.bodyLength
            halfW = 1.48
            mA = carA.userData.bodyNode.matrixWorld
            mB = carB.userData.bodyNode.matrixWorld
            pairMinGap = math.inf
            for side in [-1, 1]:
                _wEndA.set(side * halfW, 1.5, -lenA * 0.5).applyMatrix4(mA)
                _wEndB.set(side * halfW, 1.5, number(lenB) * 0.5).applyMatrix4(mB)
                eA = mA.elements
                _wLatA.set(eA[8], eA[9], eA[10]).normalize()
                signedGap = _vDiff.subVectors(_wEndA, _wEndB).dot(_wLatA)
                if signedGap < pairMinGap:
                    pairMinGap = signedGap
            gapChecks += 1
            if pairMinGap < minCarEndGap:
                minCarEndGap = pairMinGap
            if pairMinGap < L.carGapMinM:
                add(RAIL_PHYSICS_VIOLATIONS.interpenetration, Obj(t=t, cars=[carA.name, carB.name], measured=pairMinGap,
                    required=L.carGapMinM,
                    message=f"Inter-car body corner interpenetration ({fixed(pairMinGap * 1000, 2)} mm) between {text(carA.name)} and {text(carB.name)}"))

            rearBufs = get(carA.userData.buffers, "rear")
            frontBufs = get(carB.userData.buffers, "front")
            if isinstance(rearBufs, list) and isinstance(frontBufs,
                    list) and len(rearBufs) == 2 and len(frontBufs) == 2:
                eA = mA.elements
                _wLatA.set(eA[8], eA[9], eA[10]).normalize()
                for bi in range(2):
                    rearBufs[bi].faceAnchor.getWorldPosition(_wEndA)
                    frontBufs[bi].faceAnchor.getWorldPosition(_wEndB)
                    signedSep = _vDiff.subVectors(_wEndA, _wEndB).dot(_wLatA)
                    overlap = max(0, -signedSep)
                    bufferChecks += 1
                    if overlap > maxBufferOverlap:
                        maxBufferOverlap = overlap
                    if overlap > L.bufferOverlapMaxM:
                        add(RAIL_PHYSICS_VIOLATIONS.bufferOverlap, Obj(t=t, cars=[carA.name, carB.name], buffer=bi,
                            measured=overlap, required=L.bufferOverlapMaxM,
                            message=f"Buffer head overlap {fixed(overlap * 1000, 2)} mm between {text(carA.name)} and {text(carB.name)}"))

    # 2. Full 360-degree steam linkage pin-closure, fixed rod-length & 72-angle rod-vs-body clearance sweep
    for ci in range(len(cars)):
        car = cars[ci]
        linkages = car.userData.steamLinkages
        if not isinstance(linkages, list) or len(linkages) == 0:
            continue
        savedPhase = div(car.userData._evalS or 0, car.userData.info.driverRadius)
        obstacles = car.userData.steamBodyObstacles or []
        steps360 = default(opts.rodAngleSteps, 72)
        baselineRodLengths = Map()
        rodMeshCache = Map()
        for k in irange(steps360):
            phase = div(k, steps360) * math.pi * 2
            car.userData.api.setWheelPhase(phase)
            car.updateMatrixWorld(True)
            for li in range(len(linkages)):
                lk = linkages[li]
                lk.wheelCrankPin.getWorldPosition(_wPos)
                lk.couplingMainPin.getWorldPosition(_wPos2)
                errCoupling = _wPos.distanceTo(_wPos2)

                lk.connRearPin.getWorldPosition(_wEndA)
                eC = car.matrixWorld.elements
                _wLatA.set(eC[4], eC[5], eC[6]).normalize()
                _wLatB.set(eC[8], eC[9], eC[10]).normalize()
                _vDiff.subVectors(_wEndA, _wPos)
                errConnRear = math.hypot(_vDiff.dot(_wLatA), _vDiff.dot(_wLatB))

                lk.connFrontPin.getWorldPosition(_wEndA)
                lk.crossheadPin.getWorldPosition(_wEndB)
                errCrosshead = _wEndA.distanceTo(_wEndB)

                errWalschaerts = 0
                if isinstance(lk.pinPairs, list):
                    for pA, pB, *_ in lk.pinPairs:
                        pA.getWorldPosition(_wEndA)
                        pB.getWorldPosition(_wEndB)
                        d = _wEndA.distanceTo(_wEndB)
                        if d > errWalschaerts:
                            errWalschaerts = d

                worst = max(errCoupling, errConnRear, errCrosshead, errWalschaerts)
                rodChecks += 1
                if worst > maxRodPinErr:
                    maxRodPinErr = worst
                if worst > L.rodPinClosureM:
                    add(RAIL_PHYSICS_VIOLATIONS.rodClosure, Obj(car=car.name, side=lk.tag, phaseDeg=fixed(phase / DEG,
                        1), measured=worst, required=L.rodPinClosureM,
                        message=f"{text(car.name)} ({text(lk.tag)}) rod pin closure error {fixed(worst * 1000, 3)} mm at {fixed(phase / DEG, 1)} deg exceeds {fixed(L.rodPinClosureM * 1000, 2)} mm"))

                rodNodes = [["eccRod", lk.eccRod], ["radiusRod", lk.radiusRod], ["connRod", lk.connRod], ["couplingRod",
                    lk.couplingRod], *([["returnCrank", lk.returnCrank]] if lk.returnCrank else []), *([["expLink",
                    lk.expLink]] if lk.expLink else []), *([["combLever", lk.combLever]] if lk.combLever else []),
                    *([["unionLink", lk.unionLink]] if lk.unionLink else [])]
                for item_2 in rodNodes:
                    rName, node = take(item_2, 2)
                    if not node:
                        continue
                    key = f"{ci}:{text(lk.tag)}:{text(rName)}"
                    scaleLen = math.hypot(node.scale.x, node.scale.y, node.scale.z)
                    if not baselineRodLengths.has(key):
                        baselineRodLengths.set(key, scaleLen)
                    else:
                        drift = abs(scaleLen - baselineRodLengths.get(key))
                        rodLenChecks += 1
                        if drift > maxRodLengthDrift:
                            maxRodLengthDrift = drift
                        if drift > L.rodLengthDriftM:
                            add(RAIL_PHYSICS_VIOLATIONS.rodLength, Obj(car=car.name, side=lk.tag, rod=rName,
                                phaseDeg=fixed(phase / DEG, 1), measured=drift, required=L.rodLengthDriftM,
                                message=f"{text(car.name)} ({text(lk.tag)}) {text(rName)} stretched by {fixed(drift * 1000, 2)} mm at {fixed(phase / DEG, 1)} deg"))

                    # Strict 72-angle SAT rod-vs-body clearance check against cylinders, gussets, brackets & frame!
                    if len(obstacles) > 0:
                        rMeshes = rodMeshCache.get(key)
                        if not truthy(rMeshes):
                            rMeshes = collectMeshes(node)
                            rodMeshCache.set(key, rMeshes)
                        for mi in range(len(rMeshes)):
                            for oi in range(len(obstacles)):
                                ov = meshPairOverlapM(rMeshes[mi], obstacles[oi].mesh)
                                rodBodyChecks += 1
                                if ov > maxRodBodyOverlap:
                                    maxRodBodyOverlap = ov
                                if ov > L.rodBodyOverlapMaxM:
                                    add(RAIL_PHYSICS_VIOLATIONS.rodBodyOverlap, Obj(car=car.name, side=lk.tag,
                                        rod=rName, obstacle=obstacles[oi].label, phaseDeg=fixed(phase / DEG, 1),
                                        measured=ov, required=L.rodBodyOverlapMaxM,
                                        message=f"{text(car.name)} ({text(lk.tag)}) {text(rName)} overlaps {text(obstacles[oi].label)} by {fixed(ov * 1000, 2)} mm at {fixed(phase / DEG, 1)} deg"))
        car.userData.api.setWheelPhase(savedPhase)

    # 3. 3-Order Bit-Exact Seek Parity Check (Forward vs Reverse vs Shuffled)
    keyTimes = list(forwardSnaps.keys())
    seekChecks = 0
    seekDiffs = 0
    orders = [["reverse", reverse(keyTimes[:])], ["shuffled", [keyTimes[1], keyTimes[2],
        keyTimes[0]] if len(keyTimes) >= 3 else reverse(keyTimes[:])]]
    for orderName, seq in orders:
        for t in seq:
            evalTrainConsist(consist, trackData, plan, t)
            snap = captureConsistSnapshot(consist)
            ref = forwardSnaps.get(t)
            seekChecks += 1
            if len(snap) != len(ref):
                seekDiffs += 1
                add(RAIL_PHYSICS_VIOLATIONS.seekParity, Obj(order=orderName, t=t, measured=len(snap), required=len(ref),
                    message=f"Seek parity ({text(orderName)}) snapshot length mismatch at t={text(t)}"))
            else:
                for k in range(len(ref)):
                    if not same_value(snap[k], ref[k]):
                        seekDiffs += 1
                        add(RAIL_PHYSICS_VIOLATIONS.seekParity, Obj(order=orderName, t=t, index=k, measured=snap[k],
                            required=ref[k],
                            message=f"Seek parity ({text(orderName)}) float mismatch at t={text(t)}, slot {k}: {text(snap[k])} !== {text(ref[k])}"))
                        break

    checkedCounts = merge(Obj(wheels=wheelChecks, lateral=lateralChecks, bogies=bogieChecks, gaps=gapChecks,
        seeks=seekChecks), Obj(stopProfile=stopChecks) if stopChecks > 0 else Obj(),
        Obj(looseParts=looseChecks) if looseChecks > 0 else Obj(), Obj(buffers=bufferChecks) if bufferChecks > 0
        else Obj(), Obj(rods=rodChecks) if rodChecks > 0 else Obj(), Obj(rodLengths=rodLenChecks) if rodLenChecks > 0
        else Obj(), Obj(rodBodyClearance=rodBodyChecks) if rodBodyChecks > 0 else Obj(),
        Obj(bogieBodyClearance=bogieBodyChecks) if bogieBodyChecks > 0 else Obj(),
        Obj(pantographs=pantoChecks) if pantoChecks > 0 else Obj())

    return withChecked(Obj(ok=len(violations) == 0, violations=violations, counts=counts,
        metrics=Obj(maxWheelContactMm=number(fixed(maxWheelContactErr * 1000, 4)),
        maxWheelLateralMm=number(fixed(maxWheelLateralErr * 1000, 3)), maxBogieYawDeg=number(fixed(maxBogieYawDeg, 4)),
        minCarEndGapMm=number(fixed(minCarEndGap * 1000, 2)), maxBufferOverlapMm=number(fixed(maxBufferOverlap * 1000,
        3)), maxRodPinClosureMm=number(fixed(maxRodPinErr * 1000, 4)),
        maxRodLengthDriftMm=number(fixed(maxRodLengthDrift * 1000, 4)),
        maxRodBodyOverlapMm=number(fixed(maxRodBodyOverlap * 1000, 4)),
        maxBogieBodyOverlapMm=number(fixed(maxBogieBodyOverlap * 1000, 4)), maxPantographWireMm=number(fixed(maxPantoErr
        * 1000, 4)), maxBogieChordMm=number(fixed(maxChordErr * 1000, 4)), maxStopDecelMs2=number(fixed(maxStopDecel,
        3)), maxStopJumpMm=number(fixed(maxStopJump * 1000, 3)), loosePartCount=loosePartCount,
        seekParityDiffs=seekDiffs)), checkedCounts, Obj(name="auditRailPhysics"))

