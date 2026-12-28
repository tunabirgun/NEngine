# SPDX-License-Identifier: MIT
# Translated from src/kinematics/secondary.js. Do not edit.
"""NEngine Kinematics — Closed-Form Secondary Dynamics

Seek-safe, zero-persistent-state procedural secondary motion:
- Duhamel Green's-function causal acceleration-coupled pendulum/lantern swing
- Multi-segment delayed follow-through (coat tails, hair, sleeves, scarves)
- Exertion- and speech-phrase-coupled asymmetric respiration with wrist-lock invariant
"""
import math
from ..js import (Float64Array, Obj, at, default, div, freeze_data, get, irange, iround, is_finite, is_number, is_view,
    length, nil, power, put, rem as js_rem, set_length, truthy, undefined)
from .springs import clamp, minJerk, LN2

PI = math.pi
TAU = math.pi * 2
DEFAULT_LAGS = freeze_data([0.05, 0.10, 0.16])
DEFAULT_WEIGHTS = freeze_data([0.45, 0.75, 1.0])

# Ephemeral internal scratch objects (never retain cross-frame state).
_pMid = Obj(x=0, y=0, z=0)
_pPrev = Obj(x=0, y=0, z=0)
_pNext = Obj(x=0, y=0, z=0)
_sNow = Obj(pos=[0, 0, 0], yaw=0, x=0, y=0, z=0)
_sPrev = Obj(pos=[0, 0, 0], yaw=0, x=0, y=0, z=0)
_sMid = Obj(pos=[0, 0, 0], yaw=0, x=0, y=0, z=0)
_sNext = Obj(pos=[0, 0, 0], yaw=0, x=0, y=0, z=0)

def wrapAngle(rad):
    a = js_rem(rad + PI, TAU)
    if a < 0:
        a += TAU
    return a - PI

def readPos(sample, outArr):
    if isinstance(sample, list) or is_view(sample):
        outArr[0] = sample[0]
        outArr[1] = sample[1]
        outArr[2] = sample[2]
    elif truthy(sample) and truthy(get(sample, "pos")):
        p = get(sample, "pos")
        if isinstance(p, list) or is_view(p):
            outArr[0] = p[0]
            outArr[1] = p[1]
            outArr[2] = p[2]
        else:
            outArr[0] = get(p, "x")
            outArr[1] = get(p, "y")
            outArr[2] = get(p, "z")
    elif truthy(sample):
        outArr[0] = default(get(sample, "x"), 0)
        outArr[1] = default(get(sample, "y"), 0)
        outArr[2] = default(get(sample, "z"), 0)
    else:
        outArr[0] = 0
        outArr[1] = 0
        outArr[2] = 0

_tmpP0 = Float64Array(3)
_tmpP1 = Float64Array(3)
_tmpP2 = Float64Array(3)

def evalPendulumImpulseResponse(tau, wn, zeta, wd, beta):
    if tau <= 0:
        return 0
    if zeta < 0.9999:
        return div(math.exp(-zeta * wn * tau) * math.sin(wd * tau), wd)
    if zeta <= 1.0001:
        return tau * math.exp(-wn * tau)
    decayFast = zeta * wn + beta
    decaySlow = zeta * wn - beta
    return div(math.exp(-decaySlow * tau) - math.exp(-decayFast * tau), 2 * beta)

