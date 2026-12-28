# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/BufferGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import (Float32Array, Obj, at, define_property, get, irange, is_nan, json_parse, json_text, keys, length,
    number, remove_key, truthy, undefined)
from ..math.Vector3 import Vector3

from ..math.Box3 import Box3
from .EventDispatcher import EventDispatcher
from .BufferAttribute import BufferAttribute, Float32BufferAttribute, Uint16BufferAttribute, Uint32BufferAttribute
from ..math.Sphere import Sphere
from .Object3D import Object3D
from ..math.Matrix4 import Matrix4
from ..math.Matrix3 import Matrix3
from ..math.MathUtils import generateUUID
from ..utils import arrayNeedsUint32, warn, error

_id = 0

_m1 = Matrix4()
_obj = Object3D()
_offset = Vector3()
_box = Box3()
_boxMorphTargets = Box3()
_vector = Vector3()

class BufferGeometry(EventDispatcher):
    def __init__(self):
        global _id
        super().__init__()

        self.isBufferGeometry = True

        define_property(self, "id", Obj(value=(_id := _id + 1) - 1))

        self.uuid = generateUUID()

        self.name = ""
        self.type = "BufferGeometry"

        self.index = None

        self.indirect = None

        self.indirectOffset = 0

        self.attributes = Obj()

        self.morphAttributes = Obj()

        self.morphTargetsRelative = False

        self.groups = []

        self.boundingBox = None

        self.boundingSphere = None

        self.drawRange = Obj(start=0, count=math.inf)

        self.userData = Obj()

        self._transformed = False

    def getIndex(self):
        return self.index

    def setIndex(self, index):
        if isinstance(index, list):
            self.index = (Uint32BufferAttribute if arrayNeedsUint32(index) else Uint16BufferAttribute)(index, 1)
        else:
            self.index = index

        return self

    def getAttribute(self, name):
        return self.attributes[name]

    def setAttribute(self, name, attribute):
        self.attributes[name] = attribute

        return self

    def deleteAttribute(self, name):
        remove_key(self.attributes, name)

        return self

    def hasAttribute(self, name):
        return at(self.attributes, name) is not undefined

    def addGroup(self, start, count, materialIndex=undefined):
        if materialIndex is undefined:
            materialIndex = 0
        self.groups.append(Obj(start=start, count=count, materialIndex=materialIndex))

    def clearGroups(self):
        self.groups = []

    def setDrawRange(self, start, count):
        self.drawRange.start = start
        self.drawRange.count = count

    def applyMatrix4(self, matrix):
        position = self.attributes.position

        if position is not undefined:
            position.applyMatrix4(matrix)

            position.needsUpdate = True

        normal = self.attributes.normal

        if normal is not undefined:
            normalMatrix = Matrix3().getNormalMatrix(matrix)

            normal.applyNormalMatrix(normalMatrix)

            normal.needsUpdate = True

        tangent = self.attributes.tangent

        if tangent is not undefined:
            tangent.transformDirection(matrix)

            tangent.needsUpdate = True

        if self.boundingBox is not None:
            self.computeBoundingBox()

        if self.boundingSphere is not None:
            self.computeBoundingSphere()

        self._transformed = True

        return self

    def applyQuaternion(self, q):
        _m1.makeRotationFromQuaternion(q)

        self.applyMatrix4(_m1)

        return self

    def rotateX(self, angle):
        _m1.makeRotationX(angle)

        self.applyMatrix4(_m1)

        return self

    def rotateY(self, angle):
        _m1.makeRotationY(angle)

        self.applyMatrix4(_m1)

        return self

    def rotateZ(self, angle):
        _m1.makeRotationZ(angle)

        self.applyMatrix4(_m1)

        return self

    def translate(self, x=undefined, y=undefined, z=undefined):
        _m1.makeTranslation(x, y, z)

        self.applyMatrix4(_m1)

        return self

    def scale(self, x, y=undefined, z=undefined):
        _m1.makeScale(x, y, z)

        self.applyMatrix4(_m1)

        return self

    def lookAt(self, vector, *_):
        _obj.lookAt(vector)

        _obj.updateMatrix()

        self.applyMatrix4(_obj.matrix)

        return self

    def center(self):
        self.computeBoundingBox()

        self.boundingBox.getCenter(_offset).negate()

        self.translate(_offset.x, _offset.y, _offset.z)

        return self

    def setFromPoints(self, points):
        positionAttribute = self.getAttribute("position")

        if positionAttribute is undefined:
            position = []

            i = 0
            l = len(points)
            while i < l:
                point = points[i]
                position.extend([point.x, point.y, point.z if truthy(point.z) else 0])
                i += 1

            self.setAttribute("position", Float32BufferAttribute(position, 3))
        else:
            l = min(len(points), positionAttribute.count)

            for i in irange(l):
                point = points[i]
                positionAttribute.setXYZ(i, point.x, point.y, point.z if truthy(point.z) else 0)

            if len(points) > positionAttribute.count:
                warn("BufferGeometry: Buffer size too small for points data. Use .dispose() and create a new geometry.")

            positionAttribute.needsUpdate = True

        return self

    def computeBoundingBox(self):
        if self.boundingBox is None:
            self.boundingBox = Box3()

        position = self.attributes.position
        morphAttributesPosition = self.morphAttributes.position

        if position and get(position, "isGLBufferAttribute"):
            error("BufferGeometry.computeBoundingBox(): GLBufferAttribute requires a manual bounding box.", self)

            self.boundingBox.set(Vector3(-math.inf, -math.inf, -math.inf), Vector3(math.inf, math.inf, math.inf))

            return

        if position is not undefined:
            self.boundingBox.setFromBufferAttribute(position)

            if truthy(morphAttributesPosition):
                i = 0
                il = len(morphAttributesPosition)
                while i < il:
                    morphAttribute = morphAttributesPosition[i]
                    _box.setFromBufferAttribute(morphAttribute)

                    if self.morphTargetsRelative:
                        _vector.addVectors(self.boundingBox.min, _box.min)
                        self.boundingBox.expandByPoint(_vector)

                        _vector.addVectors(self.boundingBox.max, _box.max)
                        self.boundingBox.expandByPoint(_vector)
                    else:
                        self.boundingBox.expandByPoint(_box.min)
                        self.boundingBox.expandByPoint(_box.max)
                    i += 1
        else:
            self.boundingBox.makeEmpty()

        if is_nan(number(self.boundingBox.min.x)) or is_nan(number(self.boundingBox.min.y)) or is_nan(number(self.boundingBox.min.z)):
            error("BufferGeometry.computeBoundingBox(): Computed min/max have NaN values. The \"position\" attribute is likely to have NaN values.",
                self)

    def computeBoundingSphere(self):
        if self.boundingSphere is None:
            self.boundingSphere = Sphere()

        position = self.attributes.position
        morphAttributesPosition = self.morphAttributes.position

        if position and get(position, "isGLBufferAttribute"):
            error("BufferGeometry.computeBoundingSphere(): GLBufferAttribute requires a manual bounding sphere.", self)

            self.boundingSphere.set(Vector3(), math.inf)

            return

        if position:
            center = self.boundingSphere.center

            _box.setFromBufferAttribute(position)

            if truthy(morphAttributesPosition):
                i = 0
                il = len(morphAttributesPosition)
                while i < il:
                    morphAttribute = morphAttributesPosition[i]
                    _boxMorphTargets.setFromBufferAttribute(morphAttribute)

                    if self.morphTargetsRelative:
                        _vector.addVectors(_box.min, _boxMorphTargets.min)
                        _box.expandByPoint(_vector)

                        _vector.addVectors(_box.max, _boxMorphTargets.max)
                        _box.expandByPoint(_vector)
                    else:
                        _box.expandByPoint(_boxMorphTargets.min)
                        _box.expandByPoint(_boxMorphTargets.max)
                    i += 1

            _box.getCenter(center)

            maxRadiusSq = 0

            i = 0
            il = position.count
            while i < il:
                _vector.fromBufferAttribute(position, i)

                maxRadiusSq = max(maxRadiusSq, center.distanceToSquared(_vector))
                i += 1

            if truthy(morphAttributesPosition):
                i = 0
                il = len(morphAttributesPosition)
                while i < il:
                    morphAttribute = morphAttributesPosition[i]
                    morphTargetsRelative = self.morphTargetsRelative

                    j = 0
                    jl = morphAttribute.count
                    while j < jl:
                        _vector.fromBufferAttribute(morphAttribute, j)

                        if morphTargetsRelative:
                            _offset.fromBufferAttribute(position, j)
                            _vector.add(_offset)

                        maxRadiusSq = max(maxRadiusSq, center.distanceToSquared(_vector))
                        j += 1
                    i += 1

            self.boundingSphere.radius = math.sqrt(maxRadiusSq)

            if is_nan(number(self.boundingSphere.radius)):
                error("BufferGeometry.computeBoundingSphere(): Computed radius is NaN. The \"position\" attribute is likely to have NaN values.",
                    self)

    def computeVertexNormals(self):
        index = self.index
        positionAttribute = self.getAttribute("position")

        if positionAttribute is not undefined:
            normalAttribute = self.getAttribute("normal")

            if normalAttribute is undefined or normalAttribute.count != positionAttribute.count:
                normalAttribute = BufferAttribute(Float32Array(positionAttribute.count * 3), 3)
                self.setAttribute("normal", normalAttribute)
            else:
                i = 0
                il = normalAttribute.count
                while i < il:
                    normalAttribute.setXYZ(i, 0, 0, 0)
                    i += 1

            pA = Vector3()
            pB = Vector3()
            pC = Vector3()
            nA = Vector3()
            nB = Vector3()
            nC = Vector3()
            cb = Vector3()
            ab = Vector3()

            if index:
                i = 0
                il = index.count
                while i < il:
                    vA = index.getX(i + 0)
                    vB = index.getX(i + 1)
                    vC = index.getX(i + 2)

                    pA.fromBufferAttribute(positionAttribute, vA)
                    pB.fromBufferAttribute(positionAttribute, vB)
                    pC.fromBufferAttribute(positionAttribute, vC)

                    cb.subVectors(pC, pB)
                    ab.subVectors(pA, pB)
                    cb.cross(ab)

                    nA.fromBufferAttribute(normalAttribute, vA)
                    nB.fromBufferAttribute(normalAttribute, vB)
                    nC.fromBufferAttribute(normalAttribute, vC)

                    nA.add(cb)
                    nB.add(cb)
                    nC.add(cb)

                    normalAttribute.setXYZ(vA, nA.x, nA.y, nA.z)
                    normalAttribute.setXYZ(vB, nB.x, nB.y, nB.z)
                    normalAttribute.setXYZ(vC, nC.x, nC.y, nC.z)
                    i += 3
            else:
                i = 0
                il = positionAttribute.count
                while i < il:
                    pA.fromBufferAttribute(positionAttribute, i + 0)
                    pB.fromBufferAttribute(positionAttribute, i + 1)
                    pC.fromBufferAttribute(positionAttribute, i + 2)

                    cb.subVectors(pC, pB)
                    ab.subVectors(pA, pB)
                    cb.cross(ab)

                    normalAttribute.setXYZ(i + 0, cb.x, cb.y, cb.z)
                    normalAttribute.setXYZ(i + 1, cb.x, cb.y, cb.z)
                    normalAttribute.setXYZ(i + 2, cb.x, cb.y, cb.z)
                    i += 3

            self.normalizeNormals()

            normalAttribute.needsUpdate = True

    def normalizeNormals(self):
        normals = self.attributes.normal

        i = 0
        il = normals.count
        while i < il:
            _vector.fromBufferAttribute(normals, i)

            _vector.normalize()

            normals.setXYZ(i, _vector.x, _vector.y, _vector.z)
            i += 1

    def toNonIndexed(self):
        def convertBufferAttribute(attribute, indices):
            array = attribute.array
            itemSize = attribute.itemSize
            normalized = attribute.normalized

            array2 = type(array)(len(indices) * itemSize)

            index = 0
            index2 = 0

            i = 0
            l = len(indices)
            while i < l:
                if get(attribute, "isInterleavedBufferAttribute"):
                    index = indices[i] * attribute.data.stride + attribute.offset
                else:
                    index = indices[i] * itemSize

                for j in irange(itemSize):
                    array2[(index2 := index2 + 1) - 1] = array[(index := index + 1) - 1]
                i += 1

            return BufferAttribute(array2, itemSize, normalized)

        if self.index is None:
            warn("BufferGeometry.toNonIndexed(): BufferGeometry is already non-indexed.")
            return self

        geometry2 = BufferGeometry()

        indices = self.index.array
        attributes = self.attributes

        for name in keys(attributes):
            attribute = at(attributes, name)

            newAttribute = convertBufferAttribute(attribute, indices)

            geometry2.setAttribute(name, newAttribute)

        morphAttributes = self.morphAttributes

        for name in keys(morphAttributes):
            morphArray = []
            morphAttribute = at(morphAttributes, name)

            i = 0
            il = len(morphAttribute)
            while i < il:
                attribute = morphAttribute[i]

                newAttribute = convertBufferAttribute(attribute, indices)

                morphArray.append(newAttribute)
                i += 1

            geometry2.morphAttributes[name] = morphArray

        geometry2.morphTargetsRelative = self.morphTargetsRelative

        groups = self.groups

        i = 0
        l = len(groups)
        while i < l:
            group = groups[i]
            geometry2.addGroup(group.start, group.count, group.materialIndex)
            i += 1

        return geometry2

    def toJSON(self, *_):
        data = Obj(metadata=Obj(version=4.7, type="BufferGeometry", generator="BufferGeometry.toJSON"))

        data.uuid = self.uuid
        data.type = "BufferGeometry" if self.parameters is not undefined and self._transformed is True else self.type
        data.name = self.name
        if len(keys(self.userData)) > 0:
            data.userData = self.userData

        if self.parameters is not undefined and self._transformed is not True:
            parameters = self.parameters

            for key in keys(parameters):
                if at(parameters, key) is not undefined:
                    data[key] = at(parameters, key)

            return data

        data.data = Obj(attributes=Obj())

        index = self.index

        if index is not None:
            data.data.index = Obj(type=type(index.array).__name__, array=list(index.array))

        attributes = self.attributes

        for key in keys(attributes):
            attribute = at(attributes, key)

            data.data.attributes[key] = attribute.toJSON(data.data)

        morphAttributes = Obj()
        hasMorphAttributes = False

        for key in keys(self.morphAttributes):
            attributeArray = at(self.morphAttributes, key)

            array = []

            i = 0
            il = len(attributeArray)
            while i < il:
                attribute = attributeArray[i]

                array.append(attribute.toJSON(data.data))
                i += 1

            if len(array) > 0:
                morphAttributes[key] = array

                hasMorphAttributes = True

        if hasMorphAttributes:
            data.data.morphAttributes = morphAttributes
            data.data.morphTargetsRelative = self.morphTargetsRelative

        groups = self.groups

        if length(groups) > 0:
            data.data.groups = json_parse(json_text(groups))

        boundingSphere = self.boundingSphere

        if boundingSphere is not None:
            data.data.boundingSphere = boundingSphere.toJSON()

        return data

    def clone(self, *_):
        return type(self)().copy(self)

    def copy(self, source, *_):
        self.index = None
        self.attributes = Obj()
        self.morphAttributes = Obj()
        self.groups = []
        self.boundingBox = None
        self.boundingSphere = None

        data = Obj()

        self.name = source.name

        index = source.index

        if index is not None:
            self.setIndex(index.clone())

        attributes = source.attributes

        for name in keys(attributes):
            attribute = at(attributes, name)
            self.setAttribute(name, attribute.clone(data))

        morphAttributes = source.morphAttributes

        for name in keys(morphAttributes):
            array = []
            morphAttribute = at(morphAttributes, name)

            i = 0
            l = len(morphAttribute)
            while i < l:
                array.append(morphAttribute[i].clone(data))
                i += 1

            self.morphAttributes[name] = array

        self.morphTargetsRelative = source.morphTargetsRelative

        groups = source.groups

        i = 0
        l = len(groups)
        while i < l:
            group = groups[i]
            self.addGroup(group.start, group.count, group.materialIndex)
            i += 1

        boundingBox = source.boundingBox

        if boundingBox is not None:
            self.boundingBox = boundingBox.clone()

        boundingSphere = source.boundingSphere

        if boundingSphere is not None:
            self.boundingSphere = boundingSphere.clone()

        self.drawRange.start = source.drawRange.start
        self.drawRange.count = source.drawRange.count

        self.userData = source.userData

        self._transformed = source._transformed

        return self

    def dispose(self):
        self.dispatchEvent(Obj(type="dispose"))



