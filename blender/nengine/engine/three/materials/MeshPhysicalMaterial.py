# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/materials/MeshPhysicalMaterial.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, define_property, div, undefined
from ..math.Vector2 import Vector2
from .MeshStandardMaterial import MeshStandardMaterial
from ..math.Color import Color
from ..math.MathUtils import clamp
from ..utils import warnOnce

class MeshPhysicalMaterial(MeshStandardMaterial):
    def __init__(self, parameters=undefined):
        super().__init__()

        self.isMeshPhysicalMaterial = True

        self.defines = Obj(STANDARD="", PHYSICAL="")

        self.type = "MeshPhysicalMaterial"

        self.anisotropyRotation = 0

        self.anisotropyMap = None

        self.clearcoatMap = None

        self.clearcoatRoughness = 0.0

        self.clearcoatRoughnessMap = None

        self.clearcoatNormalScale = Vector2(1, 1)

        self.clearcoatNormalMap = None

        self.diffuseRoughnessMap = None

        self.ior = 1.5

        def set_(reflectivity=undefined, *_):
            own.ior = div(1 + 0.4 * reflectivity, 1 - 0.4 * reflectivity)
        define_property(self, "reflectivity", (own := Obj(get=lambda *_: clamp(div(2.5 * (own.ior - 1), own.ior + 1), 0,
            1), set=set_)))

        self.iridescenceMap = None

        self.iridescenceIOR = 1.3

        self.iridescenceThicknessMinimum = 100

        self.iridescenceThicknessMaximum = 400

        self.iridescenceThicknessMap = None

        self.sheenColor = Color(0x000000)

        self.sheenColorMap = None

        self.sheenRoughness = 1.0

        self.sheenRoughnessMap = None

        self.transmissionMap = None

        self.thickness = 0

        self.thicknessMap = None

        self.attenuationDistance = math.inf

        self.attenuationColor = Color(1, 1, 1)

        self.specularIntensity = 1.0

        self.specularIntensityMap = None

        self.specularColor = Color(1, 1, 1)

        self.specularColorMap = None

        self._anisotropy = 0
        self._clearcoat = 0
        self._diffuseRoughness = 0
        self._dispersion = 0
        self._iridescence = 0
        self._retroreflectivity = 0
        self._sheen = 0.0
        self._transmission = 0

        self.setValues(parameters)

    @property
    def anisotropy(self):
        return self._anisotropy

    @anisotropy.setter
    def anisotropy(self, value):
        if (self._anisotropy > 0) != (value > 0):
            self.version += 1

        self._anisotropy = value

    @property
    def clearcoat(self):
        return self._clearcoat

    @clearcoat.setter
    def clearcoat(self, value):
        if (self._clearcoat > 0) != (value > 0):
            self.version += 1

        self._clearcoat = value

    @property
    def diffuseRoughness(self):
        return self._diffuseRoughness

    @diffuseRoughness.setter
    def diffuseRoughness(self, value):
        if (self._diffuseRoughness > 0) != (value > 0):
            self.version += 1

        self._diffuseRoughness = value

    @property
    def iridescence(self):
        return self._iridescence

    @iridescence.setter
    def iridescence(self, value):
        if (self._iridescence > 0) != (value > 0):
            self.version += 1

        self._iridescence = value

    @property
    def dispersion(self):
        return self._dispersion

    @dispersion.setter
    def dispersion(self, value):
        if (self._dispersion > 0) != (value > 0):
            self.version += 1

        self._dispersion = value

    @property
    def retroreflectivity(self):
        return self._retroreflectivity

    @retroreflectivity.setter
    def retroreflectivity(self, value):
        if (self._retroreflectivity > 0) != (value > 0):
            self.version += 1

        self._retroreflectivity = value

    @property
    def sheen(self):
        return self._sheen

    @sheen.setter
    def sheen(self, value):
        if (self._sheen > 0) != (value > 0):
            self.version += 1

        self._sheen = value

    @property
    def transmission(self):
        return self._transmission

    @transmission.setter
    def transmission(self, value):
        if (self._transmission > 0) != (value > 0):
            self.version += 1

        self._transmission = value

    @property
    def iridescenceThicknessRange(self):
        warnOnce("MeshPhysicalMaterial: The \"iridescenceThicknessRange\" property has been replaced by \"iridescenceThicknessMinimum\" and \"iridescenceThicknessMaximum\".")

        return [self.iridescenceThicknessMinimum, self.iridescenceThicknessMaximum]

    @iridescenceThicknessRange.setter
    def iridescenceThicknessRange(self, value):
        warnOnce("MeshPhysicalMaterial: The \"iridescenceThicknessRange\" property has been replaced by \"iridescenceThicknessMinimum\" and \"iridescenceThicknessMaximum\".")

        self.iridescenceThicknessMinimum = value[0]
        self.iridescenceThicknessMaximum = value[1]

    def copy(self, source, *_):
        super().copy(source)

        self.defines = Obj(STANDARD="", PHYSICAL="")

        self.anisotropy = source.anisotropy
        self.anisotropyRotation = source.anisotropyRotation
        self.anisotropyMap = source.anisotropyMap

        self.clearcoat = source.clearcoat
        self.clearcoatMap = source.clearcoatMap
        self.clearcoatRoughness = source.clearcoatRoughness
        self.clearcoatRoughnessMap = source.clearcoatRoughnessMap
        self.clearcoatNormalMap = source.clearcoatNormalMap
        self.clearcoatNormalScale.copy(source.clearcoatNormalScale)
        self.diffuseRoughness = source.diffuseRoughness
        self.diffuseRoughnessMap = source.diffuseRoughnessMap

        self.dispersion = source.dispersion
        self.ior = source.ior

        self.iridescence = source.iridescence
        self.iridescenceMap = source.iridescenceMap
        self.iridescenceIOR = source.iridescenceIOR
        self.iridescenceThicknessMinimum = source.iridescenceThicknessMinimum
        self.iridescenceThicknessMaximum = source.iridescenceThicknessMaximum
        self.iridescenceThicknessMap = source.iridescenceThicknessMap

        self.retroreflectivity = source.retroreflectivity

        self.sheen = source.sheen
        self.sheenColor.copy(source.sheenColor)
        self.sheenColorMap = source.sheenColorMap
        self.sheenRoughness = source.sheenRoughness
        self.sheenRoughnessMap = source.sheenRoughnessMap

        self.transmission = source.transmission
        self.transmissionMap = source.transmissionMap

        self.thickness = source.thickness
        self.thicknessMap = source.thicknessMap
        self.attenuationDistance = source.attenuationDistance
        self.attenuationColor.copy(source.attenuationColor)

        self.specularIntensity = source.specularIntensity
        self.specularIntensityMap = source.specularIntensityMap
        self.specularColor.copy(source.specularColor)
        self.specularColorMap = source.specularColorMap

        return self

