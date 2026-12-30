# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Box3.js, shortened to the used part. Do not edit.
import math
from ...js import Base, Obj, get, length, undefined
from .Vector3 import Vector3

def satForAxes(axes, v0, v1, v2, extents):
    i = 0
    j = length(axes) - 3
    while i <= j:
        _testAxis.fromArray(axes, i)

        r = extents.x * abs(_testAxis.x) + extents.y * abs(_testAxis.y) + extents.z * abs(_testAxis.z)

        p0 = v0.dot(_testAxis)
        p1 = v1.dot(_testAxis)
        p2 = v2.dot(_testAxis)

        if max(-max(p0, p1, p2), min(p0, p1, p2)) > r:
            return False
        i += 3

    return True

class Box3(Base):
    def __init__(self, min_=undefined, max_=undefined):
        if min_ is undefined:
            min_ = Vector3(math.inf, math.inf, math.inf)
        if max_ is undefined:
            max_ = Vector3(-math.inf, -math.inf, -math.inf)
        self.isBox3 = True

        self.min = min_

        self.max = max_

    def set(self, min_=undefined, max_=undefined, *_):
        self.min.copy(min_)
        self.max.copy(max_)

        return self

    def setFromBufferAttribute(self, attribute):
        self.makeEmpty()

        i = 0
        il = attribute.count
        while i < il:
            self.expandByPoint(_vector.fromBufferAttribute(attribute, i))
            i += 1

        return self

    def setFromPoints(self, points):
        self.makeEmpty()

        i = 0
        il = len(points)
        while i < il:
            self.expandByPoint(points[i])
            i += 1

        return self

    def setFromObject(self, object_, precise=undefined):
        if precise is undefined:
            precise = False
        self.makeEmpty()

        return self.expandByObject(object_, precise)

    def clone(self, *_):
        return type(self)().copy(self)

    def copy(self, box, *_):
        self.min.copy(box.min)
        self.max.copy(box.max)

        return self

    def makeEmpty(self):
        self.min.x = self.min.y = self.min.z = math.inf
        self.max.x = self.max.y = self.max.z = -math.inf

        return self

    def isEmpty(self):
        return self.max.x < self.min.x or self.max.y < self.min.y or self.max.z < self.min.z

    def getCenter(self, target):
        return target.set(0, 0, 0) if self.isEmpty() else target.addVectors(self.min, self.max).multiplyScalar(0.5)

    def getSize(self, target):
        return target.set(0, 0, 0) if self.isEmpty() else target.subVectors(self.max, self.min)

    def expandByPoint(self, point):
        self.min.min(point)
        self.max.max(point)

        return self

    def expandByScalar(self, scalar):
        self.min.addScalar(-scalar)
        self.max.addScalar(scalar)

        return self

    def expandByObject(self, object_, precise=undefined):
        if precise is undefined:
            precise = False
        object_.updateWorldMatrix(False, False)

        geometry = object_.geometry

        if geometry is not undefined:
            positionAttribute = geometry.getAttribute("position")

            if precise is True and positionAttribute is not undefined and get(object_,
                    "isInstancedMesh") is not True and get(object_, "isBatchedMesh") is not True:
                i = 0
                l = positionAttribute.count
                while i < l:
                    if get(object_, "isMesh") is True:
                        object_.getVertexPosition(i, _vector)
                    else:
                        _vector.fromBufferAttribute(positionAttribute, i)

                    _vector.applyMatrix4(object_.matrixWorld)
                    self.expandByPoint(_vector)
                    i += 1
            else:
                if object_.boundingBox is not undefined:
                    if object_.boundingBox is None:
                        object_.computeBoundingBox()

                    _box.copy(object_.boundingBox)
                else:
                    if geometry.boundingBox is None:
                        geometry.computeBoundingBox()

                    _box.copy(geometry.boundingBox)

                _box.applyMatrix4(object_.matrixWorld)

                self.union(_box)

        children = object_.children

        i = 0
        l = len(children)
        while i < l:
            self.expandByObject(children[i], precise)
            i += 1

        return self

    def containsPoint(self, point, *_):
        return point.x >= self.min.x and point.x <= self.max.x and point.y >= self.min.y and point.y <= self.max.y and point.z >= self.min.z and point.z <= self.max.z

    def intersectsBox(self, box):
        return box.max.x >= self.min.x and box.min.x <= self.max.x and box.max.y >= self.min.y and box.min.y <= self.max.y and box.max.z >= self.min.z and box.min.z <= self.max.z

    def intersectsSphere(self, sphere):
        self.clampPoint(sphere.center, _vector)

        return _vector.distanceToSquared(sphere.center) <= sphere.radius * sphere.radius

    def intersectsPlane(self, plane):
        min_ = max_ = undefined

        if plane.normal.x > 0:
            min_ = plane.normal.x * self.min.x
            max_ = plane.normal.x * self.max.x
        else:
            min_ = plane.normal.x * self.max.x
            max_ = plane.normal.x * self.min.x

        if plane.normal.y > 0:
            min_ += plane.normal.y * self.min.y
            max_ += plane.normal.y * self.max.y
        else:
            min_ += plane.normal.y * self.max.y
            max_ += plane.normal.y * self.min.y

        if plane.normal.z > 0:
            min_ += plane.normal.z * self.min.z
            max_ += plane.normal.z * self.max.z
        else:
            min_ += plane.normal.z * self.max.z
            max_ += plane.normal.z * self.min.z

        return min_ <= -plane.constant and max_ >= -plane.constant

    def intersectsTriangle(self, triangle):
        if self.isEmpty():
            return False

        self.getCenter(_center)
        _extents.subVectors(self.max, _center)

        _v0.subVectors(triangle.a, _center)
        _v1.subVectors(triangle.b, _center)
        _v2.subVectors(triangle.c, _center)

        _f0.subVectors(_v1, _v0)
        _f1.subVectors(_v2, _v1)
        _f2.subVectors(_v0, _v2)

        axes = [0, -_f0.z, _f0.y, 0, -_f1.z, _f1.y, 0, -_f2.z, _f2.y, _f0.z, 0, -_f0.x, _f1.z, 0, -_f1.x, _f2.z, 0,
            -_f2.x, -_f0.y, _f0.x, 0, -_f1.y, _f1.x, 0, -_f2.y, _f2.x, 0]
        if not satForAxes(axes, _v0, _v1, _v2, _extents):
            return False

        axes = [1, 0, 0, 0, 1, 0, 0, 0, 1]
        if not satForAxes(axes, _v0, _v1, _v2, _extents):
            return False

        _triangleNormal.crossVectors(_f0, _f1)
        axes = [_triangleNormal.x, _triangleNormal.y, _triangleNormal.z]

        return satForAxes(axes, _v0, _v1, _v2, _extents)

    def clampPoint(self, point, target):
        return target.copy(point).clamp(self.min, self.max)

    def distanceToPoint(self, point, *_):
        return self.clampPoint(point, _vector).distanceTo(point)

    def intersect(self, box, *_):
        self.min.max(box.min)
        self.max.min(box.max)

        if self.isEmpty():
            self.makeEmpty()

        return self

    def union(self, box):
        self.min.min(box.min)
        self.max.max(box.max)

        return self

    def applyMatrix4(self, matrix):
        if self.isEmpty():
            return self

        _points[0].set(self.min.x, self.min.y, self.min.z).applyMatrix4(matrix)
        _points[1].set(self.min.x, self.min.y, self.max.z).applyMatrix4(matrix)
        _points[2].set(self.min.x, self.max.y, self.min.z).applyMatrix4(matrix)
        _points[3].set(self.min.x, self.max.y, self.max.z).applyMatrix4(matrix)
        _points[4].set(self.max.x, self.min.y, self.min.z).applyMatrix4(matrix)
        _points[5].set(self.max.x, self.min.y, self.max.z).applyMatrix4(matrix)
        _points[6].set(self.max.x, self.max.y, self.min.z).applyMatrix4(matrix)
        _points[7].set(self.max.x, self.max.y, self.max.z).applyMatrix4(matrix)

        self.setFromPoints(_points)

        return self

    def translate(self, offset=undefined, *_):
        self.min.add(offset)
        self.max.add(offset)

        return self

    def equals(self, box, *_):
        return box.min.equals(self.min) and box.max.equals(self.max)

    def toJSON(self, *_):
        return Obj(min=self.min.toArray(), max=self.max.toArray())

    def fromJSON(self, json, *_):
        self.min.fromArray(json.min)
        self.max.fromArray(json.max)
        return self

_points = [Vector3(), Vector3(), Vector3(), Vector3(), Vector3(), Vector3(), Vector3(), Vector3()]

_vector = Vector3()

_box = Box3()

_v0 = Vector3()
_v1 = Vector3()
_v2 = Vector3()

_f0 = Vector3()
_f1 = Vector3()
_f2 = Vector3()

_center = Vector3()
_extents = Vector3()
_triangleNormal = Vector3()
_testAxis = Vector3()