# Written by hand: numpy-accelerated BufferGeometry.computeVertexNormals
# with exact float32 per-triangle rounding matching Three.js Vector3 + Float32Array loop.
import numpy as _np


def _fast_computeVertexNormals(self):
    index = self.index
    positionAttribute = self.getAttribute("position")
    if positionAttribute is undefined:
        return
    if (getattr(positionAttribute, "isInterleavedBufferAttribute", False)
            or positionAttribute.itemSize != 3
            or not isinstance(positionAttribute.array, Float32Array)):
        return _orig_computeVertexNormals(self)
    count = int(positionAttribute.count)
    normalAttribute = self.getAttribute("normal")
    if normalAttribute is undefined or normalAttribute.count != count:
        normalAttribute = BufferAttribute(Float32Array(count * 3), 3)
        self.setAttribute("normal", normalAttribute)
    p = _np.asarray(positionAttribute.array)[: count * 3].reshape(-1, 3).astype(float)
    n = _np.asarray(normalAttribute.array)[: count * 3].reshape(-1, 3)  # float32 view
    n[:] = 0
    if index:
        n_tris = int(index.count) // 3
        if n_tris:
            corners = _np.asarray(index.array)[: n_tris * 3].reshape(-1, 3)
            a, b, c = p[corners].transpose(1, 0, 2)
            _np.add.at(n, corners.ravel(), _np.repeat(_np.cross(c - b, a - b), 3, axis=0))
    else:
        n_tris = count // 3
        if n_tris:
            tri = p[: n_tris * 3].reshape(-1, 3, 3)
            n[: n_tris * 3] = _np.repeat(_np.cross(tri[:, 2] - tri[:, 1], tri[:, 0] - tri[:, 1]), 3, axis=0)
    length = _np.sqrt((n.astype(float) ** 2).sum(1, keepdims=True))
    n[:] = n.astype(float) * (1.0 / _np.where(length == 0, 1.0, length))
    normalAttribute.needsUpdate = True


_orig_computeVertexNormals = BufferGeometry.computeVertexNormals
BufferGeometry.computeVertexNormals = _fast_computeVertexNormals
