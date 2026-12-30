# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/renderers/WebGLRenderTarget.js, shortened to the used part. Do not edit.
from ...js import Obj, undefined
from ..core.RenderTarget import RenderTarget

class WebGLRenderTarget(RenderTarget):
    def __init__(self, width=undefined, height=undefined, options=undefined):
        if width is undefined:
            width = 1
        if height is undefined:
            height = 1
        if options is undefined:
            options = Obj()
        super().__init__(width, height, options)

        self.isWebGLRenderTarget = True

