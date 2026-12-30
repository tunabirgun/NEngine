# SPDX-License-Identifier: MIT
# Translated from src/kinematics/tactile_dynamics.js. Do not edit.
"""NEngine Kinematics — Tactile Object & Environmental Dynamics

Frame-pure, seek-safe, zero-persistent-state physical prop & environment curves:
- Velocity-matched placement deceleration + non-penetrating rim-pivot micro-settle
- Two-stage soft-latch hinged door swing (opening detent + two-speed hydraulic closer)
- Static pre-load / breakaway yield / mechanical detent lever pull
- Hong, Card, & Chen (2006) isometric conical page turn (0.000% paper stretch)
- Bridson, Hourihan, & Nordenstam (2007) divergence-free 2D/3D curl-noise steam
- Zioma / Sousa (2007) 3-tier irrational-ratio length-preserving wind gusts
"""
import math
from ..js import (Float64Array, Obj, at, default, div, freeze_data, get, i32, imul, irange, iround, is_finite, is_view,
    nil, power, put, truthy, undefined)
from .springs import clamp, minJerk

PI = math.pi
HALF_PI = math.pi * 0.5
TAU = math.pi * 2
DEG = math.pi / 180
PHI_GOLDEN = 1.618033988749895
SQRT7 = math.sqrt(7)
LEAF_RATIO = math.pi * math.sqrt(13)  # ~11.327, irrational ratio for Tier-3 flutter

SETTLE_PRESETS = freeze_data(Obj(ceramic=freeze_data(Obj(rockAngle0=1.1 * DEG, omegaN=28, damping=0.35, baseWidth=0.08,
    hasBail=False)), book=freeze_data(Obj(rockAngle0=2.2 * DEG, omegaN=18, damping=0.55, baseWidth=0.16,
    hasBail=False)), lantern=freeze_data(Obj(rockAngle0=1.4 * DEG, omegaN=22, damping=0.38, baseWidth=0.12,
    hasBail=True))))

_tmpV0 = Float64Array(3)
_tmpV1 = Float64Array(3)
_tmpV2 = Float64Array(3)
_doorNow = Obj(doorAngle=0, handleAngle=0, stage="closed", latched=True)
_doorPrev = Obj(doorAngle=0, handleAngle=0, stage="closed", latched=True)
_doorNext = Obj(doorAngle=0, handleAngle=0, stage="closed", latched=True)
_pageSchedScratch = Obj(theta=HALF_PI, rho=0, apexY=-0.24)

def readVec3(src, dst=undefined):
    if isinstance(src, list) or is_view(src):
        dst[0] = src[0]
        dst[1] = src[1]
        dst[2] = src[2]
    else:
        dst[0] = get(src, "x")
        dst[1] = get(src, "y")
        dst[2] = get(src, "z")

def cubicBezier1D(u, x1, y1, x2, y2):
    x = clamp(u, 0, 1)
    if x <= 0 or x >= 1:
        return x
    lo = 0
    hi = 1
    for i in range(32):
        mid = 0.5 * (lo + hi)
        m_2 = 1 - mid
        bx = 3 * m_2 * m_2 * mid * x1 + 3 * m_2 * mid * mid * x2 + mid * mid * mid
        if bx < x:
            lo = mid
        else:
            hi = mid
    t = 0.5 * (lo + hi)
    m = 1 - t
    return 3 * m * m * t * y1 + 3 * m * t * t * y2 + t * t * t

