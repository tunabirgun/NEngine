# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/lights/PointLightShadow.js, shortened to the used part. Do not edit.
from .LightShadow import LightShadow
from ..cameras.PerspectiveCamera import PerspectiveCamera

class PointLightShadow(LightShadow):
    def __init__(self):
        super().__init__(PerspectiveCamera(90, 1, 0.5, 500))

        self.isPointLightShadow = True

