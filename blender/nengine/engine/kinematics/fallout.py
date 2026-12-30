# SPDX-License-Identifier: MIT
# Translated from src/kinematics/fallout.js. Do not edit.
"""NEngine Falling & Drifting Matter (Closed Form)

Fall speeds, drop sizes, and carrying limits for rain, snow, leaves, dust, and sand.
Values carry a basis tag: `measured`, `compiled`, `derived`, `design`, or `unverified`.
"""
import math
from ..js import (Obj, RangeError, at as js_at, div, freeze_data, is_finite, is_number, join, keys, power, text,
    undefined)
from .springs import clamp

def finite(v=undefined, label=undefined, fn=undefined, min_=undefined, max_=undefined):
    if min_ is undefined:
        min_ = -math.inf
    if max_ is undefined:
        max_ = math.inf
    if not is_number(v) or not is_finite(v) or v < min_ or v > max_:
        raise RangeError(f"{text(fn)}: {text(label)} must be finite within [{text(min_)}, {text(max_)}] (got {text(v)})")
    return v

def rainFallSpeed(mm):
    """Terminal speed in m/s of a raindrop of diameter `mm`: v = 9.65 - 10.3 exp(-0.6 D), the
    fit used by Bringi, Thurai & Baumgardner (2018) for 0.5 to 5 mm; smaller drops go linearly
    to zero.
    """
    finite(mm, "diameter", "rainFallSpeed", 0, 9)
    def at(d=undefined, *_):
        return 9.65 - 10.3 * math.exp(-0.6 * d)
    return at(mm) if mm >= 0.5 else at(0.5) * mm / 0.5

# Snow fall-speed laws V = a D^b with D in mm (Locatelli & Hobbs 1974).
SNOW_TYPES = freeze_data(Obj(dendrite=freeze_data(Obj(label="Rimed dendrites", a=0.62, b=0.33, size=freeze_data([2, 8]),
    sway=0.16, basis="measured")), aggregate=freeze_data(Obj(label="Aggregates", a=0.82, b=0.12, size=freeze_data([3,
    12]), sway=0.12, basis="measured")), graupel=freeze_data(Obj(label="Graupel", a=1.3, b=0.66, size=freeze_data([1,
    3]), sway=0.02, basis="measured"))))

def snowFallSpeed(mm, type_=undefined):
    """Terminal speed in m/s of a snow particle of `mm` across."""
    if type_ is undefined:
        type_ = "aggregate"
    finite(mm, "diameter", "snowFallSpeed", 0.1, 40)
    law = js_at(SNOW_TYPES, type_)
    if not law:
        raise RangeError(f"snowFallSpeed: unknown type \"{text(type_)}\" (expected {join(keys(SNOW_TYPES), ", ")})")
    return law.a * power(mm, law.b)

# Leaf fall in still air; no field measurement was found, so these are design values.
LEAF_FALL = freeze_data(Obj(speed=freeze_data([0.8, 1.6]), flutter=freeze_data([1, 2]), basis="design"))

def rate(id, mm, label):
    return freeze_data(Obj(id=id, rate=mm, label=label))

# Rain rates in mm/h: light under 2.5, moderate to 7.6 or 10, heavy to 50, violent above.
RAIN_RATES = freeze_data(Obj(drizzle=rate("drizzle", 0.6, "Drizzle"), light=rate("light", 2, "Light rain"),
    steady=rate("steady", 6, "Steady rain"), heavy=rate("heavy", 20, "Heavy rain"), downpour=rate("downpour", 60,
    "Downpour")))

MARSHALL_PALMER_N0 = 8000

def dropSizeSlope(mmPerHour):
    """Slope in 1/mm of the Marshall-Palmer drop-size distribution for a rate in mm/h."""
    return 4.1 * power(max(0.05, mmPerHour), -0.21)

def dropConcentration(mmPerHour, from_=0.5, to=5):
    """Drops per cubic metre between two diameters (mm) at a rain rate."""
    if not mmPerHour > 0:
        return 0
    s = dropSizeSlope(mmPerHour)
    return div(MARSHALL_PALMER_N0, s) * (math.exp(-s * from_) - math.exp(-s * to))

def dropQuantile(q, mmPerHour, from_=0.5, to=5):
    """Diameter in mm below which a share `q` of the drops between two diameters lies."""
    s = dropSizeSlope(mmPerHour)
    return from_ - div(math.log(1 - clamp(q, 0, 1) * (1 - math.exp(-s * (to - from_)))), s)

def slantAngle(speed, fall):
    """Angle from the vertical, in radians, of anything falling at `fall` in a wind `speed`."""
    return math.atan2(speed, fall)

def streakLength(speed, exposure):
    """Length in metres a drop smears over an exposure in seconds."""
    return speed * exposure

# 10 m wind in m/s at which dust and dry sand start to move (Beaufort 4 land sign).
DUST_LIFT_SPEED = 5.5

def dustTransport(speed, threshold=undefined, full=14):
    """Share 0..1 of full sand or dust transport at a 10 m wind speed; cubic above threshold."""
    if threshold is undefined:
        threshold = DUST_LIFT_SPEED
    if not speed > threshold:
        return 0
    return clamp(div(speed ** 3 - threshold ** 2 * speed, full ** 3 - threshold ** 2 * full), 0, 1)

# Angle of repose in degrees; the steepest slope a heap of the material keeps.
REPOSE_ANGLE = freeze_data(Obj(dry_sand=34, wet_sand=45, gravel=30, crushed_stone=45, soil=45, ash=40, snow=38))

def breathVisibility(celsius):
    """Breath shows as mist in cold air: 0 above 12 degrees C, full below 0 (design ramp)."""
    return 1 - clamp(celsius / 12, 0, 1)

__all__ = ["rainFallSpeed", "SNOW_TYPES", "snowFallSpeed", "LEAF_FALL", "RAIN_RATES", "MARSHALL_PALMER_N0",
    "dropSizeSlope", "dropConcentration", "dropQuantile", "slantAngle", "streakLength", "DUST_LIFT_SPEED",
    "dustTransport", "REPOSE_ANGLE", "breathVisibility"]
