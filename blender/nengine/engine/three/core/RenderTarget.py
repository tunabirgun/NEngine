# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/RenderTarget.js, shortened to the used part. Do not edit.
from ...js import Obj, assign, get, irange, length, put, set_length, undefined
from .EventDispatcher import EventDispatcher
from ..textures.Texture import Texture
from ..constants import LinearFilter
from ..math.Vector4 import Vector4
from ..textures.TextureSource import TextureSource

class RenderTarget(EventDispatcher):
    def __init__(self, width=undefined, height=undefined, options=undefined):
        if width is undefined:
            width = 1
        if height is undefined:
            height = 1
        if options is undefined:
            options = Obj()
        super().__init__()

        options = assign(Obj(generateMipmaps=False, internalFormat=None, minFilter=LinearFilter, depthBuffer=True,
            stencilBuffer=False, resolveColorBuffer=True, resolveDepthBuffer=True, resolveStencilBuffer=True,
            storeMultisampledColorBuffer=True, storeMultisampledDepthBuffer=True, storeMultisampledStencilBuffer=True,
            depthTexture=None, samples=0, count=1, depth=1, multiview=False, useArrayDepthTexture=False), options)

        self.isRenderTarget = True

        self.width = width

        self.height = height

        self.depth = options.depth

        self.scissor = Vector4(0, 0, width, height)

        self.scissorTest = False

        self.viewport = Vector4(0, 0, width, height)

        self.textures = []

        count = options.count
        for i in irange(count):
            put(self.textures, i, Texture(Obj(width=width, height=height, depth=options.depth)))
            self.textures[i].isRenderTargetTexture = True
            self.textures[i].renderTarget = self

        self._setTextureOptions(options)

        self.depthBuffer = options.depthBuffer

        self.stencilBuffer = options.stencilBuffer

        self.resolveColorBuffer = options.resolveColorBuffer

        self.resolveDepthBuffer = options.resolveDepthBuffer

        self.resolveStencilBuffer = options.resolveStencilBuffer

        self.storeMultisampledColorBuffer = options.storeMultisampledColorBuffer

        self.storeMultisampledDepthBuffer = options.storeMultisampledDepthBuffer

        self.storeMultisampledStencilBuffer = options.storeMultisampledStencilBuffer

        self._depthTexture = None
        self.depthTexture = options.depthTexture

        self.samples = options.samples

        self.multiview = options.multiview

        self.useArrayDepthTexture = options.useArrayDepthTexture

    def _setTextureOptions(self, options=undefined):
        if options is undefined:
            options = Obj()
        values = Obj(minFilter=LinearFilter, generateMipmaps=False, flipY=False, internalFormat=None)

        if options.mapping is not undefined:
            values.mapping = options.mapping
        if options.wrapS is not undefined:
            values.wrapS = options.wrapS
        if options.wrapT is not undefined:
            values.wrapT = options.wrapT
        if options.wrapR is not undefined:
            values.wrapR = options.wrapR
        if options.magFilter is not undefined:
            values.magFilter = options.magFilter
        if options.minFilter is not undefined:
            values.minFilter = options.minFilter
        if options.format is not undefined:
            values.format = options.format
        if options.type is not undefined:
            values.type = options.type
        if options.anisotropy is not undefined:
            values.anisotropy = options.anisotropy
        if options.colorSpace is not undefined:
            values.colorSpace = options.colorSpace
        if options.flipY is not undefined:
            values.flipY = options.flipY
        if options.generateMipmaps is not undefined:
            values.generateMipmaps = options.generateMipmaps
        if options.mipmapsAutoUpdate is not undefined:
            values.mipmapsAutoUpdate = options.mipmapsAutoUpdate
        if options.internalFormat is not undefined:
            values.internalFormat = options.internalFormat

        i = 0
        while i < length(self.textures):
            texture = self.textures[i]
            texture.setValues(values)
            i += 1

    @property
    def texture(self, *_):
        return self.textures[0]

    @texture.setter
    def texture(self, value, *_):
        put(self.textures, 0, value)

    @property
    def depthTexture(self):
        return self._depthTexture

    @depthTexture.setter
    def depthTexture(self, current):
        if self._depthTexture is not None and self._depthTexture.renderTarget == self:
            self._depthTexture.renderTarget = None
        if current is not None and current.renderTarget is None:
            current.renderTarget = self

        self._depthTexture = current

    def setSize(self, width, height, depth=undefined):
        if depth is undefined:
            depth = 1
        if self.width != width or self.height != height or self.depth != depth:
            self.width = width
            self.height = height
            self.depth = depth

            i = 0
            il = length(self.textures)
            while i < il:
                self.textures[i].image.width = width
                self.textures[i].image.height = height
                self.textures[i].image.depth = depth

                if get(self.textures[i], "isData3DTexture") is not True:
                    self.textures[i].isArrayTexture = self.textures[i].image.depth > 1
                i += 1

            self.dispose()

        self.viewport.set(0, 0, width, height)
        self.scissor.set(0, 0, width, height)

    def clone(self, *_):
        return type(self)().copy(self)

    def copy(self, source, *_):
        self.width = source.width
        self.height = source.height
        self.depth = source.depth

        self.scissor.copy(source.scissor)
        self.scissorTest = source.scissorTest

        self.viewport.copy(source.viewport)

        set_length(self.textures, 0)

        i = 0
        il = length(source.textures)
        while i < il:
            put(self.textures, i, source.textures[i].clone())
            self.textures[i].isRenderTargetTexture = True
            self.textures[i].renderTarget = self

            image = assign(Obj(), source.textures[i].image)
            self.textures[i].source = TextureSource(image)
            i += 1

        self.depthBuffer = source.depthBuffer
        self.stencilBuffer = source.stencilBuffer

        self.resolveColorBuffer = source.resolveColorBuffer
        self.resolveDepthBuffer = source.resolveDepthBuffer
        self.resolveStencilBuffer = source.resolveStencilBuffer

        self.storeMultisampledColorBuffer = source.storeMultisampledColorBuffer
        self.storeMultisampledDepthBuffer = source.storeMultisampledDepthBuffer
        self.storeMultisampledStencilBuffer = source.storeMultisampledStencilBuffer

        if source.depthTexture is not None:
            if source.depthTexture.renderTarget == source:
                depthTexture = source.depthTexture.clone()
                depthTexture.renderTarget = None

                self.depthTexture = depthTexture
            else:
                self.depthTexture = source.depthTexture
        else:
            self.depthTexture = None

        self.samples = source.samples
        self.multiview = source.multiview
        self.useArrayDepthTexture = source.useArrayDepthTexture

        return self

    def dispose(self):
        self.dispatchEvent(Obj(type="dispose"))

