# SPDX-License-Identifier: MIT
# Translated from src/characters/cloth_swing.js. Do not edit.
"""NEngine Dynamic Pendulum Cloth Swing (`clothSwing`)

Pure, seek-safe, zero-state secondary cloth dynamics driven by a time-sampled
pelvis path `path(tau)`. Reuses the closed-form Duhamel coupled pendulum
(`evalCoupledPendulum` in `src/kinematics/secondary.js`) at two garment depths
(mid-length and full hem) plus damped torsional yaw lag, aerodynamic stride-drag
modulated by vertical pelvis bob, and radial centrifugal flare during turns.

Coordinate convention (right-handed Y-up, character local frame):
  +Z = character forward (`fwd`), +X = character left (`lat`), +Y = up (`-g`).
  - `hemZ > 0`: hem swings forward (e.g. post-stop inertial overshoot)
  - `hemZ < 0`: hem trails backward (acceleration lag and forward air drag)
  - `hemX > 0`: hem swings left (+X_local); `hemX < 0`: hem swings right (-X_local)
  - `twist < 0`: hem lags behind a +yaw (left) turn; `twist > 0`: lags behind -yaw turn
  - `flare >= 0`: radial outward bell flare from turning centrifugal load or downward drop

Deterministic across forward, reverse, and shuffled frame orders with zero cross-frame
mutable state and zero per-frame allocations when `out` is supplied.
"""
import math
from ..js import (JsTypeError, Map, Obj, RangeError, at, default, div, fields, freeze_data, get, has_own, irange,
    iround, is_finite, is_number, is_object, is_view, length as js_length, nil, put, rem, set_length, text, truthy,
    undefined)
from ..kinematics.secondary import evalCoupledPendulum
from ..kinematics.springs import clamp
from ..library.softness import SOFTNESS_TABLE, bendingLength

PI = math.pi
TAU = math.pi * 2
GRAVITY = 9.81

# Calibrated cloth swing profiles.
#
# Lighter, lower-areal-mass weaves (`shirt`, `cotton`, `linen`, `silk`) experience stronger
# air-drag damping relative to their inertia and settle quickly after a stop. Heavier wools
# (`wool`, `jacket`, `overcoat`, `heavy_wool`, `velvet`, `drape`) carry higher momentum,
# rebound more noticeably, and settle measurably later.
CLOTH_SWING_FABRICS = freeze_data(Obj(shirt=freeze_data(Obj(key="shirt", defaultLength=0.38, damping=0.43,
    lengthScale=0.26, inertiaGain=0.56, dragCoeff=0.85, twistDamping=0.48, twistGain=0.80, flareGain=0.70,
    maxMidAngle=0.32, maxHemAngle=0.42, maxTwist=0.36, maxFlare=0.14)), cotton=freeze_data(Obj(key="cotton",
    defaultLength=0.40, damping=0.42, lengthScale=0.27, inertiaGain=0.58, dragCoeff=0.82, twistDamping=0.46,
    twistGain=0.82, flareGain=0.72, maxMidAngle=0.33, maxHemAngle=0.43, maxTwist=0.38, maxFlare=0.15)),
    linen=freeze_data(Obj(key="linen", defaultLength=0.44, damping=0.40, lengthScale=0.28, inertiaGain=0.60,
    dragCoeff=0.76, twistDamping=0.44, twistGain=0.86, flareGain=0.78, maxMidAngle=0.34, maxHemAngle=0.44,
    maxTwist=0.40, maxFlare=0.16)), wool=freeze_data(Obj(key="wool", defaultLength=0.52, damping=0.34, lengthScale=0.30,
    inertiaGain=0.64, dragCoeff=0.62, twistDamping=0.38, twistGain=0.96, flareGain=0.88, maxMidAngle=0.35,
    maxHemAngle=0.46, maxTwist=0.44, maxFlare=0.18)), jacket=freeze_data(Obj(key="jacket", defaultLength=0.52,
    damping=0.34, lengthScale=0.30, inertiaGain=0.64, dragCoeff=0.60, twistDamping=0.38, twistGain=0.94, flareGain=0.86,
    maxMidAngle=0.35, maxHemAngle=0.46, maxTwist=0.44, maxFlare=0.18)), overcoat=freeze_data(Obj(key="overcoat",
    defaultLength=0.70, damping=0.26, lengthScale=0.32, inertiaGain=0.72, dragCoeff=0.48, twistDamping=0.29,
    twistGain=1.10, flareGain=1.00, maxMidAngle=0.36, maxHemAngle=0.50, maxTwist=0.48, maxFlare=0.20)),
    heavy_wool=freeze_data(Obj(key="heavy_wool", defaultLength=0.72, damping=0.25, lengthScale=0.33, inertiaGain=0.74,
    dragCoeff=0.46, twistDamping=0.28, twistGain=1.12, flareGain=1.02, maxMidAngle=0.36, maxHemAngle=0.50,
    maxTwist=0.48, maxFlare=0.20)), silk=freeze_data(Obj(key="silk", defaultLength=0.56, damping=0.41, lengthScale=0.25,
    inertiaGain=0.58, dragCoeff=1.05, twistDamping=0.42, twistGain=1.08, flareGain=1.18, maxMidAngle=0.38,
    maxHemAngle=0.50, maxTwist=0.48, maxFlare=0.22)), velvet=freeze_data(Obj(key="velvet", defaultLength=0.66,
    damping=0.29, lengthScale=0.31, inertiaGain=0.68, dragCoeff=0.54, twistDamping=0.32, twistGain=1.04, flareGain=0.96,
    maxMidAngle=0.36, maxHemAngle=0.48, maxTwist=0.46, maxFlare=0.19)), drape=freeze_data(Obj(key="drape",
    defaultLength=0.68, damping=0.28, lengthScale=0.31, inertiaGain=0.70, dragCoeff=0.56, twistDamping=0.31,
    twistGain=1.06, flareGain=1.00, maxMidAngle=0.36, maxHemAngle=0.48, maxTwist=0.46, maxFlare=0.20))))

