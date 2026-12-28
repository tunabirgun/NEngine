# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/textures/TextureSource.js, shortened to the used part. Do not edit.
from ...js import Base, Obj, at, define_property, get, truthy, undefined
from ..extras.ImageUtils import ImageUtils
from ..math.MathUtils import generateUUID
from ..utils import warn

_sourceId = 0

def serializeImage(image):
    if not True and isinstance(image, HTMLImageElement) or not True and isinstance(image,
            HTMLCanvasElement) or not True and isinstance(image, ImageBitmap):
        return ImageUtils.getDataURL(image)
    else:
        if truthy(image.data):
            return Obj(data=list(image.data), width=image.width, height=image.height, type=type(image.data).__name__)
        else:
            warn("Texture: Unable to serialize Texture.")
            return Obj()

class TextureSource(Base):
    def __init__(self, data=undefined):
        global _sourceId
        if data is undefined:
            data = None
        self.isTextureSource = True

        define_property(self, "id", Obj(value=(_sourceId := _sourceId + 1) - 1))

        self.uuid = generateUUID()

        self.data = data

        self.dataReady = True

        self.version = 0

    def getSize(self, target):
        data = self.data

        if not True and isinstance(data, HTMLVideoElement):
            target.set(data.videoWidth, data.videoHeight, 0)
        elif not True and isinstance(data, VideoFrame):
            target.set(data.displayWidth, data.displayHeight, 0)
        elif data is not None:
            target.set(data.width or 0, data.height or 0, data.depth or 0)
        else:
            target.set(0, 0, 0)

        return target

    needsUpdate = property(lambda self: undefined)

    @needsUpdate.setter
    def needsUpdate(self, value):
        if value is True:
            self.version += 1

    def toJSON(self, meta=undefined, *_):
        isRootObject = meta is undefined or isinstance(meta, str)

        if not isRootObject and at(meta.images, self.uuid) is not undefined:
            return meta.images[self.uuid]

        output = Obj(uuid=self.uuid, url="")

        data = self.data

        if data is not None:
            url = undefined

            if isinstance(data, list):
                url = []

                i = 0
                l = len(data)
                while i < l:
                    if get(data[i], "isDataTexture"):
                        url.append(serializeImage(data[i].image))
                    else:
                        url.append(serializeImage(data[i]))
                    i += 1
            else:
                url = serializeImage(data)

            output.url = url

        if not isRootObject:
            meta.images[self.uuid] = output

        return output

