# SPDX-License-Identifier: MIT
# Translated from src/kinematics/fire_plume.js. Do not edit.
"""NEngine Fire, Plume & Ember Physics (Closed Form)

Flame height follows heat release and burner size (Heskestad), pulsing follows burner
size (`puffingFrequency`), and the smoke above obeys two regimes: a vertical plume whose
speed falls with height, and a bent-over plume that follows the two-thirds law
z = (3 F / (2 b^2 U))^(1/3) t^(2/3) with entrainment b = 0.6 (Briggs). The lower of the
two rises wins, blended smoothly, so one expression covers a still night and a gale.
"""
import math
from ..js import Obj, RangeError, div, fields, freeze_data, i32, power, push, put, u32, undefined
from .springs import clamp

def hash2(x, y, seed=undefined):
    if seed is undefined:
        seed = 1729
    h = i32(x * 374761393.0 + y * 668265263.0 + seed * 1442695041.0)
    h = i32(i32(h ^ (h & 0xFFFFFFFF) >> 13) * 1274126177.0)
    return div(h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 16, 4294967295)

def flameHeight(heatReleaseKw, diameter):
    return max(0, 0.235 * power(heatReleaseKw, 0.4) - 1.02 * diameter)

def puffingFrequency(diameter):
    return min(12, div(1.5, math.sqrt(diameter)))

TAU = math.pi * 2

def fire(label, heatReleaseKw, diameter, basis):
    return freeze_data(Obj(label=label, heatReleaseKw=heatReleaseKw, diameter=diameter, basis=basis))

# Heat release (kW) and burning diameter (m) of the fires the library builds.
FIRE_TYPES = freeze_data(Obj(candle=fire("Candle", 0.08, 0.012, "compiled"), oil_lamp=fire("Oil lamp", 0.12, 0.02,
    "design"), torch=fire("Torch", 9, 0.11, "design"), brazier=fire("Brazier", 22, 0.30, "design"),
    hearth=fire("Hearth", 32, 0.44, "design"), bonfire=fire("Bonfire", 420, 1.0, "design")))

def fireState(opts):
    """Everything a fire of a given size implies, in SI units."""
    heatReleaseKw, diameter = opts.heatReleaseKw, opts.diameter
    if not heatReleaseKw > 0 or not diameter > 0:
        raise RangeError("fireState: heatReleaseKw and diameter must be positive")
    return Obj(heatReleaseKw=heatReleaseKw, diameter=diameter, height=max(0.6 * diameter, flameHeight(heatReleaseKw,
        diameter)), frequency=puffingFrequency(diameter), 
# Gas speed in the flame, 1.9 Q^(1/5) m/s (McCaffrey scaling, unverified here).
riseSpeed=1.9 * power(heatReleaseKw, 0.2), buoyancy=buoyancyFlux(heatReleaseKw))

def buoyancyFlux(heatReleaseKw):
    """Buoyancy flux F = g Q / (pi cp rho T) in m^4/s^3, for the convective 70 % of the heat."""
    return 9.81 * 0.7 * heatReleaseKw * 1000 / (math.pi * 1005 * 1.2 * 293)

def flameTilt(windSpeed, heatReleaseKw):
    """Lean of a flame from the vertical, in radians: wind against the flame's own rise."""
    a = math.atan2(windSpeed, 1.9 * power(heatReleaseKw, 0.2))
    return a if a <= 1 else 1 + 0.25 * math.tanh((a - 1) / 0.25)

# Vertical plume speed w = C Q^(1/3) z^(-1/3); C = 1.03 m/s (Heskestad, unverified here).
PLUME_SPEED = 1.03

def plumeHeight(age, heatReleaseKw, windSpeed=undefined):
    """Height in metres reached `age` seconds after leaving the fire, in a wind of `windSpeed`."""
    if windSpeed is undefined:
        windSpeed = 0
    if not age > 0:
        return 0
    c = PLUME_SPEED * power(0.7 * heatReleaseKw, 1 / 3)
    still = power(4 / 3 * c * age, 0.75)
    if windSpeed < 0.05:
        return still
    bent = power(div(3 * buoyancyFlux(heatReleaseKw), 2 * 0.36 * windSpeed), 1 / 3) * power(age, 2 / 3)
    return power(power(still, -4) + power(bent, -4), -0.25)