def evalCoupledPendulum(posFn, t, opts=None, out=None):
    """Closed-form Duhamel Green's-function causal acceleration-coupled pendulum/lantern swing.

    In right-handed Y-up coordinates (+Z forward, +X right, hanging along -Y):
      thetaZ'' + 2*zeta*wn*thetaZ' + wn^2*thetaZ = -(1/L) * p_x''(t)
      thetaX'' + 2*zeta*wn*thetaX' + wn^2*thetaX = +(1/L) * p_z''(t)

    Evaluates deterministically at ANY arbitrary time t in < 0.03 ms with zero persistent state.

    @param {function(number, object=): (Array<number>|{x:number,y:number,z:number})} posFn
    @param {number} t - Evaluation time in seconds
    @param {object} [opts]
    @param {number} [opts.length=0.28] - Effective pendulum length (m)
    @param {number} [opts.damping=0.25] - Damping ratio zeta
    @param {number} [opts.gravity=9.81] - Gravitational acceleration (m/s^2)
    @param {number} [opts.taps=28] - Causal midpoint quadrature taps
    @param {number} [opts.maxAngle=0.55] - Physical saturation ceiling (rad, ~32 deg)
    @param {number} [opts.dtAccel=1/60] - Finite-difference step for acceleration (s)
    @param {number} [opts.windowDecay=4.6] - Exponential memory window cutoff (~1% residual)
    @param {'direct'|'ibp'} [opts.method='direct'] - Direct acceleration or integration-by-parts
    @param {object} [out] - Optional reusable output object for zero-GC evaluation
    """
    o = opts or Obj()
    L = max(1e-4, default(length(o), 0.28))
    zeta = max(0.02, default(o.damping, 0.25))
    g = max(0.1, default(o.gravity, 9.81))
    taps = max(8, iround(default(o.taps, 28)))
    maxAngle = max(0.05, default(o.maxAngle, 0.55))
    dtAccel = max(1e-4, default(o.dtAccel, 1 / 60))
    windowDecay = max(2.0, default(o.windowDecay, 4.6))
    method = default(o.method, "direct")

    wn = math.sqrt(g / L)
    wd = wn * math.sqrt(max(1e-8, 1 - zeta * zeta)) if zeta < 0.9999 else 0
    beta = wn * math.sqrt(zeta * zeta - 1) if zeta > 1.0001 else 0
    decayRate = max(1e-4, zeta * wn - beta) if zeta > 1.0001 else max(1e-4, zeta * wn)
    windowSec = windowDecay / decayRate
    dTau = windowSec / taps

    sumX = 0
    sumZ = 0

    if method == "ibp" and zeta < 0.9999:
        # Zero-differentiation integration-by-parts form with exact 2-moment correction
        # (guarantees zero tilt on both stationary AND constant-velocity hand paths).
        nowSample = posFn(t, _pMid)
        readPos(nowSample, _tmpP1)
        pxNow = _tmpP1[0]
        pzNow = _tmpP1[2]

        c0 = 2 * zeta * wn
        c1 = div(wn * wn * (1 - 2 * zeta * zeta), wd)
        wSum = 0
        wtSum = 0
        tSum = 0
        ttSum = 0

        # Pass 1: accumulate raw weights and first two moments (zero allocation).
        for k in range(taps):
            tau = (k + 0.5) * dTau
            e = math.exp(-zeta * wn * tau)
            h2 = -e * (c0 * math.cos(wd * tau) + c1 * math.sin(wd * tau))
            w = h2 * dTau
            wSum += w
            wtSum += w * tau
            tSum += tau
            ttSum += tau * tau

        # Solve minimal affine correction w_adj = w + a + b*tau such that:
        # sum(w_adj) = -1   and   sum(w_adj * tau) = 0
        r0 = -1 - wSum
        r1 = -wtSum
        det = taps * ttSum - tSum * tSum
        corrA = (r0 * ttSum - r1 * tSum) / det if det > 1e-12 else r0 / taps
        corrB = (taps * r1 - tSum * r0) / det if det > 1e-12 else 0

        convX = pxNow
        convZ = pzNow
        for k in range(taps):
            tau = (k + 0.5) * dTau
            e = math.exp(-zeta * wn * tau)
            h2 = -e * (c0 * math.cos(wd * tau) + c1 * math.sin(wd * tau))
            w = h2 * dTau + corrA + corrB * tau
            sample = posFn(t - tau, _pPrev)
            readPos(sample, _tmpP0)
            convX += w * _tmpP0[0]
            convZ += w * _tmpP0[2]
        sumX = convX
        sumZ = convZ
    else:
        # Direct Duhamel convolution over exact midpoint taps (stack-local scalars keep nested callbacks re-entrancy safe).
        invDt2 = 1 / (dtAccel * dtAccel)
        for k in range(taps):
            tau = (k + 0.5) * dTau
            tk = t - tau
            h = evalPendulumImpulseResponse(tau, wn, zeta, wd, beta)
            weight = h * dTau * invDt2

            readPos(posFn(tk - dtAccel, _pPrev), _tmpP0)
            x0 = _tmpP0[0]
            z0 = _tmpP0[2]
            readPos(posFn(tk, _pMid), _tmpP1)
            x1 = _tmpP1[0]
            z1 = _tmpP1[2]
            readPos(posFn(tk + dtAccel, _pNext), _tmpP2)
            x2 = _tmpP2[0]
            z2 = _tmpP2[2]

            ax = x2 - 2 * x1 + x0
            az = z2 - 2 * z1 + z0

            sumX += weight * ax
            sumZ += weight * az

    rawThetaZ = -sumX / L
    rawThetaX = sumZ / L
    thetaZ = maxAngle * math.tanh(rawThetaZ / maxAngle)
    thetaX = maxAngle * math.tanh(rawThetaX / maxAngle)

    target = out or Obj(thetaX=0, thetaZ=0, rawThetaX=0, rawThetaZ=0, omegaN=0, omegaD=0, windowSec=0)
    target.thetaX = thetaX
    target.thetaZ = thetaZ
    target.rawThetaX = rawThetaX
    target.rawThetaZ = rawThetaZ
    target.omegaN = wn
    target.omegaD = wd
    target.windowSec = windowSec
    return target