def evalSettleMotion(t, opts=None, out=None):
    """Velocity-matched placement deceleration + non-penetrating rim-pivot micro-settle.

    Guarantees lowestRimY >= surfaceY on every approach and settle frame (0.000 mm penetration).
    """
    o = opts or Obj()
    preset = at(SETTLE_PRESETS, o.preset or "ceramic") or SETTLE_PRESETS.ceramic
    tStart = default(o.tStart, 0)
    tLand = default(o.tLand, 0.8)
    duration = max(1e-4, tLand - tStart)

    readVec3(o.startPos or [0, 0.35, 0], _tmpV0)
    readVec3(o.landPos or [0, 0, 0], _tmpV1)
    surfaceY = o.surfaceY if o.surfaceY is not undefined else _tmpV1[1]
    baseWidth = max(0.01, preset.baseWidth if nil(o.baseWidth) else o.baseWidth)
    rockAngle0 = preset.rockAngle0 if nil(o.rockAngle0) else o.rockAngle0
    omegaN = max(2, preset.omegaN if nil(o.omegaN) else o.omegaN)
    zeta = clamp(preset.damping if nil(o.damping) else o.damping, 0.05, 0.98)
    homingExp = clamp(default(o.homingExponent, 1.45), 1.0, 2.2)
    hasBail = bool(o.hasBail) if o.hasBail is not undefined else preset.hasBail

    halfW = 0.5 * baseWidth
    px = py = pz = rockAngle = pivotLift = bailAngle = phase = settled = undefined

    if t < tLand:
        phase = "approach"
        settled = False
        u = clamp((t - tStart) / duration, 0, 1)
        uPrec = 1 - power(max(0, 1 - u), homingExp)
        s = minJerk(uPrec)

        # One-edge-first release tilt ramps gently over final 35% of approach.
        tiltRamp = minJerk(clamp((u - 0.65) / 0.35, 0, 1))
        rockAngle = rockAngle0 * tiltRamp
        pivotLift = halfW * abs(math.sin(rockAngle))

        px = _tmpV0[0] + (_tmpV1[0] - _tmpV0[0]) * s
        baseY = _tmpV0[1] + (surfaceY - _tmpV0[1]) * s
        py = max(surfaceY, baseY) + pivotLift
        pz = _tmpV0[2] + (_tmpV1[2] - _tmpV0[2]) * s
        bailAngle = default(o.bailAngle0, 1.05) if hasBail else 0
    else:
        phase = "settle"
        tau = t - tLand
        wd = omegaN * math.sqrt(max(1e-4, 1 - zeta * zeta))
        rockAngle = rockAngle0 * math.exp(-zeta * omegaN * tau) * math.cos(wd * tau)
        pivotLift = halfW * abs(math.sin(rockAngle))

        px = _tmpV1[0]
        py = surfaceY + pivotLift
        pz = _tmpV1[2]
        settled = abs(rockAngle) < 1e-4 and tau > 0.15

        if hasBail:
            bWn = default(o.bailOmegaN, 12)
            bZeta = clamp(default(o.bailDamping, 0.25), 0.05, 0.95)
            bWd = bWn * math.sqrt(1 - bZeta * bZeta)
            b0 = default(o.bailAngle0, 1.05)
            # Non-negative clink settling against lantern shoulder
            bailAngle = b0 * math.exp(-bZeta * bWn * tau) * abs(math.cos(bWd * tau))
        else:
            bailAngle = 0

    lowestRimY = py - halfW * abs(math.sin(rockAngle))

    res = out or Obj(position=[0, 0, 0], rockAngle=0, pivotLift=0, lowestRimY=0, bailAngle=0, phase="approach",
        settled=False)
    put(res.position, 0, px)
    put(res.position, 1, py)
    put(res.position, 2, pz)
    res.rockAngle = rockAngle
    res.pivotLift = pivotLift
    res.lowestRimY = lowestRimY
    res.bailAngle = bailAngle
    res.phase = phase
    res.settled = settled
    return res

def evalDoorSwing(t, opts=None, out=None):
    """Two-stage soft-latch hinged door swing (opening detent + closing two-speed hydraulic closer)."""
    o = opts or Obj()
    mode = o.mode or "open"
    tStart = default(o.tStart, 0)
    duration = max(0.25, default(o.duration, 1.2))
    openAngle = max(0.1, default(o.openAngle, 90 * DEG))
    handleDur = clamp(default(o.handleDuration, 0.16), 0.05, duration * 0.4)
    handleMax = default(o.handleAngle, 40 * DEG)
    overshootAngle = default(o.overshootAngle, 2.2 * DEG)
    latchAngle = min(openAngle * 0.25, default(o.latchThresholdAngle, 10 * DEG))
    jambRebound = default(o.jambReboundAngle, 0.5 * DEG)

    def evalAngleInto(time, dst):
        tau = time - tStart
        if mode == "open":
            preCreep = 0.8 * DEG
            if tau <= 0:
                dst.doorAngle = 0
                dst.handleAngle = 0
                dst.stage = "closed"
                dst.latched = True
                return dst
            if tau <= handleDur:
                uH = clamp(div(tau, handleDur), 0, 1)
                qH = minJerk(uH)
                dst.doorAngle = preCreep * qH
                dst.handleAngle = handleMax * qH
                dst.stage = "handle_preturn"
                dst.latched = True
                return dst
            swingTau = tau - handleDur
            swingDur = max(0.15, duration - handleDur)
            uS = clamp(swingTau / swingDur, 0, 1)
            # A push builds leaf speed from rest: zero speed and acceleration at breakaway, peak near 40%.
            sweep = minJerk(1 - power(1 - uS, 1.35))
            handleRet = handleMax * (1 - minJerk(clamp(swingTau / 0.28, 0, 1)))
            # Subtle wide-open underdamped settle overshoot past ~72% of swing
            ovT = max(0, swingTau - swingDur * 0.72)
            ovEnv = minJerk(clamp(ovT / 0.14, 0, 1))
            overshoot = overshootAngle * ovEnv * math.exp(-6.5 * ovT) * math.sin(10.5 * ovT)
            ang = preCreep + (openAngle - preCreep) * sweep + overshoot
            dst.doorAngle = max(0, ang)
            dst.handleAngle = handleRet
            dst.stage = "swing_open" if swingTau < swingDur else "open_settle"
            dst.latched = False
            return dst

        # Close mode: two-speed hydraulic closer (65% sweep zone -> 35% soft latch zone -> jamb rebound)
        if tau <= 0:
            dst.doorAngle = openAngle
            dst.handleAngle = 0
            dst.stage = "open"
            dst.latched = False
            return dst
        sweepDur = duration * 0.65
        latchDur = duration * 0.35

        if tau <= sweepDur:
            u = clamp(tau / sweepDur, 0, 1)
            s = cubicBezier1D(u, 0.32, 0.0, 0.45, 1.0)
            dst.doorAngle = openAngle + (latchAngle - openAngle) * s
            dst.handleAngle = 0
            dst.stage = "sweep_zone"
            dst.latched = False
            return dst
        if tau <= duration:
            u = clamp((tau - sweepDur) / latchDur, 0, 1)
            s = 1 - power(max(0, 1 - u), 1.85)
            dst.doorAngle = max(0, latchAngle * (1 - s))
            dst.handleAngle = 10 * DEG * math.sin(PI * clamp((u - 0.72) / 0.28, 0, 1))
            dst.stage = "latch_zone"
            dst.latched = u > 0.96
            return dst
        # Strictly non-negative jamb stop micro-rebound (never passes through doorstop < 0)
        dtPost = tau - duration
        dst.doorAngle = jambRebound * math.exp(-28 * dtPost) * abs(math.sin(45 * dtPost))
        dst.handleAngle = 0
        dst.stage = "latched"
        dst.latched = True
        return dst

    dtVel = 1e-3
    evalAngleInto(t, _doorNow)
    evalAngleInto(t - dtVel, _doorPrev)
    evalAngleInto(t + dtVel, _doorNext)
    angVel = (_doorNext.doorAngle - _doorPrev.doorAngle) / (2 * dtVel)

    res = out or Obj(doorAngle=0, handleAngle=0, angularVelocity=0, stage="closed", latched=True)
    res.doorAngle = _doorNow.doorAngle
    res.handleAngle = _doorNow.handleAngle
    res.angularVelocity = angVel
    res.stage = _doorNow.stage
    res.latched = _doorNow.latched
    return res

