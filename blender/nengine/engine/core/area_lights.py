# SPDX-License-Identifier: MIT
# Translated from src/core/area_lights.js. Do not edit.
"""NEngine Rectangular Area Light Pool (Opt-In, Fixed Slots)

three.js area lights accept intensity in nits, light PBR materials only, and cast no
shadow. The pool therefore supplies the soft body of a window, screen, or tube, while a
shadow-casting spot in the same direction carries the form shadow.

A pool is allocated once when the rig is created. Its slot count never changes, so moods
glide without a shader recompile, and rigs created without it compile exactly as before.
"""
from ..js import Error, Obj, RangeError, irange, is_integer, text, undefined
from . import three as T

uniformsLib = None

def init(*_):
    pass
uniformsLib = Obj(init=init)

AREA_SLOTS_MAX = 4
initialised = False

def createAreaLightPool(count):
    """Allocates `count` rectangular lights at zero intensity."""
    global initialised
    if not is_integer(count) or count < 0 or count > AREA_SLOTS_MAX:
        raise RangeError(f"createAreaLightPool: count must be an integer in [0, {AREA_SLOTS_MAX}] (got {text(count)})")
    if count == 0:
        return []
    if not uniformsLib:
        raise Error("createAreaLightPool: three/addons/lights/RectAreaLightUniformsLib.js is unavailable")
    if not initialised:
        uniformsLib.init()
        initialised = True
    def fn(_, i):
        light = T.RectAreaLight(0xffffff, 0, 1, 1)
        light.name = f"area.{text(i)}"
        return light
    return [fn(undefined, i) for i in irange(count)]

