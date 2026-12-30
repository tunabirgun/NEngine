# SPDX-License-Identifier: MIT
# Translated from src/kinematics/water_waves.js. Do not edit.
"""NEngine Water Waves & Jets (Closed Form)

Gravity-capillary waves obey w^2 = (g k + (s/rho) k^3) tanh(k h). Every surface in the
library takes its wave speeds from this one relation: ripples in a 45 mm basin, chop on a
pond, swell shoaling on a beach, and the standing waves of a river.
"""
import math
from ..js import (Obj, RangeError, default, div, fields, i32, irange, is_finite, is_integer, is_number,
    power as js_power, put, text, truthy, u32, undefined)
from .springs import clamp

def hash2(x, y, seed=undefined):
    if seed is undefined:
        seed = 1729
    h = i32(x * 374761393.0 + y * 668265263.0 + seed * 1442695041.0)
    h = i32(i32(h ^ (h & 0xFFFFFFFF) >> 13) * 1274126177.0)
    return div(h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 16, 4294967295)

TAU = math.pi * 2
GRAVITY = 9.81
# Surface tension over density of clean water, m^3/s^2.
WATER_KINEMATIC_TENSION = 7.28e-5

def finite(v=undefined, label=undefined, fn=undefined, min_=undefined, max_=undefined):
    if min_ is undefined:
        min_ = -math.inf
    if max_ is undefined:
        max_ = math.inf
    if not is_number(v) or not is_finite(v) or v < min_ or v > max_:
        raise RangeError(f"{text(fn)}: {text(label)} must be finite within [{text(min_)}, {text(max_)}] (got {text(v)})")
    return v

def waveOmega(k, h=undefined):
    """Angular frequency (rad/s) of a wave of wavenumber `k` (rad/m) on water of depth `h` m."""
    if h is undefined:
        h = math.inf
    finite(k, "k", "waveOmega", 0)
    deep = GRAVITY * k + WATER_KINEMATIC_TENSION * k * k * k
    return math.sqrt(deep * (1 if h == math.inf else math.tanh(k * h)))

def phaseSpeed(k, h=undefined):
    """Speed of a crest in m/s."""
    if h is undefined:
        h = math.inf
    return waveOmega(k, h) / k if k > 0 else math.sqrt(GRAVITY * h)

def groupSpeed(k, h=undefined):
    """Speed at which wave energy, and so the edge of a ring, travels, in m/s."""
    if h is undefined:
        h = math.inf
    if not k > 0:
        return math.sqrt(GRAVITY * h)
    w = waveOmega(k, h)
    th = 1 if h == math.inf else math.tanh(k * h)
    deep = GRAVITY * k + WATER_KINEMATIC_TENSION * k ** 3
    slope = (GRAVITY + 3 * WATER_KINEMATIC_TENSION * k * k) * th + (0 if h == math.inf else deep * h * (1 - th * th))
    return div(slope, 2 * w)

def wavenumberFor(omega, h=undefined):
    """Wavenumber of a wave of angular frequency `omega` on depth `h`, by Newton steps."""
    if h is undefined:
        h = math.inf
    finite(omega, "omega", "wavenumberFor", 0)
    if omega == 0:
        return 0
    k = max(omega * omega / GRAVITY, 0 if h == math.inf else div(omega, math.sqrt(GRAVITY * h)))
    for i in range(12):
        w = waveOmega(k, h)
        next_ = max(1e-6, k - div(w - omega, groupSpeed(k, h)))
        if abs(next_ - k) < 1e-9 * k:
            return next_
        k = next_
    return k

def breakingHeight(k, h=undefined):
    """Steepest a wave can stand before it breaks: height over wavelength 0.142 tanh(k h)."""
    if h is undefined:
        h = math.inf
    return div(0.142 * TAU * (1 if h == math.inf else math.tanh(k * h)), k)

