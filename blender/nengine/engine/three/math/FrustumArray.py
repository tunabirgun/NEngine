# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/FrustumArray.js, shortened to the used part. Do not edit.
from ...js import Base, at, irange, undefined
from ..constants import WebGLCoordinateSystem
from .Frustum import Frustum
from .Matrix4 import Matrix4

_projScreenMatrix = Matrix4()

class FrustumArray(Base):
    def __init__(self):
        self.coordinateSystem = WebGLCoordinateSystem

        self._frustums = []

        self._count = 0

    def setFromArrayCamera(self, cameraArray):
        cameras = cameraArray.cameras
        frustums = self._frustums

        for i in range(len(cameras)):
            camera = cameras[i]

            _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)

            if at(frustums, i) is undefined:
                frustums[i] = Frustum()

            frustums[i].setFromProjectionMatrix(_projScreenMatrix, camera.coordinateSystem, camera.reversedDepth)

        self._count = len(cameras)

        return self

    def intersectsSphere(self, sphere):
        frustums = self._frustums

        i = 0
        while i < self._count:
            if frustums[i].intersectsSphere(sphere):
                return True
            i += 1

        return False

    def intersectsBox(self, box):
        frustums = self._frustums

        i = 0
        while i < self._count:
            if frustums[i].intersectsBox(box):
                return True
            i += 1

        return False

    def containsPoint(self, point, *_):
        frustums = self._frustums

        i = 0
        while i < self._count:
            if frustums[i].containsPoint(point):
                return True
            i += 1

        return False

    def copy(self, source, *_):
        self.coordinateSystem = source.coordinateSystem

        frustums = self._frustums
        sourceFrustums = source._frustums

        for i in irange(source._count):
            if at(frustums, i) is undefined:
                frustums[i] = Frustum()

            frustums[i].copy(sourceFrustums[i])

        self._count = source._count

        return self

    def clone(self, *_):
        return FrustumArray().copy(self)