FABRIC_ALIASES = freeze_data(Obj(woollenTweedHeavyOvercoatCloth="overcoat", heavyWool="heavy_wool",
    heavyOvercoat="overcoat", skirt="wool", waistcoat="jacket", woolCloth="wool", wool_cloth="wool", silkChiffon="silk",
    cottonSingleJersey="shirt", cottonTwill="jacket", woolSweaterKnit="wool", denim="overcoat",
    heavyDraperyBlackoutCurtain="drape", sheerCurtain="silk"))

# Ephemeral module-level scratch containers — overwritten completely on every evaluation,
# never retaining cross-frame state.
_rawSample = Obj(x=0, y=0, z=0, yaw=0, pos=[0, 0, 0])
_sPrev = Obj(x=0, y=0, z=0, yaw=0)
_sNow = Obj(x=0, y=0, z=0, yaw=0)
_sNext = Obj(x=0, y=0, z=0, yaw=0)
_pelvisOut = Obj(x=0, y=0, z=0, yaw=0, vx=0, vy=0, vz=0, ax=0, ay=0, az=0, velFwd=0, velLat=0, accFwd=0, accLat=0,
    accUp=0, yawRate=0, yawAccel=0, speed=0, centripetalLat=0)
_sampleOpts = Obj(dt=1 / 60)
_midPend = Obj(thetaX=0, thetaZ=0, rawThetaX=0, rawThetaZ=0, omegaN=0, omegaD=0, windowSec=0)
_hemPend = Obj(thetaX=0, thetaZ=0, rawThetaX=0, rawThetaZ=0, omegaN=0, omegaD=0, windowSec=0)
_pendOpts = Obj(length=0.5, damping=0.4, gravity=GRAVITY, taps=28, maxAngle=0.5, dtAccel=1 / 60, windowDecay=4.2,
    method="ibp")
_derivedProfile = Obj(key="wool", defaultLength=0.52, damping=0.40, lengthScale=0.88, inertiaGain=1.05, dragCoeff=0.62,
    twistDamping=0.42, twistGain=0.98, flareGain=0.92, maxMidAngle=0.36, maxHemAngle=0.48, maxTwist=0.44, maxFlare=0.20)

_figureSwingSpecs = Map()
_windHeading = [0, 0, 0]
_specScratch = Obj(fabric="wool", length=0.52)
_figSwingOpts = Obj(fabric="wool", length=0.52, gravity=GRAVITY, dt=1 / 60, taps=undefined, windowDecay=4.2,
    dragScale=1, swingScale=1, wind=None)

_activePath = None

def wrapAngle(rad):
    a = rem(rad + PI, TAU)
    if a < 0:
        a += TAU
    return a - PI

def readPelvisSample(sample, out):
    """Extracts world-space `{ x, y, z, yaw }` from any pelvis path sample shape:
    - `{ x, y, z, yaw }`
    - `{ pos: [x, y, z] | { x, y, z }, yaw }`
    - Full NEngine pose `{ root: { x, y, z, yaw }, hips: { dx, dy, dz, yaw } }`
    - Numeric 3-tuple `[x, y, z]` / TypedArray
    """
    if not truthy(sample):
        out.x = 0
        out.y = 0
        out.z = 0
        out.yaw = 0
        return out
    if isinstance(sample, list) or is_view(sample):
        out.x = at(sample, 0) or 0
        out.y = at(sample, 1) or 0
        out.z = at(sample, 2) or 0
        out.yaw = 0
        return out
    if truthy(get(sample, "root")) and is_object(get(sample, "root")):
        r = get(sample, "root")
        h = get(sample, "hips")
        ry = r.yaw if is_finite(r.yaw) else 0
        rx = r.x if truthy(r.x) else 0
        ryy = r.y if truthy(r.y) else 0
        rz = r.z if truthy(r.z) else 0
        if h:
            dx = h.dx or 0
            dy = h.dy or 0
            dz = h.dz or 0
            cs = math.cos(ry)
            sn = math.sin(ry)
            out.x = rx + dx * cs + dz * sn
            out.y = ryy + dy
            out.z = rz - dx * sn + dz * cs
            out.yaw = ry + (h.yaw or 0)
        else:
            out.x = rx
            out.y = ryy
            out.z = rz
            out.yaw = ry
        return out
    if truthy(get(sample, "pos")):
        p = get(sample, "pos")
        if isinstance(p, list) or is_view(p):
            out.x = at(p, 0) or 0
            out.y = at(p, 1) or 0
            out.z = at(p, 2) or 0
        else:
            out.x = get(p, "x") if truthy(get(p, "x")) else 0
            out.y = get(p, "y") if truthy(get(p, "y")) else 0
            out.z = get(p, "z") if truthy(get(p, "z")) else 0
        out.yaw = get(sample, "yaw") if is_finite(get(sample, "yaw")) else 0
        return out
    out.x = get(sample, "x") if truthy(get(sample, "x")) else 0
    out.y = get(sample, "y") if truthy(get(sample, "y")) else 0
    out.z = get(sample, "z") if truthy(get(sample, "z")) else 0
    out.yaw = get(sample, "yaw") if is_finite(get(sample, "yaw")) else 0
    return out

