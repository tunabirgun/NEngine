# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/lights/HemisphereLight.js, shortened to the used part. Do not edit.
from ...js import undefined
from .Light import Light
from ..math.Color import Color
from ..core.Object3D import Object3D

class HemisphereLight(Light):
    def __init__(self, skyColor=undefined, groundColor=undefined, intensity=undefined):
        super().__init__(skyColor, intensity)

        self.isHemisphereLight = True

        self.type = "HemisphereLight"

        self.position.copy(Object3D.DEFAULT_UP)
        self.updateMatrix()

        self.groundColor = Color(groundColor)

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        self.groundColor.copy(source.groundColor)

        return self

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.object.groundColor = self.groundColor.getHex()

        return data

