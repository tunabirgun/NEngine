# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/cameras/Camera.js, shortened to the used part. Do not edit.
from ...js import undefined
from ..constants import WebGLCoordinateSystem
from ..math.Matrix4 import Matrix4
from ..core.Object3D import Object3D
from ..math.Vector3 import Vector3
from ..math.Quaternion import Quaternion

_position = Vector3()
_quaternion = Quaternion()
_scale = Vector3()

class Camera(Object3D):
    def __init__(self):
        super().__init__()

        self.isCamera = True

        self.type = "Camera"

        self.matrixWorldInverse = Matrix4()

        self.projectionMatrix = Matrix4()

        self.projectionMatrixInverse = Matrix4()

        self.coordinateSystem = WebGLCoordinateSystem

        self._reversedDepth = False

    @property
    def reversedDepth(self):
        return self._reversedDepth

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        self.matrixWorldInverse.copy(source.matrixWorldInverse)

        self.projectionMatrix.copy(source.projectionMatrix)
        self.projectionMatrixInverse.copy(source.projectionMatrixInverse)

        self.coordinateSystem = source.coordinateSystem

        return self

    def getWorldDirection(self, target):
        return super().getWorldDirection(target).negate()

    def updateMatrixWorld(self, force=undefined):
        super().updateMatrixWorld(force)

        self.matrixWorld.decompose(_position, _quaternion, _scale)

        if _scale.x == 1 and _scale.y == 1 and _scale.z == 1:
            self.matrixWorldInverse.copy(self.matrixWorld).invert()
        else:
            self.matrixWorldInverse.compose(_position, _quaternion, _scale.set(1, 1, 1)).invert()

    def updateWorldMatrix(self, updateParents, updateChildren, force=undefined):
        if force is undefined:
            force = False
        super().updateWorldMatrix(updateParents, updateChildren, force)

        self.matrixWorld.decompose(_position, _quaternion, _scale)

        if _scale.x == 1 and _scale.y == 1 and _scale.z == 1:
            self.matrixWorldInverse.copy(self.matrixWorld).invert()
        else:
            self.matrixWorldInverse.compose(_position, _quaternion, _scale.set(1, 1, 1)).invert()

    def clone(self, *_):
        return type(self)().copy(self)

