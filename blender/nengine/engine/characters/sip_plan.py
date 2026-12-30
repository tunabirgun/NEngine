# SPDX-License-Identifier: MIT
# Translated from src/characters/sip_plan.js. Do not edit.
import math
from ..js import (Float64Array, Map, Obj, RangeError, at, default, div, get, has_own, i32, irange, is_finite,
    is_integer, nil, same, text, truthy, undefined)
from ..core.math import clamp, glide, lerp
from ..kinematics.fluid_dynamics import BEVERAGE_PRESETS, vesselVolumeAtHeight
from ..kinematics.springs import minJerkDeriv
from ..library.vessels.liquid import sliceVessel, volumeUnder

profiles = Map()
STEPS = 256
REPEAT = 0.34
FLOW = 0.08
DRINK_DURATION = 5.6

# Tabulate the inverse of the brim-volume curve once. The slosh convolution
# needs hundreds of historical poses per sample, including earlier sips.
def drinkProfile(profile):
    yMin, yMax, rBottom, rTop = profile.yMin, profile.yMax, profile.rBottom, profile.rTop
    cached = profiles.get(profile)
    if cached and cached.yMin == yMin and cached.yMax == yMax and cached.rBottom == rBottom and cached.rTop == rTop and same(cached.inner,
            profile.inner):
        return cached
    capacityMl = (profile.capacityMl if truthy(profile.inner) else profile.inner) or 1e6 * vesselVolumeAtHeight(profile,
        yMax)
    slices = sliceVessel(default(profile.inner, [[rBottom, yMin], [rTop, yMax]]), 0)
    # A flared glass drains when its wall is horizontal. A narrow neck
    # traps liquid until inverted, beyond this action's upright range.
    limit = 1.45 if rTop < rBottom else min(math.pi / 2 - 1e-5, math.atan2(yMax - yMin, rTop - rBottom))

    def heldAt(angle, *_):
        return div(volumeUnder(slices, yMax - rTop * math.tan(angle), angle), slices.capacity)

    table = Float64Array([heldAt(i * limit / STEPS) for i in range(STEPS + 1)])

    def brim(fill, *_):
        lo = 0
        hi = STEPS
        while hi - lo > 1:
            mid = i32(lo + hi) >> 1
            if table[mid] > fill:
                lo = mid
            else:
                hi = mid
        return (lo + clamp((table[lo] - fill) / max(1e-12, table[lo] - table[hi]))) * limit / STEPS

    result = Obj(yMin=yMin, yMax=yMax, rBottom=rBottom, rTop=rTop, inner=profile.inner, capacityMl=capacityMl,
        slices=slices, brim=brim, heldAt=heldAt, limit=limit)
    profiles.set(profile, result)
    return result

def finite(value=undefined, name=undefined, *_):
    if not is_finite(value):
        raise RangeError(text(name) + " must be finite")
    return value

def sipPlan(profile, options):
    """Each additional drink repeats the lip, swallow and return arc while keeping the grip."""
    sips, sipMl, sipCount, volumeMl, initialMl = options.sips, options.sipMl, options.sipCount, options.volumeMl, options.initialMl
    key = get(get(options.fluidVisual, "slices"), "fluid") if nil(got := get(options.fluidVisual,
        "fluid") if nil(options.fluid) else options.fluid) else got
    beverage = BEVERAGE_PRESETS[key] if has_own(BEVERAGE_PRESETS, key) else None
    # Unspecified drinks and fractional single sips keep the original gesture.
    if (not beverage or not nil(options.sipAmount)) and all(nil(v) for v in [sips, sipMl, sipCount, volumeMl,
            initialMl]):
        return None
    src = drinkProfile(profile)
    capacityMl, brim, heldAt, maxAngle = src.capacityMl, src.brim, src.heldAt, src.limit
    fill = options.fill if nil(options.fillStart) else options.fillStart
    initial = default(get(options.fluidVisual, "initialVolumeMl"), 0.72
        * capacityMl) if nil(fill) else fill * capacityMl
    start = clamp(finite(default(default(volumeMl, initialMl), initial), "volumeMl"), 0, capacityMl)
    amounts = sips if isinstance(sips, list) else sipMl if isinstance(sipMl, list) else None
    count = default(default(default(undefined if nil(amounts) else len(amounts), sips), sipCount), 1)
    if not is_integer(count) or count < 1 or count > 256:
        raise RangeError("Expected 1 to 256 sips")
    limit = clamp(finite(default(options.maxTilt, maxAngle), "maxTilt"), 0, maxAngle)
    reserve = 0 if limit == maxAngle and profile.rTop >= profile.rBottom else heldAt(limit) * capacityMl
    volumes = [start]
    defaultMl = options.sipAmount * capacityMl if not nil(options.sipAmount) else default(get(beverage, "sipMl"),
        0.08 * capacityMl)
    for i in irange(count):
        amount = finite(at(amounts, i) if truthy(amounts) else default(sipMl, defaultMl), "sipMl")
        if amount < 0:
            raise RangeError("sipMl cannot be negative")
        prev = volumes[i]
        volumes.append(min(prev, max(reserve, prev - amount)))
    # Stretch only the sealed-lip interval. An authored list keeps its beats.
    width = beverage.sipSeconds / DRINK_DURATION if beverage and not truthy(amounts) and nil(options.sipAmount) else FLOW
    extra = width - FLOW
    repeat = REPEAT + extra
    span = 1 + REPEAT * (count - 1) + count * extra

    def sample(progress, *_):
        beat = clamp(progress) * span
        index = clamp(math.floor(div(beat - 0.49, repeat)), 0, count - 1)
        clock = beat - index * repeat
        local = clock - extra * clamp(div(clock - 0.54, width))
        returning = index + 1 < count and local > 0.75
        u = 1.50 - local if returning else local
        fraction = clamp(glide(0.54, 0.62, u))
        volume = lerp(volumes[index], volumes[index + 1], fraction)
        fill = div(volume, capacityMl)
        contact = glide(0.49, 0.54, u) * (1 - glide(0.62, 0.67, u))
        tilt = min(limit, brim(fill)) * contact if volumes[index] > volumes[index + 1] else 0
        flowing = fraction > 0 and fraction < 1 and volumes[index] > volumes[index + 1]
        rate = div((volumes[index] - volumes[index + 1]) * minJerkDeriv((u - 0.54) / FLOW) * span,
            width) if flowing else 0
        return Obj(u=u, index=index, returning=returning, volume=volume, fill=fill, contact=contact, tilt=tilt,
            flowing=flowing, rate=rate)

    return Obj(count=count, start=start, capacityMl=capacityMl, span=span, sample=sample, brim=brim)

