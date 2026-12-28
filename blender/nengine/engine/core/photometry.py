# SPDX-License-Identifier: MIT
# Translated from src/core/photometry.js. Do not edit.
"""NEngine Photometric Units & Scene-Referred Exposure (Pure CPU, Allocation-Free Scalars)

SI photometry for the emitter shapes the engine uses, plus the one scalar that maps
illuminance in lux onto engine light units:
  - flux (lm), intensity (cd), illuminance (lx), and luminance (cd/m^2, "nits")
  - three.js conventions: point and spot intensity in cd, rectangular area lights in nits
  - exposure values from incident light, EV100 = log2(E / 2.5) for C = 250

Every function is a pure scalar mapping. Nothing here changes an authored mood; callers
opt in by asking for a physical value.
"""
import math
from ..js import (Obj, RangeError, default, div, fields, freeze_data, includes, is_finite, is_number, join, power, text,
    undefined)
FULL_SPHERE = 4 * math.pi
FOOTCANDLE_LUX = 10.76391
INCIDENT_CALIBRATION = 2.5
# Linear level where the display shoulder begins; mirrors `SHOULDER_KNEE` without importing it.
EXPOSURE_KNEE = 0.62
# Brightest diffuse reflectance expected to sit exactly on that knee.
REFERENCE_ALBEDO = 0.8

EMITTER_SHAPES = freeze_data(["point", "flame", "sphere", "disc", "rect", "tube", "cone"])

def positive(value, label, fn=undefined, allowZero=False):
    if not is_number(value) or not is_finite(value) or (value < 0 if allowZero else value <= 0):
        raise RangeError(f"{text(fn)}: {text(label)} must be a finite {"non-negative" if allowZero else "positive"} number (got {text(value)})")
    return value

def coneSolidAngle(halfAngle):
    """Solid angle in steradians of a cone with the given half angle in radians."""
    positive(halfAngle, "halfAngle", "coneSolidAngle")
    return 2 * math.pi * (1 - math.cos(min(halfAngle, math.pi)))

def emitterSolidAngle(shape=undefined, halfAngle=undefined):
    """Effective solid angle linking flux to peak intensity for one emitter shape.
    Flat Lambertian faces give flux = pi * I; a side-emitting tube gives pi^2 * I.
    """
    if shape is undefined:
        shape = "point"
    if halfAngle is undefined:
        halfAngle = undefined
    if not includes(EMITTER_SHAPES, shape):
        raise RangeError(f"emitterSolidAngle: unknown shape \"{text(shape)}\" (expected {join(EMITTER_SHAPES, ", ")})")
    if shape == "disc" or shape == "rect":
        return math.pi
    if shape == "tube":
        return math.pi * math.pi
    if shape == "cone":
        return coneSolidAngle(default(halfAngle, 0.6))
    return FULL_SPHERE

def emitterArea(shape, width, height=undefined):
    """Luminous area in square metres: projected area for volumes, face area for flat emitters."""
    if height is undefined:
        height = width
    positive(width, "width", "emitterArea")
    positive(height, "height", "emitterArea")
    if shape == "disc" or shape == "sphere" or shape == "flame" or shape == "point" or shape == "cone":
        return math.pi / 4 * width * height
    return width * height

def lumensToCandela(lumens, solidAngle=undefined):
    if solidAngle is undefined:
        solidAngle = FULL_SPHERE
    return div(positive(lumens, "lumens", "lumensToCandela", True), positive(solidAngle, "solidAngle",
        "lumensToCandela"))

def candelaToLumens(candela, solidAngle=undefined):
    if solidAngle is undefined:
        solidAngle = FULL_SPHERE
    return positive(candela, "candela", "candelaToLumens", True) * positive(solidAngle, "solidAngle", "candelaToLumens")

def nitsToCandela(nits, area):
    return positive(nits, "nits", "nitsToCandela", True) * positive(area, "area", "nitsToCandela")

def candelaToNits(candela, area):
    return div(positive(candela, "candela", "candelaToNits", True), positive(area, "area", "candelaToNits"))

