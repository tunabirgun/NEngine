# SPDX-License-Identifier: MIT
# Translated from src/kinematics/beverage_flow.js. Do not edit.
import math
from .springs import clamp, minJerk, minJerkDeriv

# Animation controls. Positive skew delays the main flow. The pulse models
# uneven discharge. Their combined magnitude stays below one so time never
# reverses. Differentiate this same clock for both the jet and the ledger.
frequency = 8 * math.pi

def pourClock(u, skew, pulse):
    return u - skew * u * (1 - u) - (pulse * math.sin(frequency * u) / frequency if pulse else 0)

def pourFraction(u, skew, pulse):
    if u <= 0 or u >= 1:
        return clamp(u, 0, 1)
    x = pourClock(u, skew, pulse)
    return minJerk(x) if x <= 0.5 else 1 - minJerk(1 - x)

def pourSlope(u, skew, pulse):
    if u <= 0 or u >= 1:
        return 0
    speed = 1 + skew * (2 * u - 1) - (pulse * math.cos(frequency * u) if pulse else 0)
    return minJerkDeriv(pourClock(u, skew, pulse)) * speed

# Conservative bound for sizing a spout without sampling a timeline.
def pourSlopeBound(skew, pulse):
    return 1.875 * (1 + abs(skew) + pulse)

