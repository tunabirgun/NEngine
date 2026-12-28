# SPDX-License-Identifier: MIT
# Translated from src/kinematics/springs.js. Do not edit.
"""NEngine Kinematics — Analytical Springs, Inertialization & Dead-Blending

100% pure ESM, frame-pure, seek-safe, zero-persistent-state animation math.

References:
- Holden, D. (2020–2023). Spring-It-On: The Game Developer's Spring-Roll-Call &
  Dead Blending (The Orange Duck, MIT algorithms).
- Bollo, D. (2018). Inertialization: High-Performance Animation Transitions
  (GDC 2018).
"""
import math
from ..js import Float64Array, Obj, at, default, div, get, is_view, nil, slice_of, sort, truthy, undefined
LN2 = math.log(2)
HOLDEN_HALFLIFE_K = 4 * math.log(2)  # ~2.772588722239781
EXACT_CRITICAL_HALFLIFE_K = 3.3566939800333226  # Exact 50% decay for (1 + gamma*t)*exp(-gamma*t)

EPS = 1e-9

# Ephemeral internal scratch buffers (written before read within each call; zero state retention).
_evScratch = Obj(x=0, v=0)
_sdScratch = Float64Array(2)
_qScratch0 = Float64Array(4)
_qScratch1 = Float64Array(4)
_qScratch2 = Float64Array(4)
_vScratch0 = Float64Array(3)

def clamp(x, a=undefined, b=undefined):
    """Clamp scalar x to [a, b]."""
    if a is undefined:
        a = 0
    if b is undefined:
        b = 1
    return a if x < a else b if x > b else x

def minJerk(u):
    """C2 minimum-jerk smoothstep: q(u) = 10u^3 - 15u^4 + 6u^5."""
    x = clamp(u, 0, 1)
    return x * x * x * (10 + x * (-15 + 6 * x))

def minJerkDeriv(u):
    """First derivative of C2 minimum-jerk smoothstep: dq/du = 30u^2(1 - u)^2."""
    x = clamp(u, 0, 1)
    om = 1 - x
    return 30 * x * x * om * om

def springParamsFromHalfLife(halfLife, dampingRatio=undefined, opts=undefined):
    """Derive spring stiffness & damping from artist-friendly half-life (seconds)
    and damping ratio zeta (1 = critically damped, <1 = underdamped, >1 = overdamped).
    """
    if dampingRatio is undefined:
        dampingRatio = 1
    if opts is undefined:
        opts = None
    h = max(EPS, halfLife)
    zeta = max(0, dampingRatio)
    exactCritical = bool(opts and opts.exactCritical)
    envelopeOnly = bool(opts and opts.envelopeOnly)

    gamma = undefined
    omega = undefined
    damping = undefined
    stiffness = undefined

    if not envelopeOnly and abs(zeta - 1) < 1e-6:
        damping = (EXACT_CRITICAL_HALFLIFE_K if exactCritical else HOLDEN_HALFLIFE_K) / h
        gamma = 0.5 * damping
        omega = gamma
        stiffness = gamma * gamma
    else:
        gamma = LN2 / h
        damping = 2 * gamma
        omega = gamma / zeta if zeta > EPS else 0
        stiffness = omega * omega

    return Obj(stiffness=stiffness, damping=damping, omega=omega, gamma=gamma, dampingRatio=zeta)

def springParamsFromFrequency(frequencyHz, dampingRatio=undefined):
    """Derive spring stiffness & damping from natural frequency (Hz) and damping ratio."""
    if dampingRatio is undefined:
        dampingRatio = 1
    omega = max(0, frequencyHz) * 2 * math.pi
    zeta = max(0, dampingRatio)
    stiffness = omega * omega
    damping = 2 * zeta * omega
    return Obj(stiffness=stiffness, damping=damping, omega=omega, gamma=0.5 * damping, dampingRatio=zeta)

def evalExactSpringCritical(x0, v0, xGoal, vGoal, stiffness, damping, dt, out=None):
    """Exact closed-form critically damped spring-damper (zeta = 1, stiffness = (damping/2)^2).
    Solves: x'' + d*x' + s*x = s*xGoal + d*vGoal over elapsed dt >= 0.
    """
    target = out or Obj(x=0, v=0)
    if not dt > 0:
        target.x = x0
        target.v = v0
        return target

    gamma = 0.5 * damping if damping > EPS else math.sqrt(max(0, stiffness))
    if not gamma > EPS:
        target.x = x0 + v0 * dt
        target.v = v0
        return target

    c = xGoal + div(2 * vGoal, gamma)
    j0 = x0 - c
    j1 = v0 + gamma * j0
    e = math.exp(-gamma * dt)

    target.x = e * (j0 + j1 * dt) + c
    target.v = e * (v0 - gamma * j1 * dt)
    return target

