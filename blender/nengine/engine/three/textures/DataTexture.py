# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/textures/DataTexture.js, shortened to the used part. Do not edit.
from ...js import Obj, undefined
from .Texture import Texture
from ..constants import NearestFilter

class DataTexture(Texture):
    def __init__(self, data=undefined, width=undefined, height=undefined, format=undefined, type_=undefined,
            mapping=undefined, wrapS=undefined, wrapT=undefined, magFilter=undefined, minFilter=undefined,
            anisotropy=undefined, colorSpace=undefined):
        if data is undefined:
            data = None
        if width is undefined:
            width = 1
        if height is undefined:
            height = 1
        if magFilter is undefined:
            magFilter = NearestFilter
        if minFilter is undefined:
            minFilter = NearestFilter
        super().__init__(None, mapping, wrapS, wrapT, magFilter, minFilter, format, type_, anisotropy, colorSpace)

        self.isDataTexture = True

        self.image = Obj(data=data, width=width, height=height)

        self.generateMipmaps = False

        self.flipY = False

        self.unpackAlignment = 1