def windSea(speed, fetch=undefined):
    """Significant height and mean wavelength in metres of a wind sea. The open-sea values fit
    the developed-sea table (5.3 m/s: 0.27 m, 8.5 m; 10.3: 1.5, 33.8; 15.6: 4.1, 76.5).
    `fetch` in metres shortens the sea with JONSWAP-type growth (exponents 0.5 and 0.33,
    unverified here), so a pond in a gale carries chop rather than swell.
    """
    if fetch is undefined:
        fetch = math.inf
    finite(speed, "speed", "windSea", 0, 40)
    if speed < 0.3:
        return Obj(height=0, wavelength=0)
    full = Obj(height=0.27 * js_power(speed / 5.3, 2.52), wavelength=8.5 * js_power(speed / 5.3, 2.04))
    if fetch == math.inf:
        return full
    finite(fetch, "fetch", "windSea", 1)
    x = div(GRAVITY * fetch, speed * speed)
    height = 0.0016 * speed * speed / GRAVITY * math.sqrt(x)
    omega = div(div(TAU * 3.5 * GRAVITY, speed), js_power(x, 0.33))
    return Obj(height=min(full.height, height), wavelength=min(full.wavelength, div(TAU, wavenumberFor(omega))))

def seaComponents(opts):
    """Wave components for a drawn patch of sea: directions around the wind, wavelengths around
    the mean, amplitudes that add up to the significant height. `patch` limits the longest
    wave shown, since a wave longer than the stage only tilts it.
    """
    speed, fetch, toward, depth, count, patch, swell, seed = fields(opts, speed=undefined, fetch=math.inf, toward=58,
        depth=math.inf, count=8, patch=math.inf, swell=None, seed=1)
    fn = "seaComponents"
    if not is_integer(count) or count < 1 or count > 16:
        raise RangeError(f"{fn}: count must be an integer in [1, 16]")
    sea = windSea(speed, fetch)
    out = []
    mean = min(sea.wavelength, patch)
    scale = min(1, mean / sea.wavelength) if sea.wavelength > 0 else 0
    power = 0
    waves = count - 1 if swell else count
    for i in irange(waves):
        u = div(i + 0.5, waves)
        wavelength = max(0.05, mean * 1.35 * js_power(0.13, u) * (0.94 + 0.12 * hash2(i, 5, seed)))
        k = TAU / wavelength
        # Short waves spread further from the wind than long ones, to either side in turn, so that
        # crests cross and break up instead of lining up as ridges.
        spread = (0.30 + 0.85 * u) * (0.45 + 0.55 * hash2(i, 9, seed)) * (-1 if i % 2 else 1)
        amplitude = js_power(wavelength, 0.85)
        power += 0.5 * amplitude * amplitude
        out.append(Obj(k=k, omega=waveOmega(k, depth), amplitude=amplitude, heading=toward * (math.pi / 180) + spread,
            phase=TAU * hash2(i, 13, seed)))
    # Significant height is four times the standard deviation of the surface.
    gain = div(0.25 * sea.height * scale, math.sqrt(power)) if power > 0 else 0
    for c in out:
        c.amplitude = min(c.amplitude * gain, 0.35 * breakingHeight(c.k, depth))
    if swell:
        k = div(TAU, swell.wavelength)
        out.append(Obj(k=k, omega=waveOmega(k, depth), amplitude=0.5 * swell.height, heading=default(swell.toward,
            toward) * (math.pi / 180), phase=0))
    return out

def evalSurface(components, x, z, t):
    """Surface height in metres of a component list at (x, z, t)."""
    y = 0
    for c in components:
        y += c.amplitude * math.sin(c.k * (x * math.sin(c.heading) + z * math.cos(c.heading)) - c.omega * t + c.phase)
    return y