def evalLeverPull(u, opts=None, out=None):
    """Mechanical lever pull with static friction pre-load, kinetic breakaway yield,
    and decaying mechanical detent stop rattle.
    """
    o = opts or Obj()
    uc = clamp(u, 0, 1)
    startAngle = default(o.startAngle, -35 * DEG)
    endAngle = default(o.endAngle, 35 * DEG)
    dTheta = endAngle - startAngle
    preloadEnd = clamp(default(o.preloadEnd, 0.22), 0.08, 0.40)
    breakawayEnd = clamp(default(o.breakawayEnd, 0.72), preloadEnd + 0.15, 0.90)
    preloadFrac = clamp(default(o.preloadFraction, 0.04), 0.01, 0.12)
    rattleFrac = clamp(default(o.rattleFraction, 0.015), 0, 0.06)
    unidirectionalStop = bool(o.unidirectionalStop)

    normProg = 0
    dProgDu = 0
    stage = "preload"
    tension = 0

    if uc <= preloadEnd:
        # Stage 1: Static friction pre-load (creeps 3–5% while arm tenses)
        s = div(uc, preloadEnd)
        normProg = preloadFrac * s * s
        dProgDu = div(2 * preloadFrac * s, preloadEnd)
        stage = "preload"
        tension = minJerk(s)
    elif uc <= breakawayEnd:
        # Stage 2: Breakaway yield — C1-matched Hermite throw peaking velocity around u ~ 0.46–0.48
        span = breakawayEnd - preloadEnd
        s = div(uc - preloadEnd, span)
        remFrac = 1 - preloadFrac
        slopeIn = div(2 * preloadFrac, preloadEnd)
        m0 = div(slopeIn * span, remFrac)
        h = 3 * s * s - 2 * s * s * s + m0 * (s * s * s - 2 * s * s + s)
        dhDs = 6 * s * (1 - s) + m0 * (3 * s * s - 4 * s + 1)
        normProg = preloadFrac + remFrac * h
        dProgDu = div(remFrac * dhDs, span)
        stage = "breakaway"
        tension = 1 - 0.65 * minJerk(s)
    else:
        # Stage 3: Mechanical detent stop & decaying structural rattle
        span = max(1e-4, 1 - breakawayEnd)
        s = (uc - breakawayEnd) / span
        env = math.exp(-14 * s)
        osc = abs(math.sin(4 * PI * s)) if unidirectionalStop else math.sin(4 * PI * s)
        normProg = 1 - rattleFrac * env * osc
        dOsc = (1 if math.sin(4 * PI * s) >= 0 else -1) * 4 * PI * math.cos(4 * PI
            * s) if unidirectionalStop else 4 * PI * math.cos(4 * PI * s)
        dProgDu = -rattleFrac * env * (dOsc - 14 * osc) / span
        stage = "detent"
        tension = 0.35 * (1 - minJerk(s))

    res = out or Obj(angle=0, normalizedProgress=0, angularVelocity=0, stage="preload", tension=0)
    res.angle = startAngle + dTheta * normProg
    res.normalizedProgress = normProg
    res.angularVelocity = dTheta * dProgDu
    res.stage = stage
    res.tension = tension
    return res