def evalExactSpringUnderdamped(x0, v0, xGoal, vGoal, stiffness, damping, dt, out=None):
    """Exact closed-form underdamped spring-damper (0 <= zeta < 1, stiffness > (damping/2)^2).
    Uses the singularity-free cosine-sine form (no atan jump at u0 = 0).
    """
    target = out or Obj(x=0, v=0)
    if not dt > 0:
        target.x = x0
        target.v = v0
        return target

    s = max(EPS, stiffness)
    d = max(0, damping)
    gamma = 0.5 * d
    disc = s - gamma * gamma
    if disc <= 1e-12 * max(1, s):
        return evalExactSpringCritical(x0, v0, xGoal, vGoal, s, 2 * math.sqrt(s), dt, target)

    wd = math.sqrt(disc)
    c = xGoal + d * vGoal / s
    u0 = x0 - c
    e = math.exp(-gamma * dt)
    angle = wd * dt
    cosA = math.cos(angle)
    sinA = math.sin(angle)

    target.x = e * (u0 * cosA + div(v0 + gamma * u0, wd) * sinA) + c
    target.v = e * (v0 * cosA - div(gamma * v0 + s * u0, wd) * sinA)
    return target

def evalExactSpringOverdamped(x0, v0, xGoal, vGoal, stiffness, damping, dt, out=None):
    """Exact closed-form overdamped spring-damper (zeta > 1, stiffness < (damping/2)^2).
    Computes the smaller root via lambda1 = s / lambda0 to prevent catastrophic cancellation.
    """
    target = out or Obj(x=0, v=0)
    if not dt > 0:
        target.x = x0
        target.v = v0
        return target

    s = max(0, stiffness)
    d = max(0, damping)
    gamma = 0.5 * d

    # Degenerate pure viscous damper (stiffness ~ 0)
    if s <= 1e-12:
        if d <= 1e-12:
            target.x = x0 + v0 * dt
            target.v = v0
            return target
        e = math.exp(-d * dt)
        target.x = x0 + vGoal * dt + div((v0 - vGoal) * (1 - e), d)
        target.v = vGoal + (v0 - vGoal) * e
        return target

    disc = gamma * gamma - s
    if disc <= 1e-12 * max(1, gamma * gamma):
        return evalExactSpringCritical(x0, v0, xGoal, vGoal, s, d, dt, target)

    root = math.sqrt(disc)
    l0 = gamma + root
    l1 = div(s, l0)  # Cancellation-free minor eigenvalue
    denom = l0 - l1
    c = xGoal + div(d * vGoal, s)
    u0 = x0 - c
    j1 = div(v0 + l0 * u0, denom)
    j0 = u0 - j1
    e0 = math.exp(-l0 * dt)
    e1 = math.exp(-l1 * dt)

    target.x = j0 * e0 + j1 * e1 + c
    target.v = -l0 * j0 * e0 - l1 * j1 * e1
    return target

def evalExactSpring(x0, v0, xGoal, vGoal, stiffness, damping, dt, out=None):
    """Unified exact 3-regime analytical spring-damper dispatcher.
    Automatically selects critical, underdamped, or overdamped closed form with
    zero integration drift and C1/C2 continuity across the critical boundary.
    """
    target = out or Obj(x=0, v=0)
    if not dt > 0:
        target.x = x0
        target.v = v0
        return target

    s = max(0, stiffness)
    d = max(0, damping)
    gamma = 0.5 * d
    delta = s - gamma * gamma
    critTol = 1e-7 * max(1, s, gamma * gamma)

    if abs(delta) <= critTol:
        return evalExactSpringCritical(x0, v0, xGoal, vGoal, s, d, dt, target)
    if delta > 0:
        return evalExactSpringUnderdamped(x0, v0, xGoal, vGoal, s, d, dt, target)
    return evalExactSpringOverdamped(x0, v0, xGoal, vGoal, s, d, dt, target)

def evalExactSpringRamp(x0, v0, xGoal0, vGoal, stiffness, damping, dt, out=None):
    """Zero-lag exact spring tracking a linearly moving goal g(tau) = xGoal0 + vGoal * tau."""
    target = out or Obj(x=0, v=0)
    if not dt > 0:
        target.x = x0
        target.v = v0
        return target
    evalExactSpring(x0 - xGoal0, v0 - vGoal, 0, 0, stiffness, damping, dt, target)
    target.x += xGoal0 + vGoal * dt
    target.v += vGoal
    return target