def evalPathInto(path, tau, out):
    _rawSample.x = 0
    _rawSample.y = 0
    _rawSample.z = 0
    _rawSample.yaw = 0
    put(_rawSample.pos, 0, 0)
    put(_rawSample.pos, 1, 0)
    put(_rawSample.pos, 2, 0)
    s = path(tau, _rawSample)
    return readPelvisSample(s, out)

# Re-entrant zero-alloc adapter passed to `evalCoupledPendulum` in `src/kinematics/secondary.js`.
def activePosAdapter(tau=undefined, scratch=undefined, *_):
    s = evalPathInto(_activePath, tau, _sPrev)
    if scratch:
        scratch.x = s.x
        scratch.y = s.y
        scratch.z = s.z
        return scratch
    return Obj(x=s.x, y=s.y, z=s.z)

def resolveClothFabric(fabric=undefined):
    """Resolves a cloth swing fabric profile by name, alias, softness-table cloth name,
    or inline override object. Throws `RangeError` for unknown string fabric names.
    """
    if fabric is undefined:
        fabric = "wool"
    if nil(fabric):
        return CLOTH_SWING_FABRICS.wool
    if is_object(fabric):
        base = resolveClothFabric(get(fabric, "base")) if isinstance(get(fabric, "base"),
            str) else CLOTH_SWING_FABRICS[get(fabric, "key")] if isinstance(get(fabric, "key"),
            str) and has_own(CLOTH_SWING_FABRICS, get(fabric, "key")) else CLOTH_SWING_FABRICS.wool
        _derivedProfile.key = get(fabric, "key") or base.key
        _derivedProfile.defaultLength = base.defaultLength if nil(get(fabric, "defaultLength")) else get(fabric,
            "defaultLength")
        _derivedProfile.damping = clamp(base.damping if nil(get(fabric, "damping")) else get(fabric, "damping"), 0.08,
            0.95)
        _derivedProfile.lengthScale = clamp(base.lengthScale if nil(get(fabric, "lengthScale")) else get(fabric,
            "lengthScale"), 0.4, 2.0)
        _derivedProfile.inertiaGain = clamp(base.inertiaGain if nil(get(fabric, "inertiaGain")) else get(fabric,
            "inertiaGain"), 0.2, 2.5)
        _derivedProfile.dragCoeff = clamp(base.dragCoeff if nil(get(fabric, "dragCoeff")) else get(fabric, "dragCoeff"),
            0, 2.5)
        _derivedProfile.twistDamping = clamp(base.twistDamping if nil(get(fabric, "twistDamping")) else get(fabric,
            "twistDamping"), 0.08, 0.95)
        _derivedProfile.twistGain = clamp(base.twistGain if nil(get(fabric, "twistGain")) else get(fabric, "twistGain"),
            0, 2.5)
        _derivedProfile.flareGain = clamp(base.flareGain if nil(get(fabric, "flareGain")) else get(fabric, "flareGain"),
            0, 2.5)
        _derivedProfile.maxMidAngle = clamp(base.maxMidAngle if nil(get(fabric, "maxMidAngle")) else get(fabric,
            "maxMidAngle"), 0.05, 0.65)
        _derivedProfile.maxHemAngle = clamp(base.maxHemAngle if nil(get(fabric, "maxHemAngle")) else get(fabric,
            "maxHemAngle"), 0.05, 0.75)
        _derivedProfile.maxTwist = clamp(base.maxTwist if nil(get(fabric, "maxTwist")) else get(fabric, "maxTwist"),
            0.05, 0.70)
        _derivedProfile.maxFlare = clamp(base.maxFlare if nil(get(fabric, "maxFlare")) else get(fabric, "maxFlare"), 0,
            0.35)
        return _derivedProfile
    if not isinstance(fabric, str) or len(fabric) == 0:
        raise RangeError(f"clothSwing: fabric must be a profile name or object (got {fabric})")
    if has_own(CLOTH_SWING_FABRICS, fabric):
        return CLOTH_SWING_FABRICS[fabric]
    if has_own(FABRIC_ALIASES, fabric):
        return at(CLOTH_SWING_FABRICS, FABRIC_ALIASES[fabric])
    # Derive from NEngine's physical softness table when given a valid cloth entry.
    if has_own(SOFTNESS_TABLE, fabric):
        c = bendingLength(fabric)
        row = at(SOFTNESS_TABLE, fabric)
        areaMass = get(get(row, "areaMass"), "value")
        if c is not None and is_number(areaMass) and areaMass > 0:
            # Higher areal density (kg/m^2) lowers air-drag damping ratio and raises inertial persistence.
            massNorm = clamp((areaMass - 0.08) / 0.32, 0, 1)
            _derivedProfile.key = fabric
            _derivedProfile.defaultLength = 0.42 + 0.28 * massNorm
            _derivedProfile.damping = 0.43 - 0.18 * massNorm
            _derivedProfile.lengthScale = 0.26 + 0.07 * massNorm
            _derivedProfile.inertiaGain = 0.56 + 0.18 * massNorm
            _derivedProfile.dragCoeff = 0.88 - 0.42 * massNorm
            _derivedProfile.twistDamping = 0.47 - 0.19 * massNorm
            _derivedProfile.twistGain = 0.82 + 0.30 * massNorm
            _derivedProfile.flareGain = 1.05 - 0.18 * clamp(c / 0.03, 0, 1)
            _derivedProfile.maxMidAngle = 0.35
            _derivedProfile.maxHemAngle = 0.46
            _derivedProfile.maxTwist = 0.44
            _derivedProfile.maxFlare = 0.19
            return _derivedProfile
    raise RangeError(f"clothSwing: unknown fabric \"{fabric}\"")