def evalConicalPageSchedule(progress, pageHeight=undefined, opts=None, out=None):
    """Canonical Hong, Card, & Chen (2006) turn parameter schedule over progress u in [0, 1]."""
    if pageHeight is undefined:
        pageHeight = 0.24
    o = opts or Obj()
    u = clamp(progress, 0, 1)
    thetaMin = clamp(default(o.thetaMin, 0.62), 0.25, HALF_PI - 0.05)
    sinPiU = math.sin(PI * u)

    rho = PI * minJerk(u)
    theta = HALF_PI - (HALF_PI - thetaMin) * power(max(0, sinPiU), 0.85)
    apexY = -pageHeight * (0.35 + 1.80 * (1 - sinPiU))

    res = out or Obj(theta=HALF_PI, rho=0, apexY=-pageHeight)
    res.theta = theta
    res.rho = rho
    res.apexY = apexY
    return res

def evalConicalPagePoint(u, v, theta, rho, apexY, opts=None, out=None):
    """Hong, Card, & Chen (2006) exact isometric conical page deformation.

    Maps flat right-hand page coordinate (u, v) onto a developable cone tangent to the spine
    x = 0 and sweeps rigidly by rho around the spine Y-axis.
    Preserves the exact intrinsic metric ds^2 = dx^2 + dy^2 identically -> 0.000% paper stretch!

    When opts.width / opts.height are provided, (u, v) in [0, 1] x [0, 1] are scaled to
    (x = u * width, y = v * height); when omitted, width = 1, height = 1 so (u, v) = (x, y).
    """
    width = opts.width if opts and opts.width is not undefined else 1
    height = opts.height if opts and opts.height is not undefined else 1
    x = u * width
    y = v * height

    xc = yc = zc = undefined
    clampedTheta = clamp(theta, 0.05, HALF_PI)

    if HALF_PI - clampedTheta < 1e-7:
        # Exact flat-page limit (theta -> pi/2)
        xc = x
        yc = y
        zc = 0
    else:
        dyRaw = y - apexY
        signY = 1 if dyRaw >= 0 else -1
        dyAbs = abs(dyRaw)
        R = math.hypot(x, dyAbs)
        if R < 1e-12:
            xc = 0
            yc = apexY
            zc = 0
        else:
            r = math.atan2(x, dyAbs)
            sinT = math.sin(clampedTheta)
            cosT = math.cos(clampedTheta)
            beta = div(r, sinT)
            oneMinusCosB = 1 - math.cos(beta)

            xc = R * sinT * math.sin(beta)
            yc = apexY + signY * R * (1 - sinT * sinT * oneMinusCosB)
            zc = R * sinT * cosT * oneMinusCosB

    # Rigid spine sweep around Y-axis by -rho: u=0 flat on +X, u=1 flat on -X.
    cosR = math.cos(rho)
    sinR = math.sin(rho)
    X = xc * cosR - zc * sinR
    Y = yc
    Z = xc * sinR + zc * cosR

    target = out or [0, 0, 0]
    target[0] = X
    target[1] = Y
    target[2] = Z
    return target

def evalConicalPageCorner(progress, width=undefined, height=undefined, opts=None, out=None):
    """Evaluate the exact page corner grip target (0.92 * width, 0.86 * height) for fingertip IK sync."""
    if width is undefined:
        width = 0.16
    if height is undefined:
        height = 0.24
    sched = evalConicalPageSchedule(progress, height, opts, _pageSchedScratch)
    return evalConicalPagePoint(0.92, 0.86, sched.theta, sched.rho, sched.apexY, Obj(width=width, height=height), out)

# --- Deterministic C2-smooth 3D Value Noise for Bridson Curl-Noise (Zero GC) ---
def hash3(ix, iy, iz, seed):
    h = i32(imul(ix, 374761393) + imul(iy, 668265263) + imul(iz, 2147483647) + imul(seed, 1442695041))
    h = i32((h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 13) * 1274126177 & 0xFFFFFFFF)
    h = h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 16
    return div(h, 2147483648) - 1  # [-1, 1)

def fadeC2(t):
    return t * t * t * (t * (t * 6 - 15) + 10)

def fadeC2Deriv(t):
    om = 1 - t
    return 30 * t * t * om * om