def resolveSpringSD(source, fallbackS, fallbackD):
    if source and source.stiffness is not undefined and source.damping is not undefined:
        _sdScratch[0] = source.stiffness
        _sdScratch[1] = source.damping
        return _sdScratch
    if source and source.halfLife is not undefined:
        p = springParamsFromHalfLife(source.halfLife, default(source.dampingRatio, 1), source)
        _sdScratch[0] = p.stiffness
        _sdScratch[1] = p.damping
        return _sdScratch
    if source and source.frequencyHz is not undefined:
        p = springParamsFromFrequency(source.frequencyHz, default(source.dampingRatio, 1))
        _sdScratch[0] = p.stiffness
        _sdScratch[1] = p.damping
        return _sdScratch
    _sdScratch[0] = fallbackS
    _sdScratch[1] = fallbackD
    return _sdScratch

def evalEventSpring(events, t, params=undefined, out=None):
    """Evaluate an arbitrary array of spring cue events in closed form at any time t
    with zero persistent frame-integration state.

    Each event: { t, g (or xGoal), q (or vGoal, default 0), stiffness?, damping?, halfLife?, dampingRatio? }
    params: { stiffness, damping, halfLife, dampingRatio, frequencyHz, initialX, initialV, rampTracking }
    """
    if params is undefined:
        params = Obj()
    target = out or Obj(x=0, v=0)
    p = params or Obj()

    baseS = p.stiffness
    baseD = p.damping
    if baseS is undefined or baseD is undefined:
        if p.halfLife is not undefined:
            sp = springParamsFromHalfLife(p.halfLife, default(p.dampingRatio, 1), p)
            baseS = sp.stiffness
            baseD = sp.damping
        elif p.frequencyHz is not undefined:
            sp = springParamsFromFrequency(p.frequencyHz, default(p.dampingRatio, 1))
            baseS = sp.stiffness
            baseD = sp.damping
        else:
            sp = springParamsFromHalfLife(0.18, 1)
            baseS = sp.stiffness
            baseD = sp.damping

    if not truthy(events) or len(events) == 0:
        target.x = default(p.initialX, 0)
        target.v = default(p.initialV, 0)
        return target

    # Zero-allocation fast path when events are already sorted by ascending t.
    sorted_ = events
    for i in range(1, len(events)):
        if events[i].t < at(events, i - 1).t:
            sorted_ = sort(slice_of(events), lambda a, b: a.t - b.t)
            break

    ev0 = sorted_[0]
    g0 = default(ev0.xGoal if nil(ev0.g) else ev0.g, 0)
    q0 = default(ev0.vGoal if nil(ev0.q) else ev0.q, 0)
    initX = p.initialX if p.initialX is not undefined else g0
    initV = p.initialV if p.initialV is not undefined else q0

    if t <= ev0.t:
        target.x = initX
        target.v = initV
        return target

    rampTracking = bool(p.rampTracking)
    _evScratch.x = initX
    _evScratch.v = initV

    n = len(sorted_)
    for i in range(n):
        ev = sorted_[i]
        tStart = ev.t
        if t <= tStart:
            break

        tNext = sorted_[i + 1].t if i + 1 < n else t
        tSegEnd = t if t < tNext else tNext
        dt = tSegEnd - tStart

        if dt > 0:
            g = default(ev.xGoal if nil(ev.g) else ev.g, 0)
            q = default(ev.vGoal if nil(ev.q) else ev.q, 0)
            s = baseS
            d = baseD
            if ev.stiffness is not undefined or ev.damping is not undefined or ev.halfLife is not undefined or ev.frequencyHz is not undefined:
                pair = resolveSpringSD(ev, baseS, baseD)
                s = pair[0]
                d = pair[1]

            if rampTracking:
                evalExactSpringRamp(_evScratch.x, _evScratch.v, g, q, s, d, dt, _evScratch)
            else:
                evalExactSpring(_evScratch.x, _evScratch.v, g, q, s, d, dt, _evScratch)

        if tSegEnd >= t:
            break

    target.x = _evScratch.x
    target.v = _evScratch.v
    return target