def samplePelvisMotion(path, t, opts=None, out=None):
    """Pure central-difference pelvis kinematics sampler at time `t`.

    Returns position, world velocity/acceleration, character-local forward/lateral
    velocity & acceleration, yaw rate/acceleration, horizontal speed, and lateral
    centripetal acceleration (`velFwd * yawRate`). Zero allocations when `out` is passed.

    @param {function(number, object=): object} path - Pelvis sampler `path(tau, scratch)`
    @param {number} t - Evaluation time (s)
    @param {object} [opts]
    @param {number} [opts.dt=1/60] - Finite-difference step (s)
    @param {object} [out] - Optional reusable output object
    """
    if not callable(path):
        raise JsTypeError("samplePelvisMotion: path must be a function(tau)")
    dt = max(1e-4, default(get(opts, "dt"), 1 / 60))
    inv2Dt = 0.5 / dt
    invDt2 = 1 / (dt * dt)

    evalPathInto(path, t - dt, _sPrev)
    evalPathInto(path, t, _sNow)
    evalPathInto(path, t + dt, _sNext)

    vx = (_sNext.x - _sPrev.x) * inv2Dt
    vy = (_sNext.y - _sPrev.y) * inv2Dt
    vz = (_sNext.z - _sPrev.z) * inv2Dt

    ax = (_sNext.x - 2 * _sNow.x + _sPrev.x) * invDt2
    ay = (_sNext.y - 2 * _sNow.y + _sPrev.y) * invDt2
    az = (_sNext.z - 2 * _sNow.z + _sPrev.z) * invDt2

    dyPrev = wrapAngle(_sNow.yaw - _sPrev.yaw)
    dyNext = wrapAngle(_sNext.yaw - _sNow.yaw)
    yawRate = (dyNext + dyPrev) * inv2Dt
    yawAccel = (dyNext - dyPrev) * invDt2

    yaw = _sNow.yaw
    sn = math.sin(yaw)
    cs = math.cos(yaw)

    # Character-local +Z (forward) = (sin(yaw), cos(yaw)), +X (left) = (cos(yaw), -sin(yaw)).
    velFwd = vx * sn + vz * cs
    velLat = vx * cs - vz * sn
    accFwd = ax * sn + az * cs
    accLat = ax * cs - az * sn
    speed = math.hypot(vx, vz)

    target = out or Obj(x=0, y=0, z=0, yaw=0, vx=0, vy=0, vz=0, ax=0, ay=0, az=0, velFwd=0, velLat=0, accFwd=0,
        accLat=0, accUp=0, yawRate=0, yawAccel=0, speed=0, centripetalLat=0)
    target.x = _sNow.x
    target.y = _sNow.y
    target.z = _sNow.z
    target.yaw = yaw
    target.vx = vx
    target.vy = vy
    target.vz = vz
    target.ax = ax
    target.ay = ay
    target.az = az
    target.velFwd = velFwd
    target.velLat = velLat
    target.accFwd = accFwd
    target.accLat = accLat
    target.accUp = ay
    target.yawRate = yawRate
    target.yawAccel = yawAccel
    target.speed = speed
    target.centripetalLat = velFwd * yawRate
    return target

def evalTorsionalPendulum(path, t, yawNow, wn, zeta, taps, windowDecay):
    """Damped torsional pendulum response to yaw angular acceleration via exact 2-moment-corrected
    integration-by-parts quadrature over unwrapped yaw history. Zero on stationary and constant
    angular velocity paths; lags turn onset and overshoots/settles on turn stop.
    """
    wd = wn * math.sqrt(max(1e-8, 1 - zeta * zeta))
    decayRate = max(1e-4, zeta * wn)
    windowSec = windowDecay / decayRate
    dTau = div(windowSec, taps)

    c0 = 2 * zeta * wn
    c1 = div(wn * wn * (1 - 2 * zeta * zeta), wd)

    wSum = 0
    wtSum = 0
    tSum = 0
    ttSum = 0
    for k in irange(taps):
        tau = (k + 0.5) * dTau
        e = math.exp(-zeta * wn * tau)
        h2 = -e * (c0 * math.cos(wd * tau) + c1 * math.sin(wd * tau))
        w = h2 * dTau
        wSum += w
        wtSum += w * tau
        tSum += tau
        ttSum += tau * tau

    r0 = -1 - wSum
    r1 = -wtSum
    det = taps * ttSum - tSum * tSum
    corrA = (r0 * ttSum - r1 * tSum) / det if det > 1e-12 else div(r0, taps)
    corrB = (taps * r1 - tSum * r0) / det if det > 1e-12 else 0

    # Walk backward tap-by-tap so multi-revolution turns unwrap continuously without +-pi jumps.
    prevYaw = yawNow
    relYaw = 0
    conv = 0
    for k in irange(taps):
        tau = (k + 0.5) * dTau
        e = math.exp(-zeta * wn * tau)
        h2 = -e * (c0 * math.cos(wd * tau) + c1 * math.sin(wd * tau))
        w = h2 * dTau + corrA + corrB * tau
        evalPathInto(path, t - tau, _sPrev)
        relYaw += wrapAngle(_sPrev.yaw - prevYaw)
        prevYaw = _sPrev.yaw
        conv += w * relYaw
    # Positive yaw acceleration (+yaw'') makes cloth lag in -yaw direction.
    return -conv

