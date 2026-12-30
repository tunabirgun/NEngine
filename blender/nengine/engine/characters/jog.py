# SPDX-License-Identifier: MIT
# Translated from src/characters/jog.js. Do not edit.
"""NEngine Jogging Controller — True Dual-Foot Flight Phase, Compact Arm Pump & Dynamic Cloth Lag

Frame-pure, seek-safe jogging controller along straight or gently curved paths. Grounded in
real-life native-FPS jogging biomechanics:
  - Gentle-to-brisk jogging speed (~2.2–3.4 m/s), cadence ~158–178 spm
  - True dual-foot flight phase on every stride (both feet airborne > 15 mm for ~14–24% of stride)
  - Spring-mass pelvis bounce (trough at mid-stance ~36° knee absorption, apex at mid-flight)
  - World-pinned stance contact with midfoot landing and smooth plantarflexion push-off (zero skate)
  - Forward trunk lean (6–11°) with gaze stabilization and pelvic/thoracic counter-rotation
  - Compact ~90–105° flexed arms pumping clear of dressed coats/garments
  - Dynamic pendulum garment lag via `clothSwingForFigure()`
  - Smooth C² start acceleration from standing and deceleration back to standing

Exports:
  - `JOG_DEFAULTS`
  - `JOG_ENVELOPE_LIMITS`
  - `planJog(figure, path, opts)`
  - `poseJog(plan, t, out)`
  - `applyJog(figure, plan, t, out)`
  - `measureJogFlight(figure, plan, opts)`
"""
import math
from ..js import (Float64Array, JsTypeError, Obj, RangeError, Regex, at, default, div, fields, fixed, fold, freeze_data,
    get, irange, iround, is_finite, length, map_with, merge, nil, power, put, rem, text, truthy, undefined)
from ..core.math import (clamp, lerp, lerpAngle, wrapAngle, pi, tau)
from ..kinematics.springs import minJerk
from ..kinematics.ik_spine_foot import distributeSpine
from ..kinematics.gait_cycle import ankleOffset
from .figures import RIG, blendHandShape
from .pose_schema import createPoseBuffer, clonePoseInto
from .hand_model import createHandPose
from .motions import buildWalkCurve
from .body_outline import planSmoothHandClearance
from .cloth_swing import clothSwingForFigure

DEG = pi / 180
TRACK_RATE = 240
KNEE_MIN = 8 * DEG
MAX_HEEL_RISE = 1.18
JOG_BANK_MAX = 5.5 * DEG

# Frozen defaults for gentle athletic jogging (1.768 m reference figure).
JOG_DEFAULTS = freeze_data(Obj(speed=2.65, minSpeed=2.2, maxSpeed=3.4, cadence=166, minCadence=158, maxCadence=178,
    flightShare=0.25, minFlightShare=0.16, maxFlightShare=0.30, trunkLeanDeg=8.5, armFlexDeg=96, startRamp=0.92,
    stopRamp=0.92, startStand=True, endStand=True, fps=60))

# Motion-envelope channel override for `auditMotionEnvelope(..., { tier: 'expressive', limits: JOG_ENVELOPE_LIMITS })`.
# `MOTION_LIMITS.rootSpeed` in `biomech.js` is calibrated to walking (`1.9 m/s`); jogging runs at `2.2–3.4 m/s`
# while every other channel (arms, elbows, trunk, head, accelerations, and jumps) stays within unmodified `'expressive'` limits.
JOG_ENVELOPE_LIMITS = freeze_data(Obj(rootSpeed=freeze_data(Obj(calm=3.6, everyday=3.8, expressive=4.2))))

# Relaxed loose-fist jogging hand (curled lightly with thumb resting alongside index finger).
JOG_HAND_SHAPE = createHandPose(Obj(thumb=[24, 30, 14, 24], index=[44, 52, 26], middle=[48, 56, 28], ring=[52, 58, 30],
    little=[54, 56, 30], arch=12))

def softPlus(x, e):
    return 0 if x <= -e else x if x >= e else div((x + e) * (x + e), 4 * e)

def makeTrack(values, rate=undefined):
    """Uniform cubic B-spline over dense samples at `rate` Hz (C2, O(1) evaluation)."""
    if rate is undefined:
        rate = TRACK_RATE
    n = length(values)
    def fn(t, *_):
        x = clamp(t * rate, 0, n - 1)
        i = min(n - 2, math.floor(x))
        u = x - i
        a = at(values, max(0, i - 1))
        b = values[i]
        c = at(values, i + 1)
        d = at(values, min(n - 1, i + 2))
        v = 1 - u
        u2 = u * u
        u3 = u2 * u
        return (v * v * v * a + (3 * u3 - 6 * u2 + 4) * b + (-3 * u3 + 3 * u2 + 3 * u + 1) * c + u3 * d) / 6
    return fn

def smoothSamples(values, seconds, rate=undefined):
    """Two-pass cosine smoothing over a sampled track (holds endpoints cleanly)."""
    if rate is undefined:
        rate = TRACK_RATE
    r = max(1, iround(seconds * rate))
    n = length(values)
    src = values
    for pass_ in range(2):
        dst = Float64Array(n)
        for i in irange(n):
            sum = 0
            wSum = 0
            for k in range(-r, r + 1):
                w = 1 + math.cos(pi * k / (r + 1))
                sum += w * at(src, clamp(i + k, 0, n - 1))
                wSum += w
            dst[i] = div(sum, wSum)
        src = dst
    return src

def jogToeBend(pitch, roll):
    """Toe-box bend matching `gait_cycle.js` so the rigid forefoot stays flush at y = floorY."""
    if pitch <= 0:
        return 0
    x = pitch - 0.56
    return 0.91 * pitch - (0 if x <= 0 else div(roll * 0.54 * x * x, x + 0.30))

def resolveJogCurve(path, startYaw=undefined, endYaw=undefined):
    """Normalize waypoints or curve input for `planJog`."""
    if startYaw is undefined:
        startYaw = None
    if endYaw is undefined:
        endYaw = None
    if not truthy(path):
        raise JsTypeError("planJog: expected a waypoint array, { waypoints }, or walk curve")
    if callable(get(path, "sample")) and is_finite(get(path, "totalLen")):
        return path
    if isinstance(path, list):
        return buildWalkCurve(path, startYaw, endYaw)
    if isinstance(get(path, "waypoints"), list):
        return buildWalkCurve(get(path, "waypoints"), default(get(path, "startYaw"), startYaw), default(get(path,
            "endYaw"), endYaw))
    raise JsTypeError("planJog: expected path as [[x,z], ...], { waypoints }, or buildWalkCurve() result")