def evalQuinticInertialize(x0, v0, duration, t):
    """David Bollo (2018) overshoot-free factored quintic inertializer.
    Returns the C3-smooth scalar offset x_off(t) decaying monotonically to 0 with zero overshoot.
    """
    if t <= 0:
        return x0
    if not duration > 0 or t >= duration:
        return 0

    # Velocity sign guard: prevent drifting further away from target.
    v = 0 if x0 * v0 > 0 else v0

    # Overshoot-prevention duration clamp: t1_eff = min(t1, -5*x0/v0) when x0*v < 0.
    t1Eff = duration
    if x0 * v < 0:
        tClamp = div(-5 * x0, v)
        if tClamp < t1Eff:
            t1Eff = tClamp

    if t >= t1Eff or not t1Eff > 0:
        return 0

    u = div(t, t1Eff)
    om = 1 - u
    om2 = om * om
    return om2 * om2 * (x0 + (4 * x0 + v * t1Eff) * u)

def evalQuinticInertializeWithVel(x0, v0, duration, t, out=None):
    """Bollo overshoot-free factored quintic inertializer returning both offset and derivative { x, v }."""
    target = out or Obj(x=0, v=0)
    v = 0 if x0 * v0 > 0 else v0
    if t <= 0:
        target.x = x0
        target.v = v
        return target
    if not duration > 0 or t >= duration:
        target.x = 0
        target.v = 0
        return target

    t1Eff = duration
    if x0 * v < 0:
        tClamp = div(-5 * x0, v)
        if tClamp < t1Eff:
            t1Eff = tClamp

    if t >= t1Eff or not t1Eff > 0:
        target.x = 0
        target.v = 0
        return target

    u = div(t, t1Eff)
    om = 1 - u
    om2 = om * om
    om3 = om2 * om
    vt1 = v * t1Eff
    k = 4 * x0 + vt1

    target.x = om2 * om2 * (x0 + k * u)
    target.v = div(om3 * (vt1 - 5 * k * u), t1Eff)
    return target

def evalCubicInertialize(x0, v0, duration, t):
    """Lighter C1-smooth overshoot-free factored cubic inertializer.
    Uses t1_eff = min(t1, -3*x0/v0) when x0*v < 0.
    """
    if t <= 0:
        return x0
    if not duration > 0 or t >= duration:
        return 0

    v = 0 if x0 * v0 > 0 else v0
    t1Eff = duration
    if x0 * v < 0:
        tClamp = div(-3 * x0, v)
        if tClamp < t1Eff:
            t1Eff = tClamp

    if t >= t1Eff or not t1Eff > 0:
        return 0

    u = div(t, t1Eff)
    om = 1 - u
    return om * om * (x0 + (2 * x0 + v * t1Eff) * u)

# --- Internal zero-GC quaternion utilities ---
def readQuat(q, dst):
    if isinstance(q, list) or is_view(q):
        dst[0] = q[0]
        dst[1] = q[1]
        dst[2] = q[2]
        dst[3] = q[3]
    else:
        dst[0] = get(q, "x")
        dst[1] = get(q, "y")
        dst[2] = get(q, "z")
        dst[3] = get(q, "w")
    len_ = math.hypot(dst[0], dst[1], dst[2], dst[3])
    if len_ > EPS:
        inv = 1 / len_
        dst[0] *= inv
        dst[1] *= inv
        dst[2] *= inv
        dst[3] *= inv
    else:
        dst[0] = 0
        dst[1] = 0
        dst[2] = 0
        dst[3] = 1

def readVec3(v, dst=undefined):
    if not truthy(v):
        dst[0] = 0
        dst[1] = 0
        dst[2] = 0
        return
    if isinstance(v, list) or is_view(v):
        dst[0] = v[0]
        dst[1] = v[1]
        dst[2] = v[2]
    else:
        dst[0] = get(v, "x")
        dst[1] = get(v, "y")
        dst[2] = get(v, "z")

def quatMul(ax, ay, az, aw, bx, by, bz, bw, dst):
    dst[0] = aw * bx + ax * bw + ay * bz - az * by
    dst[1] = aw * by - ax * bz + ay * bw + az * bx
    dst[2] = aw * bz + ax * by - ay * bx + az * bw
    dst[3] = aw * bw - ax * bx - ay * by - az * bz

def writeQuat(qx, qy, qz, qw, out):
    len_ = math.hypot(qx, qy, qz, qw)
    inv = 1 / len_ if len_ > EPS else 1
    target = out or Obj(x=0, y=0, z=0, w=1)
    target.x = qx * inv
    target.y = qy * inv
    target.z = qz * inv
    target.w = qw * inv
    return target

