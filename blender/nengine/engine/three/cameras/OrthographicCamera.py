# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/cameras/OrthographicCamera.js, shortened to the used part. Do not edit.
from ...js import Obj, assign, div, undefined
from .Camera import Camera

class OrthographicCamera(Camera):
    def __init__(self, left=undefined, right=undefined, top=undefined, bottom=undefined, near=undefined, far=undefined):
        if left is undefined:
            left = -1
        if right is undefined:
            right = 1
        if top is undefined:
            top = 1
        if bottom is undefined:
            bottom = -1
        if near is undefined:
            near = 0.1
        if far is undefined:
            far = 2000
        super().__init__()

        self.isOrthographicCamera = True

        self.type = "OrthographicCamera"

        self.zoom = 1

        self.view = None

        self.left = left

        self.right = right

        self.top = top

        self.bottom = bottom

        self.near = near

        self.far = far

        self.updateProjectionMatrix()

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        self.left = source.left
        self.right = source.right
        self.top = source.top
        self.bottom = source.bottom
        self.near = source.near
        self.far = source.far

        self.zoom = source.zoom
        self.view = None if source.view is None else assign(Obj(), source.view)

        return self

    def clearViewOffset(self):
        if self.view is not None:
            self.view.enabled = False

        self.updateProjectionMatrix()

    def updateProjectionMatrix(self):
        dx = div(self.right - self.left, 2 * self.zoom)
        dy = div(self.top - self.bottom, 2 * self.zoom)
        cx = (self.right + self.left) / 2
        cy = (self.top + self.bottom) / 2

        left = cx - dx
        right = cx + dx
        top = cy + dy
        bottom = cy - dy

        if self.view is not None and self.view.enabled:
            scaleW = div(div(self.right - self.left, self.view.fullWidth), self.zoom)
            scaleH = div(div(self.top - self.bottom, self.view.fullHeight), self.zoom)

            left += scaleW * self.view.offsetX
            right = left + scaleW * self.view.width
            top -= scaleH * self.view.offsetY
            bottom = top - scaleH * self.view.height

        self.projectionMatrix.makeOrthographic(left, right, top, bottom, self.near, self.far, self.coordinateSystem,
            self.reversedDepth)

        self.projectionMatrixInverse.copy(self.projectionMatrix).invert()

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.object.zoom = self.zoom
        data.object.left = self.left
        data.object.right = self.right
        data.object.top = self.top
        data.object.bottom = self.bottom
        data.object.near = self.near
        data.object.far = self.far

        if self.view is not None:
            data.object.view = assign(Obj(), self.view)

        return data