def buildJogSpeedProfile(curve, vNominal, scale):
    """Curvature- and longitudinal-acceleration-limited spatial speed profile along `curve`.
    Guarantees smooth centripetal (`<= 2.0 m/s^2`), yaw-rate (`<= 1.25 rad/s`), and longitudinal
    (`<= 2.2 m/s^2`) acceleration across curves so `auditMotionEnvelope` `ROOT_ACCEL` stays clean.
    """
    N = 240
    L = curve.totalLen
    ds = max(1e-6, L / N)
    v = Float64Array(N + 1)
    aCent = 2.0 * math.sqrt(scale)
    wMax = 1.25
    aLong = 2.2
    for i in range(N + 1):
        s = div(i, N) * L
        k = abs(curve.curvatureAt(s) if curve.curvatureAt else 0)
        if k > 1e-4:
            v[i] = min(vNominal, math.sqrt(aCent / k), wMax / k)
        else:
            v[i] = vNominal
        v[i] = max(1.35, v[i])
    # Forward & backward passes enforce bounded longitudinal deceleration/acceleration into/out of curves.
    for i in range(1, N + 1):
        v[i] = min(v[i], math.sqrt(at(v, i - 1) * at(v, i - 1) + 2 * aLong * ds))
    for i in range(N - 1, -1, -1):
        v[i] = min(v[i], math.sqrt(v[i + 1] * v[i + 1] + 2 * aLong * ds))
    # Smooth corners gently in arc-length.
    tmp = Float64Array(N + 1)
    for pass_ in range(4):
        tmp[0] = v[0]
        tmp[N] = v[N]
        for i in range(1, N):
            tmp[i] = 0.25 * at(v, i - 1) + 0.5 * v[i] + 0.25 * v[i + 1]
        v.set(tmp)
    def speedAt(s, *_):
        f = clamp(s / max(1e-6, L), 0, 1) * N
        i = min(N - 1, math.floor(f))
        return lerp(v[i], v[i + 1], f - i)
    def spatialTime(*_):
        t = 0
        for i in range(N):
            t += ds / max(0.5, 0.5 * (v[i] + v[i + 1]))
        return t
    return Obj(speedAt=speedAt, spatialTime=spatialTime)

# C1/C2 velocity-decay kernel matching `terrain_gait.js` so swing inherits lift-off & landing slopes cleanly.
WING_SPAN = 0.44

def wingOut(v):
    x = min(1, clamp(v, 0, 1) / WING_SPAN)
    return WING_SPAN * (x - 6 * x ** 3 + 8 * x ** 4 - 3 * x ** 5)

def wingIn(v):
    return -wingOut(1 - v)

def minShoeDrop(pitch, toeBend, foot):
    """Lowest local shoe point below the ankle for a given `(pitch, toeBend)`."""
    c = math.cos(pitch)
    s = math.sin(pitch)
    tp = pitch - toeBend
    heelY = -foot.ankle * c + foot.heel * s
    ballY = -foot.ankle * c - foot.ball * s
    toeY = ballY - foot.toeTip * math.sin(tp)
    return min(heelY, ballY, toeY)