def plumeRadius(z, heatReleaseKw, windSpeed=undefined, source=undefined):
    """Radius in metres of the plume where it has risen `z`: 0.12 z upright, 0.6 z bent over."""
    if windSpeed is undefined:
        windSpeed = 0
    if source is undefined:
        source = 0.05
    c = PLUME_SPEED * power(0.7 * heatReleaseKw, 1 / 3)
    w = c * power(max(0.05, z), -1 / 3)
    bent = div(windSpeed, windSpeed + w)
    return source + (0.16 + 0.34 * bent) * z

def emberTemperature(age, start=1250, seconds=1.1):
    """Temperature in kelvin of a glowing ember after `age` seconds of cooling."""
    return 600 + (start - 600) * math.exp(div(-max(0, age), seconds))

def emberGlow(kelvin):
    """Visible glow 0..1 of an ember: nothing is seen below about 800 K."""
    return power(clamp((kelvin - 800) / 420, 0, 1), 1.5)

def emberPath(age, origin, launch, air, opts=undefined, out=undefined):
    """Path of a light glowing fragment: thrown out with the pops, dragged toward the speed of
    the air around it within `lag` seconds, then sinking at its own fall speed.
    """
    lag, fall = fields(opts, lag=0.28, fall=0.9)
    if out is undefined:
        out = [0, 0, 0]
    s = lag * (1 - math.exp(div(-age, lag)))
    put(out, 0, origin[0] + air[0] * (age - s) + launch[0] * s)
    put(out, 1, origin[1] + (air[1] - fall) * (age - s) + launch[1] * s)
    put(out, 2, origin[2] + air[2] * (age - s) + launch[2] * s)
    return out

def forEachFirePop(t0, t1, opts=undefined, visit=undefined):
    """Zero-GC visitor over the pops of a wood fire in [t0, t1): calls `visit(time, strength, sparks)`.
    Shared by `firePops` and `createEmbers` so picture and exported cues always match.
    """
    heatReleaseKw, moisture, seed = fields(opts, heatReleaseKw=32, moisture=0.4, seed=1)
    cell = 0.5
    chance = clamp(0.10 + 0.22 * moisture + 0.05 * math.log10(1 + heatReleaseKw), 0, 0.6)
    for n in range(math.floor(t0 / cell), math.floor(t1 / cell) + 1):
        if hash2(n, 3, seed) >= chance:
            continue
        time = (n + 0.1 + 0.8 * hash2(n, 5, seed)) * cell
        if time < t0 or time >= t1:
            continue
        strength = 0.25 + 0.75 * hash2(n, 7, seed) ** 2
        visit(time, strength, 1 + math.floor(4 * strength))

def firePops(t0, t1, opts=undefined):
    """Pops of a wood fire: a bounded list of `{ time, strength, sparks }` in [t0, t1). Damp wood
    and bigger fires pop more. Each pop throws the embers drawn at that moment, so picture and
    any later sound cue share one list.
    """
    if opts is undefined:
        opts = Obj()
    out = []
    forEachFirePop(t0, t1, opts, lambda time, strength, sparks: push(out, Obj(time=time, strength=strength,
        sparks=sparks)))
    return out

def crackleLevel(t, opts=undefined):
    """Slow crackle level 0..1 of a wood fire at time `t`, without the single pops."""
    heatReleaseKw, moisture, seed = fields(opts, heatReleaseKw=32, moisture=0.4, seed=1)
    base = clamp(0.12 + 0.16 * math.log10(1 + heatReleaseKw), 0, 0.7) * (0.6 + 0.8 * moisture)
    return clamp(base * (1 + 0.25 * math.sin(TAU * 0.11 * t + seed) + 0.15 * math.sin(TAU * 0.29 * t + 2.1 * seed)), 0,
        1)


__all__ = ["FIRE_TYPES", "fireState", "buoyancyFlux", "flameTilt", "plumeHeight", "plumeRadius", "emberTemperature",
    "emberGlow", "emberPath", "forEachFirePop", "firePops", "crackleLevel"]