def nitsToLumens(nits, area):
    """Flux of a one-sided Lambertian face, pi * L * A."""
    return math.pi * nitsToCandela(nits, area)

def lumensToNits(lumens, area):
    """Inverse of `nitsToLumens`: luminance a flat face needs to emit the given flux."""
    return div(positive(lumens, "lumens", "lumensToNits", True), math.pi * positive(area, "area", "lumensToNits"))

def luxAtDistance(candela, distance, cosTheta=1):
    """Inverse-square illuminance, E = I cos(theta) / d^2."""
    positive(candela, "candela", "luxAtDistance", True)
    positive(distance, "distance", "luxAtDistance")
    return div(candela * max(0, cosTheta), distance * distance)

def candelaForLux(lux, distance, cosTheta=1):
    positive(lux, "lux", "candelaForLux", True)
    positive(distance, "distance", "candelaForLux")
    positive(cosTheta, "cosTheta", "candelaForLux")
    return div(lux * distance * distance, cosTheta)

def interreflectedLux(lumens, surfaceArea, reflectance=undefined):
    """Mean indirect illuminance from multiple diffuse reflections in a closed room
    (integrating-sphere estimate): E = flux * rho / (A * (1 - rho)).
    """
    if reflectance is undefined:
        reflectance = 0.35
    positive(lumens, "lumens", "interreflectedLux", True)
    positive(surfaceArea, "surfaceArea", "interreflectedLux")
    if not (reflectance >= 0 and reflectance < 1):
        raise RangeError(f"interreflectedLux: reflectance must be in [0, 1) (got {text(reflectance)})")
    return div(lumens * reflectance, surfaceArea * (1 - reflectance))

def penumbraWidth(sourceSize, occluderDistance, receiverGap):
    """Width of the umbra-to-light transition, source size * receiver gap / occluder distance."""
    positive(sourceSize, "sourceSize", "penumbraWidth", True)
    positive(occluderDistance, "occluderDistance", "penumbraWidth")
    positive(receiverGap, "receiverGap", "penumbraWidth", True)
    return div(sourceSize * receiverGap, occluderDistance)

def luxToEv100(lux):
    return math.log2(positive(lux, "lux", "luxToEv100") / INCIDENT_CALIBRATION)

def ev100ToLux(ev):
    if not is_finite(ev):
        raise RangeError(f"ev100ToLux: ev must be finite (got {text(ev)})")
    return INCIDENT_CALIBRATION * power(2, ev)

def createExposure(opts=undefined):
    """Scene-referred exposure for `keyLux` of total light on a surface facing the key.

    `scale` converts lux (directional), candela (point, spot), or nits (area) into engine
    intensity so a `REFERENCE_ALBEDO` surface facing the key lands on the display shoulder
    knee. `biasStops` moves the whole scene: negative values keep night scenes dark.
    """
    keyLux, biasStops, knee, albedo = fields(opts, keyLux=undefined, biasStops=0, knee=EXPOSURE_KNEE,
        albedo=REFERENCE_ALBEDO)
    positive(keyLux, "keyLux", "createExposure")
    positive(knee, "knee", "createExposure")
    positive(albedo, "albedo", "createExposure")
    if not is_finite(biasStops):
        raise RangeError("createExposure: biasStops must be finite")
    scale = div(math.pi * knee, albedo * keyLux) * power(2, biasStops)
    return freeze_data(Obj(keyLux=keyLux, biasStops=biasStops, knee=knee, albedo=albedo, scale=scale,
        ev100=luxToEv100(keyLux) - biasStops))

def blendExposure(a, b, u):
    """Blends two exposures in stops so a fade from noon to candlelight is perceptually even."""
    w = min(1, max(0, u))
    if w <= 0:
        return a
    if w >= 1:
        return b
    return createExposure(Obj(keyLux=power(a.keyLux, 1 - w) * power(b.keyLux, w),
        biasStops=a.biasStops + (b.biasStops - a.biasStops) * w, knee=a.knee + (b.knee - a.knee) * w,
        albedo=a.albedo + (b.albedo - a.albedo) * w))