def planJog(figure, path, opts=undefined):
    """Plans a seek-safe jogging trajectory with true dual-foot flight phase on every stride.

    @param {object} figure - Figure from `createFigure()`
    @param {Array|object} path - Waypoints `[[x, z], ...]`, `{ waypoints, startYaw, endYaw }`, or `buildWalkCurve()`
    @param {object} [opts]
    @param {number} [opts.speed] - Cruise jogging speed in m/s (~2.2–3.4)
    @param {number} [opts.cadence] - Steps per minute (~158–178)
    @param {number} [opts.flightShare] - Share of each step airborne (default `0.25`)
    @param {number} [opts.trunkLeanDeg] - Forward trunk lean in degrees (`6–11°`, default `8.5°`)
    @param {number} [opts.startRamp] - C² acceleration duration in seconds (default `0.92`)
    @param {number} [opts.stopRamp] - C² deceleration duration in seconds (default `0.92`)
    @param {boolean} [opts.startStand=true] - Start from quiet standing
    @param {boolean} [opts.endStand=true] - Decelerate back into quiet standing
    @param {number} [opts.lead=0] - First swinging foot (`0` right, `1` left)
    @param {number} [opts.floorY=0] - Ground height (metres) when path is 2D
    @param {number|null} [opts.startYaw=null] - Optional initial heading override
    @param {number|null} [opts.endYaw=null] - Optional final heading override
    """
    if opts is undefined:
        opts = Obj()
    if not get(figure, "dims") or not get(figure, "root") or not callable(get(figure, "restPose")):
        raise JsTypeError("planJog: expected a valid figure from createFigure()")
    curve = resolveJogCurve(path, default(opts.startYaw, None), default(opts.endYaw, None))
    L = curve.totalLen
    if not L > 0.4:
        raise RangeError(f"planJog: path length must exceed 0.4 m (got {fixed(L, 3)} m)")

    d = get(figure, "dims")
    s = d.scale
    build = get(figure, "build") or 1
    speedIn = clamp(JOG_DEFAULTS.speed * math.sqrt(s), 2.35, 3.05) if nil(opts.speed) else opts.speed
    if not is_finite(speedIn) or speedIn < 1.8 or speedIn > 4.2:
        raise RangeError(f"planJog: speed must be in [1.8, 4.2] m/s (got {text(speedIn)})")
    cadenceIn = clamp(div(JOG_DEFAULTS.cadence, math.sqrt(s)), 162, 174) if nil(opts.cadence) else opts.cadence
    if not is_finite(cadenceIn) or cadenceIn < 140 or cadenceIn > 200:
        raise RangeError(f"planJog: cadence must be in [140, 200] spm (got {text(cadenceIn)})")
    flightShare = clamp(JOG_DEFAULTS.flightShare if nil(opts.flightShare) else opts.flightShare,
        JOG_DEFAULTS.minFlightShare, JOG_DEFAULTS.maxFlightShare)
    trunkLeanRad = clamp(JOG_DEFAULTS.trunkLeanDeg if nil(opts.trunkLeanDeg) else opts.trunkLeanDeg, 5.5, 12.5) * DEG
    startStand = JOG_DEFAULTS.startStand if nil(opts.startStand) else opts.startStand
    endStand = JOG_DEFAULTS.endStand if nil(opts.endStand) else opts.endStand
    lead = 1 if opts.lead == 1 else 0
    floorY = opts.floorY if is_finite(opts.floorY) else 0
    fps = JOG_DEFAULTS.fps if nil(opts.fps) else opts.fps

    foot = Obj(ankle=d.ankle, heel=RIG.heel * s, ball=RIG.ball * s, toeTip=0.073 * s)
    thigh = RIG.thigh * s
    shin = RIG.shin * s
    hipX = RIG.hipX * s
    legSumSq = thigh * thigh + shin * shin
    legProd = 2 * thigh * shin
    def legFor(flex):
        return math.sqrt(legSumSq + legProd * math.cos(flex))
    straight = legFor(KNEE_MIN)

    # Acceleration-limited spatial speed profile.
    speedProf = buildJogSpeedProfile(curve, speedIn, s)
    tSpatial = speedProf.spatialTime()

    # Smooth C² start and stop ramps keeping peak horizontal acceleration comfortably under 6.0 m/s^2.
    minRampForAccel = 1.875 * speedIn / 5.4
    rawStartRamp = max(JOG_DEFAULTS.startRamp if nil(opts.startRamp) else opts.startRamp,
        minRampForAccel) if startStand else 0
    rawStopRamp = max(JOG_DEFAULTS.stopRamp if nil(opts.stopRamp) else opts.stopRamp,
        minRampForAccel) if endStand else 0
    startHold = 0.24 if startStand else 0
    stopHold = 0.34 if endStand else 0

    tMove = max(tSpatial + 0.5 * (rawStartRamp + rawStopRamp), rawStartRamp + rawStopRamp + 0.40)
    startRamp = min(rawStartRamp, 0.45 * tMove) if startStand else 0
    stopRamp = min(rawStopRamp, 0.45 * tMove) if endStand else 0

    def velEnv(uMove, durMove):
        a = minJerk(clamp(uMove / startRamp, 0, 1)) if startRamp > 1e-6 else 1
        b = minJerk(clamp((durMove - uMove) / stopRamp, 0, 1)) if stopRamp > 1e-6 else 1
        return a * b

    for iter_ in range(6):
        stepsN = max(24, math.ceil(tMove * TRACK_RATE))
        dt = tMove / stepsN
        arc = 0
        for j in range(stepsN):
            tm = (j + 0.5) * dt
            arc += speedProf.speedAt(min(L, arc)) * velEnv(tm, tMove) * dt
        if abs(arc - L) < 1e-4:
            break
        effCruise = max(1.2, speedProf.speedAt(0.5 * L))
        tMove = max(startRamp + stopRamp + 0.25, tMove + (L - arc) / effCruise)

    # ── Step & Flight Schedule ──
    # Plan step count as nearest integer so actual cadence stays strictly inside [158, 178] spm.
    tStepNom = div(60, cadenceIn)
    tActiveStart = startHold + (0.16 if startStand else 0)
    tActiveEndNom = startHold + tMove - (0.12 if endStand else 0)
    activeSpan = max(2 * tStepNom, tActiveEndNom - tActiveStart)
    numJogSteps = max(4, iround(div(activeSpan, tStepNom)))
    if div(60 * numJogSteps, activeSpan) < JOG_DEFAULTS.minCadence:
        numJogSteps += 1
    elif div(60 * numJogSteps, activeSpan) > JOG_DEFAULTS.maxCadence and numJogSteps > 4:
        numJogSteps -= 1
    slot = div(activeSpan, numJogSteps)
    actualCadence = div(60, slot)

    # Ensure the post-run stop window always accommodates the final flight gap + two closing footholds cleanly.
    lastStrikeEst = tActiveStart + (numJogSteps - 1 + 0.52) * slot
    lastOffEst = lastStrikeEst + (1 - flightShare) * slot
    tCloseAEst = lastOffEst + flightShare * slot
    tCloseBEst = tCloseAEst + 0.42 * slot
    duration = max(startHold + tMove + stopHold, tCloseBEst + 0.26) if endStand else startHold + tMove

    samples = math.ceil(duration * TRACK_RATE) + 1
    sArr = Float64Array(samples)
    vArr = Float64Array(samples)
    envArr = Float64Array(samples)

    arc = 0
    for j in range(samples):
        t = div(j, TRACK_RATE)
        uMove = t - startHold
        ev = 0 if uMove <= 0 or uMove >= tMove else velEnv(uMove, tMove)
        envArr[j] = ev
        v = 0 if uMove <= 0 or uMove >= tMove else speedProf.speedAt(min(L, arc)) * ev
        vArr[j] = v
        sArr[j] = arc
        if j + 1 < samples:
            arc += v / TRACK_RATE
    finalArc = at(sArr, samples - 1) or 1
    fix = L / finalArc
    for j in range(samples):
        sArr[j] = clamp(sArr[j] * fix, 0, L)
        vArr[j] *= fix

    sSmooth = smoothSamples(sArr, 0.03)
    sSmooth[0] = 0
    sSmooth[samples - 1] = L
    sAt = makeTrack(sSmooth)
    envAt = makeTrack(smoothSamples(envArr, 0.035))

    # Natural jogging stance width prevents shin/thigh grazing on tight curved turns.
    jogStance = 0.092 * s
    standStance = d.stance
    def placeAt(arcS, footIdx, stanceW, toeOut=0.04):
        c = curve.sample(clamp(arcS, 0, L))
        side = 1 if footIdx else -1
        yG = c.y if abs(c.y) > 1e-6 else floorY
        return Obj(x=c.x + side * stanceW * math.cos(c.yaw), y=yG, z=c.z - side * stanceW * math.sin(c.yaw),
            yaw=c.yaw + side * toeOut, s=clamp(arcS, 0, L), lat=side * stanceW)

    # Build foothold lists for right (0) and left (1).
    holds = [[], []]
    if startStand:
        for i in range(2):
            holds[i].append(merge(placeAt(0, i, standStance, 0.08), strike=-math.inf, off=math.inf, kind="standStart",
                stepIndex=-1))

    steps = []
    for k in range(numJogSteps):
        footIdx = rem(lead + k, 2)
        strike = tActiveStart + (k + 0.52) * slot
        # Uniform real flight gap on EVERY jogging step (~25% of slot -> ~18-22% above 15 mm threshold!).
        fGap = flightShare
        stanceDur = (1 - fGap) * slot
        off = strike + stanceDur

        # Place foot near 35% of stance pelvis travel (midfoot under CoM at landing, strong drive behind at toe-off).
        sStrike = sAt(strike)
        sOff = sAt(off)
        sFoot = clamp(lerp(sStrike, sOff, 0.35), 0, L)
        pt = placeAt(sFoot, footIdx, jogStance, 0.04)

        h = merge(pt, strike=strike, off=off, stanceDur=stanceDur, flightDur=fGap * slot, kind="jog", stepIndex=k,
            foot=footIdx)
        steps.append(h)
        holds[footIdx].append(h)

    # Wire initial standing push-off times so stride 0 launches cleanly into flight too.
    if startStand:
        s0 = steps[0]
        s1 = steps[1]
        holds[s0.foot][0].off = max(0.08, s0.strike - 0.65 * slot)
        holds[s1.foot][0].off = max(holds[s0.foot][0].off + 0.14, s0.strike - flightShare * slot)
    else:
        for i in range(2):
            firstH = holds[i][0]
            vStrike = firstH.strike - 2 * slot
            vOff = vStrike + (1 - flightShare) * slot
            holds[i].insert(0, merge(placeAt(max(0, firstH.s - 2 * slot * speedIn), i, jogStance, 0.04), strike=vStrike,
                off=vOff, kind="jog", stepIndex=-1))

    # Wire clean stopping stance at `s = L` AFTER the final flight gap (`tCloseA = lastStep.off + flightShare * slot`).
    if endStand:
        lastStep = steps[len(steps) - 1]
        prevStep = steps[len(steps) - 2]
        tCloseA = lastStep.off + flightShare * slot
        tCloseB = tCloseA + 0.42 * slot
        holds[prevStep.foot].append(merge(placeAt(L, prevStep.foot, standStance, 0.08), strike=tCloseA, off=math.inf,
            kind="standEnd", stepIndex=numJogSteps))
        holds[lastStep.foot].append(merge(placeAt(L, lastStep.foot, standStance, 0.08), strike=tCloseB, off=math.inf,
            kind="standEnd", stepIndex=numJogSteps + 1))
    else:
        for i in range(2):
            lastH = holds[i][length(holds[i]) - 1]
            holds[i].append(merge(placeAt(L, i, jogStance, 0.04), strike=lastH.strike + 2 * slot, off=math.inf,
                kind="jog", stepIndex=numJogSteps))

    # ── Continuous Step Phase & Spring-Mass Pelvis Bounce ──
    midStanceTimes = [st.strike + 0.46 * st.stanceDur for st in steps]

    def phaseAt(t):
        m = midStanceTimes
        if t <= m[0]:
            return div(t - m[0], slot)
        if t >= m[len(m) - 1]:
            return len(m) - 1 + div(t - m[len(m) - 1], slot)
        k = 0
        while k < len(m) - 2 and t >= m[k + 1]:
            k += 1
        return k + (t - m[k]) / max(1e-6, m[k + 1] - m[k])

    # Smooth C² activity envelope (wider ramp keeps arm & pelvis vertical transitions gentle).
    tLastFlightEnd = steps[len(steps) - 1].off + flightShare * slot
    def jogEnvAt(t):
        a = minJerk(clamp((t - 0.06) / 0.52, 0, 1)) if startStand else 1
        b = minJerk(clamp((duration - 0.06 - t) / max(0.45, duration - 0.06 - tLastFlightEnd + 0.12), 0,
            1)) if endStand else 1
        return a * b

    # Pelvis vertical bounce: amplitude 0.0245 * scale (~4.9 cm peak-to-peak at 1.77 m),
    # peak vertical acceleration ~7.5–9.2 m/s^2 (< 11.0 m/s^2 expressive limit across all statures!).
    bounceAmp = 0.0245 * s
    meanDrop = 0.036 * s

    def dropTrack(*_):
        return 0

    _pTmp = Obj(x=0, y=0, z=0, groundY=0, hipY=0, yaw=0, s=0, sway=0, list=0, turn=0, phi=0, jogEnv=0, env=0, bank=0,
        chestLead=0, headLead=0)

    def pelvisAt(t, out=undefined):
        if out is undefined:
            out = _pTmp
        tc = clamp(t, 0, duration)
        arcS = sAt(tc)
        c = curve.sample(arcS)
        yG = c.y if abs(c.y) > 1e-6 else floorY
        phi = phaseAt(tc)
        jEnv = jogEnvAt(tc)
        vEnv = envAt(tc)

        bounce = -math.cos(tau * phi) * bounceAmp * jEnv
        hipY = d.hipRest - meanDrop * jEnv + bounce - dropTrack(tc)

        strideAngle = pi * phi
        leadSign = 1 if lead == 0 else -1
        sway = -0.012 * s * jEnv * leadSign * math.cos(strideAngle)
        list_ = -3.2 * DEG * jEnv * leadSign * math.cos(strideAngle)
        # Pelvis rotates with the advancing swing leg: at phi=0.5 (left leg forward, right leg back),
        # left hip advances (+Z) -> negative yaw; at phi=1.5 (right leg forward) -> positive yaw.
        turn = -4.6 * DEG * jEnv * leadSign * math.sin(strideAngle)

        yawChest = curve.sample(sAt(clamp(tc + 0.16, 0, duration))).yaw
        yawHead = curve.sample(sAt(clamp(tc + 0.28, 0, duration))).yaw
        chestLead = clamp(wrapAngle(yawChest - c.yaw), -14 * DEG, 14 * DEG) * vEnv
        headLead = clamp(wrapAngle(yawHead - c.yaw) - chestLead, -22 * DEG, 22 * DEG) * vEnv

        dtB = 0.06
        yawPrev = curve.sample(sAt(clamp(tc - dtB, 0, duration))).yaw
        yawNext = curve.sample(sAt(clamp(tc + dtB, 0, duration))).yaw
        yawRate = wrapAngle(yawNext - yawPrev) / (2 * dtB)
        bank = -clamp(yawRate / 1.35, -1, 1) * JOG_BANK_MAX * vEnv

        out.x = c.x
        out.y = yG + hipY
        out.z = c.z
        out.groundY = yG
        out.hipY = hipY
        out.yaw = c.yaw
        out.s = arcS
        out.sway = sway
        out.list = list_
        out.turn = turn
        out.phi = phi
        out.jogEnv = jEnv
        out.env = vEnv
        out.bank = bank
        out.chestLead = chestLead
        out.headLead = headLead
        return out

    _pv = merge(_pTmp)
    _off = [0, 0]

    def hipAt(i, t, out):
        pelvisAt(t, _pv)
        side = 1 if i else -1
        lx = _pv.sway + side * hipX * math.cos(_pv.list) * math.cos(_pv.turn)
        lz = -side * hipX * math.sin(_pv.turn)
        cs = math.cos(_pv.yaw)
        sn = math.sin(_pv.yaw)
        out[0] = _pv.x + lx * cs + lz * sn
        out[1] = _pv.y + side * hipX * math.sin(_pv.list)
        out[2] = _pv.z - lx * sn + lz * cs
        return out

    def ankleOver(h, r, bend, out):
        ankleOffset(r, bend, foot, _off)
        sn = math.sin(h.yaw)
        cs = math.cos(h.yaw)
        out.ax = h.x + sn * _off[0]
        out.ay = h.y + _off[1]
        out.az = h.z + cs * _off[0]
        return out

    _hip = [0, 0, 0]
    _probe = Obj(ax=0, ay=0, az=0)

    def heelRiseNeeded(h, targetLen, roll):
        def dist(r, *_):
            ankleOver(h, r, jogToeBend(r, roll), _probe)
            return math.hypot(_probe.ax - _hip[0], _probe.ay - _hip[1], _probe.az - _hip[2])
        flat = dist(0)
        if flat <= targetLen:
            return 0
        small = dist(0.06)
        gain = (flat - small) / 0.06
        if gain <= 0.004:
            return 0
        lo = 0
        hi = MAX_HEEL_RISE
        for k in range(20):
            mid = 0.5 * (lo + hi)
            if dist(mid) > targetLen:
                lo = mid
            else:
                hi = mid
        return softPlus(hi, 0.05)

    def stanceAt(i, h, t, out=undefined):
        hipAt(i, t, _hip)
        r = 0
        roll = 0
        if h.kind == "standStart":
            toOff = h.off - t
            if is_finite(toOff) and toOff < 0.24:
                u = clamp((0.24 - toOff) / 0.24, 0, 1)
                roll = minJerk(clamp((0.18 - toOff) / 0.18, 0, 1))
                push = 0.68 * minJerk(u)
                need = heelRiseNeeded(h, straight, roll)
                r = max(push, need)
        elif h.kind == "jog":
            dur = max(0.08, h.off - h.strike)
            u = clamp((t - h.strike) / dur, 0, 1)
            slap = -0.085 * (1 - u / 0.22) ** 2 if u < 0.22 else 0
            uPush = clamp((u - 0.46) / 0.54, 0, 1)
            roll = minJerk(clamp((u - 0.58) / 0.42, 0, 1))
            push = 0.84 * minJerk(uPush)
            need = heelRiseNeeded(h, legFor(12 * DEG), roll) if u > 0.35 else 0
            r = slap if slap < 0 else max(push, need)
        elif h.kind == "standEnd":
            since = t - h.strike
            if since < 0.12:
                u = clamp(since / 0.12, 0, 1)
                r = -0.06 * (1 - u) ** 2
        bend = jogToeBend(r, roll)
        out.r = r
        out.bend = bend
        out.pitch = r
        ankleOver(h, r, bend, out)
        return out

    # ── Curve-Following Swing Trajectories (Zero Shin/Thigh Cross-Over on Turns + Guaranteed Flight) ──
    _sa0 = Obj(r=0, bend=0, pitch=0, ax=0, ay=0, az=0)
    _sa1 = Obj(r=0, bend=0, pitch=0, ax=0, ay=0, az=0)
    _sb0 = Obj(r=0, bend=0, pitch=0, ax=0, ay=0, az=0)
    _sb1 = Obj(r=0, bend=0, pitch=0, ax=0, ay=0, az=0)

    swings = [[], []]

    def buildSwing(i, from_, to):
        T = max(0.08, to.strike - from_.off)
        h = min(0.006, 0.04 * T)
        a = merge(stanceAt(i, from_, from_.off, _sa1))
        ap = stanceAt(i, from_, from_.off - h, _sa0)
        b = merge(stanceAt(i, to, to.strike, _sb0))
        bn = stanceAt(i, to, to.strike + h, _sb1)
        def cap(v, m=undefined, *_):
            return clamp(v, -m, m)
        va = [cap((a.ax - ap.ax) / h, 2.2), cap((a.ay - ap.ay) / h, 1.4), cap((a.az - ap.az) / h, 2.2),
            cap((a.pitch - ap.pitch) / h, 5.0)]
        vb = [cap((bn.ax - b.ax) / h, 1.2), cap((bn.ay - b.ay) / h, 1.2), cap((bn.az - b.az) / h, 1.2)]
        isFinalClose = to.kind == "standEnd" and to.stepIndex > numJogSteps
        horizDist = math.hypot(to.x - from_.x, to.z - from_.z)
        # Athletic swing lift keeps BOTH feet cleanly above 15 mm during every flight window (including last stride!).
        archY = clamp(0.145 * s + 0.04 * horizDist, 0.145 * s, 0.21 * s) if isFinalClose else clamp(0.18 * s + 0.055
            * horizDist, 0.21 * s, 0.29 * s)
        return Obj({"i": i, "from": from_, "to": to, "T": T, "a": a, "b": b, "va": va, "vb": vb, "archY": archY,
            "isFinalClose": isFinalClose})

    def evalSwing(sw, v, out):
        i = sw.i
        from_ = sw["from"]
        to = sw.to
        a = sw.a
        b = sw.b
        va = sw.va
        vb = sw.vb
        T = sw.T
        archY = sw.archY
        isFinalClose = sw.isFinalClose
        side = 1 if i else -1
        fw = minJerk(v) if isFinalClose else minJerk(clamp((v - 0.04) / 0.96, 0, 1))
        w0 = wingOut(v) * T
        w1 = wingIn(v) * T

        # Interpolate along the curved path centerline + lateral lane offset so curved turns NEVER
        # cut across the stance leg (zero shin/thigh self-collision on turns!).
        sMid = lerp(from_.s, to.s, fw)
        cMid = curve.sample(clamp(sMid, 0, L))
        cFrom = curve.sample(clamp(from_.s, 0, L))
        cTo = curve.sample(clamp(to.s, 0, L))
        # Residual offset from curve centerline to exact ankle endpoints at v=0 and v=1.
        aDx = a.ax - cFrom.x
        aDz = a.az - cFrom.z
        bDx = b.ax - cTo.x
        bDz = b.az - cTo.z
        aLat = aDx * math.cos(cFrom.yaw) - aDz * math.sin(cFrom.yaw)
        aFwd = aDx * math.sin(cFrom.yaw) + aDz * math.cos(cFrom.yaw)
        bLat = bDx * math.cos(cTo.yaw) - bDz * math.sin(cTo.yaw)
        bFwd = bDx * math.sin(cTo.yaw) + bDz * math.cos(cTo.yaw)
        kCurve = abs(curve.curvatureAt(sMid) if curve.curvatureAt else 0)
        extraOut = side * (0.018 + 0.032 * min(1, kCurve)) * s * math.sin(pi * v) ** 2
        lat = lerp(aLat, bLat, fw) + extraOut
        fwd = lerp(aFwd, bFwd, fw)
        csM = math.cos(cMid.yaw)
        snM = math.sin(cMid.yaw)

        out.ax = cMid.x + lat * csM + fwd * snM + va[0] * w0 + vb[0] * w1
        out.az = cMid.z - lat * snM + fwd * csM + va[2] * w0 + vb[2] * w1

        liftShape = math.sin(pi * power(v, 0.86)) * (0.76 + 0.24 * math.sin(pi * v)) if isFinalClose else math.sin(pi
            * power(v, 0.88)) * (0.74 + 0.26 * math.sin(pi * power(v, 0.72)))
        out.ay = lerp(a.ay, b.ay, minJerk(v)) + va[1] * w0 + vb[1] * w1 + archY * liftShape

        settleP = minJerk(clamp(v / 0.78, 0, 1))
        followToe = 0 if isFinalClose else 0.14 * math.sin(pi * clamp(v / 0.65, 0, 1)) ** 2
        out.pitch = lerp(a.pitch, b.pitch, settleP) + followToe
        out.bend = a.bend * (1 - minJerk(clamp(v / 0.28, 0, 1)))

        groundY = lerp(from_.y, to.y, minJerk(v))
        minDrop = minShoeDrop(out.pitch, out.bend, foot)
        minValidAnkleY = groundY - minDrop + 0.002
        if out.ay < minValidAnkleY:
            out.ay = minValidAnkleY
        return out

    def rebuildSwings():
        nonlocal swings
        def fn(list_, i):
            arr = []
            for k in range(len(list_) - 1):
                arr.append(buildSwing(i, list_[k], list_[k + 1]))
            return arr
        swings = map_with(holds, fn)

    _fTmp = Obj(ax=0, ay=0, az=0, pitch=0, bend=0)

    def footAt(i, t, out=undefined):
        list_ = holds[i]
        k = 0
        while k < len(list_) - 1 and t >= list_[k + 1].strike:
            k += 1
        h = list_[k]
        if t <= h.off or k == len(list_) - 1:
            st = stanceAt(i, h, t, _sa0)
            put(out.pos, 0, h.x)
            put(out.pos, 1, h.y)
            put(out.pos, 2, h.z)
            if not truthy(out.anklePos):
                out.anklePos = [0, 0, 0]
            out.anklePos[0] = st.ax
            out.anklePos[1] = st.ay
            out.anklePos[2] = st.az
            out.yaw = h.yaw
            out.pitch = st.pitch
            out.toeBend = st.bend
            out.roll = 0
            out.planted = True
            out.rocker = 1 if st.r < -1e-3 else 2 if st.r < 1e-3 else 3
            return out
        sw = swings[i][k]
        v = clamp(div(t - h.off, sw.T), 0, 1)
        evalSwing(sw, v, _fTmp)
        if not truthy(out.anklePos):
            out.anklePos = [0, 0, 0]
        out.anklePos[0] = _fTmp.ax
        out.anklePos[1] = _fTmp.ay
        out.anklePos[2] = _fTmp.az
        put(out.pos, 0, _fTmp.ax)
        put(out.pos, 1, _fTmp.ay - foot.ankle)
        put(out.pos, 2, _fTmp.az)
        out.yaw = lerpAngle(h.yaw, list_[k + 1].yaw, minJerk(v))
        out.pitch = _fTmp.pitch
        out.toeBend = _fTmp.bend
        out.roll = 0
        out.planted = False
        out.rocker = 0
        return out

    # Smooth pelvis reach settle (4 passes): guarantees < 0.5 mm leg residual everywhere.
    fProbe = Obj(pos=[0, 0, 0], anklePos=[0, 0, 0], yaw=0, pitch=0, toeBend=0, roll=0, planted=True, rocker=2)
    dropArr = None
    win = iround(0.08 * TRACK_RATE)
    for pass_ in range(4):
        rebuildSwings()
        need = Float64Array(samples)
        worst = 0
        for j in range(0, samples, 2):
            t = div(j, TRACK_RATE)
            for i in range(2):
                footAt(i, t, fProbe)
                hipAt(i, t, _hip)
                dx = fProbe.anklePos[0] - _hip[0]
                dz = fProbe.anklePos[2] - _hip[2]
                maxDy = math.sqrt(max(0, straight * straight - dx * dx - dz * dz))
                lack = _hip[1] - fProbe.anklePos[1] - maxDy
                if lack > 0:
                    need[j] = max(need[j], lack)
                    if j + 1 < samples:
                        need[j + 1] = need[j]
                    if lack > worst:
                        worst = lack
        if worst < 2e-4:
            break
        def fn(_, j):
            m = 0
            for q in range(-win, win + 1):
                m = max(m, at(need, clamp(j + q, 0, samples - 1)))
            return m
        dilated = Float64Array(map_with(need, fn))
        soft = smoothSamples(dilated, 0.06)
        dropArr = Float64Array([(at(dropArr, j) if dropArr else 0) + 1.04 * v for j, v in enumerate(soft)])
        dropTrack = makeTrack(dropArr)
    rebuildSwings()

    # ── Arm FK Parameters (Compact ~90–105° Flexed Jogging Arms) ──
    upperArmL = RIG.upperArm * s if nil(d.upperArm) else d.upperArm
    forearmL = RIG.forearm * s if nil(d.forearm) else d.forearm
    shoulderX = RIG.shoulderX * build * s
    shoulderY = RIG.shoulderY * s
    hasCoat = bool(not nil(got := get(get(figure, "garments"), "parts")) and any(Regex("\\.garment$").test(m.name)
        for m in got))
    coatExtraLat = 0.024 * build * s if hasCoat else 0.010 * s

    _clothP = merge(_pTmp)
    def clothPath(tauS=undefined, out=undefined, *_):
        pelvisAt(clamp(tauS, 0, duration), _clothP)
        cs = math.cos(_clothP.yaw)
        sn = math.sin(_clothP.yaw)
        o = out or Obj(x=0, y=0, z=0, yaw=0)
        o.x = _clothP.x + _clothP.sway * cs
        o.y = _clothP.y
        o.z = _clothP.z - _clothP.sway * sn
        o.yaw = _clothP.yaw + _clothP.turn
        if truthy(o.pos):
            put(o.pos, 0, o.x)
            put(o.pos, 1, o.y)
            put(o.pos, 2, o.z)
        return o

    _poseP = merge(_pTmp)

    def evalRawPose(t, targetBuf=undefined):
        if targetBuf is undefined:
            targetBuf = None
        tc = clamp(t, 0, duration)
        pelvisAt(tc, _poseP)
        r = Obj(x=_poseP.x, y=_poseP.groundY, z=_poseP.z, yaw=_poseP.yaw)
        base = figure.restPose(r)
        pose = clonePoseInto(targetBuf, base) if targetBuf else base

        jEnv = _poseP.jogEnv
        vEnv = _poseP.env
        strideAngle = pi * _poseP.phi
        leadSign = 1 if lead == 0 else -1

        # Forward trunk lean (6–11° at cruise), thorax counter-rotation opposing pelvis turn, and curve banking.
        lean = trunkLeanRad * (0.28 * jEnv + 0.72 * vEnv)
        hipsPitch = 0.25 * lean
        spinePitch = 0.75 * lean
        thoraxCounter = 6.8 * DEG * jEnv * leadSign * math.sin(strideAngle)
        spineYaw = thoraxCounter - _poseP.turn + _poseP.chestLead
        spineRoll = -_poseP.list * 0.55 + _poseP.bank
        headYaw = -thoraxCounter * 0.45 + _poseP.headLead
        headPitch = -0.78 * lean + 0.02 * jEnv
        headRoll = -_poseP.bank * 0.35

        pose.root.x = r.x
        pose.root.y = r.y
        pose.root.z = r.z
        pose.root.yaw = r.yaw
        pose.hips.dx = _poseP.sway
        pose.hips.dy = _poseP.hipY
        pose.hips.dz = 0
        pose.hips.pitch = hipsPitch
        pose.hips.yaw = _poseP.turn
        pose.hips.roll = _poseP.list

        pose.spine.pitch = spinePitch
        pose.spine.yaw = spineYaw
        pose.spine.roll = spineRoll
        pose.head.pitch = headPitch
        pose.head.yaw = headYaw
        pose.head.roll = headRoll
        pose.spineDistribution = distributeSpine(spinePitch, spineYaw, spineRoll, Obj(gazeStabilize=0.78))

        footAt(0, tc, pose.feet[0])
        footAt(1, tc, pose.feet[1])

        # Compact ~92–103° flexed jogging arms computed via FK in the live chest frame.
        # Smooth wide lift/lower envelope keeps hand speed & acceleration well inside expressive limits.
        chestYaw = r.yaw + _poseP.turn + spineYaw
        cCs = math.cos(chestYaw)
        cSn = math.sin(chestYaw)
        rCs = math.cos(r.yaw)
        rSn = math.sin(r.yaw)
        leanSn = math.sin(lean)
        leanCs = math.cos(lean)
        bankLat = -math.sin(_poseP.bank) * 0.22 * s
        shLatRoot = _poseP.sway + bankLat

        # Arms peak in crisp contralateral opposition at mid-flight (max leg scissor split, phi = k + 0.5)
        # and cross neutrally beside the hips at mid-stance (phi = k)!
        armPhase = strideAngle
        armLiftW = jEnv
        pumpW = jEnv * (0.35 + 0.65 * vEnv)

        for i in range(2):
            side = 1 if i else -1
            h = pose.hands[i]
            # At phi = 0.5 (right leg back, left leg forward): right arm (side = -1) is FORWARD (+1),
            # left arm (side = +1) is BACK (-1).
            armDrive = -side * leadSign * math.sin(armPhase) * pumpW

            shLocalY = _poseP.hipY + leanCs * shoulderY
            shLocalZ = leanSn * shoulderY
            shX = r.x + shLatRoot * rCs + side * shoulderX * cCs + shLocalZ * cSn
            shY = r.y + shLocalY
            shZ = r.z - shLatRoot * rSn - side * shoulderX * cSn + shLocalZ * cCs

            # Athletic shoulder pump: -28° rear drive to +22° forward drive; compact 91–103° elbow flexion!
            upperPitch = (-3 + 25 * armDrive) * DEG
            elbowFlex = (97 - 6 * armDrive) * DEG
            abduct = (11.5 + 2.5 * (1 - armDrive)) * DEG
            cosAb = math.cos(abduct)
            sinAb = math.sin(abduct)

            elX = side * (upperArmL * sinAb + coatExtraLat * 0.55)
            elY = -upperArmL * math.cos(upperPitch) * cosAb
            elZ = upperArmL * math.sin(upperPitch) * cosAb

            forePitch = upperPitch + elbowFlex
            inward = (-0.015 + 0.065 * max(0, armDrive)) * forearmL
            wrX = elX - side * inward + side * coatExtraLat * 0.45
            wrY = elY - forearmL * math.cos(forePitch)
            wrZ = elZ + forearmL * math.sin(forePitch)

            jogPosX = shX + wrX * cCs + wrZ * cSn
            jogPosY = shY + wrY
            jogPosZ = shZ - wrX * cSn + wrZ * cCs

            put(h.pos, 0, lerp(h.pos[0], jogPosX, armLiftW))
            put(h.pos, 1, lerp(h.pos[1], jogPosY, armLiftW))
            put(h.pos, 2, lerp(h.pos[2], jogPosZ, armLiftW))
            h.quat = None
            h.hold = 0
            jogSwivel = -0.34 - 0.05 * armDrive
            jogRoll = -1.36 + 0.12 * armDrive
            h.swivel = lerp(h.swivel, jogSwivel, armLiftW)
            h.roll = lerp(h.roll, jogRoll, armLiftW)
            h.shape = h.shape if armLiftW <= 1e-4 else JOG_HAND_SHAPE if armLiftW >= 1 - 1e-4 else blendHandShape(h.shape,
                JOG_HAND_SHAPE, armLiftW)

        pose.garmentLag = clothSwingForFigure(figure, clothPath, tc, Obj(dt=div(1, fps)))
        return pose

    smoothClear = planSmoothHandClearance(figure, lambda tSec=undefined, *_: evalRawPose(tSec), 0, duration,
        Obj(step=div(2, fps), gap=0.017, ramp=0.010)) if get(figure, "garments") else None

    def _evalPose(t, out=undefined, *_):
        if out is undefined:
            out = None
        tc = clamp(t, 0, duration)
        p = evalRawPose(tc, out)
        if smoothClear:
            smoothClear.apply(p, tc, 1)
        return p
    def pose(tOrFrame=undefined, out=undefined, *_):
        if out is undefined:
            out = None
        return poseJog(plan, tOrFrame, out)
    def startPose(out=undefined, *_):
        if out is undefined:
            out = None
        return poseJog(plan, 0, out)
    def endPose(out=undefined, *_):
        if out is undefined:
            out = None
        return poseJog(plan, duration, out)
    plan = Obj(kind="jog", figure=figure, curve=curve, duration=duration, fps=fps, startFrame=0,
        endFrame=math.ceil(duration * fps), speed=speedIn, cadence=actualCadence, flightShare=flightShare,
        trunkLeanDeg=div(trunkLeanRad, DEG), floorY=floorY, steps=steps, holds=holds, startStand=startStand,
        endStand=endStand, _evalPose=_evalPose, pose=pose, startPose=startPose, endPose=endPose)
    return plan

