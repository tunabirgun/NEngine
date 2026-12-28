# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/lights/Light.js, shortened to the used part. Do not edit.
from ...js import undefined
from ..core.Object3D import Object3D
from ..math.Color import Color

class Light(Object3D):
    def __init__(self, color=undefined, intensity=undefined):
        if intensity is undefined:
            intensity = 1
        super().__init__()

        self.isLight = True

        self.type = "Light"

        self.color = Color(color)

        self.intensity = intensity

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        self.color.copy(source.color)
        self.intensity = source.intensity

        return self

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.object.color = self.color.getHex()
        data.object.intensity = self.intensity

        return data