def clothSwing(path, opts=None, t=0, out=None):
    """Evaluates multi-point dynamic cloth swing for a garment at time `t` from a pelvis path `path(tau)`.

    Uses `evalCoupledPendulum()` at half-length (`midX, midZ`) and full-length (`hemX, hemZ`) so
    the hem trails the upper garment in phase, oscillates at step cadence during walks, whips
    outward on curved turns, and carries forward / rebounds / settles after abrupt stops.

    @param {function(number, object=): object} path - Pelvis sampler `path(tau, scratch)`
    @param {object} [opts]
    @param {string|object} [opts.fabric='wool'] - Fabric profile key, softness cloth name, or custom params
    @param {number} [opts.length] - Hanging garment drop length (m); defaults to fabric's typical drop
    @param {number} [opts.gravity=9.81] - Gravitational acceleration (m/s^2)
    @param {number} [opts.dt=1/60] - Finite-difference step for pelvis motion sampling (s)
    @param {number} [opts.taps] - Quadrature tap count override for pendulum integration
    @param {number} [opts.windowDecay=4.2] - Exponential memory window cutoff
    @param {number} [opts.dragScale=1] - Optional multiplier on aerodynamic stride drag
    @param {object} [opts.wind] - Scene WindField, sampled in stage metres and seconds
    @param {number} [opts.swingScale=1] - Optional multiplier on overall dynamic swing amplitude
    @param {number} t - Evaluation time in seconds
    @param {object} [out] - Optional reusable output object for zero-GC evaluation
    @returns {object} Dynamic cloth swing descriptor accepted directly by `pose.garmentLag`
    """
    global _activePath
    if not callable(path):
        raise JsTypeError("clothSwing: path must be a function(tau)")
    if not is_number(t) or not is_finite(t):
        raise RangeError(f"clothSwing: time t must be finite (got {text(t)})")

    o = opts or Obj()
    prof = resolveClothFabric(default(o.fabric, "wool"))
    length = max(0.10, prof.defaultLength if nil(js_length(o)) else js_length(o))
    gravity = max(0.5, default(o.gravity, GRAVITY))
    dt = max(1e-4, default(o.dt, 1 / 60))
    windowDecay = max(2.5, default(o.windowDecay, 4.2))
    dragScale = default(o.dragScale, 1)
    swingScale = default(o.swingScale, 1)

    # 1. Sample instantaneous pelvis kinematics at t.
    _sampleOpts.dt = dt
    kin = samplePelvisMotion(path, t, _sampleOpts, _pelvisOut)
    sn = math.sin(kin.yaw)
    cs = math.cos(kin.yaw)

    # 2. Two-point coupled Duhamel pendulums (mid-length & full hem) via `evalCoupledPendulum`.
    effHemLen = max(0.08, length * prof.lengthScale)
    effMidLen = max(0.05, effHemLen * 0.55)
    hemDamp = clamp(prof.damping, 0.08, 0.95)
    midDamp = clamp(prof.damping * 1.18, 0.10, 0.95)

    hemWn = math.sqrt(gravity / effHemLen)
    hemWin = windowDecay / max(1e-4, hemDamp * hemWn)
    autoHemTaps = clamp(math.ceil(hemWin / 0.065), 20, 36)
    hemTaps = max(12, iround(o.taps)) if o.taps else autoHemTaps
    midTaps = max(10, iround(o.taps * 0.75)) if o.taps else clamp(iround(hemTaps * 0.75), 16, 30)

    prevActive = _activePath
    _activePath = path
    try:
        # Full-length hem pendulum.
        set_length(_pendOpts, effHemLen)
        _pendOpts.damping = hemDamp
        _pendOpts.gravity = gravity
        _pendOpts.taps = hemTaps
        _pendOpts.maxAngle = prof.maxHemAngle * 1.35
        _pendOpts.dtAccel = dt
        _pendOpts.windowDecay = windowDecay
        _pendOpts.method = "ibp"
        evalCoupledPendulum(activePosAdapter, t, _pendOpts, _hemPend)

        # Half-length mid-garment pendulum (faster natural frequency, leads hem in phase).
        set_length(_pendOpts, effMidLen)
        _pendOpts.damping = midDamp
        _pendOpts.taps = midTaps
        _pendOpts.maxAngle = prof.maxMidAngle * 1.35
        evalCoupledPendulum(activePosAdapter, t, _pendOpts, _midPend)
    finally:
        _activePath = prevActive

    # Convert world-space pendulum angles into character-local horizontal lean components.
    # In Y-up right-handed coordinates: worldLeanX = +thetaZ, worldLeanZ = -thetaX.
    gain = prof.inertiaGain * swingScale
    wMidX = _midPend.thetaZ * gain
    wMidZ = -_midPend.thetaX * gain
    wHemX = _hemPend.thetaZ * gain
    wHemZ = -_hemPend.thetaX * gain

    pendMidZ = wMidX * sn + wMidZ * cs
    pendMidX = wMidX * cs - wMidZ * sn
    pendHemZ = wHemX * sn + wHemZ * cs
    pendHemX = wHemX * cs - wHemZ * sn

    # 3. Aerodynamic drag modulated by step-cadence vertical pelvis acceleration (`g + accUp`).
    gEff = max(3.5, gravity + clamp(kin.accUp, -5.0, 5.0))
    dragNorm = prof.dragCoeff * dragScale * swingScale / gEff
    hemFwd = kin.velFwd
    hemLat = kin.velLat
    midFwd = hemFwd
    midLat = hemLat
    hemSpeed = kin.speed
    midSpeed = kin.speed
    wind = o.wind
    if not nil(wind):
        if not get(wind, "isWindField"):
            raise JsTypeError("clothSwing: expected a scene WindField")
        # Relative velocity follows Keckeisen et al. (2004). Each pendulum
        # filters the gust separately.
        wind.heading(t, _windHeading)
        fwd = _windHeading[0] * sn + _windHeading[2] * cs
        lat = _windHeading[0] * cs - _windHeading[2] * sn
        mean = wind.mean(kin.y, t)
        hem = mean + wind.respond(kin.x, kin.y, kin.z, t, hemWn / TAU, hemDamp)
        mid = mean + wind.respond(kin.x, kin.y, kin.z, t, math.sqrt(gravity / effMidLen) / TAU, midDamp)
        if hem or mid:
            hemFwd -= hem * fwd
            hemLat -= hem * lat
            midFwd -= mid * fwd
            midLat -= mid * lat
            hemSpeed = math.hypot(hemFwd, hemLat)
            midSpeed = math.hypot(midFwd, midLat)
    dragHemZ = -dragNorm * hemFwd * min(2.6, hemSpeed)
    dragHemX = -dragNorm * hemLat * min(2.6, hemSpeed)
    dragMidZ = -dragNorm * midFwd * min(2.6, midSpeed) * 0.45
    dragMidX = -dragNorm * midLat * min(2.6, midSpeed) * 0.45

    # 4. Axial torsional lag & overshoot on turns (inertial yaw pendulum + rotational air drag).
    twistTaps = clamp(iround(midTaps * 0.65), 12, 20)
    twistWn = math.sqrt(gravity / effHemLen) * 1.15
    twistInertial = evalTorsionalPendulum(path, t, kin.yaw, twistWn, clamp(prof.twistDamping, 0.12, 0.92), twistTaps,
        windowDecay)
    twistDrag = -0.14 * math.tanh(kin.yawRate / 2.2)
    rawTwist = (twistInertial * 0.62 + twistDrag) * prof.twistGain * swingScale
    twist = prof.maxTwist * math.tanh(div(rawTwist, prof.maxTwist))

    # 5. Radial centrifugal bell flare during turns + downward vertical-velocity billow.
    turnCentrifugal = kin.yawRate * kin.yawRate * 0.055
    dropBillow = max(0, -kin.vy) * 0.12
    rawFlare = (turnCentrifugal + dropBillow) * prof.flareGain * swingScale
    flare = prof.maxFlare * math.tanh(rawFlare / max(1e-4, prof.maxFlare))

    # Smooth saturation keeps gravity tilt physical under extreme impulses.
    midX = prof.maxMidAngle * math.tanh(div(pendMidX * 0.65 + dragMidX, prof.maxMidAngle))
    midZ = prof.maxMidAngle * math.tanh(div(pendMidZ * 0.65 + dragMidZ, prof.maxMidAngle))
    hemX = prof.maxHemAngle * math.tanh(div(pendHemX + dragHemX, prof.maxHemAngle))
    hemZ = prof.maxHemAngle * math.tanh(div(pendHemZ + dragHemZ, prof.maxHemAngle))

    target = out or Obj(kind="clothSwing", fabric=prof.key, length=length, midX=0, midZ=0, hemX=0, hemZ=0, twist=0,
        flare=0, turnRate=0, speed=0, trailPitch=0, lateralWhip=0)

    target.kind = "clothSwing"
    target.fabric = prof.key
    set_length(target, length)
    target.midX = midX
    target.midZ = midZ
    target.hemX = hemX
    target.hemZ = hemZ
    target.twist = twist
    target.flare = flare
    target.turnRate = kin.yawRate
    target.speed = kin.speed
    # Populate legacy summary channels for pose caches and panel-garment fallback readers.
    target.trailPitch = clamp(-hemZ, -0.55, 0.55)
    target.lateralWhip = clamp(twist + 0.5 * hemX, -0.55, 0.55)
    return target

