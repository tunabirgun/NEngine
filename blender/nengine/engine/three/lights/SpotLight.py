# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/lights/SpotLight.js, shortened to the used part. Do not edit.
import math
from ...js import get, undefined
from .Light import Light
from .SpotLightShadow import SpotLightShadow
from ..core.Object3D import Object3D

class SpotLight(Light):
    def __init__(self, color=undefined, intensity=undefined, distance=undefined, angle=undefined, penumbra=undefined,
            decay=undefined):
        if distance is undefined:
            distance = 0
        if angle is undefined:
            angle = math.pi / 3
        if penumbra is undefined:
            penumbra = 0
        if decay is undefined:
            decay = 2
        super().__init__(color, intensity)

        self.isSpotLight = True

        self.type = "SpotLight"

        self.position.copy(Object3D.DEFAULT_UP)
        self.updateMatrix()

        self.target = Object3D()

        self.distance = distance

        self.angle = angle

        self.penumbra = penumbra

        self.decay = decay

        self.map = None

        self.shadow = SpotLightShadow()

    @property
    def power(self):
        return self.intensity * math.pi

    @power.setter
    def power(self, power):
        self.intensity = power / math.pi

    def dispose(self):
        super().dispose()

        self.shadow.dispose()

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        self.distance = source.distance
        self.angle = source.angle
        self.penumbra = source.penumbra
        self.decay = source.decay

        self.target = source.target.clone()
        self.map = source.map
        self.shadow = source.shadow.clone()

        return self

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.object.distance = self.distance
        data.object.angle = self.angle
        data.object.decay = self.decay
        data.object.penumbra = self.penumbra

        data.object.target = self.target.uuid

        if self.map and get(self.map, "isTexture"):
            data.object.map = self.map.toJSON(meta).uuid

        data.object.shadow = self.shadow.toJSON()

        return data

