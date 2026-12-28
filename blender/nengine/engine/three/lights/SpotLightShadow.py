# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/lights/SpotLightShadow.js, shortened to the used part. Do not edit.
from ...js import div, undefined
from .LightShadow import LightShadow
from ..math.MathUtils import RAD2DEG
from ..cameras.PerspectiveCamera import PerspectiveCamera

class SpotLightShadow(LightShadow):
    def __init__(self):
        super().__init__(PerspectiveCamera(50, 1, 0.5, 500))

        self.isSpotLightShadow = True

        self.focus = 1

        self.aspect = 1

    def updateMatrices(self, light=undefined):
        camera = self.camera

        fov = RAD2DEG * 2 * light.angle * self.focus
        aspect = div(self.mapSize.width, self.mapSize.height) * self.aspect
        far = light.distance or camera.far

        if fov != camera.fov or aspect != camera.aspect or far != camera.far:
            camera.fov = fov
            camera.aspect = aspect
            camera.far = far
            camera.updateProjectionMatrix()

        super().updateMatrices(light)

    def copy(self, source, *_):
        super().copy(source)

        self.focus = source.focus
        self.aspect = source.aspect

        return self

    def toJSON(self, *_):
        object_ = super().toJSON()

        object_.focus = self.focus
        object_.aspect = self.aspect

        return object_

