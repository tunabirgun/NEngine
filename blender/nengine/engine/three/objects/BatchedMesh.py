# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/objects/BatchedMesh.js, shortened to the used part. Do not edit.
import math
from ...js import (Base, Error, Float32Array, Int32Array, Obj, Uint16Array, Uint32Array, at, fill, get, irange, keys,
    length, merge, put, set_length, shift, slice_of, sort, text, truthy, undefined)
from ..core.BufferAttribute import BufferAttribute
from ..core.BufferGeometry import BufferGeometry
from ..textures.DataTexture import DataTexture
from ..constants import FloatType, RedIntegerFormat, UnsignedIntType, RGBAFormat
from ..math.Matrix4 import Matrix4
from .Mesh import Mesh
from ..math.ColorManagement import ColorManagement
from ..math.Box3 import Box3
from ..math.Sphere import Sphere
from ..math.Frustum import Frustum
from ..math.Vector3 import Vector3
from ..math.Color import Color
from ..math.FrustumArray import FrustumArray

def ascIdSort(a=undefined, b=undefined, *_):
    return a - b

def sortOpaque(a=undefined, b=undefined, *_):
    return a.z - b.z

def sortTransparent(a=undefined, b=undefined, *_):
    return b.z - a.z

class MultiDrawRenderList(Base):
    def __init__(self):
        self.index = 0
        self.pool = []
        self.list = []

    def push(self, start=undefined, count=undefined, z=undefined, index=undefined, *_):
        pool = self.pool
        list_ = self.list
        if self.index >= len(pool):
            pool.append(Obj(start=-1, count=-1, z=-1, index=-1))

        item = pool[self.index]
        list_.append(item)
        self.index += 1

        item.start = start
        item.count = count
        item.z = z
        item.index = index

    def reset(self):
        set_length(self.list, 0)
        self.index = 0

_matrix = Matrix4()
_whiteColor = Color(1, 1, 1)
_frustum = Frustum()
_frustumArray = FrustumArray()
_box = Box3()
_sphere = Sphere()
_vector = Vector3()
_cameraPosition = Vector3()
_forward = Vector3()
_temp = Vector3()
_renderList = MultiDrawRenderList()
_mesh = Mesh()
_batchIntersects = []

def copyAttributeData(src, target, targetOffset=undefined):
    if targetOffset is undefined:
        targetOffset = 0
    itemSize = target.itemSize
    if get(src, "isInterleavedBufferAttribute") or type(src.array) != type(target.array):
        vertexCount = src.count
        for i in irange(vertexCount):
            for c in irange(itemSize):
                target.setComponent(i + targetOffset, c, src.getComponent(i, c))
    else:
        target.array.set(src.array, targetOffset * itemSize)

    target.needsUpdate = True

