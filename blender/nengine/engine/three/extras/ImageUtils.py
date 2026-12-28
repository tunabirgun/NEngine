# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/ImageUtils.js, shortened to the used part. Do not edit.
from ...js import Base, Regex, undefined
from ..utils import createElementNS

_canvas = undefined

class ImageUtils(Base):
    @staticmethod
    def getDataURL(image, type_=undefined, *_):
        global _canvas
        if type_ is undefined:
            type_ = "image/png"
        if Regex("^data:", "i").test(image.src):
            return image.src

        if True:
            return image.src

        canvas = undefined

        if isinstance(image, HTMLCanvasElement):
            canvas = image
        else:
            if _canvas is undefined:
                _canvas = createElementNS("canvas")

            _canvas.width = image.width
            _canvas.height = image.height

            context = _canvas.getContext("2d")

            if isinstance(image, ImageData):
                context.putImageData(image, 0, 0)
            else:
                context.drawImage(image, 0, 0, image.width, image.height)

            canvas = _canvas

        return canvas.toDataURL(type_)

