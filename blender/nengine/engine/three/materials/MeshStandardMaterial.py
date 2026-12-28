# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/materials/MeshStandardMaterial.js, shortened to the used part. Do not edit.
from ...js import Obj, undefined
from ..constants import TangentSpaceNormalMap
from .Material import Material
from ..math.Vector2 import Vector2
from ..math.Color import Color
from ..math.Euler import Euler

class MeshStandardMaterial(Material):
    def __init__(self, parameters=undefined):
        super().__init__()

        self.isMeshStandardMaterial = True

        self.type = "MeshStandardMaterial"

        self.defines = Obj(STANDARD="")

        self.color = Color(0xffffff)

        self.roughness = 1.0

        self.metalness = 0.0

        self.map = None

        self.lightMap = None

        self.lightMapIntensity = 1.0

        self.aoMap = None

        self.aoMapIntensity = 1.0

        self.emissive = Color(0x000000)

        self.emissiveIntensity = 1.0

        self.emissiveMap = None

        self.bumpMap = None

        self.bumpScale = 1

        self.normalMap = None

        self.normalMapType = TangentSpaceNormalMap

        self.normalScale = Vector2(1, 1)

        self.displacementMap = None

        self.displacementScale = 1

        self.displacementBias = 0

        self.roughnessMap = None

        self.metalnessMap = None

        self.alphaMap = None

        self.envMap = None

        self.envMapRotation = Euler()

        self.envMapIntensity = 1.0

        self.wireframe = False

        self.wireframeLinewidth = 1

        self.wireframeLinecap = "round"

        self.wireframeLinejoin = "round"

        self.flatShading = False

        self.fog = True

        self.setValues(parameters)

    def copy(self, source, *_):
        super().copy(source)

        self.defines = Obj(STANDARD="")

        self.color.copy(source.color)
        self.roughness = source.roughness
        self.metalness = source.metalness

        self.map = source.map

        self.lightMap = source.lightMap
        self.lightMapIntensity = source.lightMapIntensity

        self.aoMap = source.aoMap
        self.aoMapIntensity = source.aoMapIntensity

        self.emissive.copy(source.emissive)
        self.emissiveMap = source.emissiveMap
        self.emissiveIntensity = source.emissiveIntensity

        self.bumpMap = source.bumpMap
        self.bumpScale = source.bumpScale

        self.normalMap = source.normalMap
        self.normalMapType = source.normalMapType
        self.normalScale.copy(source.normalScale)

        self.displacementMap = source.displacementMap
        self.displacementScale = source.displacementScale
        self.displacementBias = source.displacementBias

        self.roughnessMap = source.roughnessMap

        self.metalnessMap = source.metalnessMap

        self.alphaMap = source.alphaMap

        self.envMap = source.envMap
        self.envMapRotation.copy(source.envMapRotation)
        self.envMapIntensity = source.envMapIntensity

        self.wireframe = source.wireframe
        self.wireframeLinewidth = source.wireframeLinewidth
        self.wireframeLinecap = source.wireframeLinecap
        self.wireframeLinejoin = source.wireframeLinejoin

        self.flatShading = source.flatShading

        self.fog = source.fog

        return self

