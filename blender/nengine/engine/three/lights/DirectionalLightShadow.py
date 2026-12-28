# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/lights/DirectionalLightShadow.js, shortened to the used part. Do not edit.
from .LightShadow import LightShadow
from ..cameras.OrthographicCamera import OrthographicCamera

class DirectionalLightShadow(LightShadow):
    def __init__(self):
        super().__init__(OrthographicCamera(-5, 5, 5, -5, 0.5, 500))

        self.isDirectionalLightShadow = True

