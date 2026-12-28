# SPDX-License-Identifier: MIT
# Translated from src/kinematics/motion_track.js. Do not edit.
import math
from ..js import Float64Array, JsTypeError, RangeError, at, div, is_finite, is_integer, nil, undefined

def createMotionTrack(samples, samplesPerSecond):
    """Compile uniformly sampled scalar motion into a seek-safe C1 curve.
    Tangents vanish at reversals and plateaus so bounded controls stay in range.
    The first sample is at t=0. Times outside the recording hold the endpoints.
    """
    if not is_finite(samplesPerSecond) or samplesPerSecond <= 0:
        raise RangeError("samplesPerSecond must be finite and positive")
    if not is_integer(undefined if nil(samples) else len(samples)) or len(samples) < 1:
        raise RangeError("Expected at least one motion sample")
    values = Float64Array(len(samples))
    for i in range(len(values)):
        if not is_finite(samples[i]):
            raise JsTypeError("Motion samples must be finite numbers")
        values[i] = samples[i]
    last = len(values) - 1
    # Store tangents as fractions of the adjacent segment. This avoids multiplying
    # large slopes, including when the sample values have opposite signs.
    outgoing = Float64Array(len(values))
    incoming = Float64Array(len(values))
    for i in range(1, last):
        a = at(values, i - 1)
        b = values[i]
        c = values[i + 1]
        if not (a < b and b < c or a > b and b > c):
            continue
        scale = max(abs(a), abs(b), abs(c))
        span = div(c, scale) - div(a, scale)
        outgoing[i] = 2 * div(div(b, scale) - div(a, scale), span)
        incoming[i] = 2 * div(div(c, scale) - div(b, scale), span)

    def sample_2(timeSeconds=undefined, *_):
        if not is_finite(timeSeconds):
            raise JsTypeError("Sample time must be finite")
        position = timeSeconds * samplesPerSecond
        if position <= 0:
            return values[0]
        if position >= last:
            return values[last]
        i = math.floor(position)
        u = position - i
        blend = u * u * (3 - 2 * u)
        if at(values, i) == at(values, i + 1) or u == 0:
            return values[i]
        tangent = (1 - u) * outgoing[i] - u * incoming[i + 1]
        weight = min(1, max(0, blend + u * (1 - u) * tangent))
        return (1 - weight) * values[i] + weight * values[i + 1]
    return sample_2