class BatchedMesh(Mesh):
    def __init__(self, maxInstanceCount=undefined, maxVertexCount=undefined, maxIndexCount=undefined,
            material=undefined):
        if maxIndexCount is undefined:
            maxIndexCount = maxVertexCount * 2
        super().__init__(BufferGeometry(), material)

        self.isBatchedMesh = True

        self.perObjectFrustumCulled = True

        self.sortObjects = True

        self.boundingBox = None

        self.boundingSphere = None

        self.customSort = None

        self._instanceInfo = []
        self._geometryInfo = []

        self._availableInstanceIds = []
        self._availableGeometryIds = []

        self._nextIndexStart = 0
        self._nextVertexStart = 0
        self._geometryCount = 0

        self._visibilityChanged = True
        self._geometryInitialized = False

        self._maxInstanceCount = maxInstanceCount
        self._maxVertexCount = maxVertexCount
        self._maxIndexCount = maxIndexCount

        self._multiDrawCounts = Int32Array(maxInstanceCount)
        self._multiDrawStarts = Int32Array(maxInstanceCount)
        self._multiDrawCount = 0
        self._multiDrawBytesPerElement = 1

        self._mergedDrawCounts = Int32Array(maxInstanceCount)
        self._mergedDrawStarts = Int32Array(maxInstanceCount)
        self._mergedDrawInstanceCounts = Int32Array(maxInstanceCount)
        self._mergedDrawCount = 0

        self._matricesTexture = None
        self._indirectTexture = None
        self._colorsTexture = None

        self._previousMatricesTexture = None

        self._initMatricesTexture()
        self._initIndirectTexture()

    @property
    def maxInstanceCount(self):
        return self._maxInstanceCount

    @property
    def instanceCount(self):
        return length(self._instanceInfo) - length(self._availableInstanceIds)

    def _initMatricesTexture(self):
        size = math.sqrt(self._maxInstanceCount * 4)
        size = math.ceil(size / 4) * 4
        size = max(size, 4)

        matricesArray = Float32Array(size * size * 4)
        matricesTexture = DataTexture(matricesArray, size, size, RGBAFormat, FloatType)

        self._matricesTexture = matricesTexture

    def _initIndirectTexture(self):
        size = math.sqrt(self._maxInstanceCount)
        size = math.ceil(size)

        indirectArray = Uint32Array(size * size)
        indirectTexture = DataTexture(indirectArray, size, size, RedIntegerFormat, UnsignedIntType)

        self._indirectTexture = indirectTexture

    def _initColorsTexture(self):
        size = math.sqrt(self._maxInstanceCount)
        size = math.ceil(size)

        colorsArray = fill(Float32Array(size * size * 4), 1)
        colorsTexture = DataTexture(colorsArray, size, size, RGBAFormat, FloatType)
        colorsTexture.colorSpace = ColorManagement.workingColorSpace

        self._colorsTexture = colorsTexture

    def _initializeGeometry(self, reference):
        geometry = self.geometry
        maxVertexCount = self._maxVertexCount
        maxIndexCount = self._maxIndexCount
        if self._geometryInitialized is False:
            for attributeName in keys(reference.attributes):
                srcAttribute = reference.getAttribute(attributeName)
                array, itemSize, normalized = srcAttribute.array, srcAttribute.itemSize, srcAttribute.normalized

                dstArray = type(array)(maxVertexCount * itemSize)
                dstAttribute = BufferAttribute(dstArray, itemSize, normalized)

                geometry.setAttribute(attributeName, dstAttribute)

            if reference.getIndex() is not None:
                indexArray = Uint32Array(maxIndexCount) if maxVertexCount > 65535 else Uint16Array(maxIndexCount)

                geometry.setIndex(BufferAttribute(indexArray, 1))

            self._geometryInitialized = True

    def _validateGeometry(self, geometry):
        batchGeometry = self.geometry
        if bool(geometry.getIndex()) != bool(batchGeometry.getIndex()):
            raise Error("THREE.BatchedMesh: All geometries must consistently have \"index\".")

        for attributeName in keys(batchGeometry.attributes):
            if not geometry.hasAttribute(attributeName):
                raise Error(f"THREE.BatchedMesh: Added geometry missing \"{attributeName}\". All geometries must have consistent attributes.")

            srcAttribute = geometry.getAttribute(attributeName)
            dstAttribute = batchGeometry.getAttribute(attributeName)
            if srcAttribute.itemSize != dstAttribute.itemSize or srcAttribute.normalized != dstAttribute.normalized:
                raise Error(f"THREE.BatchedMesh: Added geometry attribute \"{attributeName}\" has an inconsistent itemSize or normalized value.")

    def validateInstanceId(self, instanceId):
        instanceInfo = self._instanceInfo
        if instanceId < 0 or instanceId >= length(instanceInfo) or instanceInfo[instanceId].active is False:
            raise Error(f"THREE.BatchedMesh: Invalid instanceId {text(instanceId)}. Instance is either out of range or has been deleted.")

    def validateGeometryId(self, geometryId):
        geometryInfoList = self._geometryInfo
        if geometryId < 0 or geometryId >= length(geometryInfoList) or geometryInfoList[geometryId].active is False:
            raise Error(f"THREE.BatchedMesh: Invalid geometryId {text(geometryId)}. Geometry is either out of range or has been deleted.")

    def computeBoundingBox(self):
        if self.boundingBox is None:
            self.boundingBox = Box3()

        boundingBox = self.boundingBox
        instanceInfo = self._instanceInfo

        boundingBox.makeEmpty()
        i = 0
        l = len(instanceInfo)
        while i < l:
            if instanceInfo[i].active is False:
                i += 1
                continue

            geometryId = instanceInfo[i].geometryIndex
            self.getMatrixAt(i, _matrix)
            self.getBoundingBoxAt(geometryId, _box).applyMatrix4(_matrix)
            boundingBox.union(_box)
            i += 1

    def computeBoundingSphere(self):
        if self.boundingSphere is None:
            self.boundingSphere = Sphere()

        boundingSphere = self.boundingSphere
        instanceInfo = self._instanceInfo

        boundingSphere.makeEmpty()
        i = 0
        l = len(instanceInfo)
        while i < l:
            if instanceInfo[i].active is False:
                i += 1
                continue

            geometryId = instanceInfo[i].geometryIndex
            self.getMatrixAt(i, _matrix)
            self.getBoundingSphereAt(geometryId, _sphere).applyMatrix4(_matrix)
            boundingSphere.union(_sphere)
            i += 1

    def addInstance(self, geometryId):
        atCapacity = length(self._instanceInfo) >= self.maxInstanceCount

        if atCapacity and length(self._availableInstanceIds) == 0:
            raise Error("THREE.BatchedMesh: Maximum item count reached.")

        instanceInfo = Obj(visible=True, active=True, geometryIndex=geometryId)

        drawId = None

        if length(self._availableInstanceIds) > 0:
            sort(self._availableInstanceIds, ascIdSort)

            drawId = shift(self._availableInstanceIds)
            put(self._instanceInfo, drawId, instanceInfo)
        else:
            drawId = length(self._instanceInfo)
            self._instanceInfo.append(instanceInfo)

        matricesTexture = self._matricesTexture
        _matrix.identity().toArray(matricesTexture.image.data, drawId * 16)
        matricesTexture.needsUpdate = True

        colorsTexture = self._colorsTexture
        if colorsTexture:
            _whiteColor.toArray(colorsTexture.image.data, drawId * 4)
            colorsTexture.needsUpdate = True

        self._visibilityChanged = True
        return drawId

    def addGeometry(self, geometry, reservedVertexCount=undefined, reservedIndexCount=undefined):
        if reservedVertexCount is undefined:
            reservedVertexCount = -1
        if reservedIndexCount is undefined:
            reservedIndexCount = -1
        self._initializeGeometry(geometry)

        self._validateGeometry(geometry)

        geometryInfo = Obj(vertexStart=-1, vertexCount=-1, reservedVertexCount=-1, indexStart=-1, indexCount=-1,
            reservedIndexCount=-1, start=-1, count=-1, boundingBox=None, boundingSphere=None, active=True)

        geometryInfoList = self._geometryInfo
        geometryInfo.vertexStart = self._nextVertexStart
        geometryInfo.reservedVertexCount = geometry.getAttribute("position").count if reservedVertexCount == -1 else reservedVertexCount

        index = geometry.getIndex()
        hasIndex = index is not None
        if hasIndex:
            geometryInfo.indexStart = self._nextIndexStart
            geometryInfo.reservedIndexCount = index.count if reservedIndexCount == -1 else reservedIndexCount

        if geometryInfo.indexStart != -1 and geometryInfo.indexStart + geometryInfo.reservedIndexCount > self._maxIndexCount or geometryInfo.vertexStart + geometryInfo.reservedVertexCount > self._maxVertexCount:
            raise Error("THREE.BatchedMesh: Reserved space request exceeds the maximum buffer size.")

        geometryId = undefined
        if length(self._availableGeometryIds) > 0:
            sort(self._availableGeometryIds, ascIdSort)

            geometryId = shift(self._availableGeometryIds)
            geometryInfoList[geometryId] = geometryInfo
        else:
            geometryId = self._geometryCount
            self._geometryCount += 1
            geometryInfoList.append(geometryInfo)

        self.setGeometryAt(geometryId, geometry)

        self._nextIndexStart = geometryInfo.indexStart + geometryInfo.reservedIndexCount
        self._nextVertexStart = geometryInfo.vertexStart + geometryInfo.reservedVertexCount

        return geometryId

    def setGeometryAt(self, geometryId, geometry):
        if geometryId >= self._geometryCount:
            raise Error("THREE.BatchedMesh: Maximum geometry count reached.")

        self._validateGeometry(geometry)

        batchGeometry = self.geometry
        hasIndex = batchGeometry.getIndex() is not None
        dstIndex = batchGeometry.getIndex()
        srcIndex = geometry.getIndex()
        geometryInfo = self._geometryInfo[geometryId]
        if hasIndex and srcIndex.count > geometryInfo.reservedIndexCount or geometry.attributes.position.count > geometryInfo.reservedVertexCount:
            raise Error("THREE.BatchedMesh: Reserved space not large enough for provided geometry.")

        vertexStart = geometryInfo.vertexStart
        reservedVertexCount = geometryInfo.reservedVertexCount
        geometryInfo.vertexCount = geometry.getAttribute("position").count

        for attributeName in keys(batchGeometry.attributes):
            srcAttribute = geometry.getAttribute(attributeName)
            dstAttribute = batchGeometry.getAttribute(attributeName)
            copyAttributeData(srcAttribute, dstAttribute, vertexStart)

            itemSize = srcAttribute.itemSize
            i = srcAttribute.count
            l = reservedVertexCount
            while i < l:
                index = vertexStart + i
                for c in irange(itemSize):
                    dstAttribute.setComponent(index, c, 0)
                i += 1

            dstAttribute.needsUpdate = True
            dstAttribute.addUpdateRange(vertexStart * itemSize, reservedVertexCount * itemSize)

        if hasIndex:
            indexStart = geometryInfo.indexStart
            reservedIndexCount = geometryInfo.reservedIndexCount
            geometryInfo.indexCount = geometry.getIndex().count

            for i in irange(srcIndex.count):
                dstIndex.setX(indexStart + i, vertexStart + srcIndex.getX(i))

            i = srcIndex.count
            l = reservedIndexCount
            while i < l:
                dstIndex.setX(indexStart + i, vertexStart)
                i += 1

            dstIndex.needsUpdate = True
            dstIndex.addUpdateRange(indexStart, geometryInfo.reservedIndexCount)

        geometryInfo.start = geometryInfo.indexStart if hasIndex else geometryInfo.vertexStart
        geometryInfo.count = geometryInfo.indexCount if hasIndex else geometryInfo.vertexCount

        geometryInfo.boundingBox = None
        if geometry.boundingBox is not None:
            geometryInfo.boundingBox = geometry.boundingBox.clone()

        geometryInfo.boundingSphere = None
        if geometry.boundingSphere is not None:
            geometryInfo.boundingSphere = geometry.boundingSphere.clone()

        self._visibilityChanged = True
        return geometryId

    def deleteInstance(self, instanceId):
        self.validateInstanceId(instanceId)

        self._instanceInfo[instanceId].active = False
        self._availableInstanceIds.append(instanceId)
        self._visibilityChanged = True

        return self

    def getBoundingBoxAt(self, geometryId, target):
        if geometryId >= self._geometryCount:
            return None

        geometry = self.geometry
        geometryInfo = self._geometryInfo[geometryId]
        if geometryInfo.boundingBox is None:
            box = Box3()
            index = geometry.index
            position = geometry.attributes.position
            i = geometryInfo.start
            l = geometryInfo.start + geometryInfo.count
            while i < l:
                iv = i
                if index:
                    iv = index.getX(iv)

                box.expandByPoint(_vector.fromBufferAttribute(position, iv))
                i += 1

            geometryInfo.boundingBox = box

        target.copy(geometryInfo.boundingBox)
        return target

    def getBoundingSphereAt(self, geometryId, target):
        if geometryId >= self._geometryCount:
            return None

        geometry = self.geometry
        geometryInfo = self._geometryInfo[geometryId]
        if geometryInfo.boundingSphere is None:
            sphere = Sphere()
            self.getBoundingBoxAt(geometryId, _box)
            _box.getCenter(sphere.center)

            index = geometry.index
            position = geometry.attributes.position

            maxRadiusSq = 0
            i = geometryInfo.start
            l = geometryInfo.start + geometryInfo.count
            while i < l:
                iv = i
                if index:
                    iv = index.getX(iv)

                _vector.fromBufferAttribute(position, iv)
                maxRadiusSq = max(maxRadiusSq, sphere.center.distanceToSquared(_vector))
                i += 1

            sphere.radius = math.sqrt(maxRadiusSq)
            geometryInfo.boundingSphere = sphere

        target.copy(geometryInfo.boundingSphere)
        return target

    def setMatrixAt(self, instanceId, matrix):
        self.validateInstanceId(instanceId)

        matricesTexture = self._matricesTexture
        matricesArray = self._matricesTexture.image.data
        matrix.toArray(matricesArray, instanceId * 16)
        matricesTexture.needsUpdate = True

        return self

    def getMatrixAt(self, instanceId, matrix):
        self.validateInstanceId(instanceId)
        return matrix.fromArray(self._matricesTexture.image.data, instanceId * 16)

    def setColorAt(self, instanceId, color):
        self.validateInstanceId(instanceId)

        if self._colorsTexture is None:
            self._initColorsTexture()

        color.toArray(self._colorsTexture.image.data, instanceId * 4)
        self._colorsTexture.needsUpdate = True

        return self

    def setVisibleAt(self, instanceId, visible):
        self.validateInstanceId(instanceId)

        if self._instanceInfo[instanceId].visible == visible:
            return self

        self._instanceInfo[instanceId].visible = visible
        self._visibilityChanged = True

        return self

    def getVisibleAt(self, instanceId):
        self.validateInstanceId(instanceId)

        return self._instanceInfo[instanceId].visible

    def getGeometryIdAt(self, instanceId):
        self.validateInstanceId(instanceId)

        return self._instanceInfo[instanceId].geometryIndex

    def getGeometryRangeAt(self, geometryId, target=undefined):
        if target is undefined:
            target = Obj()
        self.validateGeometryId(geometryId)

        geometryInfo = self._geometryInfo[geometryId]
        target.vertexStart = geometryInfo.vertexStart
        target.vertexCount = geometryInfo.vertexCount
        target.reservedVertexCount = geometryInfo.reservedVertexCount

        target.indexStart = geometryInfo.indexStart
        target.indexCount = geometryInfo.indexCount
        target.reservedIndexCount = geometryInfo.reservedIndexCount

        target.start = geometryInfo.start
        target.count = geometryInfo.count

        return target

    def raycast(self, raycaster, intersects):
        instanceInfo = self._instanceInfo
        geometryInfoList = self._geometryInfo
        matrixWorld = self.matrixWorld
        batchGeometry = self.geometry

        _mesh.material = self.material
        _mesh.geometry.index = batchGeometry.index
        _mesh.geometry.attributes = batchGeometry.attributes
        if _mesh.geometry.boundingBox is None:
            _mesh.geometry.boundingBox = Box3()

        if _mesh.geometry.boundingSphere is None:
            _mesh.geometry.boundingSphere = Sphere()

        i = 0
        l = len(instanceInfo)
        while i < l:
            if not instanceInfo[i].visible or not truthy(instanceInfo[i].active):
                i += 1
                continue

            geometryId = instanceInfo[i].geometryIndex
            geometryInfo = geometryInfoList[geometryId]
            _mesh.geometry.setDrawRange(geometryInfo.start, geometryInfo.count)

            self.getMatrixAt(i, _mesh.matrixWorld).premultiply(matrixWorld)
            self.getBoundingBoxAt(geometryId, _mesh.geometry.boundingBox)
            self.getBoundingSphereAt(geometryId, _mesh.geometry.boundingSphere)
            _mesh.raycast(raycaster, _batchIntersects)

            j = 0
            l_2 = len(_batchIntersects)
            while j < l_2:
                intersect = _batchIntersects[j]
                intersect.object = self
                intersect.batchId = i
                intersects.append(intersect)
                j += 1

            set_length(_batchIntersects, 0)
            i += 1

        _mesh.material = None
        _mesh.geometry.index = None
        _mesh.geometry.attributes = Obj()
        _mesh.geometry.setDrawRange(0, math.inf)

    def copy(self, source, *_):
        super().copy(source)

        self.geometry = source.geometry.clone()
        self.perObjectFrustumCulled = source.perObjectFrustumCulled
        self.sortObjects = source.sortObjects
        self.boundingBox = source.boundingBox.clone() if source.boundingBox is not None else None
        self.boundingSphere = source.boundingSphere.clone() if source.boundingSphere is not None else None

        self._geometryInfo = [merge(info, boundingBox=info.boundingBox.clone() if info.boundingBox is not None
            else None, boundingSphere=info.boundingSphere.clone() if info.boundingSphere is not None else None)
            for info in source._geometryInfo]
        self._instanceInfo = [merge(info) for info in source._instanceInfo]

        self._availableInstanceIds = slice_of(source._availableInstanceIds)
        self._availableGeometryIds = slice_of(source._availableGeometryIds)

        self._nextIndexStart = source._nextIndexStart
        self._nextVertexStart = source._nextVertexStart
        self._geometryCount = source._geometryCount

        self._maxInstanceCount = source._maxInstanceCount
        self._maxVertexCount = source._maxVertexCount
        self._maxIndexCount = source._maxIndexCount

        self._geometryInitialized = source._geometryInitialized
        self._multiDrawCounts = slice_of(source._multiDrawCounts)
        self._multiDrawStarts = slice_of(source._multiDrawStarts)
        self._multiDrawBytesPerElement = source._multiDrawBytesPerElement
        self._mergedDrawCounts = slice_of(source._mergedDrawCounts)
        self._mergedDrawStarts = slice_of(source._mergedDrawStarts)
        self._mergedDrawInstanceCounts = slice_of(source._mergedDrawInstanceCounts)

        self._indirectTexture = source._indirectTexture.clone()
        self._indirectTexture.image.data = slice_of(self._indirectTexture.image.data)

        self._matricesTexture = source._matricesTexture.clone()
        self._matricesTexture.image.data = slice_of(self._matricesTexture.image.data)

        if source._colorsTexture is not None:
            self._colorsTexture = source._colorsTexture.clone()
            self._colorsTexture.image.data = slice_of(self._colorsTexture.image.data)
        else:
            self._colorsTexture = None

        return self

    def dispose(self):
        super().dispose()

        self.geometry.dispose()

        self._matricesTexture.dispose()
        self._matricesTexture = None

        self._indirectTexture.dispose()
        self._indirectTexture = None

        if self._colorsTexture is not None:
            self._colorsTexture.dispose()
            self._colorsTexture = None

        if self._previousMatricesTexture is not None:
            self._previousMatricesTexture.dispose()
            self._previousMatricesTexture = None

    def _updateDrawParameters(self, camera, geometry, material, drawFormat=undefined):
        if drawFormat is undefined:
            drawFormat = "multiDraw"
        if not self._visibilityChanged and not self.perObjectFrustumCulled and not self.sortObjects:
            return

        index = geometry.getIndex()
        bytesPerElement = 1 if index is None else index.array.BYTES_PER_ELEMENT

        multiDrawMultiplier = 1
        if material.wireframe:
            multiDrawMultiplier = 2
            bytesPerElement = 4 if geometry.attributes.position.count > 65535 else 2

        instanceInfo = self._instanceInfo
        multiDrawStarts = self._multiDrawStarts
        multiDrawCounts = self._multiDrawCounts
        mergedDrawStarts = self._mergedDrawStarts
        mergedDrawCounts = self._mergedDrawCounts
        mergedDrawInstanceCounts = self._mergedDrawInstanceCounts
        geometryInfoList = self._geometryInfo
        perObjectFrustumCulled = self.perObjectFrustumCulled
        indirectTexture = self._indirectTexture
        indirectArray = indirectTexture.image.data

        frustum = _frustumArray if get(camera, "isArrayCamera") else _frustum

        if perObjectFrustumCulled:
            if get(camera, "isArrayCamera"):
                frustum.setFromArrayCamera(camera)
            else:
                _matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(self.matrixWorld)

                frustum.setFromProjectionMatrix(_matrix, camera.coordinateSystem, camera.reversedDepth)

        multiDrawCount = 0
        mergedDrawCount = 0
        if self.sortObjects:
            _matrix.copy(self.matrixWorld).invert()
            _cameraPosition.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(_matrix)
            _forward.set(0, 0, -1).transformDirection(camera.matrixWorld).transformDirection(_matrix)

            i = 0
            l = len(instanceInfo)
            while i < l:
                if instanceInfo[i].visible and truthy(instanceInfo[i].active):
                    geometryId = instanceInfo[i].geometryIndex

                    self.getMatrixAt(i, _matrix)
                    self.getBoundingSphereAt(geometryId, _sphere).applyMatrix4(_matrix)

                    culled = False
                    if perObjectFrustumCulled:
                        culled = not frustum.intersectsSphere(_sphere)

                    if not culled:
                        geometryInfo = geometryInfoList[geometryId]
                        z = _temp.subVectors(_sphere.center, _cameraPosition).dot(_forward)
                        _renderList.extend([geometryInfo.start, geometryInfo.count, z, i])
                i += 1

            list_ = _renderList.list
            customSort = self.customSort
            if customSort is None:
                sort(list_, sortTransparent if material.transparent else sortOpaque)
            else:
                customSort(list_, camera)

            i = 0
            l = len(list_)
            while i < l:
                item = list_[i]
                start = item.start * bytesPerElement * multiDrawMultiplier
                count = item.count * multiDrawMultiplier

                if drawFormat == "merged":
                    if mergedDrawCount > 0 and at(mergedDrawStarts, mergedDrawCount
                            - 1) == start and at(mergedDrawCounts, mergedDrawCount - 1) == count:
                        mergedDrawInstanceCounts[mergedDrawCount - 1] += 1
                    else:
                        mergedDrawStarts[mergedDrawCount] = start
                        mergedDrawCounts[mergedDrawCount] = count
                        mergedDrawInstanceCounts[mergedDrawCount] = 1
                        mergedDrawCount += 1
                else:
                    multiDrawStarts[multiDrawCount] = start
                    multiDrawCounts[multiDrawCount] = count

                indirectArray[multiDrawCount] = item.index
                multiDrawCount += 1
                i += 1

            _renderList.reset()
        else:
            i = 0
            l = len(instanceInfo)
            while i < l:
                if instanceInfo[i].visible and truthy(instanceInfo[i].active):
                    geometryId = instanceInfo[i].geometryIndex

                    culled = False
                    if perObjectFrustumCulled:
                        self.getMatrixAt(i, _matrix)
                        self.getBoundingSphereAt(geometryId, _sphere).applyMatrix4(_matrix)
                        culled = not frustum.intersectsSphere(_sphere)

                    if not culled:
                        geometryInfo = geometryInfoList[geometryId]
                        start = geometryInfo.start * bytesPerElement * multiDrawMultiplier
                        count = geometryInfo.count * multiDrawMultiplier

                        if drawFormat == "merged":
                            if mergedDrawCount > 0 and at(mergedDrawStarts, mergedDrawCount
                                    - 1) == start and at(mergedDrawCounts, mergedDrawCount - 1) == count:
                                mergedDrawInstanceCounts[mergedDrawCount - 1] += 1
                            else:
                                mergedDrawStarts[mergedDrawCount] = start
                                mergedDrawCounts[mergedDrawCount] = count
                                mergedDrawInstanceCounts[mergedDrawCount] = 1
                                mergedDrawCount += 1
                        else:
                            multiDrawStarts[multiDrawCount] = start
                            multiDrawCounts[multiDrawCount] = count

                        indirectArray[multiDrawCount] = i
                        multiDrawCount += 1
                i += 1

        indirectTexture.needsUpdate = True
        self._multiDrawCount = multiDrawCount
        self._mergedDrawCount = mergedDrawCount
        self._multiDrawBytesPerElement = bytesPerElement
        self._visibilityChanged = False

    def onBeforeRender(self, renderer, scene, camera, geometry, material):
        if get(renderer, "isWebGPURenderer") is True:
            if self._visibilityChanged or self.perObjectFrustumCulled or self.sortObjects:
                self._indirectTexture.needsUpdate = True
        else:
            self._updateDrawParameters(camera, geometry, material)

