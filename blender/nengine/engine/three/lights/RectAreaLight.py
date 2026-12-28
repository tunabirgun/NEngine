# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/lights/RectAreaLight.js, shortened to the used part. Do not edit.
import math
from ...js import div, undefined
from .Light import Light

class RectAreaLight(Light):
    def __init__(self, color=undefined, intensity=undefined, width=undefined, height=undefined):
        if width is undefined:
            width = 10
        if height is undefined:
            height = 10
        super().__init__(color, intensity)

        self.isRectAreaLight = True

        self.type = "RectAreaLight"

        self.width = width

        self.height = height

    @property
    def power(self):
        return self.intensity * self.width * self.height * math.pi

    @power.setter
    def power(self, power):
        self.intensity = div(power, self.width * self.height * math.pi)

    def copy(self, source, *_):
        super().copy(source)

        self.width = source.width
        self.height = source.height

        return self

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.object.width = self.width
        data.object.height = self.height

        return data

