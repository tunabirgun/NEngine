# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/textures/Texture.js, shortened to the used part. Do not edit.
from ...js import Obj, at, define_property, get, json_parse, json_text, keys, put, set_length, slice_of, undefined
from ..core.EventDispatcher import EventDispatcher
from ..constants import (ClampToEdgeWrapping, UnsignedByteType, RGBAFormat, LinearMipmapLinearFilter, LinearFilter,
    UVMapping, NoColorSpace)
from ..math.MathUtils import generateUUID
from ..math.Vector2 import Vector2
from ..math.Vector3 import Vector3
from ..math.Matrix3 import Matrix3
from .TextureSource import TextureSource
from ..utils import warn

_textureId = 0

_tempVec3 = Vector3()

class Texture(EventDispatcher):
    def __init__(self, image=undefined, mapping=undefined, wrapS=undefined, wrapT=undefined, magFilter=undefined,
            minFilter=undefined, format=undefined, type_=undefined, anisotropy=undefined, colorSpace=undefined):
        global _textureId
        if image is undefined:
            image = Texture.DEFAULT_IMAGE
        if mapping is undefined:
            mapping = Texture.DEFAULT_MAPPING
        if wrapS is undefined:
            wrapS = ClampToEdgeWrapping
        if wrapT is undefined:
            wrapT = ClampToEdgeWrapping
        if magFilter is undefined:
            magFilter = LinearFilter
        if minFilter is undefined:
            minFilter = LinearMipmapLinearFilter
        if format is undefined:
            format = RGBAFormat
        if type_ is undefined:
            type_ = UnsignedByteType
        if anisotropy is undefined:
            anisotropy = Texture.DEFAULT_ANISOTROPY
        if colorSpace is undefined:
            colorSpace = NoColorSpace
        super().__init__()

        self.isTexture = True

        define_property(self, "id", Obj(value=(_textureId := _textureId + 1) - 1))

        self.uuid = generateUUID()

        self.name = ""

        self.source = TextureSource(image)

        self.mipmaps = []

        self.mapping = mapping

        self.channel = 0

        self.wrapS = wrapS

        self.wrapT = wrapT

        self.magFilter = magFilter

        self.minFilter = minFilter

        self.anisotropy = anisotropy

        self.format = format

        self.internalFormat = None

        self.type = type_

        self.offset = Vector2(0, 0)

        self.repeat = Vector2(1, 1)

        self.center = Vector2(0, 0)

        self.rotation = 0

        self.matrixAutoUpdate = True

        self.matrix = Matrix3()

        self.generateMipmaps = True

        self.mipmapsAutoUpdate = True

        self.premultiplyAlpha = False

        self.flipY = True

        self.unpackAlignment = 4

        self.colorSpace = colorSpace

        self.userData = Obj()

        self.updateRanges = []

        self.version = 0

        self.onUpdate = None

        self.renderTarget = None

        self.isRenderTargetTexture = False

        self.isArrayTexture = True if image and image.depth and image.depth > 1 else False

        self.pmremVersion = 0

        self.isPMREMTexture = False

        self.normalized = False

    @property
    def width(self, *_):
        return self.source.getSize(_tempVec3).x

    @property
    def height(self, *_):
        return self.source.getSize(_tempVec3).y

    @property
    def depth(self, *_):
        return self.source.getSize(_tempVec3).z

    @property
    def image(self):
        return self.source.data

    @image.setter
    def image(self, value):
        self.source.data = value

    def updateMatrix(self):
        self.matrix.setUvTransform(self.offset.x, self.offset.y, self.repeat.x, self.repeat.y, self.rotation,
            self.center.x, self.center.y)

    def addUpdateRange(self, start, count):
        self.updateRanges.append(Obj(start=start, count=count))

    def clearUpdateRanges(self):
        set_length(self.updateRanges, 0)

    def clone(self, *_):
        return type(self)().copy(self)

    def copy(self, source, *_):
        self.name = source.name

        self.source = source.source
        self.mipmaps = slice_of(source.mipmaps, 0)

        self.mapping = source.mapping
        self.channel = source.channel

        self.wrapS = source.wrapS
        self.wrapT = source.wrapT

        self.magFilter = source.magFilter
        self.minFilter = source.minFilter

        self.anisotropy = source.anisotropy

        self.format = source.format
        self.internalFormat = source.internalFormat
        self.type = source.type
        self.normalized = source.normalized

        self.offset.copy(source.offset)
        self.repeat.copy(source.repeat)
        self.center.copy(source.center)
        self.rotation = source.rotation

        self.matrixAutoUpdate = source.matrixAutoUpdate
        self.matrix.copy(source.matrix)

        self.generateMipmaps = source.generateMipmaps
        self.mipmapsAutoUpdate = source.mipmapsAutoUpdate
        self.premultiplyAlpha = source.premultiplyAlpha
        self.flipY = source.flipY
        self.unpackAlignment = source.unpackAlignment
        self.colorSpace = source.colorSpace

        self.renderTarget = source.renderTarget
        self.isRenderTargetTexture = get(source, "isRenderTargetTexture")
        self.isPMREMTexture = get(source, "isPMREMTexture")
        self.isArrayTexture = get(source, "isArrayTexture")

        self.userData = json_parse(json_text(source.userData))

        self.needsUpdate = True

        return self

    def setValues(self, values):
        for key in keys(values):
            newValue = at(values, key)

            if newValue is undefined:
                warn(f"Texture.setValues(): parameter '{key}' has value of undefined.")
                continue

            currentValue = at(self, key)

            if currentValue is undefined:
                warn(f"Texture.setValues(): property '{key}' does not exist.")
                continue

            if currentValue and newValue and (get(currentValue, "isVector2") and get(newValue, "isVector2")):
                currentValue.copy(newValue)
            elif currentValue and newValue and (get(currentValue, "isVector3") and get(newValue, "isVector3")):
                currentValue.copy(newValue)
            elif currentValue and newValue and (get(currentValue, "isMatrix3") and get(newValue, "isMatrix3")):
                currentValue.copy(newValue)
            else:
                self[key] = newValue

    def toJSON(self, meta=undefined, *_):
        isRootObject = meta is undefined or isinstance(meta, str)

        if not isRootObject and at(meta.textures, self.uuid) is not undefined:
            return meta.textures[self.uuid]

        output = Obj(metadata=Obj(version=4.7, type="Texture", generator="Texture.toJSON"), uuid=self.uuid,
            name=self.name, image=self.source.toJSON(meta).uuid, mapping=self.mapping, channel=self.channel,
            repeat=[self.repeat.x, self.repeat.y], offset=[self.offset.x, self.offset.y], center=[self.center.x,
            self.center.y], rotation=self.rotation, wrap=[self.wrapS, self.wrapT], format=self.format,
            internalFormat=self.internalFormat, type=self.type, normalized=self.normalized, colorSpace=self.colorSpace,
            minFilter=self.minFilter, magFilter=self.magFilter, anisotropy=self.anisotropy, flipY=self.flipY,
            generateMipmaps=self.generateMipmaps, mipmapsAutoUpdate=self.mipmapsAutoUpdate,
            premultiplyAlpha=self.premultiplyAlpha, unpackAlignment=self.unpackAlignment)

        if len(keys(self.userData)) > 0:
            output.userData = self.userData

        if not isRootObject:
            put(meta.textures, self.uuid, output)

        return output

    def dispose(self):
        self.dispatchEvent(Obj(type="dispose"))

    needsUpdate = property(lambda self: undefined)

    @needsUpdate.setter
    def needsUpdate(self, value):
        if value is True:
            self.version += 1
            self.source.needsUpdate = True

Texture.DEFAULT_IMAGE = None

Texture.DEFAULT_MAPPING = UVMapping

Texture.DEFAULT_ANISOTROPY = 1