def evalFollowThroughLag(sampleFn, t, opts=None, out=None):
    """Closed-form multi-segment delayed follow-through (coat tails, hair, sleeves, scarves).

    Accepts either:
    - Kinematic root sampler `sampleFn(time, scratch)` returning `{ pos: [x,y,z], yaw }` or `{ x, y, z, yaw }`
    - Scalar channel sampler `sampleFn(time)` returning a number
    """
    o = opts or Obj()
    lags = o.lags if o.lags and length(o.lags) > 0 else DEFAULT_LAGS
    weights = o.weights if o.weights and length(o.weights) > 0 else DEFAULT_WEIGHTS
    stiffness = max(0.1, default(o.stiffness, 1.0))
    dt = max(1e-4, default(o.dt, 1 / 60))
    maxTrail = default(o.maxTrailAngle, 0.65)  # ~37 deg
    maxWhip = default(o.maxWhipAngle, 0.55)  # ~31.5 deg
    alphaV = default(o.alphaV, 1.0)
    alphaA = default(o.alphaA, 0.28)
    betaYaw = default(o.betaYaw, 1.0)
    betaLat = default(o.betaLat, 0.35)
    vRef = max(1e-3, default(o.vRef, 1.6))
    wRef = max(1e-3, default(o.wRef, 3.0))

    nowSample = sampleFn(t, _sNow)
    isScalar = is_number(nowSample)
    count = len(lags)

    target = out or Obj(mode="scalar" if isScalar else "kinematic", segments=[], tipTrailPitch=0, tipLateralWhip=0,
        value=0)
    target.mode = "scalar" if isScalar else "kinematic"
    if not truthy(target.segments):
        target.segments = []
    set_length(target.segments, count)

    inv2Dt = 0.5 / dt
    invDt2 = 1 / (dt * dt)

    if isScalar:
        tipVal = nowSample
        for i in range(count):
            lag = max(0, lags[i])
            weight = at(weights, min(i, length(weights) - 1))
            tk = t - lag
            vm = sampleFn(tk - dt)
            v0 = sampleFn(tk)
            vp = sampleFn(tk + dt)
            vel = (vp - vm) * inv2Dt
            acc = (vp - 2 * v0 + vm) * invDt2
            val = nowSample + weight * (v0 - nowSample - acc * lag * lag / (2 * stiffness))

            seg = at(target.segments, i)
            if not seg:
                seg = Obj(lag=0, weight=0, value=0, velocity=0, acceleration=0)
                put(target.segments, i, seg)
            seg.lag = lag
            seg.weight = weight
            seg.value = val
            seg.velocity = vel
            seg.acceleration = acc
            tipVal = val
        target.value = tipVal
        target.tipTrailPitch = 0
        target.tipLateralWhip = 0
        return target

    # Kinematic 3D root mode: heading-projected trailing & deceleration whip.
    yawNow = nowSample.yaw if nowSample and nowSample.yaw is not undefined else 0
    fwdX = math.sin(yawNow)
    fwdZ = math.cos(yawNow)
    rightX = math.cos(yawNow)
    rightZ = -math.sin(yawNow)

    tipTrail = 0
    tipWhip = 0

    for i in range(count):
        lag = max(0, lags[i])
        weight = at(weights, min(i, length(weights) - 1))
        tk = t - lag

        spPrev = sampleFn(tk - dt, _sPrev)
        readPos(spPrev, _tmpP0)
        x0 = _tmpP0[0]
        z0 = _tmpP0[2]
        yawPrev = spPrev.yaw if spPrev and spPrev.yaw is not undefined else yawNow

        spMid = sampleFn(tk, _sMid)
        readPos(spMid, _tmpP1)
        x1 = _tmpP1[0]
        z1 = _tmpP1[2]

        spNext = sampleFn(tk + dt, _sNext)
        readPos(spNext, _tmpP2)
        x2 = _tmpP2[0]
        z2 = _tmpP2[2]
        yawNext = spNext.yaw if spNext and spNext.yaw is not undefined else yawNow

        vx = (x2 - x0) * inv2Dt
        vz = (z2 - z0) * inv2Dt
        ax = (x2 - 2 * x1 + x0) * invDt2
        az = (z2 - 2 * z1 + z0) * invDt2
        yawRate = wrapAngle(yawNext - yawPrev) * inv2Dt

        velFwd = vx * fwdX + vz * fwdZ
        accFwd = ax * fwdX + az * fwdZ
        accLat = ax * rightX + az * rightZ

        trailPitch = maxTrail * weight * math.tanh((alphaV * velFwd + alphaA * accFwd) / (vRef * stiffness))
        lateralWhip = -maxWhip * weight * math.tanh((betaYaw * yawRate + betaLat * accLat) / (wRef * stiffness))

        seg = at(target.segments, i)
        if not seg:
            seg = Obj(lag=0, weight=0, trailPitch=0, lateralWhip=0, velForward=0, accelForward=0, yawRate=0)
            put(target.segments, i, seg)
        seg.lag = lag
        seg.weight = weight
        seg.trailPitch = trailPitch
        seg.lateralWhip = lateralWhip
        seg.velForward = velFwd
        seg.accelForward = accFwd
        seg.yawRate = yawRate

        tipTrail = trailPitch
        tipWhip = lateralWhip

    target.tipTrailPitch = tipTrail
    target.tipLateralWhip = tipWhip
    target.value = tipTrail
    return target

