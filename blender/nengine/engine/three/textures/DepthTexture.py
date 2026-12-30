# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/textures/DepthTexture.js, shortened to the used part. Do not edit.
from ...js import Error, Obj, assign, undefined
from .TextureSource import TextureSource
from .Texture import Texture
from ..constants import NearestFilter, UnsignedIntType, DepthFormat, DepthStencilFormat

class DepthTexture(Texture):
    def __init__(self, width=undefined, height=undefined, type_=undefined, mapping=undefined, wrapS=undefined,
            wrapT=undefined, magFilter=undefined, minFilter=undefined, anisotropy=undefined, format=undefined,
            depth=undefined):
        if type_ is undefined:
            type_ = UnsignedIntType
        if magFilter is undefined:
            magFilter = NearestFilter
        if minFilter is undefined:
            minFilter = NearestFilter
        if format is undefined:
            format = DepthFormat
        if depth is undefined:
            depth = 1
        if format != DepthFormat and format != DepthStencilFormat:
            raise Error("THREE.DepthTexture: format must be either THREE.DepthFormat or THREE.DepthStencilFormat")

        image = Obj(width=width, height=height, depth=depth)

        super().__init__(image, mapping, wrapS, wrapT, magFilter, minFilter, format, type_, anisotropy)

        self.isDepthTexture = True

        self.flipY = False

        self.generateMipmaps = False

        self.compareFunction = None

    def copy(self, source, *_):
        super().copy(source)

        self.source = TextureSource(assign(Obj(), source.image))
        self.compareFunction = source.compareFunction

        return self

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.compareFunction = self.compareFunction

        return data

