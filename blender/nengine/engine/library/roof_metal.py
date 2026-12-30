# SPDX-License-Identifier: MIT
# Translated from src/library/roof_metal.js. Do not edit.
import math
from ..js import (Float32Array, JsTypeError, Obj, RangeError, Uint8Array, div, fields, irange, iround, is_finite,
    undefined)
from ..core.math import hashSeed
from .streetscape.raster import fbm, mix, noise, step

# Amplify shallow slopes for byte precision and undo it with the material's normalScale.
normalScale = 0.125

# Differentiate in metres. The opposite eave is never a neighbour, even at the edges.
def reliefNormals(height, w, h, dx, dz=undefined):
    normal = Uint8Array(w * h * 4)
    for j in irange(h):
        back = max(0, j - 1)
        front = min(h - 1, j + 1)
        for i in irange(w):
            left = max(0, i - 1)
            right = min(w - 1, i + 1)
            nx = div(height[j * w + left] - height[j * w + right], (right - left) * dx)
            nz = div(height[back * w + i] - height[front * w + i], (front - back) * dz)
            scale = 127.5 / math.sqrt(normalScale * normalScale + nx * nx + nz * nz)
            k = 4 * (j * w + i)
            normal[k] = iround(127.5 + nx * scale)
            normal[k + 1] = iround(127.5 + nz * scale)
            normal[k + 2] = iround(127.5 + normalScale * scale)
            normal[k + 3] = 255
    return normal

def createRoofMetal(K, opts=undefined):
    """Use one material for the whole roof, including seams. In local metres,
    u = (x - xMin) / width and v = (z - zMin) / depth. Runoff follows the shorter axis.
    """
    width, depth, seed, finish = fields(opts, width=undefined, depth=undefined, seed=1729, finish="verdigris")
    if not all(is_finite(n) and n > 0 for n in [width, depth]):
        raise RangeError("Expected positive roof dimensions in metres")
    if finish != "verdigris" and finish != "zinc":
        raise RangeError("Unknown roof metal finish")
    if not is_finite(seed) and not isinstance(seed, str):
        raise JsTypeError("Expected a numeric or string seed")

    T = K.T
    zinc = finish == "zinc"
    s = hashSeed(seed)
    ppm = min(48, div(1536, max(width, depth)))
    w = max(2, iround(width * ppm))
    h = max(2, iround(depth * ppm))
    dx = width / w
    dz = depth / h
    color = Uint8Array(w * h * 4)
    packed = Uint8Array(w * h * 4)
    height = Float32Array(w * h)
    for j in range(h):
        z = (j + 0.5) * dz
        for i in range(w):
            x = (i + 0.5) * dx
            k = 4 * (j * w + i)
            # Rotate the broad washes off the seam grid. Runoff bends slightly within each wash.
            wash = fbm(0.32 * x + 0.18 * z, 0.32 * z - 0.18 * x, s) - 0.5
            across = z if width < depth else x
            down = x if width < depth else z
            streak = noise(9 * across + 1.4 * wash, 0.85 * down, s + 19) - 0.5
            grain = noise(6.4 * x - 4.8 * z, 6.4 * z + 4.8 * x, s + 31) - 0.5
            tone = 45 * wash + 14 * streak + 7 * grain
            wear = step(0.2, 0.72, grain + 0.35 * streak - 0.57 * wash)
            if zinc:
                color[k] = iround(171 + 0.72 * tone)
                color[k + 1] = iround(178 + 0.72 * tone)
                color[k + 2] = iround(181 + 0.68 * tone)
            else:
                color[k] = iround(mix(94 + 0.8 * tone, 168, wear))
                color[k + 1] = iround(mix(139 + tone, 123, wear))
                color[k + 2] = iround(mix(127 + tone + 9 * wash, 88, wear))
            color[k + 3] = 255
            oxide = 0.18 * wash + 0.09 * streak + 0.05 * grain
            rough = (0.51 if zinc else 0.66) + oxide
            metal = (0.48 if zinc else 0.12) - 0.13 * wash
            packed[k] = 255
            packed[k + 1] = iround(255 * mix(rough, 0.36, wear))
            packed[k + 2] = iround(255 * mix(metal, 0.68, wear))
            packed[k + 3] = 255
            height[j * w + i] = 0.024 * oxide - 0.0012 * wear

    def texture(data, colorSpace=undefined, *_):
        if colorSpace is undefined:
            colorSpace = T.NoColorSpace
        map = T.DataTexture(data, w, h)
        map.colorSpace = colorSpace
        map.magFilter = T.LinearFilter
        map.minFilter = T.LinearMipmapLinearFilter
        map.generateMipmaps = True
        map.anisotropy = 8
        map.needsUpdate = True
        return map

    orm = texture(packed)
    return K.mat("#FFFFFF", 1, 1, Obj(name=finish, map=texture(color, T.SRGBColorSpace), roughnessMap=orm,
        metalnessMap=orm, normalMap=texture(reliefNormals(height, w, h, dx, dz)), normalScale=T.Vector2(normalScale,
        normalScale)))

