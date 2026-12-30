# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/cameras/PerspectiveCamera.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, div, undefined
from .Camera import Camera
from ..math.MathUtils import RAD2DEG, DEG2RAD

class PerspectiveCamera(Camera):
    def __init__(self, fov=undefined, aspect=undefined, near=undefined, far=undefined):
        if fov is undefined:
            fov = 50
        if aspect is undefined:
            aspect = 1
        if near is undefined:
            near = 0.1
        if far is undefined:
            far = 2000
        super().__init__()

        self.isPerspectiveCamera = True

        self.type = "PerspectiveCamera"

        self.fov = fov

        self.zoom = 1

        self.near = near

        self.far = far

        self.focus = 10

        self.aspect = aspect

        self.view = None

        self.filmGauge = 35

        self.filmOffset = 0

        self.updateProjectionMatrix()

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        self.fov = source.fov
        self.zoom = source.zoom

        self.near = source.near
        self.far = source.far
        self.focus = source.focus

        self.aspect = source.aspect
        self.view = None if source.view is None else assign(Obj(), source.view)

        self.filmGauge = source.filmGauge
        self.filmOffset = source.filmOffset

        return self

    def getEffectiveFOV(self):
        return RAD2DEG * 2 * math.atan(div(math.tan(DEG2RAD * 0.5 * self.fov), self.zoom))

    def getFilmWidth(self):
        return self.filmGauge * min(self.aspect, 1)

    def clearViewOffset(self):
        if self.view is not None:
            self.view.enabled = False

        self.updateProjectionMatrix()

    def updateProjectionMatrix(self):
        near = self.near
        top = div(near * math.tan(DEG2RAD * 0.5 * self.fov), self.zoom)
        height = 2 * top
        width = self.aspect * height
        left = -0.5 * width
        view = self.view

        if self.view is not None and self.view.enabled:
            fullWidth = view.fullWidth
            fullHeight = view.fullHeight

            left += div(view.offsetX * width, fullWidth)
            top -= div(view.offsetY * height, fullHeight)
            width *= div(view.width, fullWidth)
            height *= div(view.height, fullHeight)

        skew = self.filmOffset
        if skew != 0:
            left += div(near * skew, self.getFilmWidth())

        self.projectionMatrix.makePerspective(left, left + width, top, top - height, near, self.far,
            self.coordinateSystem, self.reversedDepth)

        self.projectionMatrixInverse.copy(self.projectionMatrix).invert()

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.object.fov = self.fov
        data.object.zoom = self.zoom

        data.object.near = self.near
        data.object.far = self.far
        data.object.focus = self.focus

        data.object.aspect = self.aspect

        if self.view is not None:
            data.object.view = assign(Obj(), self.view)

        data.object.filmGauge = self.filmGauge
        data.object.filmOffset = self.filmOffset

        return data