def evalRing(r, dt, opts=undefined):
    """Ring thrown out by one drop: height at distance `r` metres, `dt` seconds after impact.
    Crests run at the phase speed inside a packet that spreads at the group speed.
    """
    k, depth, amplitude, damping = fields(opts, k=34, depth=math.inf, amplitude=1, damping=0.92)
    if not dt > 0:
        return 0
    front = groupSpeed(k, depth) * dt
    width = 0.06 + 0.05 * dt
    d = r - front
    birth = min(1, dt / 0.09)
    envelope = div(birth * birth * (3 - 2 * birth) * math.exp(div(-(d * d), 2 * width * width)) * math.exp(-damping
        * dt), 1 + 2.4 * r)
    return amplitude * envelope * math.sin(k * r - waveOmega(k, depth) * dt)

def channelSpeed(radius, slope, roughness=undefined):
    """Mean velocity in m/s of an open channel (Manning): hydraulic radius m, slope, roughness."""
    if roughness is undefined:
        roughness = 0.035
    finite(radius, "radius", "channelSpeed", 0)
    finite(slope, "slope", "channelSpeed", 0, 1)
    finite(roughness, "roughness", "channelSpeed", 0.005, 0.3)
    return div(js_power(radius, 2 / 3) * math.sqrt(slope), roughness)

def standingWavenumber(speed, depth):
    """Wavenumber of the wave that stands still against a stream, or 0 when none can."""
    if not speed > 0.232 or speed * speed >= GRAVITY * depth:
        return 0
    lo = 1e-3
    hi = 366
    for i in range(60):
        mid = math.sqrt(lo * hi)
        if phaseSpeed(mid, depth) > speed:
            lo = mid
        else:
            hi = mid
    return math.sqrt(lo * hi)

def jetSpeed(height):
    """Launch speed for a jet that rises `height` metres."""
    return math.sqrt(2 * GRAVITY * max(0, height))

def ballistic(origin, velocity, dt, out=undefined, push=None):
    """Point of a ballistic path `dt` seconds after launch, optionally pushed by wind drag."""
    if out is undefined:
        out = [0, 0, 0]
    put(out, 0, origin[0] + velocity[0] * dt + (0.5 * push[0] * dt * dt if truthy(push) else 0))
    put(out, 1, origin[1] + velocity[1] * dt - 0.5 * GRAVITY * dt * dt)
    put(out, 2, origin[2] + velocity[2] * dt + (0.5 * push[2] * dt * dt if truthy(push) else 0))
    return out

def flightTime(vy, y0, y1):
    """Seconds a launch at `vy` from height `y0` needs to come down to `y1`; NaN if it never does."""
    disc = vy * vy + 2 * GRAVITY * (y0 - y1)
    return math.nan if disc < 0 else (vy + math.sqrt(disc)) / GRAVITY

def breakupLength(diameter, speed):
    """Length in metres a round jet stays whole. Laminar capillary breakup gives about
    12 d sqrt(We); fountain nozzles are turbulent and break sooner, taken here as 35 % of
    that (design value).
    """
    weber = speed * speed * diameter / WATER_KINEMATIC_TENSION
    return 0.35 * 12 * diameter * math.sqrt(weber)

def strandDiameter(d0, v0, drop):
    """Diameter of a falling strand of water that left with `d0` and `v0`, after `drop` metres."""
    return d0 * math.sqrt(div(v0, math.sqrt(v0 * v0 + 2 * GRAVITY * max(0, drop))))

def swash(u):
    """Run-up of a small shore wave: fast uprush, slow backwash; `u` is the phase in cycles."""
    f = u - math.floor(u)
    rise = 0.36
    s = f / rise if f < rise else 1 - div(f - rise, 1 - rise)
    return math.sin(math.pi / 2 * s) if f < rise else js_power(clamp(s, 0, 1), 1.6)


__all__ = ["GRAVITY", "WATER_KINEMATIC_TENSION", "waveOmega", "phaseSpeed", "groupSpeed", "wavenumberFor",
    "breakingHeight", "windSea", "seaComponents", "evalSurface", "evalRing", "channelSpeed", "standingWavenumber",
    "jetSpeed", "ballistic", "flightTime", "breakupLength", "strandDiameter", "swash"]
