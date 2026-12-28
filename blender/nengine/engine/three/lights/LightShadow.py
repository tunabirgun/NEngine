# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/lights/LightShadow.js, shortened to the used part. Do not edit.
from ...js import Base, Obj, div, remove_key, undefined
from ..math.Matrix4 import Matrix4
from ..math.Vector2 import Vector2
from ..math.Vector3 import Vector3
from ..math.Vector4 import Vector4
from ..math.Frustum import Frustum
from ..constants import UnsignedByteType, WebGPUCoordinateSystem

_projScreenMatrix = Matrix4()
_lightPositionWorld = Vector3()
_lookTarget = Vector3()

class LightShadow(Base):
    def __init__(self, camera):
        self.camera = camera

        self.intensity = 1

        self.bias = 0

        self.biasNode = None

        self.normalBias = 0

        self.radius = 1

        self.blurSamples = 8

        self.mapSize = Vector2(512, 512)

        self.mapType = UnsignedByteType

        self.map = None

        self.mapPass = None

        self.matrix = Matrix4()

        self.autoUpdate = True

        self.needsUpdate = False

        self._frustum = Frustum()
        self._frameExtents = Vector2(1, 1)

        self._viewportCount = 1

        self._viewports = [Vector4(0, 0, 1, 1)]

    def updateMatrices(self, light=undefined):
        shadowCamera = self.camera
        _lightPositionWorld.setFromMatrixPosition(light.matrixWorld)
        shadowCamera.position.copy(_lightPositionWorld)

        _lookTarget.setFromMatrixPosition(light.target.matrixWorld)
        shadowCamera.lookAt(_lookTarget)
        shadowCamera.updateMatrixWorld()
        self._updateMatrix(shadowCamera, self.matrix, self._frustum)

    def _updateMatrix(self, shadowCamera, shadowMatrix, frustum, viewport=undefined):
        _projScreenMatrix.multiplyMatrices(shadowCamera.projectionMatrix, shadowCamera.matrixWorldInverse)
        frustum.setFromProjectionMatrix(_projScreenMatrix, shadowCamera.coordinateSystem, shadowCamera.reversedDepth)

        frameExtents = self._frameExtents
        scaleX = div(viewport.z, frameExtents.x) if viewport else 1
        scaleY = div(viewport.w, frameExtents.y) if viewport else 1
        offsetX = div(viewport.x, frameExtents.x) if viewport else 0
        offsetY = div(viewport.y, frameExtents.y) if viewport else 0

        if shadowCamera.coordinateSystem == WebGPUCoordinateSystem or shadowCamera.reversedDepth:
            shadowMatrix.set(0.5 * scaleX, 0.0, 0.0, 0.5 * scaleX + offsetX, 0.0, 0.5 * scaleY, 0.0,
                0.5 * scaleY + offsetY, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0)
        else:
            shadowMatrix.set(0.5 * scaleX, 0.0, 0.0, 0.5 * scaleX + offsetX, 0.0, 0.5 * scaleY, 0.0,
                0.5 * scaleY + offsetY, 0.0, 0.0, 0.5, 0.5, 0.0, 0.0, 0.0, 1.0)

        shadowMatrix.multiply(_projScreenMatrix)

    def dispose(self):
        if self.map:
            self.map.dispose()

        if self.mapPass:
            self.mapPass.dispose()

    def copy(self, source, *_):
        self.camera = source.camera.clone()

        self.intensity = source.intensity

        self.bias = source.bias
        self.radius = source.radius

        self.autoUpdate = source.autoUpdate
        self.needsUpdate = source.needsUpdate
        self.normalBias = source.normalBias
        self.blurSamples = source.blurSamples

        self.mapSize.copy(source.mapSize)
        self.mapType = source.mapType

        self.biasNode = source.biasNode

        return self

    def clone(self, *_):
        return type(self)().copy(self)

    def toJSON(self, *_):
        object_ = Obj()

        object_.intensity = self.intensity
        object_.bias = self.bias
        object_.normalBias = self.normalBias
        object_.radius = self.radius
        object_.blurSamples = self.blurSamples
        object_.mapSize = self.mapSize.toArray()
        object_.mapType = self.mapType

        object_.camera = self.camera.toJSON(False).object
        remove_key(object_.camera, "matrix")

        return object_

