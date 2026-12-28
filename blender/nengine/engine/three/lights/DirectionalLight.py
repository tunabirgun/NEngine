# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/lights/DirectionalLight.js, shortened to the used part. Do not edit.
from ...js import undefined
from .Light import Light
from .DirectionalLightShadow import DirectionalLightShadow
from ..core.Object3D import Object3D

class DirectionalLight(Light):
    def __init__(self, color=undefined, intensity=undefined):
        super().__init__(color, intensity)

        self.isDirectionalLight = True

        self.type = "DirectionalLight"

        self.position.copy(Object3D.DEFAULT_UP)
        self.updateMatrix()

        self.target = Object3D()

        self.shadow = DirectionalLightShadow()

    def dispose(self):
        super().dispose()

        self.shadow.dispose()

    def copy(self, source, *_):
        super().copy(source)

        self.target = source.target.clone()
        self.shadow = source.shadow.clone()

        return self

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.object.shadow = self.shadow.toJSON()
        data.object.target = self.target.uuid

        return data