def noise3DWithGrad(x, y, z, seed, out4):
    """C2-smooth 3D value noise with exact analytical gradient [val, dn/dx, dn/dy, dn/dz].
    Because fadeC2'(0)=fadeC2'(1)=0 and fadeC2''(0)=fadeC2''(1)=0, mixed partials commute
    everywhere (including across integer lattice boundaries), guaranteeing div(curl(psi)) === 0.
    """
    ix = math.floor(x)
    iy = math.floor(y)
    iz = math.floor(z)
    fx = x - ix
    fy = y - iy
    fz = z - iz

    u = fadeC2(fx)
    v = fadeC2(fy)
    w = fadeC2(fz)
    du = fadeC2Deriv(fx)
    dv = fadeC2Deriv(fy)
    dw = fadeC2Deriv(fz)

    c000 = hash3(ix, iy, iz, seed)
    c100 = hash3(ix + 1, iy, iz, seed)
    c010 = hash3(ix, iy + 1, iz, seed)
    c110 = hash3(ix + 1, iy + 1, iz, seed)
    c001 = hash3(ix, iy, iz + 1, seed)
    c101 = hash3(ix + 1, iy, iz + 1, seed)
    c011 = hash3(ix, iy + 1, iz + 1, seed)
    c111 = hash3(ix + 1, iy + 1, iz + 1, seed)

    d00 = c100 - c000
    d10 = c110 - c010
    d01 = c101 - c001
    d11 = c111 - c011

    x00 = c000 + d00 * u
    x10 = c010 + d10 * u
    x01 = c001 + d01 * u
    x11 = c011 + d11 * u

    y0 = x00 + (x10 - x00) * v
    y1 = x01 + (x11 - x01) * v
    omW = 1 - w

    gx0 = d00 + (d10 - d00) * v
    gx1 = d01 + (d11 - d01) * v

    out4[0] = y0 + (y1 - y0) * w
    out4[1] = (gx0 * omW + gx1 * w) * du
    out4[2] = ((x10 - x00) * omW + (x11 - x01) * w) * dv
    out4[3] = (y1 - y0) * dw

_nGradTmp = Float64Array(4)
_fbmX = Float64Array(4)
_fbmY = Float64Array(4)
_fbmZ = Float64Array(4)
_rampGrad = Float64Array(4)  # [alpha, dAlpha/dx, dAlpha/dy, dAlpha/dz]

def fbmPotentialWithGrad(x, y, z, freq, octaves, seed, out4):
    val = 0
    gx = 0
    gy = 0
    gz = 0
    amp = 1.0
    f = freq
    norm = 0
    for i in irange(octaves):
        noise3DWithGrad(x * f, y * f, z * f, seed + i * 97, _nGradTmp)
        val += amp * _nGradTmp[0]
        af = amp * f
        gx += af * _nGradTmp[1]
        gy += af * _nGradTmp[2]
        gz += af * _nGradTmp[3]
        norm += amp
        amp *= 0.5
        f *= 2.03
    invN = div(1, norm)
    out4[0] = val * invN
    out4[1] = gx * invN
    out4[2] = gy * invN
    out4[3] = gz * invN

def evalBoundaryRampWithGrad(x, y, z, o, out4):
    rampWidth = max(1e-4, default(get(o, "boundaryRampWidth"), 0.04))
    if callable(get(o, "boundaryDistFn")):
        d = o.boundaryDistFn(x, y, z)
        if not is_finite(d) or d >= rampWidth:
            out4[0] = 1
            out4[1] = 0
            out4[2] = 0
            out4[3] = 0
            return
        if d <= 0:
            out4[0] = 0
            out4[1] = 0
            out4[2] = 0
            out4[3] = 0
            return
        r = d / rampWidth
        h = 1e-5
        dr = fadeC2Deriv(r) / rampWidth
        ddx = (o.boundaryDistFn(x + h, y, z) - o.boundaryDistFn(x - h, y, z)) / (2 * h)
        ddy = (o.boundaryDistFn(x, y + h, z) - o.boundaryDistFn(x, y - h, z)) / (2 * h)
        ddz = (o.boundaryDistFn(x, y, z + h) - o.boundaryDistFn(x, y, z - h)) / (2 * h)
        out4[0] = fadeC2(r)
        out4[1] = dr * ddx
        out4[2] = dr * ddy
        out4[3] = dr * ddz
        return
    if get(o, "solidSurfaceY") is not undefined:
        d = y - get(o, "solidSurfaceY")
        if d >= rampWidth:
            out4[0] = 1
            out4[1] = 0
            out4[2] = 0
            out4[3] = 0
            return
        if d <= 0:
            out4[0] = 0
            out4[1] = 0
            out4[2] = 0
            out4[3] = 0
            return
        r = d / rampWidth
        out4[0] = fadeC2(r)
        out4[1] = 0
        out4[2] = fadeC2Deriv(r) / rampWidth
        out4[3] = 0
        return
    out4[0] = 1
    out4[1] = 0
    out4[2] = 0
    out4[3] = 0

