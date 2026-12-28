# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/objects/Sprite.js, shortened to the used part. Do not edit.
import math
from ...js import Float32Array, Obj, get, undefined
from ..math.Vector2 import Vector2
from ..math.Vector3 import Vector3
from ..math.Matrix4 import Matrix4
from ..math.Triangle import Triangle
from ..core.Object3D import Object3D
from ..core.BufferGeometry import BufferGeometry
from ..core.InterleavedBuffer import InterleavedBuffer
from ..core.InterleavedBufferAttribute import InterleavedBufferAttribute
from ..materials.SpriteMaterial import SpriteMaterial
from ..utils import error

_geometry = undefined

_intersectPoint = Vector3()
_worldScale = Vector3()
_mvPosition = Vector3()

_alignedPosition = Vector2()
_rotatedPosition = Vector2()
_viewWorldMatrix = Matrix4()

_vA = Vector3()
_vB = Vector3()
_vC = Vector3()

_uvA = Vector2()
_uvB = Vector2()
_uvC = Vector2()

def transformVertex(vertexPosition, mvPosition, center, scale, sin, cos):
    _alignedPosition.subVectors(vertexPosition, center).addScalar(0.5).multiply(scale)

    if sin is not undefined:
        _rotatedPosition.x = cos * _alignedPosition.x - sin * _alignedPosition.y
        _rotatedPosition.y = sin * _alignedPosition.x + cos * _alignedPosition.y
    else:
        _rotatedPosition.copy(_alignedPosition)

    vertexPosition.copy(mvPosition)
    vertexPosition.x += _rotatedPosition.x
    vertexPosition.y += _rotatedPosition.y

    vertexPosition.applyMatrix4(_viewWorldMatrix)

class Sprite(Object3D):
    def __init__(self, material=undefined):
        global _geometry
        if material is undefined:
            material = SpriteMaterial()
        super().__init__()

        self.isSprite = True

        self.type = "Sprite"

        if _geometry is undefined:
            _geometry = BufferGeometry()

            float32Array = Float32Array([-0.5, -0.5, 0, 0, 0, 0.5, -0.5, 0, 1, 0, 0.5, 0.5, 0, 1, 1, -0.5, 0.5, 0, 0,
                1])

            interleavedBuffer = InterleavedBuffer(float32Array, 5)

            _geometry.setIndex([0, 1, 2, 0, 2, 3])
            _geometry.setAttribute("position", InterleavedBufferAttribute(interleavedBuffer, 3, 0, False))
            _geometry.setAttribute("uv", InterleavedBufferAttribute(interleavedBuffer, 2, 3, False))

        self.geometry = _geometry

        self.material = material

        self.center = Vector2(0.5, 0.5)

        self.count = 1

    def raycast(self, raycaster, intersects):
        if raycaster.camera is None:
            error("Sprite: \"Raycaster.camera\" needs to be set in order to raycast against sprites.")

        _worldScale.setFromMatrixScale(self.matrixWorld)

        _viewWorldMatrix.copy(raycaster.camera.matrixWorld)
        self.modelViewMatrix.multiplyMatrices(raycaster.camera.matrixWorldInverse, self.matrixWorld)

        _mvPosition.setFromMatrixPosition(self.modelViewMatrix)

        if get(raycaster.camera, "isPerspectiveCamera") and self.material.sizeAttenuation is False:
            _worldScale.multiplyScalar(-_mvPosition.z)

        rotation = self.material.rotation
        sin = cos = undefined

        if rotation != 0:
            cos = math.cos(rotation)
            sin = math.sin(rotation)

        center = self.center

        transformVertex(_vA.set(-0.5, -0.5, 0), _mvPosition, center, _worldScale, sin, cos)
        transformVertex(_vB.set(0.5, -0.5, 0), _mvPosition, center, _worldScale, sin, cos)
        transformVertex(_vC.set(0.5, 0.5, 0), _mvPosition, center, _worldScale, sin, cos)

        _uvA.set(0, 0)
        _uvB.set(1, 0)
        _uvC.set(1, 1)

        intersect = raycaster.ray.intersectTriangle(_vA, _vB, _vC, False, _intersectPoint)

        if intersect is None:
            transformVertex(_vB.set(-0.5, 0.5, 0), _mvPosition, center, _worldScale, sin, cos)
            _uvB.set(0, 1)

            intersect = raycaster.ray.intersectTriangle(_vA, _vC, _vB, False, _intersectPoint)
            if intersect is None:
                return

        distance = raycaster.ray.origin.distanceTo(_intersectPoint)

        if distance < raycaster.near or distance > raycaster.far:
            return

        intersects.append(Obj(distance=distance, point=_intersectPoint.clone(),
            uv=Triangle.getInterpolation(_intersectPoint, _vA, _vB, _vC, _uvA, _uvB, _uvC, Vector2()), face=None,
            object=self))

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        if source.center is not undefined:
            self.center.copy(source.center)

        self.material = source.material

        return self

    def toJSON(self, meta=undefined, *_):
        data = super().toJSON(meta)

        data.object.center = self.center.toArray()

        return data

