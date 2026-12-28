# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/materials/MeshBasicMaterial.js, shortened to the used part. Do not edit.
from ...js import undefined
from .Material import Material
from ..constants import MultiplyOperation
from ..math.Color import Color
from ..math.Euler import Euler

class MeshBasicMaterial(Material):
    def __init__(self, parameters=undefined):
        super().__init__()

        self.isMeshBasicMaterial = True

        self.type = "MeshBasicMaterial"

        self.color = Color(0xffffff)

        self.map = None

        self.lightMap = None

        self.lightMapIntensity = 1.0

        self.aoMap = None

        self.aoMapIntensity = 1.0

        self.specularMap = None

        self.alphaMap = None

        self.envMap = None

        self.envMapRotation = Euler()

        self.combine = MultiplyOperation

        self.reflectivity = 1

        self.refractionRatio = 0.98

        self.wireframe = False

        self.wireframeLinewidth = 1

        self.wireframeLinecap = "round"

        self.wireframeLinejoin = "round"

        self.fog = True

        self.setValues(parameters)

    def copy(self, source, *_):
        super().copy(source)

        self.color.copy(source.color)

        self.map = source.map

        self.lightMap = source.lightMap
        self.lightMapIntensity = source.lightMapIntensity

        self.aoMap = source.aoMap
        self.aoMapIntensity = source.aoMapIntensity

        self.specularMap = source.specularMap

        self.alphaMap = source.alphaMap

        self.envMap = source.envMap
        self.envMapRotation.copy(source.envMapRotation)
        self.combine = source.combine
        self.reflectivity = source.reflectivity
        self.refractionRatio = source.refractionRatio

        self.wireframe = source.wireframe
        self.wireframeLinewidth = source.wireframeLinewidth
        self.wireframeLinecap = source.wireframeLinecap
        self.wireframeLinejoin = source.wireframeLinejoin

        self.fog = source.fog

        return self