def evalCurlSteam(pos, t, opts=None, out=None):
    """Bridson, Hourihan, & Nordenstam (2007) divergence-free 2D/3D curl-noise steam evaluator.

    Computes exact analytical curl v = curl(alpha(d) * psi(x - [0, v_b*t, 0])) over C2 quintic fBM.
    Guarantees div(v_curl) === 0 (incompressible vortices) and zero flow penetration across solid boundaries.
    When `opts.age` (s in [0, 1]) is given, also computes seek-safe plume ribbon position and fade alpha.
    """
    o = opts or Obj()
    readVec3(pos, _tmpV0)

    buoyancy = default(o.buoyancySpeed, 0.12)
    freq = default(o.frequency, 3.5)
    octaves = clamp(iround(default(o.octaves, 3)), 1, 4)
    seed = default(o.seed, 1729)
    amp = default(o.amplitude, 0.045)
    plumeHeight = default(o.plumeHeight, 0.35)
    hasAge = o.age is not undefined and o.age is not None
    age = clamp(o.age, 0, 1) if hasAge else 0

    qx = _tmpV0[0]
    qy = _tmpV0[1] + (plumeHeight * age if hasAge else 0)
    qz = _tmpV0[2]
    yAdv = qy - buoyancy * t

    evalBoundaryRampWithGrad(qx, qy, qz, o, _rampGrad)
    rVal = _rampGrad[0]
    rDx = _rampGrad[1]
    rDy = _rampGrad[2]
    rDz = _rampGrad[3]

    vx = 0
    vy = 0
    vz = 0

    if rVal > 0 or rDx != 0 or rDy != 0 or rDz != 0:
        if o.mode == "2d":
            fbmPotentialWithGrad(qx, yAdv, 0, freq, octaves, seed + 313, _fbmZ)
            dPsiZ_dx = rDx * _fbmZ[0] + rVal * _fbmZ[1]
            dPsiZ_dy = rDy * _fbmZ[0] + rVal * _fbmZ[2]
            vx = dPsiZ_dy
            vy = -dPsiZ_dx
            vz = 0
        else:
            fbmPotentialWithGrad(qx + 17.3, yAdv, qz - 5.1, freq, octaves, seed + 101, _fbmX)
            fbmPotentialWithGrad(qx - 11.7, yAdv + 23.1, qz + 8.9, freq, octaves, seed + 211, _fbmY)
            fbmPotentialWithGrad(qx + 3.7, yAdv - 19.4, qz + 31.2, freq, octaves, seed + 313, _fbmZ)

            # Product rule: d(alpha * psi_i)/d_j = (dAlpha/d_j)*psi_i + alpha*(dPsi_i/d_j)
            dPsiZ_dy = rDy * _fbmZ[0] + rVal * _fbmZ[2]
            dPsiY_dz = rDz * _fbmY[0] + rVal * _fbmY[3]

            dPsiX_dz = rDz * _fbmX[0] + rVal * _fbmX[3]
            dPsiZ_dx = rDx * _fbmZ[0] + rVal * _fbmZ[1]

            dPsiY_dx = rDx * _fbmY[0] + rVal * _fbmY[1]
            dPsiX_dy = rDy * _fbmX[0] + rVal * _fbmX[2]

            vx = dPsiZ_dy - dPsiY_dz
            vy = dPsiX_dz - dPsiZ_dx
            vz = dPsiY_dx - dPsiX_dy

    ageScale = power(age, 1.35) if hasAge else 1.0
    dispX = amp * ageScale * vx
    dispY = amp * ageScale * vy
    dispZ = amp * ageScale * vz
    alpha = power(max(0, math.sin(PI * age)), 1.4) * power(max(0, 1 - age), 0.6) if hasAge else 1.0

    res = out or Obj(velocity=[0, 0, 0], displacement=[0, 0, 0], position=[0, 0, 0], alpha=1, boundaryRamp=1)
    put(res.velocity, 0, vx)
    put(res.velocity, 1, vy)
    put(res.velocity, 2, vz)
    res.displacement[0] = dispX
    res.displacement[1] = dispY
    res.displacement[2] = dispZ
    put(res.position, 0, qx + dispX)
    put(res.position, 1, qy + dispY)
    put(res.position, 2, qz + dispZ)
    res.alpha = alpha
    res.boundaryRamp = rVal
    return res

# Wind at which the library's sway amplitudes were tuned: a gentle to moderate breeze.
FIELD_REFERENCE_SPEED = 5
_heading = [0, 0, 0]

