# SPDX-License-Identifier: MIT
# Translated from src/core/shadow_mapping.js. Do not edit.
import math
from ..js import (Float64Array, JsTypeError, Obj, RangeError, div, entries, fields, irange, iround, is_finite,
    is_integer, is_object, text, truthy, undefined)
from . import three as T

def shadowOptions(shadowMapSize, options=undefined):
    if options is undefined:
        options = Obj()
    if not truthy(options) or not is_object(options) or isinstance(options, list):
        raise JsTypeError("createLightingRig: shadowMapping must be an object")
    spotMapSize, stable, keyBias, spotBias, keyNormalBias, spotNormalBias, contactGap, softness = fields(options,
        spotMapSize=2048, stable=False, keyBias=-0.00018, spotBias=-0.0002, keyNormalBias=undefined,
        spotNormalBias=undefined, contactGap=1.2, softness=1)
    for name, size in entries(Obj(shadowMapSize=shadowMapSize, spotMapSize=spotMapSize)):
        if not is_integer(size) or size <= 0:
            raise RangeError(f"createLightingRig: {text(name)} must be a positive integer")
    if not isinstance(stable, bool):
        raise JsTypeError("createLightingRig: stable must be a boolean")
    for name, value in entries(Obj(keyBias=keyBias, spotBias=spotBias)):
        if not is_finite(value):
            raise RangeError(f"createLightingRig: {text(name)} must be finite")
    for name, value in entries(Obj(keyNormalBias=keyNormalBias, spotNormalBias=spotNormalBias, contactGap=contactGap,
            softness=softness)):
        if value is not undefined and (not is_finite(value) or value < 0):
            raise RangeError(f"createLightingRig: {text(name)} must be finite and non-negative")
    return Obj(spotMapSize=spotMapSize, stable=stable, keyBias=keyBias, spotBias=spotBias, keyNormalBias=keyNormalBias,
        spotNormalBias=spotNormalBias, contactGap=contactGap, softness=softness)

up = T.Vector3(0, 1, 0)
rotation = T.Quaternion()

# Rotate a top-down frame with the light. A fixed world-up vector would give
# lookAt an undefined roll at the zenith. Both camera and snap use this frame.
def orientShadowCamera(camera, direction):
    rotation.setFromUnitVectors(up, direction)
    camera.up.set(0, 0, -1).applyQuaternion(rotation)

# Rebuild from integer coordinates, including depth, so sub-texel camera
# motion leaves the complete light transform (and the depth cache) unchanged.
def snapShadowTarget(target, camera, direction, texel, right):
    right.crossVectors(camera.up, direction).normalize()
    x = iround(div(target.dot(right), texel)) * texel
    y = iround(div(target.dot(camera.up), texel)) * texel
    z = iround(div(target.dot(direction), texel)) * texel
    target.copy(right).multiplyScalar(x).addScaledVector(camera.up, y).addScaledVector(direction, z)

# Keep the map-building pass centred. Remove the residual shift of a finite
# Vogel disk so changing the sample count cannot move the mean shadow edge.
def centeredDisk(count, goldenAngle):
    disk = Float64Array(2 * count)
    if count <= 2:
        return disk
    x = 0
    y = 0
    for i in irange(1, count):
        r = math.sqrt(div(i, count - 1))
        disk[2 * i] = r * math.cos(i * goldenAngle)
        disk[2 * i + 1] = r * math.sin(i * goldenAngle)
        x += disk[2 * i]
        y += disk[2 * i + 1]
    reach = 0
    for i in irange(1, count):
        disk[2 * i] -= div(x, count - 1)
        disk[2 * i + 1] -= div(y, count - 1)
        reach = max(reach, math.hypot(disk[2 * i], disk[2 * i + 1]))
    for i in range(2, len(disk)):
        disk[i] = div(disk[i], reach)
    return disk