def poseJog(plan, t, out=undefined):
    """Evaluates a planned jog at time `t` (seconds), optionally writing into a preallocated `out`
    pose buffer (`createPoseBuffer()`) for zero-GC playback. Completely frame-pure and seek-safe.
    """
    if out is undefined:
        out = None
    if not plan or not callable(get(plan, "_evalPose")):
        raise JsTypeError("poseJog: expected a plan returned by planJog()")
    if not is_finite(t):
        raise RangeError(f"poseJog: time t must be finite (got {text(t)})")
    return plan._evalPose(t, out)

def applyJog(figure, plan, t, out=None):
    """Convenience helper: poses and applies `plan` onto `figure` at time `t` (seconds)."""
    pose = poseJog(plan, t, out)
    figure.applyPose(pose)
    return pose

def measureJogFlight(figure, plan, opts=undefined):
    """Measures true dual-foot flight phase across every stride of a planned jog using the figure's
    solved `state.feet[i].soleY` values (never idealized curves).
    """
    fps, threshold = fields(opts, fps=120, threshold=0.015)
    buf = createPoseBuffer()
    strides = []
    stepList = plan.steps
    nStrides = math.floor(len(stepList) / 2)
    maxBothSoleY = 0

    for sIdx in range(nStrides):
        a = stepList[2 * sIdx]
        b = stepList[2 * sIdx + 1]
        t0 = a.strike
        t1 = stepList[2 * sIdx + 2].strike if 2 * sIdx + 2 < len(stepList) else b.strike + (b.strike - a.strike)
        n = max(24, math.ceil((t1 - t0) * fps))
        aboveCount = 0
        peakMinSoleY = 0
        peakTime = t0
        for k in range(n):
            t = t0 + (k + 0.5) / n * (t1 - t0)
            applyJog(figure, plan, t, buf)
            minY = min(figure.state.feet[0].soleY, figure.state.feet[1].soleY) - plan.floorY
            if minY > threshold:
                aboveCount += 1
            if minY > peakMinSoleY:
                peakMinSoleY = minY
                peakTime = t
        if peakMinSoleY > maxBothSoleY:
            maxBothSoleY = peakMinSoleY
        strides.append(Obj(stride=sIdx, t0=t0, t1=t1, flightRatio=aboveCount / n, peakMinSoleY=peakMinSoleY,
            peakTime=peakTime))

    minFlightRatio = min([r.flightRatio for r in strides], default=math.inf) if len(strides) else 0
    maxFlightRatio = max([r.flightRatio for r in strides], default=-math.inf) if len(strides) else 0
    meanFlightRatio = div(fold(strides, lambda acc, r: acc + r.flightRatio, 0), len(strides)) if len(strides) else 0

    return Obj(strides=strides, strideCount=len(strides), minFlightRatio=minFlightRatio, maxFlightRatio=maxFlightRatio,
        meanFlightRatio=meanFlightRatio, maxBothSoleY=maxBothSoleY, everyStrideHasFlight=len(strides) > 0
        and all(r.flightRatio >= 0.12 and r.flightRatio <= 0.28 and r.peakMinSoleY > threshold for r in strides))