# Same three tiers as `evalWindGust`, driven by a scene wind field. `_tmpV0` holds the anchor.
def evalFieldGust(t, o, out):
    field = o.field
    maxHeight = max(0.05, default(o.maxHeight, 4.0))
    if truthy(o.localPos):
        readVec3(o.localPos, _tmpV1)
    else:
        _tmpV1[0] = 0
        _tmpV1[1] = o.height if o.height is not undefined else maxHeight
        _tmpV1[2] = 0
    field.heading(t, _heading)
    wx = _heading[0]
    wz = _heading[2]
    x = _tmpV0[0]
    y = _tmpV0[1] + maxHeight
    z = _tmpV0[2]
    seed = default(o.seed, 0)
    # Broadleaf sway frequency falls with the root of height, about 0.9 / sqrt(H) (design rule).
    f0 = max(0.05, 0.9 / math.sqrt(maxHeight) if nil(o.naturalFreq) else o.naturalFreq)
    f1 = f0 * SQRT7
    f2 = min(5, f0 * LEAF_RATIO)
    damping = clamp(default(o.damping, 0.09), 0.02, 0.95)
    mean = field.mean(y, t)
    ref = FIELD_REFERENCE_SPEED * FIELD_REFERENCE_SPEED
    pressure = max(0, (mean * mean + 2 * mean * field.respond(x, y, z, t, f0, damping)) / ref)
    # Crowns streamline, so load grows more slowly than pressure in strong wind.
    load = pressure / (1 + 0.14 * pressure)
    local = max(0, mean + field.respond(x + _tmpV1[0], y, z + _tmpV1[2], t, f1, 0.16))
    breeze = local / FIELD_REFERENCE_SPEED
    shake = (local - mean) / FIELD_REFERENCE_SPEED

    hNorm = clamp(_tmpV1[1] / maxHeight, 0, 1)
    trunk = default(o.trunkAmp, 0.22) * load * hNorm * hNorm
    branchAmp = default(o.branchAmp, 0.08)
    branch = branchAmp * hNorm * (0.45 * load + 2.2 * shake * min(2, mean / FIELD_REFERENCE_SPEED))
    rustle = default(o.leafAmp, 0.025) * min(2.2, breeze * math.sqrt(breeze)) * (0.3 + 0.7 * hNorm)
    p2 = seed * 4.19 + 2.3
    flutter = rustle * math.sin(TAU * f2 * t + p2)
    across = rustle * math.cos(TAU * f2 * t * 1.07 + p2)
    along = trunk + branch + flutter
    bob = -0.3 * branchAmp * hNorm * shake

    r0 = math.hypot(_tmpV1[0], _tmpV1[1], _tmpV1[2])
    lx = _tmpV1[0] + along * wx - across * wz
    ly = _tmpV1[1] + bob
    lz = _tmpV1[2] + along * wz + across * wx
    r1 = math.hypot(lx, ly, lz)
    if r0 > 1e-12 and r1 > 1e-12:
        lx *= r0 / r1
        ly *= r0 / r1
        lz *= r0 / r1
    res = out or Obj(gustEnvelope=0, trunkDeflection=0, branchDeflection=0, leafFlutter=0, frequencies=[0, 0, 0],
        rawDisplacement=[0, 0, 0], localPosition=[0, 0, 0], displacement=[0, 0, 0], preservedLength=0)
    res.gustEnvelope = load
    res.trunkDeflection = trunk
    res.branchDeflection = branch
    res.leafFlutter = flutter
    res.frequencies[0] = f0
    res.frequencies[1] = f1
    res.frequencies[2] = f2
    res.rawDisplacement[0] = along * wx - across * wz
    res.rawDisplacement[1] = bob
    res.rawDisplacement[2] = along * wz + across * wx
    res.localPosition[0] = lx
    res.localPosition[1] = ly
    res.localPosition[2] = lz
    res.displacement[0] = lx - _tmpV1[0]
    res.displacement[1] = ly - _tmpV1[1]
    res.displacement[2] = lz - _tmpV1[2]
    res.preservedLength = math.hypot(lx, ly, lz)
    return res

