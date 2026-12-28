# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/materials/SpriteMaterial.js, shortened to the used part. Do not edit.
from ...js import undefined
from .Material import Material
from ..math.Color import Color

class SpriteMaterial(Material):
    def __init__(self, parameters=undefined):
        super().__init__()

        self.isSpriteMaterial = True

        self.type = "SpriteMaterial"

        self.color = Color(0xffffff)

        self.map = None

        self.alphaMap = None

        self.rotation = 0

        self.sizeAttenuation = True

        self.transparent = True

        self.fog = True

        self.setValues(parameters)

    def copy(self, source, *_):
        super().copy(source)

        self.color.copy(source.color)

        self.map = source.map

        self.alphaMap = source.alphaMap

        self.rotation = source.rotation

        self.sizeAttenuation = source.sizeAttenuation

        self.fog = source.fog

        return self

