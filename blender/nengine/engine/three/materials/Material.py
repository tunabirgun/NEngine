# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/materials/Material.js, shortened to the used part. Do not edit.
from ...js import (Obj, at, define_property, get, is_number, json_parse, json_text, keys, length, remove_key, text,
    to_string, truthy, undefined)
from ..math.Color import Color
from ..core.EventDispatcher import EventDispatcher
from ..constants import (FrontSide, NormalBlending, LessEqualDepth, AddEquation, OneMinusSrcAlphaFactor, SrcAlphaFactor,
    AlwaysStencilFunc, KeepStencilOp)
from ..math.MathUtils import generateUUID
from ..utils import warn
from ..math.Vector2 import Vector2
from ..math.Plane import Plane

_materialId = 0

class Material(EventDispatcher):
    def __init__(self):
        global _materialId
        super().__init__()

        self.isMaterial = True

        define_property(self, "id", Obj(value=(_materialId := _materialId + 1) - 1))

        self.uuid = generateUUID()

        self.name = ""

        self.type = "Material"

        self.blending = NormalBlending

        self.side = FrontSide

        self.vertexColors = False

        self.opacity = 1

        self.transparent = False

        self.alphaHash = False

        self.blendSrc = SrcAlphaFactor

        self.blendDst = OneMinusSrcAlphaFactor

        self.blendEquation = AddEquation

        self.blendSrcAlpha = None

        self.blendDstAlpha = None

        self.blendEquationAlpha = None

        self.blendColor = Color(0, 0, 0)

        self.blendAlpha = 0

        self.depthFunc = LessEqualDepth

        self.depthTest = True

        self.depthWrite = True

        self.stencilWriteMask = 0xff

        self.stencilFunc = AlwaysStencilFunc

        self.stencilRef = 0

        self.stencilFuncMask = 0xff

        self.stencilFail = KeepStencilOp

        self.stencilZFail = KeepStencilOp

        self.stencilZPass = KeepStencilOp

        self.stencilWrite = False

        self.clippingPlanes = None

        self.clipIntersection = False

        self.clipShadows = False

        self.shadowSide = None

        self.colorWrite = True

        self.precision = None

        self.polygonOffset = False

        self.polygonOffsetFactor = 0

        self.polygonOffsetUnits = 0

        self.dithering = False

        self.alphaToCoverage = False

        self.premultipliedAlpha = False

        self.forceSinglePass = False

        self.allowOverride = True

        self.visible = True

        self.toneMapped = True

        self.userData = Obj()

        self.version = 0

        self._alphaTest = 0

    @property
    def alphaTest(self):
        return self._alphaTest

    @alphaTest.setter
    def alphaTest(self, value):
        if (self._alphaTest > 0) != (value > 0):
            self.version += 1

        self._alphaTest = value

    def onBeforeRender(self):
        pass

    def onBeforeCompile(self, *_):
        pass

    def customProgramCacheKey(self):
        return to_string(self.onBeforeCompile)

    def setValues(self, values):
        if values is undefined:
            return

        for key in keys(values):
            newValue = at(values, key)

            if newValue is undefined:
                warn(f"Material: parameter '{key}' has value of undefined.")
                continue

            currentValue = at(self, key)

            if currentValue is undefined:
                warn(f"Material: '{key}' is not a property of THREE.{text(self.type)}.")
                continue

            if currentValue and get(currentValue, "isColor"):
                currentValue.set(newValue)
            elif currentValue and get(currentValue, "isVector2") and (newValue and get(newValue,
                    "isVector2")) or currentValue and get(currentValue, "isEuler") and (newValue and get(newValue,
                    "isEuler")) or currentValue and get(currentValue, "isVector3") and (newValue and get(newValue,
                    "isVector3")):
                currentValue.copy(newValue)
            else:
                self[key] = newValue

    def toJSON(self, meta=undefined, *_):
        isRootObject = meta is undefined or isinstance(meta, str)

        if isRootObject:
            meta = Obj(textures=Obj(), images=Obj())

        data = Obj(metadata=Obj(version=4.7, type="Material", generator="Material.toJSON"))

        data.uuid = self.uuid
        data.type = self.type

        data.blending = self.blending
        data.side = self.side
        data.shadowSide = self.shadowSide
        data.vertexColors = self.vertexColors

        data.opacity = self.opacity
        data.transparent = self.transparent

        data.blendSrc = self.blendSrc
        data.blendDst = self.blendDst
        data.blendEquation = self.blendEquation
        data.blendSrcAlpha = self.blendSrcAlpha
        data.blendDstAlpha = self.blendDstAlpha
        data.blendEquationAlpha = self.blendEquationAlpha
        data.blendColor = self.blendColor.getHex()
        data.blendAlpha = self.blendAlpha

        data.depthFunc = self.depthFunc
        data.depthTest = self.depthTest
        data.depthWrite = self.depthWrite
        data.colorWrite = self.colorWrite

        data.clipIntersection = self.clipIntersection
        data.clipShadows = self.clipShadows

        data.stencilWriteMask = self.stencilWriteMask
        data.stencilFunc = self.stencilFunc
        data.stencilRef = self.stencilRef
        data.stencilFuncMask = self.stencilFuncMask
        data.stencilFail = self.stencilFail
        data.stencilZFail = self.stencilZFail
        data.stencilZPass = self.stencilZPass
        data.stencilWrite = self.stencilWrite

        data.polygonOffset = self.polygonOffset
        data.polygonOffsetFactor = self.polygonOffsetFactor
        data.polygonOffsetUnits = self.polygonOffsetUnits

        data.dithering = self.dithering

        data.alphaTest = self.alphaTest
        data.alphaHash = self.alphaHash
        data.alphaToCoverage = self.alphaToCoverage
        data.premultipliedAlpha = self.premultipliedAlpha
        data.forceSinglePass = self.forceSinglePass
        data.allowOverride = self.allowOverride

        data.visible = self.visible
        data.toneMapped = self.toneMapped

        data.name = self.name

        if truthy(self.color) and get(self.color, "isColor"):
            data.color = self.color.getHex()

        if self.roughness is not undefined:
            data.roughness = self.roughness
        if self.metalness is not undefined:
            data.metalness = self.metalness

        if self.sheen is not undefined:
            data.sheen = self.sheen
        if self.sheenColor and get(self.sheenColor, "isColor"):
            data.sheenColor = self.sheenColor.getHex()
        if self.sheenRoughness is not undefined:
            data.sheenRoughness = self.sheenRoughness
        if self.emissive and get(self.emissive, "isColor"):
            data.emissive = self.emissive.getHex()
        if self.emissiveIntensity is not undefined:
            data.emissiveIntensity = self.emissiveIntensity

        if self.specular and get(self.specular, "isColor"):
            data.specular = self.specular.getHex()
        if self.specularIntensity is not undefined:
            data.specularIntensity = self.specularIntensity
        if self.specularColor and get(self.specularColor, "isColor"):
            data.specularColor = self.specularColor.getHex()
        if self.shininess is not undefined:
            data.shininess = self.shininess
        if self.clearcoat is not undefined:
            data.clearcoat = self.clearcoat
        if self.clearcoatRoughness is not undefined:
            data.clearcoatRoughness = self.clearcoatRoughness
        if self.diffuseRoughness is not undefined:
            data.diffuseRoughness = self.diffuseRoughness

        if self.diffuseRoughnessMap and get(self.diffuseRoughnessMap, "isTexture"):
            data.diffuseRoughnessMap = self.diffuseRoughnessMap.toJSON(meta).uuid

        if self.clearcoatMap and get(self.clearcoatMap, "isTexture"):
            data.clearcoatMap = self.clearcoatMap.toJSON(meta).uuid

        if self.clearcoatRoughnessMap and get(self.clearcoatRoughnessMap, "isTexture"):
            data.clearcoatRoughnessMap = self.clearcoatRoughnessMap.toJSON(meta).uuid

        if self.clearcoatNormalMap and get(self.clearcoatNormalMap, "isTexture"):
            data.clearcoatNormalMap = self.clearcoatNormalMap.toJSON(meta).uuid
            data.clearcoatNormalScale = self.clearcoatNormalScale.toArray()

        if self.sheenColorMap and get(self.sheenColorMap, "isTexture"):
            data.sheenColorMap = self.sheenColorMap.toJSON(meta).uuid

        if self.sheenRoughnessMap and get(self.sheenRoughnessMap, "isTexture"):
            data.sheenRoughnessMap = self.sheenRoughnessMap.toJSON(meta).uuid

        if self.dispersion is not undefined:
            data.dispersion = self.dispersion
        if self.retroreflectivity is not undefined:
            data.retroreflectivity = self.retroreflectivity

        if self.iridescence is not undefined:
            data.iridescence = self.iridescence
        if self.iridescenceIOR is not undefined:
            data.iridescenceIOR = self.iridescenceIOR
        if self.iridescenceThicknessMinimum is not undefined:
            data.iridescenceThicknessMinimum = self.iridescenceThicknessMinimum
        if self.iridescenceThicknessMaximum is not undefined:
            data.iridescenceThicknessMaximum = self.iridescenceThicknessMaximum

        if self.iridescenceMap and get(self.iridescenceMap, "isTexture"):
            data.iridescenceMap = self.iridescenceMap.toJSON(meta).uuid

        if self.iridescenceThicknessMap and get(self.iridescenceThicknessMap, "isTexture"):
            data.iridescenceThicknessMap = self.iridescenceThicknessMap.toJSON(meta).uuid

        if self.anisotropy is not undefined:
            data.anisotropy = self.anisotropy
        if self.anisotropyRotation is not undefined:
            data.anisotropyRotation = self.anisotropyRotation

        if self.anisotropyMap and get(self.anisotropyMap, "isTexture"):
            data.anisotropyMap = self.anisotropyMap.toJSON(meta).uuid

        if self.map and get(self.map, "isTexture"):
            data.map = self.map.toJSON(meta).uuid
        if self.matcap and get(self.matcap, "isTexture"):
            data.matcap = self.matcap.toJSON(meta).uuid
        if self.alphaMap and get(self.alphaMap, "isTexture"):
            data.alphaMap = self.alphaMap.toJSON(meta).uuid

        if self.lightMap and get(self.lightMap, "isTexture"):
            data.lightMap = self.lightMap.toJSON(meta).uuid
            data.lightMapIntensity = self.lightMapIntensity

        if self.aoMap and get(self.aoMap, "isTexture"):
            data.aoMap = self.aoMap.toJSON(meta).uuid
            data.aoMapIntensity = self.aoMapIntensity

        if self.bumpMap and get(self.bumpMap, "isTexture"):
            data.bumpMap = self.bumpMap.toJSON(meta).uuid
            data.bumpScale = self.bumpScale

        if self.normalMap and get(self.normalMap, "isTexture"):
            data.normalMap = self.normalMap.toJSON(meta).uuid
            data.normalMapType = self.normalMapType
            data.normalScale = self.normalScale.toArray()

        if self.displacementMap and get(self.displacementMap, "isTexture"):
            data.displacementMap = self.displacementMap.toJSON(meta).uuid
            data.displacementScale = self.displacementScale
            data.displacementBias = self.displacementBias

        if self.roughnessMap and get(self.roughnessMap, "isTexture"):
            data.roughnessMap = self.roughnessMap.toJSON(meta).uuid
        if self.metalnessMap and get(self.metalnessMap, "isTexture"):
            data.metalnessMap = self.metalnessMap.toJSON(meta).uuid

        if self.emissiveMap and get(self.emissiveMap, "isTexture"):
            data.emissiveMap = self.emissiveMap.toJSON(meta).uuid
        if self.specularMap and get(self.specularMap, "isTexture"):
            data.specularMap = self.specularMap.toJSON(meta).uuid
        if self.specularIntensityMap and get(self.specularIntensityMap, "isTexture"):
            data.specularIntensityMap = self.specularIntensityMap.toJSON(meta).uuid
        if self.specularColorMap and get(self.specularColorMap, "isTexture"):
            data.specularColorMap = self.specularColorMap.toJSON(meta).uuid

        if self.envMap and get(self.envMap, "isTexture"):
            data.envMap = self.envMap.toJSON(meta).uuid

            if self.combine is not undefined:
                data.combine = self.combine

        if self.envMapRotation is not undefined:
            data.envMapRotation = self.envMapRotation.toArray()
        if self.envMapIntensity is not undefined:
            data.envMapIntensity = self.envMapIntensity
        if self.reflectivity is not undefined:
            data.reflectivity = self.reflectivity
        if self.refractionRatio is not undefined:
            data.refractionRatio = self.refractionRatio

        if self.gradientMap and get(self.gradientMap, "isTexture"):
            data.gradientMap = self.gradientMap.toJSON(meta).uuid

        if self.transmission is not undefined:
            data.transmission = self.transmission
        if self.transmissionMap and get(self.transmissionMap, "isTexture"):
            data.transmissionMap = self.transmissionMap.toJSON(meta).uuid
        if self.thickness is not undefined:
            data.thickness = self.thickness
        if self.thicknessMap and get(self.thicknessMap, "isTexture"):
            data.thicknessMap = self.thicknessMap.toJSON(meta).uuid
        if self.attenuationDistance is not undefined:
            data.attenuationDistance = self.attenuationDistance
        if self.attenuationColor is not undefined:
            data.attenuationColor = self.attenuationColor.getHex()

        if self.size is not undefined:
            data.size = self.size
        if self.sizeAttenuation is not undefined:
            data.sizeAttenuation = self.sizeAttenuation

        if isinstance(self.clippingPlanes, list) and length(self.clippingPlanes) > 0:
            data.clippingPlanes = [plane.toJSON() for plane in self.clippingPlanes]

        if self.rotation is not undefined:
            data.rotation = self.rotation

        if self.depthPacking is not undefined:
            data.depthPacking = self.depthPacking

        if self.linewidth is not undefined:
            data.linewidth = self.linewidth
        if self.linecap is not undefined:
            data.linecap = self.linecap
        if self.linejoin is not undefined:
            data.linejoin = self.linejoin
        if self.dashSize is not undefined:
            data.dashSize = self.dashSize
        if self.gapSize is not undefined:
            data.gapSize = self.gapSize
        if self.scale is not undefined:
            data.scale = self.scale

        if self.wireframe is not undefined:
            data.wireframe = self.wireframe
        if self.wireframeLinewidth is not undefined:
            data.wireframeLinewidth = self.wireframeLinewidth
        if self.wireframeLinecap is not undefined:
            data.wireframeLinecap = self.wireframeLinecap
        if self.wireframeLinejoin is not undefined:
            data.wireframeLinejoin = self.wireframeLinejoin

        if self.flatShading is not undefined:
            data.flatShading = self.flatShading

        if self.fog is not undefined:
            data.fog = self.fog

        if len(keys(self.userData)) > 0:
            data.userData = self.userData

        def extractFromCache(cache):
            values = []

            for key in keys(cache):
                data = at(cache, key)
                remove_key(data, "metadata")
                values.append(data)

            return values

        if isRootObject:
            textures = extractFromCache(meta.textures)
            images = extractFromCache(meta.images)

            if len(textures) > 0:
                data.textures = textures
            if len(images) > 0:
                data.images = images

        return data

    def fromJSON(self, json, textures=undefined):
        if get(json, "uuid") is not undefined:
            self.uuid = get(json, "uuid")
        if get(json, "name") is not undefined:
            self.name = get(json, "name")
        if get(json, "color") is not undefined and self.color is not undefined:
            self.color.setHex(get(json, "color"))
        if get(json, "roughness") is not undefined:
            self.roughness = get(json, "roughness")
        if get(json, "metalness") is not undefined:
            self.metalness = get(json, "metalness")
        if get(json, "sheen") is not undefined:
            self.sheen = get(json, "sheen")
        if get(json, "sheenColor") is not undefined:
            self.sheenColor = Color().setHex(get(json, "sheenColor"))
        if get(json, "sheenRoughness") is not undefined:
            self.sheenRoughness = get(json, "sheenRoughness")
        if get(json, "emissive") is not undefined and self.emissive is not undefined:
            self.emissive.setHex(get(json, "emissive"))
        if get(json, "specular") is not undefined and self.specular is not undefined:
            self.specular.setHex(get(json, "specular"))
        if get(json, "specularIntensity") is not undefined:
            self.specularIntensity = get(json, "specularIntensity")
        if get(json, "specularColor") is not undefined and self.specularColor is not undefined:
            self.specularColor.setHex(get(json, "specularColor"))
        if get(json, "shininess") is not undefined:
            self.shininess = get(json, "shininess")
        if get(json, "clearcoat") is not undefined:
            self.clearcoat = get(json, "clearcoat")
        if get(json, "clearcoatRoughness") is not undefined:
            self.clearcoatRoughness = get(json, "clearcoatRoughness")
        if get(json, "diffuseRoughness") is not undefined:
            self.diffuseRoughness = get(json, "diffuseRoughness")
        if get(json, "dispersion") is not undefined:
            self.dispersion = get(json, "dispersion")
        if get(json, "retroreflectivity") is not undefined:
            self.retroreflectivity = get(json, "retroreflectivity")
        if get(json, "iridescence") is not undefined:
            self.iridescence = get(json, "iridescence")
        if get(json, "iridescenceIOR") is not undefined:
            self.iridescenceIOR = get(json, "iridescenceIOR")
        if get(json, "iridescenceThicknessMinimum") is not undefined:
            self.iridescenceThicknessMinimum = get(json, "iridescenceThicknessMinimum")
        if get(json, "iridescenceThicknessMaximum") is not undefined:
            self.iridescenceThicknessMaximum = get(json, "iridescenceThicknessMaximum")

        if get(json, "iridescenceThicknessRange") is not undefined:
            self.iridescenceThicknessMinimum = get(json, "iridescenceThicknessRange")[0]
            self.iridescenceThicknessMaximum = get(json, "iridescenceThicknessRange")[1]

        if get(json, "transmission") is not undefined:
            self.transmission = get(json, "transmission")
        if get(json, "thickness") is not undefined:
            self.thickness = get(json, "thickness")
        if get(json, "attenuationDistance") is not undefined:
            self.attenuationDistance = get(json, "attenuationDistance")
        if get(json, "attenuationColor") is not undefined and self.attenuationColor is not undefined:
            self.attenuationColor.setHex(get(json, "attenuationColor"))
        if get(json, "anisotropy") is not undefined:
            self.anisotropy = get(json, "anisotropy")
        if get(json, "anisotropyRotation") is not undefined:
            self.anisotropyRotation = get(json, "anisotropyRotation")
        if get(json, "fog") is not undefined:
            self.fog = get(json, "fog")
        if get(json, "flatShading") is not undefined:
            self.flatShading = get(json, "flatShading")
        if get(json, "blending") is not undefined:
            self.blending = get(json, "blending")
        if get(json, "combine") is not undefined:
            self.combine = get(json, "combine")
        if get(json, "side") is not undefined:
            self.side = get(json, "side")
        if get(json, "shadowSide") is not undefined:
            self.shadowSide = get(json, "shadowSide")
        if get(json, "opacity") is not undefined:
            self.opacity = get(json, "opacity")
        if get(json, "transparent") is not undefined:
            self.transparent = get(json, "transparent")
        if get(json, "alphaTest") is not undefined:
            self.alphaTest = get(json, "alphaTest")
        if get(json, "alphaHash") is not undefined:
            self.alphaHash = get(json, "alphaHash")
        if get(json, "depthFunc") is not undefined:
            self.depthFunc = get(json, "depthFunc")
        if get(json, "depthTest") is not undefined:
            self.depthTest = get(json, "depthTest")
        if get(json, "depthWrite") is not undefined:
            self.depthWrite = get(json, "depthWrite")
        if get(json, "colorWrite") is not undefined:
            self.colorWrite = get(json, "colorWrite")
        if get(json, "clippingPlanes") is not undefined:
            self.clippingPlanes = [Plane().fromJSON(plane) for plane in get(json, "clippingPlanes")]
        if get(json, "clipIntersection") is not undefined:
            self.clipIntersection = get(json, "clipIntersection")
        if get(json, "clipShadows") is not undefined:
            self.clipShadows = get(json, "clipShadows")
        if get(json, "depthPacking") is not undefined:
            self.depthPacking = get(json, "depthPacking")
        if get(json, "blendSrc") is not undefined:
            self.blendSrc = get(json, "blendSrc")
        if get(json, "blendDst") is not undefined:
            self.blendDst = get(json, "blendDst")
        if get(json, "blendEquation") is not undefined:
            self.blendEquation = get(json, "blendEquation")
        if get(json, "blendSrcAlpha") is not undefined:
            self.blendSrcAlpha = get(json, "blendSrcAlpha")
        if get(json, "blendDstAlpha") is not undefined:
            self.blendDstAlpha = get(json, "blendDstAlpha")
        if get(json, "blendEquationAlpha") is not undefined:
            self.blendEquationAlpha = get(json, "blendEquationAlpha")
        if get(json, "blendColor") is not undefined and self.blendColor is not undefined:
            self.blendColor.setHex(get(json, "blendColor"))
        if get(json, "blendAlpha") is not undefined:
            self.blendAlpha = get(json, "blendAlpha")
        if get(json, "stencilWriteMask") is not undefined:
            self.stencilWriteMask = get(json, "stencilWriteMask")
        if get(json, "stencilFunc") is not undefined:
            self.stencilFunc = get(json, "stencilFunc")
        if get(json, "stencilRef") is not undefined:
            self.stencilRef = get(json, "stencilRef")
        if get(json, "stencilFuncMask") is not undefined:
            self.stencilFuncMask = get(json, "stencilFuncMask")
        if get(json, "stencilFail") is not undefined:
            self.stencilFail = get(json, "stencilFail")
        if get(json, "stencilZFail") is not undefined:
            self.stencilZFail = get(json, "stencilZFail")
        if get(json, "stencilZPass") is not undefined:
            self.stencilZPass = get(json, "stencilZPass")
        if get(json, "stencilWrite") is not undefined:
            self.stencilWrite = get(json, "stencilWrite")

        if get(json, "wireframe") is not undefined:
            self.wireframe = get(json, "wireframe")
        if get(json, "wireframeLinewidth") is not undefined:
            self.wireframeLinewidth = get(json, "wireframeLinewidth")
        if get(json, "wireframeLinecap") is not undefined:
            self.wireframeLinecap = get(json, "wireframeLinecap")
        if get(json, "wireframeLinejoin") is not undefined:
            self.wireframeLinejoin = get(json, "wireframeLinejoin")

        if get(json, "rotation") is not undefined:
            self.rotation = get(json, "rotation")

        if get(json, "linewidth") is not undefined:
            self.linewidth = get(json, "linewidth")
        if get(json, "linecap") is not undefined:
            self.linecap = get(json, "linecap")
        if get(json, "linejoin") is not undefined:
            self.linejoin = get(json, "linejoin")
        if get(json, "dashSize") is not undefined:
            self.dashSize = get(json, "dashSize")
        if get(json, "gapSize") is not undefined:
            self.gapSize = get(json, "gapSize")
        if get(json, "scale") is not undefined:
            self.scale = get(json, "scale")

        if get(json, "polygonOffset") is not undefined:
            self.polygonOffset = get(json, "polygonOffset")
        if get(json, "polygonOffsetFactor") is not undefined:
            self.polygonOffsetFactor = get(json, "polygonOffsetFactor")
        if get(json, "polygonOffsetUnits") is not undefined:
            self.polygonOffsetUnits = get(json, "polygonOffsetUnits")

        if get(json, "dithering") is not undefined:
            self.dithering = get(json, "dithering")

        if get(json, "alphaToCoverage") is not undefined:
            self.alphaToCoverage = get(json, "alphaToCoverage")
        if get(json, "premultipliedAlpha") is not undefined:
            self.premultipliedAlpha = get(json, "premultipliedAlpha")
        if get(json, "forceSinglePass") is not undefined:
            self.forceSinglePass = get(json, "forceSinglePass")
        if get(json, "allowOverride") is not undefined:
            self.allowOverride = get(json, "allowOverride")

        if get(json, "visible") is not undefined:
            self.visible = get(json, "visible")

        if get(json, "toneMapped") is not undefined:
            self.toneMapped = get(json, "toneMapped")

        if get(json, "userData") is not undefined:
            self.userData = get(json, "userData")

        if get(json, "vertexColors") is not undefined:
            if is_number(get(json, "vertexColors")):
                self.vertexColors = get(json, "vertexColors") > 0
            else:
                self.vertexColors = get(json, "vertexColors")

        if get(json, "size") is not undefined:
            self.size = get(json, "size")
        if get(json, "sizeAttenuation") is not undefined:
            self.sizeAttenuation = get(json, "sizeAttenuation")

        if get(json, "map") is not undefined:
            self.map = at(textures, get(json, "map")) or None
        if get(json, "matcap") is not undefined:
            self.matcap = at(textures, get(json, "matcap")) or None

        if get(json, "alphaMap") is not undefined:
            self.alphaMap = at(textures, get(json, "alphaMap")) or None

        if get(json, "bumpMap") is not undefined:
            self.bumpMap = at(textures, get(json, "bumpMap")) or None
        if get(json, "bumpScale") is not undefined:
            self.bumpScale = get(json, "bumpScale")

        if get(json, "normalMap") is not undefined:
            self.normalMap = at(textures, get(json, "normalMap")) or None
        if get(json, "normalMapType") is not undefined:
            self.normalMapType = get(json, "normalMapType")
        if get(json, "normalScale") is not undefined:
            normalScale = get(json, "normalScale")

            if isinstance(normalScale, list) is False:
                normalScale = [normalScale, normalScale]

            self.normalScale = Vector2().fromArray(normalScale)

        if get(json, "displacementMap") is not undefined:
            self.displacementMap = at(textures, get(json, "displacementMap")) or None
        if get(json, "displacementScale") is not undefined:
            self.displacementScale = get(json, "displacementScale")
        if get(json, "displacementBias") is not undefined:
            self.displacementBias = get(json, "displacementBias")

        if get(json, "roughnessMap") is not undefined:
            self.roughnessMap = at(textures, get(json, "roughnessMap")) or None
        if get(json, "metalnessMap") is not undefined:
            self.metalnessMap = at(textures, get(json, "metalnessMap")) or None

        if get(json, "emissiveMap") is not undefined:
            self.emissiveMap = at(textures, get(json, "emissiveMap")) or None
        if get(json, "emissiveIntensity") is not undefined:
            self.emissiveIntensity = get(json, "emissiveIntensity")

        if get(json, "specularMap") is not undefined:
            self.specularMap = at(textures, get(json, "specularMap")) or None
        if get(json, "specularIntensityMap") is not undefined:
            self.specularIntensityMap = at(textures, get(json, "specularIntensityMap")) or None
        if get(json, "specularColorMap") is not undefined:
            self.specularColorMap = at(textures, get(json, "specularColorMap")) or None

        if get(json, "envMap") is not undefined:
            self.envMap = at(textures, get(json, "envMap")) or None
        if get(json, "envMapRotation") is not undefined:
            self.envMapRotation.fromArray(get(json, "envMapRotation"))
        if get(json, "envMapIntensity") is not undefined:
            self.envMapIntensity = get(json, "envMapIntensity")

        if get(json, "reflectivity") is not undefined:
            self.reflectivity = get(json, "reflectivity")
        if get(json, "refractionRatio") is not undefined:
            self.refractionRatio = get(json, "refractionRatio")

        if get(json, "lightMap") is not undefined:
            self.lightMap = at(textures, get(json, "lightMap")) or None
        if get(json, "lightMapIntensity") is not undefined:
            self.lightMapIntensity = get(json, "lightMapIntensity")

        if get(json, "aoMap") is not undefined:
            self.aoMap = at(textures, get(json, "aoMap")) or None
        if get(json, "aoMapIntensity") is not undefined:
            self.aoMapIntensity = get(json, "aoMapIntensity")

        if get(json, "gradientMap") is not undefined:
            self.gradientMap = at(textures, get(json, "gradientMap")) or None

        if get(json, "clearcoatMap") is not undefined:
            self.clearcoatMap = at(textures, get(json, "clearcoatMap")) or None
        if get(json, "clearcoatRoughnessMap") is not undefined:
            self.clearcoatRoughnessMap = at(textures, get(json, "clearcoatRoughnessMap")) or None
        if get(json, "clearcoatNormalMap") is not undefined:
            self.clearcoatNormalMap = at(textures, get(json, "clearcoatNormalMap")) or None
        if get(json, "clearcoatNormalScale") is not undefined:
            self.clearcoatNormalScale = Vector2().fromArray(get(json, "clearcoatNormalScale"))
        if get(json, "diffuseRoughnessMap") is not undefined:
            self.diffuseRoughnessMap = at(textures, get(json, "diffuseRoughnessMap")) or None

        if get(json, "iridescenceMap") is not undefined:
            self.iridescenceMap = at(textures, get(json, "iridescenceMap")) or None
        if get(json, "iridescenceThicknessMap") is not undefined:
            self.iridescenceThicknessMap = at(textures, get(json, "iridescenceThicknessMap")) or None

        if get(json, "transmissionMap") is not undefined:
            self.transmissionMap = at(textures, get(json, "transmissionMap")) or None
        if get(json, "thicknessMap") is not undefined:
            self.thicknessMap = at(textures, get(json, "thicknessMap")) or None

        if get(json, "anisotropyMap") is not undefined:
            self.anisotropyMap = at(textures, get(json, "anisotropyMap")) or None

        if get(json, "sheenColorMap") is not undefined:
            self.sheenColorMap = at(textures, get(json, "sheenColorMap")) or None
        if get(json, "sheenRoughnessMap") is not undefined:
            self.sheenRoughnessMap = at(textures, get(json, "sheenRoughnessMap")) or None

        return self

    def clone(self, *_):
        return type(self)().copy(self)

    def copy(self, source, *_):
        self.name = source.name

        self.blending = source.blending
        self.side = source.side
        self.vertexColors = source.vertexColors

        self.opacity = source.opacity
        self.transparent = source.transparent

        self.blendSrc = source.blendSrc
        self.blendDst = source.blendDst
        self.blendEquation = source.blendEquation
        self.blendSrcAlpha = source.blendSrcAlpha
        self.blendDstAlpha = source.blendDstAlpha
        self.blendEquationAlpha = source.blendEquationAlpha
        self.blendColor.copy(source.blendColor)
        self.blendAlpha = source.blendAlpha

        self.depthFunc = source.depthFunc
        self.depthTest = source.depthTest
        self.depthWrite = source.depthWrite

        self.stencilWriteMask = source.stencilWriteMask
        self.stencilFunc = source.stencilFunc
        self.stencilRef = source.stencilRef
        self.stencilFuncMask = source.stencilFuncMask
        self.stencilFail = source.stencilFail
        self.stencilZFail = source.stencilZFail
        self.stencilZPass = source.stencilZPass
        self.stencilWrite = source.stencilWrite

        srcPlanes = source.clippingPlanes
        dstPlanes = None

        if srcPlanes is not None:
            n = len(srcPlanes)
            dstPlanes = [undefined] * n

            i = 0
            while i != n:
                dstPlanes[i] = srcPlanes[i].clone()
                i += 1

        self.clippingPlanes = dstPlanes
        self.clipIntersection = source.clipIntersection
        self.clipShadows = source.clipShadows

        self.shadowSide = source.shadowSide

        self.colorWrite = source.colorWrite

        self.precision = source.precision

        self.polygonOffset = source.polygonOffset
        self.polygonOffsetFactor = source.polygonOffsetFactor
        self.polygonOffsetUnits = source.polygonOffsetUnits

        self.dithering = source.dithering

        self.alphaTest = source.alphaTest
        self.alphaHash = source.alphaHash
        self.alphaToCoverage = source.alphaToCoverage
        self.premultipliedAlpha = source.premultipliedAlpha
        self.forceSinglePass = source.forceSinglePass
        self.allowOverride = source.allowOverride

        self.visible = source.visible

        self.toneMapped = source.toneMapped

        self.userData = json_parse(json_text(source.userData))

        return self

    def dispose(self):
        self.dispatchEvent(Obj(type="dispose"))

    needsUpdate = property(lambda self: undefined)

    @needsUpdate.setter
    def needsUpdate(self, value):
        if value is True:
            self.version += 1