def evalWindGust(pos, t, opts=None, out=undefined):
    """Zioma (2007) / Sousa (2007) 3-tier irrational-ratio length-preserving wind gust evaluator.

    Combines:
    - Traveling spatial gust envelope G(x, t) with golden-ratio frequency modulation
    - Tier 1: Quadratic cantilever main trunk sway (f0)
    - Tier 2: Primary branch sway (f1 = sqrt(7) * f0)
    - Tier 3: Leaf/twig flutter (f2 = pi * sqrt(13) * f0) scaled by G^1.5
    - Sousa radius-preserving arc renormalization: ||p'_local|| === ||p_local|| (zero trunk stretch!)

    The built-in envelope crosses the scene at a fixed 1.2 to 3.1 m/s whatever the strength.
    Pass `opts.field` (from `createWindField`) for physical wind: gusts then travel at the wind
    speed, deflection follows dynamic pressure, and the trunk rings at its own frequency.
    """
    if out is undefined:
        out = None
    o = opts or Obj()
    readVec3(pos, _tmpV0)
    if o.field:
        return evalFieldGust(t, o, out)

    maxHeight = max(0.05, default(o.maxHeight, 4.0))
    if truthy(o.localPos):
        readVec3(o.localPos, _tmpV1)
    else:
        _tmpV1[0] = 0
        _tmpV1[1] = o.height if o.height is not undefined else maxHeight
        _tmpV1[2] = 0

    # Normalize horizontal wind direction w
    readVec3(o.windDir or [1, 0, 0], _tmpV2)
    wx = _tmpV2[0]
    wz = _tmpV2[2]
    wLen = math.hypot(wx, wz)
    if wLen > 1e-6:
        wx /= wLen
        wz /= wLen
    else:
        wx = 1
        wz = 0
    # Transverse unit vector perpendicular to wind
    tx = -wz
    tz = wx

    baseGust = default(o.baseGust, 0.25)
    gustAmp = default(o.gustAmp, 0.75)
    wavelength = max(0.5, default(o.wavelength, 12.0))
    gustPeriod = max(0.5, default(o.gustPeriod, 10.0))
    f0 = max(0.05, default(o.trunkFreq, 0.28))
    f1 = f0 * SQRT7
    f2 = f0 * LEAF_RATIO

    trunkAmp = default(o.trunkAmp, 0.22)
    branchAmp = default(o.branchAmp, 0.08)
    leafAmp = default(o.leafAmp, 0.025)
    seed = default(o.seed, 0)

    # 1. Traveling spatial gust envelope with golden-ratio modulation
    k1 = TAU / wavelength
    k2 = k1 / PHI_GOLDEN
    wg1 = TAU / gustPeriod
    wg2 = wg1 * PHI_GOLDEN
    proj1 = _tmpV0[0] * wx + _tmpV0[2] * wz
    proj2 = _tmpV0[0] * (wx * 0.8 + tx * 0.6) + _tmpV0[2] * (wz * 0.8 + tz * 0.6)

    w1 = 0.5 + 0.5 * math.sin(k1 * proj1 - wg1 * t)
    w2 = 0.5 + 0.5 * math.sin(k2 * proj2 - wg2 * t + 1.37)
    gustEnvelope = baseGust + gustAmp * w1 * w1 * w2

    # 2. 3-tier cantilever bending hierarchy
    hNorm = clamp(_tmpV1[1] / maxHeight, 0, 1)
    phase0 = seed * 1.13
    phase1 = seed * 2.71 + 0.9
    phase2 = seed * 4.19 + 2.3

    trunkDeflection = trunkAmp * gustEnvelope * (hNorm * hNorm) * (0.65 + 0.35 * math.sin(TAU * f0 * t + phase0))
    branchDeflection = branchAmp * gustEnvelope * hNorm * math.sin(TAU * f1 * t + phase1)
    branchBobY = 0.45 * branchAmp * gustEnvelope * hNorm * math.cos(TAU * f1 * t + phase1 + 0.7)
    gustPow15 = power(max(0, gustEnvelope), 1.5)
    leafFlutter = leafAmp * gustPow15 * (0.3 + 0.7 * hNorm) * math.sin(TAU * f2 * t + phase2)
    leafTransverse = leafAmp * gustPow15 * (0.3 + 0.7 * hNorm) * math.cos(TAU * f2 * t * 1.07 + phase2)

    rawDx = (trunkDeflection + branchDeflection + leafFlutter) * wx + leafTransverse * tx
    rawDy = branchBobY
    rawDz = (trunkDeflection + branchDeflection + leafFlutter) * wz + leafTransverse * tz

    # 3. Sousa length-preserving arc renormalization: ||p'_local|| === ||p_local||
    r0 = math.hypot(_tmpV1[0], _tmpV1[1], _tmpV1[2])
    lx = _tmpV1[0] + rawDx
    ly = _tmpV1[1] + rawDy
    lz = _tmpV1[2] + rawDz
    r1 = math.hypot(lx, ly, lz)

    if r0 > 1e-12 and r1 > 1e-12:
        scaleR = r0 / r1
        lx *= scaleR
        ly *= scaleR
        lz *= scaleR

    res = out or Obj(gustEnvelope=0, trunkDeflection=0, branchDeflection=0, leafFlutter=0, frequencies=[0, 0, 0],
        rawDisplacement=[0, 0, 0], localPosition=[0, 0, 0], displacement=[0, 0, 0], preservedLength=0)
    res.gustEnvelope = gustEnvelope
    res.trunkDeflection = trunkDeflection
    res.branchDeflection = branchDeflection
    res.leafFlutter = leafFlutter
    res.frequencies[0] = f0
    res.frequencies[1] = f1
    res.frequencies[2] = f2
    res.rawDisplacement[0] = rawDx
    res.rawDisplacement[1] = rawDy
    res.rawDisplacement[2] = rawDz
    res.localPosition[0] = lx
    res.localPosition[1] = ly
    res.localPosition[2] = lz
    res.displacement[0] = lx - _tmpV1[0]
    res.displacement[1] = ly - _tmpV1[1]
    res.displacement[2] = lz - _tmpV1[2]
    res.preservedLength = r0
    return res