def registerGarmentSwingSpec(figure, opts=undefined):
    """Registers the hanging garment's physical fabric key and drop length for a figure
    (called automatically by `createBodySurface()` in `hanging_cloth.js`).
    """
    fabric, length = fields(opts, fabric="wool", length=0.52)
    if not figure or not is_object(figure):
        return
    _figureSwingSpecs.set(figure, freeze_data(Obj(fabric=fabric, length=max(0.10,
        length if is_finite(length) else 0.52))))

def figureClothSpec(figure, out=None):
    """Resolves `{ fabric, length }` for a figure from its registered continuous garment cut,
    or falls back cleanly from panel-figure cues (`panels.tailL`, `panels.coatFrontL`, `scale`).
    Zero allocations when `out` is provided.
    """
    target = out or Obj(fabric="wool", length=0.52)
    recorded = _figureSwingSpecs.get(figure) if figure and is_object(figure) else None
    if recorded:
        target.fabric = recorded.fabric
        set_length(target, js_length(recorded))
        return target
    scale = max(0.4, default(get(get(figure, "dims"), "scale") if nil(got := get(figure, "scale")) else got, 1))
    if get(get(figure, "panels"), "tailL"):
        target.fabric = "overcoat"
        set_length(target, 0.70 * scale)
    elif get(get(figure, "panels"), "coatFrontL") or get(get(figure, "panels"), "apronFront"):
        target.fabric = "jacket"
        set_length(target, 0.52 * scale)
    else:
        target.fabric = "shirt"
        set_length(target, 0.38 * scale)
    return target

