# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/lights/PointLight.js, shortened to the used part. Do not edit.
import math
from ...js import undefined
from .Light import Light
from .PointLightShadow import PointLightShadow

class PointLight(Light):
    def __init__(self, color=undefined, intensity=undefined, distance=undefined, decay=undefined):
        if distance is undefined:
            distance = 0
        if decay is undefined:
            decay = 2
        super().__init__(color, intensity)

        self.isPointLight = True

        self.type = "PointLight"

        self.distance = distance

        self.decay = decay

        self.shadow = PointLightShadow()

    @property
    def power(self):
        return self.intensity * 4 * math.pi

    @power.setter
    def power(self, power):
        self.intensity = power / (4 * math.pi)

    def dispose(self):
        super().dispose()

        self.shadow.dispose()

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        self.distance = source.distance
        self.decay = source.decay

        self.shadow = source.shadow.clone()

        return self

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.object.distance = self.distance
        data.object.decay = self.decay

        data.object.shadow = self.shadow.toJSON()

        return data