def evalCausalExertion(exertionFn, t, halfLife, taps):
    """Evaluate smoothed causal exertion load E(t) in [0, 1] from an instantaneous exertionFn(time)."""
    if nil(exertionFn):
        return 0
    if is_number(exertionFn):
        return clamp(exertionFn, 0, 1)

    h = max(0.25, halfLife)
    lambda_ = LN2 / h
    windowSec = div(4.5, lambda_)
    dTau = div(windowSec, taps)
    num = 0
    den = 0
    for k in irange(taps):
        tau = (k + 0.5) * dTau
        w = math.exp(-lambda_ * tau)
        val = clamp(exertionFn(t - tau), 0, 1)
        num += w * val
        den += w
    return clamp(num / den, 0, 1) if den > 0 else 0

def evalExertionPhaseIntegral(exertionFn, t):
    """Seek-safe unbounded C1-continuous piecewise-trapezoidal integral of exertionFn(u)
    from 0 to t on a fixed deterministic 0.5s grid so phase modulation is strictly
    monotonic with zero discontinuities across arbitrary long-form essay durations.
    """
    if not is_finite(t):
        return 0
    step = 0.5
    sign = -1 if t < 0 else 1
    absT = abs(t)
    fullSteps = math.floor(absT / step)
    integral = 0
    prevVal = clamp(exertionFn(0), 0, 1)

    for i in range(1, fullSteps + 1):
        curT = sign * i * step
        curVal = clamp(exertionFn(curT), 0, 1)
        integral += 0.5 * (prevVal + curVal) * step
        prevVal = curVal
    rem = absT - fullSteps * step
    if rem > 1e-12:
        endVal = clamp(exertionFn(t), 0, 1)
        integral += 0.5 * (prevVal + endVal) * rem
    return sign * integral

