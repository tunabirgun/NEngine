# SPDX-License-Identifier: MIT
# Translated from src/library/vapor.js. Do not edit.
import math
from ..js import (JsTypeError, Obj, RangeError, Uint8Array, div, every, fields, fill, irange, iround, is_finite,
    is_integer, undefined)
from ..core import three as T
from .common import expose, seat, uid

def createVaporPlume(K, parent, opts=undefined):
    """A soft, expanding puff of vapour with a finite lifetime in seconds.
    Move the group to its source, then sample setAge(secondsSinceEmission).
    Negative ages and expired plumes are transparent. Distances are in metres.
    """
    if opts is undefined:
        opts = Obj()
    count, lifetime, stagger, rise, spread, driftX, driftZ, opacity, color = fields(opts, count=11, lifetime=4.1,
        stagger=0.073, rise=0.68, spread=0.59, driftX=-0.29, driftZ=-0.25, opacity=0.061, color=undefined)
    if color is undefined:
        color = K.palette.ash
    if not is_integer(count) or count < 1 or count > 128 or not every([lifetime, stagger, rise, spread, driftX, driftZ,
            opacity], is_finite) or lifetime <= 0 or stagger < 0 or spread <= 0 or opacity < 0 or opacity > 1:
        raise RangeError("Invalid vapour plume dimensions, opacity or timing")
    group = seat(K.dynamic(parent, uid("VaporPlume", opts.name)), opts)
    size = 96
    pixels = Uint8Array(size * size * 4)
    for y in range(size):
        for x in range(size):
            a = div(x, size) - 0.5
            b = div(y, size) - 0.5
            radius = max(0, 1 - 4 * (a * a + b * b))
            ripple = 0.81 + 0.10 * math.sin(17 * a + 7 * b) + 0.09 * math.cos(31 * b - 12 * a)
            offset = 4 * (x + y * size)
            fill(pixels, 255, offset, offset + 3)
            pixels[offset + 3] = iround(255 * radius * radius * ripple)
    map = T.DataTexture(pixels, size, size)
    map.magFilter = map.minFilter = T.LinearFilter
    map.needsUpdate = True
    def fn():
        sprite = T.Sprite(T.SpriteMaterial(Obj(map=map, color=color, transparent=True, depthWrite=False)))
        group.add(sprite)
        return sprite
    sprites = [fn() for i in irange(count)]
    duration = lifetime + (count - 1) * stagger

    def setAge(age, *_):
        if not is_finite(age):
            raise JsTypeError("Expected a finite plume age")
        active = age > 0 and age < duration
        for i in irange(count):
            sprite = sprites[i]
            u = T.MathUtils.clamp(div(age - i * stagger, lifetime), 0, 1) if active else 0
            drift = math.sin(u * math.pi / 2)
            sprite.position.set(driftX * drift - 0.035 * math.sin(i + 5 * u) * u,
                rise * u + 0.11 * u * math.sin(1.65 * i + 4 * u), driftZ * drift - 0.12 * u * math.cos(i * 0.65 + 3
                * u))
            width = 0.046 + spread * drift
            sprite.scale.set(width, width * (0.72 + 0.19 * math.cos(i)), 1)
            sprite.material.rotation = i * 0.45 + u * 0.6
            sprite.material.opacity = opacity * T.MathUtils.smootherstep(u, 0, 0.095) * (1 - T.MathUtils.smootherstep(u,
                0.24, 1))
            sprite.visible = sprite.material.opacity > 0

    setAge(0)
    return expose(group, Obj(setAge=setAge), Obj(), Obj(duration=duration, count=count))