def clothSwingForFigure(figure, path, t=undefined, opts=None, out=undefined):
    """Evaluates `clothSwing()` using the figure's actual dressed garment fabric & drop length.
    Accepts optional overrides in `opts` (`dt`, `dragScale`, `swingScale`, `gravity`, `taps`,
    `windowDecay`, `fabric`, `length`, `wind`) and writes into `out` when provided (zero GC).
    Defaults to figure.garments.wind. Pass wind: null to shelter this motion.
    """
    if t is undefined:
        t = 0
    if out is undefined:
        out = None
    spec = figureClothSpec(figure, _specScratch)
    _figSwingOpts.fabric = spec.fabric if nil(got := get(opts, "fabric")) else got
    set_length(_figSwingOpts, js_length(spec) if nil(got_2 := undefined if nil(opts) else js_length(opts)) else got_2)
    _figSwingOpts.gravity = default(get(opts, "gravity"), GRAVITY)
    _figSwingOpts.dt = default(get(opts, "dt"), 1 / 60)
    _figSwingOpts.taps = get(opts, "taps")
    _figSwingOpts.windowDecay = default(get(opts, "windowDecay"), 4.2)
    _figSwingOpts.dragScale = default(get(opts, "dragScale"), 1)
    _figSwingOpts.swingScale = default(get(opts, "swingScale"), 1)
    _figSwingOpts.wind = get(get(figure, "garments"), "wind") if get(opts, "wind") is undefined else opts.wind
    return clothSwing(path, _figSwingOpts, t, out)

def isClothSwing(lag):
    """True when `lag` carries full dynamic `clothSwing()` channels."""
    return bool(lag and is_object(lag) and lag.kind == "clothSwing")

def createGarmentLagBuffer():
    """Allocates a reusable garmentLag buffer carrying all dynamic `clothSwing()` + legacy channels."""
    return Obj(kind=None, fabric=None, length=0, midX=0, midZ=0, hemX=0, hemZ=0, twist=0, flare=0, turnRate=0, speed=0,
        trailPitch=0, lateralWhip=0)

def finite0(v):
    return v if is_number(v) and is_finite(v) else 0

def copyGarmentLag(out, src):
    """Copies every dynamic or legacy field from `src` into `out` (returns `null` when `!src`).
    Allocates nothing when `out` is supplied.
    """
    if not src or not is_object(src):
        return None
    dst = out or createGarmentLagBuffer()
    if get(src, "kind") == "clothSwing":
        dst.kind = "clothSwing"
        dst.fabric = get(src, "fabric") if isinstance(get(src, "fabric"), str) else "wool"
        set_length(dst, max(0, finite0(js_length(src))))
        dst.midX = finite0(get(src, "midX"))
        dst.midZ = finite0(get(src, "midZ"))
        dst.hemX = finite0(get(src, "hemX"))
        dst.hemZ = finite0(get(src, "hemZ"))
        dst.twist = finite0(get(src, "twist"))
        dst.flare = max(0, finite0(get(src, "flare")))
        dst.turnRate = finite0(get(src, "turnRate"))
        dst.speed = max(0, finite0(get(src, "speed")))
        dst.trailPitch = get(src, "trailPitch") if is_finite(get(src, "trailPitch")) else clamp(-dst.hemZ, -0.55, 0.55)
        dst.lateralWhip = get(src, "lateralWhip") if is_finite(get(src, "lateralWhip")) else clamp(dst.twist + 0.5
            * dst.hemX, -0.55, 0.55)
    else:
        dst.kind = None
        dst.fabric = None
        set_length(dst, 0)
        dst.midX = 0
        dst.midZ = 0
        dst.hemX = 0
        dst.hemZ = 0
        dst.twist = 0
        dst.flare = 0
        dst.turnRate = 0
        dst.speed = 0
        dst.trailPitch = finite0(get(src, "trailPitch"))
        dst.lateralWhip = finite0(get(src, "lateralWhip"))
    return dst