def evalBreathCycle(t, opts=None, out=None):
    """Exertion- and speech-phrase-coupled asymmetric respiration evaluator.

    - Baseline asymmetric cycle: ~41% inhale / ~59% passive exhale via sin^2(pi * phi^0.78).
    - Exertion coupling: raises frequency (0.22 -> 0.48 Hz) and expansion (1x -> 2.4x)
      with smooth post-exertion causal exponential decay.
    - Phrase coupling: pre-phrase preparatory inhale ramp [ts - 0.45, ts - 0.08] and
      controlled exhale release across the spoken clause.
    - Wrist-lock invariant: when wristLock is true, wrist offsets stay strictly 0 so seated
      resting hands never lift off tabletops during thoracic breathing.
    """
    o = opts or Obj()
    baseRateHz = max(0.05, default(o.rateHz, 0.22))
    phaseOffset = default(o.phaseOffset, 0)
    exertionFn = default(o.exertionFn, None)
    exertionHalfLife = default(o.exertionHalfLife, 5.0)
    exertionTaps = max(6, iround(default(o.exertionTaps, 16)))
    phraseStarts = default(o.phraseStarts, None)
    phraseDurations = default(o.phraseDurations, None)
    wristLock = bool(o.wristLock)
    scale = max(0.1, default(o.scale, 1.0))

    exertion = evalCausalExertion(exertionFn, t, exertionHalfLife, exertionTaps)
    effectiveRateHz = baseRateHz + 0.26 * exertion

    rawPhase = undefined
    if callable(exertionFn):
        exInt = o.exertionIntegralFn(t) if o.exertionIntegralFn else evalExertionPhaseIntegral(exertionFn, t)
        rawPhase = baseRateHz * t + 0.26 * exInt + phaseOffset
    else:
        rawPhase = effectiveRateHz * t + phaseOffset

    phase = rawPhase - math.floor(rawPhase)
    if phase < 0:
        phase += 1

    # Asymmetric respiratory cycle (~41% inhale, ~59% passive exhale).
    s = math.sin(PI * power(phase, 0.78))
    baseBreath = s * s

    # Speech / narration phrase preparatory inhale & exhale release modulation.
    phrasePrepInhale = 0
    phraseExhaleProgress = 0
    inPhrase = False

    if truthy(phraseStarts) and len(phraseStarts) > 0:
        nPhrases = len(phraseStarts)
        for i in range(nPhrases):
            ts = phraseStarts[i]
            prepStart = ts - 0.45
            prepPeak = ts - 0.08
            defaultDur = max(0.5, min(3.0, phraseStarts[i + 1] - ts - 0.5)) if i + 1 < nPhrases else 2.2
            dur = phraseDurations[i] if truthy(phraseDurations) and at(phraseDurations,
                i) is not undefined else defaultDur
            phraseEnd = ts + max(0.25, dur)

            if t >= prepStart and t <= prepPeak:
                u = div(t - prepStart, prepPeak - prepStart)
                ramp = minJerk(u)
                if ramp > phrasePrepInhale:
                    phrasePrepInhale = ramp
            elif t > prepPeak and t < phraseEnd:
                inPhrase = True
                rel = div(t - prepPeak, phraseEnd - prepPeak)
                decay = 1 - minJerk(rel)
                if decay > phrasePrepInhale:
                    phrasePrepInhale = decay
                phraseExhaleProgress = clamp(rel, 0, 1)

    # Blend natural breath with phrase-coupled inhale readiness.
    breath = clamp(0.35 * baseBreath + 0.65 * phrasePrepInhale, 0, 1) if inPhrase else clamp(max(baseBreath,
        phrasePrepInhale * 0.92), 0, 1)

    ampScale = 1 + 1.4 * exertion
    chestExpansion = 0.0025 * scale * ampScale * breath
    clavicleLift = 0.0022 * scale * ampScale * breath
    thoracicPitch = -(0.018 * ampScale * breath + 0.032 * phrasePrepInhale)
    shoulderRoll = -0.012 * ampScale * (1 - breath)
    headReadinessPitch = 0.035 * phrasePrepInhale

    # Seated tabletop grounding invariant: wristLock zeroes all wrist displacement.
    wristOffsetY = 0 if wristLock else clavicleLift * 0.45

    target = out or Obj(phase=0, breath=0, baseBreath=0, exertion=0, effectiveRateHz=0, chestExpansion=0,
        clavicleLift=0, thoracicPitch=0, shoulderRoll=0, headReadinessPitch=0, phrasePrepInhale=0,
        phraseExhaleProgress=0, wristLocked=False, wristOffsetX=0, wristOffsetY=0, wristOffsetZ=0, ikHandLockWeight=0)

    target.phase = phase
    target.breath = breath
    target.baseBreath = baseBreath
    target.exertion = exertion
    target.effectiveRateHz = effectiveRateHz
    target.chestExpansion = chestExpansion
    target.clavicleLift = clavicleLift
    target.thoracicPitch = thoracicPitch
    target.shoulderRoll = shoulderRoll
    target.headReadinessPitch = headReadinessPitch
    target.phrasePrepInhale = phrasePrepInhale
    target.phraseExhaleProgress = phraseExhaleProgress
    target.wristLocked = wristLock
    target.wristOffsetX = 0
    target.wristOffsetY = wristOffsetY
    target.wristOffsetZ = 0
    target.ikHandLockWeight = 1 if wristLock else 0
    return target