def quatSlerpInto(ax, ay, az, aw, bx, by, bz, bw, u, out):
    dot = ax * bx + ay * by + az * bz + aw * bw
    tx = bx
    ty = by
    tz = bz
    tw = bw
    if dot < 0:
        dot = -dot
        tx = -tx
        ty = -ty
        tz = -tz
        tw = -tw
    if dot > 0.999995:
        return writeQuat(ax + (tx - ax) * u, ay + (ty - ay) * u, az + (tz - az) * u, aw + (tw - aw) * u, out)
    theta0 = math.acos(clamp(dot, -1, 1))
    sinTheta0 = math.sin(theta0)
    w0 = div(math.sin((1 - u) * theta0), sinTheta0)
    w1 = div(math.sin(u * theta0), sinTheta0)
    return writeQuat(w0 * ax + w1 * tx, w0 * ay + w1 * ty, w0 * az + w1 * tz, w0 * aw + w1 * tw, out)

def evalQuatInertialize(qSrcAtCut, wSrcAtCut, qDstAtCut, wDstAtCut, qDstNow, duration, t, out=undefined):
    """Axis-angle quaternion inertializer (Bollo 2018, seek-safe).

    Computes shortest-arc relative rotation q0 = qSrc(t_c) * qDst(t_c)^-1,
    projects relative angular velocity onto the axis n0, decays scalar angle theta(t)
    via overshoot-free quintic inertialization, and composes exp(0.5 * theta(t) * n0) * qDst(t).
    """
    if out is undefined:
        out = None
    readQuat(qDstNow, _qScratch2)
    if not duration > 0 or t >= duration:
        return writeQuat(_qScratch2[0], _qScratch2[1], _qScratch2[2], _qScratch2[3], out)

    readQuat(qSrcAtCut, _qScratch0)
    readQuat(qDstAtCut, _qScratch1)

    # q0 = qSrcAtCut * conj(qDstAtCut)
    quatMul(_qScratch0[0], _qScratch0[1], _qScratch0[2], _qScratch0[3], -_qScratch1[0], -_qScratch1[1], -_qScratch1[2],
        _qScratch1[3], _qScratch0)

    # Enforce shortest-arc double-cover hemisphere (w >= 0).
    if _qScratch0[3] < 0:
        _qScratch0[0] = -_qScratch0[0]
        _qScratch0[1] = -_qScratch0[1]
        _qScratch0[2] = -_qScratch0[2]
        _qScratch0[3] = -_qScratch0[3]

    sinHalf = math.hypot(_qScratch0[0], _qScratch0[1], _qScratch0[2])
    theta0 = 2 * math.atan2(sinHalf, _qScratch0[3])

    if theta0 < 1e-8 or sinHalf < 1e-8:
        return writeQuat(_qScratch2[0], _qScratch2[1], _qScratch2[2], _qScratch2[3], out)

    invSin = div(1, sinHalf)
    nx = _qScratch0[0] * invSin
    ny = _qScratch0[1] * invSin
    nz = _qScratch0[2] * invSin

    # Relative angular velocity projected onto rotation axis n0.
    readVec3(wSrcAtCut, _vScratch0)
    wx = _vScratch0[0]
    wy = _vScratch0[1]
    wz = _vScratch0[2]
    readVec3(wDstAtCut, _vScratch0)
    wx -= _vScratch0[0]
    wy -= _vScratch0[1]
    wz -= _vScratch0[2]
    omega0 = wx * nx + wy * ny + wz * nz

    theta = evalQuinticInertialize(theta0, omega0, duration, t)
    half = 0.5 * theta
    s = math.sin(half)
    c = math.cos(half)

    # q(t) = exp(0.5 * theta * n0) * qDstNow
    quatMul(nx * s, ny * s, nz * s, c, _qScratch2[0], _qScratch2[1], _qScratch2[2], _qScratch2[3], _qScratch1)

    return writeQuat(_qScratch1[0], _qScratch1[1], _qScratch1[2], _qScratch1[3], out)

def deadBlend(pSrcAtCut, vSrcAtCut, pDstAtT, duration, t, halfLife=undefined):
    """Daniel Holden Dead-Blending (scalar, 100% closed-form & seek-safe).
    Exponentially decays captured source velocity and minimum-jerk crossfades into destination.
    """
    if halfLife is undefined:
        halfLife = duration * 0.5
    if t <= 0:
        return pSrcAtCut
    if not duration > 0 or t >= duration:
        return pDstAtT

    h = max(1e-6, halfLife)
    lambda_ = LN2 / h
    extrapScale = (1 - math.exp(-lambda_ * t)) / lambda_
    pExtrap = pSrcAtCut + extrapScale * vSrcAtCut
    w = minJerk(div(t, duration))
    return pExtrap + (pDstAtT - pExtrap) * w