# Extracts an equivalent dynamic scalar for a channel from either a `clothSwing`, legacy, or null lag.
def lagChan(lag, field):
    if not lag:
        return 0
    if lag.kind == "clothSwing":
        return finite0(lag[field])
    if field == "trailPitch":
        return finite0(lag.trailPitch)
    if field == "lateralWhip":
        return finite0(lag.lateralWhip)
    if field == "hemZ":
        return -0.3 * finite0(lag.trailPitch)
    if field == "midZ":
        return -0.15 * finite0(lag.trailPitch)
    if field == "twist":
        return 0.8 * finite0(lag.lateralWhip)
    return 0

def blendGarmentLag(a, b, u, out=None):
    """Smoothly interpolates two `garmentLag` objects at progress `u in [0, 1]`.
    Preserves full `kind: 'clothSwing'` dynamics whenever either endpoint carries dynamic swing,
    so swing never drops to zero or snaps across a transition blend boundary.
    """
    if not a and not b:
        return None
    w = clamp(u, 0, 1)
    dst = out or createGarmentLagBuffer()
    aSw = isClothSwing(a)
    bSw = isClothSwing(b)
    if not aSw and not bSw:
        dst.kind = None
        dst.fabric = None
        set_length(dst, 0)
        dst.midX = 0
        dst.midZ = 0
        dst.hemX = 0
        dst.hemZ = 0
        dst.twist = 0
        dst.flare = 0
        dst.turnRate = 0
        dst.speed = 0
        dst.trailPitch = finite0(get(a, "trailPitch")) * (1 - w) + finite0(get(b, "trailPitch")) * w
        dst.lateralWhip = finite0(get(a, "lateralWhip")) * (1 - w) + finite0(get(b, "lateralWhip")) * w
        return dst
    omt = 1 - w
    dst.kind = "clothSwing"
    dst.fabric = (a.fabric if w < 0.5 else b.fabric) if aSw and bSw else b.fabric if bSw else a.fabric
    lenA = finite0(js_length(a)) if aSw else 0
    lenB = finite0(js_length(b)) if bSw else 0
    set_length(dst, lenA * omt + lenB * w if lenA > 0 and lenB > 0 else lenB if lenB > 0 else lenA)
    dst.midX = lagChan(a, "midX") * omt + lagChan(b, "midX") * w
    dst.midZ = lagChan(a, "midZ") * omt + lagChan(b, "midZ") * w
    dst.hemX = lagChan(a, "hemX") * omt + lagChan(b, "hemX") * w
    dst.hemZ = lagChan(a, "hemZ") * omt + lagChan(b, "hemZ") * w
    dst.twist = lagChan(a, "twist") * omt + lagChan(b, "twist") * w
    dst.flare = max(0, lagChan(a, "flare") * omt + lagChan(b, "flare") * w)
    dst.turnRate = lagChan(a, "turnRate") * omt + lagChan(b, "turnRate") * w
    dst.speed = max(0, lagChan(a, "speed") * omt + lagChan(b, "speed") * w)
    dst.trailPitch = clamp(-dst.hemZ, -0.55, 0.55)
    dst.lateralWhip = clamp(dst.twist + 0.5 * dst.hemX, -0.55, 0.55)
    return dst

def inertializeGarmentLag(dstNow, srcCut, srcPrev, dstCut, dstNext, sc, dur, out=None):
    """Inertializes `garmentLag` across a cut boundary using caller-supplied scalar inertializer
    `sc(dstNow, srcCut, srcPrev, dstCut, dstNext, dur)` so dynamic cloth momentum decays smoothly
    into the next movement without snapping to zero.
    """
    if not srcCut and not dstNow and not dstCut:
        return None
    dst = out or createGarmentLagBuffer()
    anySwing = isClothSwing(srcCut) or isClothSwing(dstNow) or isClothSwing(dstCut)
    if not anySwing:
        dst.kind = None
        dst.fabric = None
        set_length(dst, 0)
        dst.midX = 0
        dst.midZ = 0
        dst.hemX = 0
        dst.hemZ = 0
        dst.twist = 0
        dst.flare = 0
        dst.turnRate = 0
        dst.speed = 0
        dst.trailPitch = sc(get(dstNow, "trailPitch"), get(srcCut, "trailPitch"), get(srcPrev, "trailPitch"),
            get(dstCut, "trailPitch"), get(dstNext, "trailPitch"), dur)
        dst.lateralWhip = sc(get(dstNow, "lateralWhip"), get(srcCut, "lateralWhip"), get(srcPrev, "lateralWhip"),
            get(dstCut, "lateralWhip"), get(dstNext, "lateralWhip"), dur)
        return dst
    ref = dstNow if isClothSwing(dstNow) else dstCut if isClothSwing(dstCut) else srcCut
    dst.kind = "clothSwing"
    dst.fabric = ref.fabric or "wool"
    set_length(dst, finite0(js_length(ref)))
    def run(f=undefined, *_):
        return sc(lagChan(dstNow, f), lagChan(srcCut, f), lagChan(srcPrev, f), lagChan(dstCut, f), lagChan(dstNext, f),
            dur)
    dst.midX = run("midX")
    dst.midZ = run("midZ")
    dst.hemX = run("hemX")
    dst.hemZ = run("hemZ")
    dst.twist = run("twist")
    dst.flare = max(0, run("flare"))
    dst.turnRate = run("turnRate")
    dst.speed = max(0, run("speed"))
    dst.trailPitch = clamp(-dst.hemZ, -0.55, 0.55)
    dst.lateralWhip = clamp(dst.twist + 0.5 * dst.hemX, -0.55, 0.55)
    return dst

