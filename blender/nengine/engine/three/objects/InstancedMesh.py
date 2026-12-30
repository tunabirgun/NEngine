# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/objects/InstancedMesh.js, shortened to the used part. Do not edit.
from ...js import Float32Array, fill, irange, set_length, undefined
from ..core.InstancedBufferAttribute import InstancedBufferAttribute
from .Mesh import Mesh
from ..math.Box3 import Box3
from ..math.Matrix4 import Matrix4
from ..math.Sphere import Sphere
from ..textures.DataTexture import DataTexture
from ..constants import FloatType, RedFormat

_instanceLocalMatrix = Matrix4()
_instanceWorldMatrix = Matrix4()

_instanceIntersects = []

_box3 = Box3()
_identity = Matrix4()
_mesh = Mesh()
_sphere = Sphere()

class InstancedMesh(Mesh):
    def __init__(self, geometry=undefined, material=undefined, count=undefined):
        super().__init__(geometry, material)

        self.isInstancedMesh = True

        self.instanceMatrix = InstancedBufferAttribute(Float32Array(count * 16), 16)

        self.instanceColor = None

        self.morphTexture = None

        self.count = count

        self.boundingBox = None

        self.boundingSphere = None

        for i in irange(count):
            self.setMatrixAt(i, _identity)

    def computeBoundingBox(self):
        geometry = self.geometry
        count = self.count

        if self.boundingBox is None:
            self.boundingBox = Box3()

        if geometry.boundingBox is None:
            geometry.computeBoundingBox()

        self.boundingBox.makeEmpty()

        for i in irange(count):
            self.getMatrixAt(i, _instanceLocalMatrix)

            _box3.copy(geometry.boundingBox).applyMatrix4(_instanceLocalMatrix)

            self.boundingBox.union(_box3)

    def computeBoundingSphere(self):
        geometry = self.geometry
        count = self.count

        if self.boundingSphere is None:
            self.boundingSphere = Sphere()

        if geometry.boundingSphere is None:
            geometry.computeBoundingSphere()

        self.boundingSphere.makeEmpty()

        for i in irange(count):
            self.getMatrixAt(i, _instanceLocalMatrix)

            _sphere.copy(geometry.boundingSphere).applyMatrix4(_instanceLocalMatrix)

            self.boundingSphere.union(_sphere)

    def copy(self, source, recursive=undefined):
        super().copy(source, recursive)

        self.instanceMatrix.copy(source.instanceMatrix)

        self.morphTexture = source.morphTexture.clone() if source.morphTexture is not None else None
        self.instanceColor = source.instanceColor.clone() if source.instanceColor is not None else None

        self.count = source.count

        self.boundingBox = source.boundingBox.clone() if source.boundingBox is not None else None
        self.boundingSphere = source.boundingSphere.clone() if source.boundingSphere is not None else None

        return self

    def getMatrixAt(self, index, matrix):
        return matrix.fromArray(self.instanceMatrix.array, index * 16)

    def raycast(self, raycaster, intersects):
        matrixWorld = self.matrixWorld
        raycastTimes = self.count

        _mesh.geometry = self.geometry
        _mesh.material = self.material

        if _mesh.material is undefined:
            return

        if self.boundingSphere is None:
            self.computeBoundingSphere()

        _sphere.copy(self.boundingSphere)
        _sphere.applyMatrix4(matrixWorld)

        if raycaster.ray.intersectsSphere(_sphere) is False:
            return

        for instanceId in irange(raycastTimes):
            self.getMatrixAt(instanceId, _instanceLocalMatrix)

            _instanceWorldMatrix.multiplyMatrices(matrixWorld, _instanceLocalMatrix)

            _mesh.matrixWorld = _instanceWorldMatrix

            _mesh.raycast(raycaster, _instanceIntersects)

            i = 0
            l = len(_instanceIntersects)
            while i < l:
                intersect = _instanceIntersects[i]
                intersect.instanceId = instanceId
                intersect.object = self
                intersects.append(intersect)
                i += 1

            set_length(_instanceIntersects, 0)

    def setColorAt(self, index, color):
        if self.instanceColor is None:
            self.instanceColor = InstancedBufferAttribute(fill(Float32Array(self.instanceMatrix.count * 3), 1), 3)

        color.toArray(self.instanceColor.array, index * 3)
        return self

    def setMatrixAt(self, index, matrix):
        matrix.toArray(self.instanceMatrix.array, index * 16)
        return self

    def setMorphAt(self, index, object_):
        objectInfluences = object_.morphTargetInfluences

        len_ = len(objectInfluences) + 1

        if self.morphTexture is None:
            self.morphTexture = DataTexture(Float32Array(len_ * self.count), len_, self.count, RedFormat, FloatType)

        array = self.morphTexture.source.data.data

        morphInfluencesSum = 0

        for i in range(len(objectInfluences)):
            morphInfluencesSum += objectInfluences[i]

        morphBaseInfluence = 1 if self.geometry.morphTargetsRelative else 1 - morphInfluencesSum

        dataIndex = len_ * index

        array[dataIndex] = morphBaseInfluence

        array.set(objectInfluences, dataIndex + 1)
        return self

    def updateMorphTargets(self):
        pass

    def dispose(self):
        super().dispose()

        self.instanceMatrix.dispose()

        if self.instanceColor is not None:
            self.instanceColor.dispose()

        if self.morphTexture is not None:
            self.morphTexture.dispose()
            self.morphTexture = None