def deadBlendVec3(pSrcAtCut, vSrcAtCut, pDstAtT, duration, t, halfLife=undefined, out=None):
    """Holden Dead-Blending for 3D vectors (arrays [x,y,z] or {x,y,z})."""
    if halfLife is undefined:
        halfLife = duration * 0.5
    target = out or [0, 0, 0]
    readVec3(pSrcAtCut, _vScratch0)
    sx = _vScratch0[0]
    sy = _vScratch0[1]
    sz = _vScratch0[2]
    readVec3(pDstAtT, _vScratch0)
    dx = _vScratch0[0]
    dy = _vScratch0[1]
    dz = _vScratch0[2]

    if t <= 0:
        target[0] = sx
        target[1] = sy
        target[2] = sz
        return target
    if not duration > 0 or t >= duration:
        target[0] = dx
        target[1] = dy
        target[2] = dz
        return target

    readVec3(vSrcAtCut, _vScratch0)
    vx = _vScratch0[0]
    vy = _vScratch0[1]
    vz = _vScratch0[2]
    h = max(1e-6, halfLife)
    lambda_ = LN2 / h
    extrapScale = (1 - math.exp(-lambda_ * t)) / lambda_
    w = minJerk(div(t, duration))

    ex = sx + extrapScale * vx
    ey = sy + extrapScale * vy
    ez = sz + extrapScale * vz
    target[0] = ex + (dx - ex) * w
    target[1] = ey + (dy - ey) * w
    target[2] = ez + (dz - ez) * w
    return target

def deadBlendQuat(qSrcAtCut, wSrcAtCut, qDstAtT, duration, t, halfLife=undefined, out=None):
    """Holden Dead-Blending for 3D unit quaternions.
    Extrapolates source orientation with exponentially decaying angular velocity,
    then slerps into qDstAtT by C2 minimum-jerk weight.
    """
    if halfLife is undefined:
        halfLife = duration * 0.5
    readQuat(qSrcAtCut, _qScratch0)
    readQuat(qDstAtT, _qScratch2)

    if t <= 0:
        return writeQuat(_qScratch0[0], _qScratch0[1], _qScratch0[2], _qScratch0[3], out)
    if not duration > 0 or t >= duration:
        return writeQuat(_qScratch2[0], _qScratch2[1], _qScratch2[2], _qScratch2[3], out)

    readVec3(wSrcAtCut, _vScratch0)
    wMag = math.hypot(_vScratch0[0], _vScratch0[1], _vScratch0[2])
    if wMag > 1e-8:
        h = max(1e-6, halfLife)
        lambda_ = LN2 / h
        angle = (1 - math.exp(-lambda_ * t)) / lambda_ * wMag
        invW = 1 / wMag
        half = 0.5 * angle
        s = math.sin(half)
        c = math.cos(half)
        quatMul(_vScratch0[0] * invW * s, _vScratch0[1] * invW * s, _vScratch0[2] * invW * s, c, _qScratch0[0],
            _qScratch0[1], _qScratch0[2], _qScratch0[3], _qScratch1)
    else:
        _qScratch1[0] = _qScratch0[0]
        _qScratch1[1] = _qScratch0[1]
        _qScratch1[2] = _qScratch0[2]
        _qScratch1[3] = _qScratch0[3]

    w = minJerk(div(t, duration))
    return quatSlerpInto(_qScratch1[0], _qScratch1[1], _qScratch1[2], _qScratch1[3], _qScratch2[0], _qScratch2[1],
        _qScratch2[2], _qScratch2[3], w, out)


__all__ = ["LN2", "HOLDEN_HALFLIFE_K", "EXACT_CRITICAL_HALFLIFE_K", "clamp", "minJerk", "minJerkDeriv",
    "springParamsFromHalfLife", "springParamsFromFrequency", "evalExactSpringCritical", "evalExactSpringUnderdamped",
    "evalExactSpringOverdamped", "evalExactSpring", "evalExactSpringRamp", "evalEventSpring", "evalQuinticInertialize",
    "evalQuinticInertializeWithVel", "evalCubicInertialize", "evalQuatInertialize", "deadBlend", "deadBlendVec3",
    "deadBlendQuat"]
