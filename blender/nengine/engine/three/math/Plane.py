# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Plane.js, shortened to the used part. Do not edit.
from ...js import Base, Obj, div, undefined
from .Matrix3 import Matrix3
from .Vector3 import Vector3

_vector1 = Vector3()
_vector2 = Vector3()
_normalMatrix = Matrix3()

class Plane(Base):
    def __init__(self, normal=undefined, constant=undefined):
        if normal is undefined:
            normal = Vector3(1, 0, 0)
        if constant is undefined:
            constant = 0
        self.isPlane = True

        self.normal = normal

        self.constant = constant

    def set(self, normal=undefined, constant=undefined, *_):
        self.normal.copy(normal)
        self.constant = constant

        return self

    def setComponents(self, x, y, z, w):
        self.normal.set(x, y, z)
        self.constant = w

        return self

    def setFromNormalAndCoplanarPoint(self, normal, point):
        self.normal.copy(normal)
        self.constant = -point.dot(self.normal)

        return self

    def setFromCoplanarPoints(self, a, b, c):
        normal = _vector1.subVectors(c, b).cross(_vector2.subVectors(a, b)).normalize()

        self.setFromNormalAndCoplanarPoint(normal, a)

        return self

    def copy(self, plane, *_):
        self.normal.copy(plane.normal)
        self.constant = plane.constant

        return self

    def normalize(self, *_):
        inverseNormalLength = div(1.0, self.normal.length())
        self.normal.multiplyScalar(inverseNormalLength)
        self.constant *= inverseNormalLength

        return self

    def negate(self):
        self.constant *= -1
        self.normal.negate()

        return self

    def distanceToPoint(self, point, *_):
        return self.normal.dot(point) + self.constant

    def intersectsBox(self, box):
        return box.intersectsPlane(self)

    def intersectsSphere(self, sphere):
        return sphere.intersectsPlane(self)

    def coplanarPoint(self, target):
        return target.copy(self.normal).multiplyScalar(-self.constant)

    def applyMatrix4(self, matrix, optionalNormalMatrix=undefined):
        normalMatrix = optionalNormalMatrix or _normalMatrix.getNormalMatrix(matrix)

        referencePoint = self.coplanarPoint(_vector1).applyMatrix4(matrix)

        normal = self.normal.applyMatrix3(normalMatrix).normalize()

        self.constant = -referencePoint.dot(normal)

        return self

    def translate(self, offset=undefined, *_):
        self.constant -= offset.dot(self.normal)

        return self

    def equals(self, plane, *_):
        return plane.normal.equals(self.normal) and plane.constant == self.constant

    def clone(self, *_):
        return type(self)().copy(self)

    def toJSON(self, *_):
        return Obj(normal=self.normal.toArray(), constant=self.constant)

    def fromJSON(self, json, *_):
        self.normal.fromArray(json.normal)
        self.constant = json.constant

        return self

