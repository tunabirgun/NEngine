# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Sphere.js, shortened to the used part. Do not edit.
import math
from ...js import Base, Obj, div, undefined
from .Box3 import Box3
from .Vector3 import Vector3

_box = Box3()
_v1 = Vector3()
_v2 = Vector3()

class Sphere(Base):
    def __init__(self, center=undefined, radius=undefined):
        if center is undefined:
            center = Vector3()
        if radius is undefined:
            radius = -1
        self.isSphere = True

        self.center = center

        self.radius = radius

    def set(self, center=undefined, radius=undefined, *_):
        self.center.copy(center)
        self.radius = radius

        return self

    def setFromPoints(self, points, optionalCenter=undefined):
        center = self.center

        if optionalCenter is not undefined:
            center.copy(optionalCenter)
        else:
            _box.setFromPoints(points).getCenter(center)

        maxRadiusSq = 0

        i = 0
        il = len(points)
        while i < il:
            maxRadiusSq = max(maxRadiusSq, center.distanceToSquared(points[i]))
            i += 1

        self.radius = math.sqrt(maxRadiusSq)

        return self

    def copy(self, sphere, *_):
        self.center.copy(sphere.center)
        self.radius = sphere.radius

        return self

    def isEmpty(self):
        return self.radius < 0

    def makeEmpty(self):
        self.center.set(0, 0, 0)
        self.radius = -1

        return self

    def containsPoint(self, point, *_):
        return point.distanceToSquared(self.center) <= self.radius * self.radius

    def distanceToPoint(self, point, *_):
        return point.distanceTo(self.center) - self.radius

    def intersectsSphere(self, sphere):
        radiusSum = self.radius + sphere.radius

        return sphere.center.distanceToSquared(self.center) <= radiusSum * radiusSum

    def intersectsBox(self, box):
        return box.intersectsSphere(self)

    def intersectsPlane(self, plane):
        return abs(plane.distanceToPoint(self.center)) <= self.radius

    def clampPoint(self, point, target):
        deltaLengthSq = self.center.distanceToSquared(point)

        target.copy(point)

        if deltaLengthSq > self.radius * self.radius:
            target.sub(self.center).normalize()
            target.multiplyScalar(self.radius).add(self.center)

        return target

    def applyMatrix4(self, matrix):
        self.center.applyMatrix4(matrix)
        self.radius = self.radius * matrix.getMaxScaleOnAxis()

        return self

    def translate(self, offset=undefined, *_):
        self.center.add(offset)

        return self

    def expandByPoint(self, point):
        if self.isEmpty():
            self.center.copy(point)

            self.radius = 0

            return self

        _v1.subVectors(point, self.center)

        lengthSq = _v1.lengthSq()

        if lengthSq > self.radius * self.radius:
            length = math.sqrt(lengthSq)

            delta = (length - self.radius) * 0.5

            self.center.addScaledVector(_v1, div(delta, length))

            self.radius += delta

        return self

    def union(self, sphere):
        if sphere.isEmpty():
            return self

        if self.isEmpty():
            self.copy(sphere)

            return self

        if self.center.equals(sphere.center) is True:
            self.radius = max(self.radius, sphere.radius)
        else:
            _v2.subVectors(sphere.center, self.center).setLength(sphere.radius)

            self.expandByPoint(_v1.copy(sphere.center).add(_v2))

            self.expandByPoint(_v1.copy(sphere.center).sub(_v2))

        return self

    def equals(self, sphere, *_):
        return sphere.center.equals(self.center) and sphere.radius == self.radius

    def clone(self, *_):
        return type(self)().copy(self)

    def toJSON(self, *_):
        return Obj(radius=self.radius, center=self.center.toArray())

    def fromJSON(self, json, *_):
        self.radius = json.radius
        self.center.fromArray(json.center)
        return self

