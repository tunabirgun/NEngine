# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Vector3.js, shortened to the used part. Do not edit.
import math
from ...js import Base, Error, div, iround, put, random, same, text, undefined
from .MathUtils import clamp
from .Quaternion import Quaternion

class Vector3(Base):
    def __init__(self, x=undefined, y=undefined, z=undefined):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        self.x = x

        self.y = y

        self.z = z

    def set(self, x=undefined, y=undefined, z=undefined, *_):
        if z is undefined:
            z = self.z

        self.x = x
        self.y = y
        self.z = z

        return self

    def setScalar(self, scalar):
        self.x = scalar
        self.y = scalar
        self.z = scalar

        return self

    def setX(self, x, *_):
        self.x = x

        return self

    def setY(self, y, *_):
        self.y = y

        return self

    def setZ(self, z, *_):
        self.z = z

        return self

    def setComponent(self, index, value, *_):
        if index == 0:
            self.x = value
        elif index == 1:
            self.y = value
        elif index == 2:
            self.z = value
        else:
            raise Error("THREE.Vector3: index is out of range: " + text(index))

        return self

    def getComponent(self, index, *_):
        if index == 0:
            return self.x
        elif index == 1:
            return self.y
        elif index == 2:
            return self.z
        else:
            raise Error("THREE.Vector3: index is out of range: " + text(index))

    def clone(self, *_):
        return type(self)(self.x, self.y, self.z)

    def copy(self, v, *_):
        self.x = v.x
        self.y = v.y
        self.z = v.z

        return self

    def add(self, v=undefined, *_):
        self.x += v.x
        self.y += v.y
        self.z += v.z

        return self

    def addScalar(self, s):
        self.x += s
        self.y += s
        self.z += s

        return self

    def addVectors(self, a, b):
        self.x = a.x + b.x
        self.y = a.y + b.y
        self.z = a.z + b.z

        return self

    def addScaledVector(self, v, s):
        self.x += v.x * s
        self.y += v.y * s
        self.z += v.z * s

        return self

    def sub(self, v, *_):
        self.x -= v.x
        self.y -= v.y
        self.z -= v.z

        return self

    def subScalar(self, s):
        self.x -= s
        self.y -= s
        self.z -= s

        return self

    def subVectors(self, a, b):
        self.x = a.x - b.x
        self.y = a.y - b.y
        self.z = a.z - b.z

        return self

    def multiply(self, v):
        self.x *= v.x
        self.y *= v.y
        self.z *= v.z

        return self

    def multiplyScalar(self, scalar):
        self.x *= scalar
        self.y *= scalar
        self.z *= scalar

        return self

    def applyEuler(self, euler):
        return self.applyQuaternion(_quaternion.setFromEuler(euler))

    def applyAxisAngle(self, axis, angle):
        return self.applyQuaternion(_quaternion.setFromAxisAngle(axis, angle))

    def applyMatrix3(self, m):
        x = self.x
        y = self.y
        z = self.z
        e = m.elements

        self.x = e[0] * x + e[3] * y + e[6] * z
        self.y = e[1] * x + e[4] * y + e[7] * z
        self.z = e[2] * x + e[5] * y + e[8] * z

        return self

    def applyNormalMatrix(self, m):
        return self.applyMatrix3(m).normalize()

    def applyMatrix4(self, m):
        x = self.x
        y = self.y
        z = self.z
        e = m.elements

        w = div(1, e[3] * x + e[7] * y + e[11] * z + e[15])

        self.x = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w
        self.y = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w
        self.z = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w

        return self

    def applyQuaternion(self, q):
        vx = self.x
        vy = self.y
        vz = self.z
        qx = q.x
        qy = q.y
        qz = q.z
        qw = q.w

        tx = 2 * (qy * vz - qz * vy)
        ty = 2 * (qz * vx - qx * vz)
        tz = 2 * (qx * vy - qy * vx)

        self.x = vx + qw * tx + qy * tz - qz * ty
        self.y = vy + qw * ty + qz * tx - qx * tz
        self.z = vz + qw * tz + qx * ty - qy * tx

        return self

    def project(self, camera, *_):
        return self.applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix)

    def transformDirection(self, m):
        x = self.x
        y = self.y
        z = self.z
        e = m.elements

        self.x = e[0] * x + e[4] * y + e[8] * z
        self.y = e[1] * x + e[5] * y + e[9] * z
        self.z = e[2] * x + e[6] * y + e[10] * z

        return self.normalize()

    def divide(self, v):
        self.x = div(self.x, v.x)
        self.y = div(self.y, v.y)
        self.z = div(self.z, v.z)

        return self

    def divideScalar(self, scalar):
        return self.multiplyScalar(div(1, scalar))

    def min(self, v=undefined, *_):
        self.x = min(self.x, v.x)
        self.y = min(self.y, v.y)
        self.z = min(self.z, v.z)

        return self

    def max(self, v=undefined, *_):
        self.x = max(self.x, v.x)
        self.y = max(self.y, v.y)
        self.z = max(self.z, v.z)

        return self

    def clamp(self, min_, max_=undefined, *_):
        self.x = clamp(self.x, min_.x, max_.x)
        self.y = clamp(self.y, min_.y, max_.y)
        self.z = clamp(self.z, min_.z, max_.z)

        return self

    def clampLength(self, min_, max_):
        length = self.length()

        return self.divideScalar(length or 1).multiplyScalar(clamp(length, min_, max_))

    def floor(self, *_):
        self.x = math.floor(self.x)
        self.y = math.floor(self.y)
        self.z = math.floor(self.z)

        return self

    def ceil(self, *_):
        self.x = math.ceil(self.x)
        self.y = math.ceil(self.y)
        self.z = math.ceil(self.z)

        return self

    def round(self, *_):
        self.x = iround(self.x)
        self.y = iround(self.y)
        self.z = iround(self.z)

        return self

    def negate(self):
        self.x = -self.x
        self.y = -self.y
        self.z = -self.z

        return self

    def dot(self, v, *_):
        return self.x * v.x + self.y * v.y + self.z * v.z

    def lengthSq(self):
        return self.x * self.x + self.y * self.y + self.z * self.z

    def length(self):
        return math.sqrt(self.x * self.x + self.y * self.y + self.z * self.z)

    def normalize(self, *_):
        return self.divideScalar(self.length() or 1)

    def setLength(self, length):
        return self.normalize().multiplyScalar(length)

    def lerp(self, v=undefined, alpha=undefined, *_):
        self.x += (v.x - self.x) * alpha
        self.y += (v.y - self.y) * alpha
        self.z += (v.z - self.z) * alpha

        return self

    def lerpVectors(self, v1, v2, alpha):
        self.x = v1.x + (v2.x - v1.x) * alpha
        self.y = v1.y + (v2.y - v1.y) * alpha
        self.z = v1.z + (v2.z - v1.z) * alpha

        return self

    def cross(self, v, *_):
        return self.crossVectors(self, v)

    def crossVectors(self, a, b):
        ax = a.x
        ay = a.y
        az = a.z
        bx = b.x
        by = b.y
        bz = b.z

        self.x = ay * bz - az * by
        self.y = az * bx - ax * bz
        self.z = ax * by - ay * bx

        return self

    def projectOnVector(self, v):
        denominator = v.lengthSq()

        if denominator == 0:
            return self.set(0, 0, 0)

        scalar = div(v.dot(self), denominator)

        return self.copy(v).multiplyScalar(scalar)

    def projectOnPlane(self, planeNormal):
        _vector.copy(self).projectOnVector(planeNormal)

        return self.sub(_vector)

    def reflect(self, normal):
        return self.sub(_vector.copy(normal).multiplyScalar(2 * self.dot(normal)))

    def angleTo(self, v):
        denominator = math.sqrt(self.lengthSq() * v.lengthSq())

        if denominator == 0:
            return math.pi / 2

        theta = div(self.dot(v), denominator)

        return math.acos(clamp(theta, -1, 1))

    def distanceTo(self, v):
        return math.sqrt(self.distanceToSquared(v))

    def distanceToSquared(self, v):
        dx = self.x - v.x
        dy = self.y - v.y
        dz = self.z - v.z

        return dx * dx + dy * dy + dz * dz

    def setFromMatrixPosition(self, m):
        e = m.elements

        self.x = e[12]
        self.y = e[13]
        self.z = e[14]

        return self

    def setFromMatrixScale(self, m):
        sx = self.setFromMatrixColumn(m, 0).length()
        sy = self.setFromMatrixColumn(m, 1).length()
        sz = self.setFromMatrixColumn(m, 2).length()

        self.x = sx
        self.y = sy
        self.z = sz

        return self

    def setFromMatrixColumn(self, m, index):
        return self.fromArray(m.elements, index * 4)

    def setFromMatrix3Column(self, m, index):
        return self.fromArray(m.elements, index * 3)

    def setFromEuler(self, e, *_):
        self.x = e._x
        self.y = e._y
        self.z = e._z

        return self

    def equals(self, v, *_):
        return same(v.x, self.x) and same(v.y, self.y) and same(v.z, self.z)

    def fromArray(self, array, offset=undefined):
        if offset is undefined:
            offset = 0
        self.x = array[offset]
        self.y = array[offset + 1]
        self.z = array[offset + 2]

        return self

    def toArray(self, array=undefined, offset=undefined):
        if array is undefined:
            array = []
        if offset is undefined:
            offset = 0
        put(array, offset, self.x)
        put(array, offset + 1, self.y)
        put(array, offset + 2, self.z)

        return array

    def fromBufferAttribute(self, attribute, index):
        self.x = attribute.getX(index)
        self.y = attribute.getY(index)
        self.z = attribute.getZ(index)

        return self

    def random(self):
        self.x = random()
        self.y = random()
        self.z = random()

        return self

    def __iter__(self):
        (yield self.x)
        (yield self.y)
        (yield self.z)
Vector3.isVector3 = True

_vector = Vector3()
_quaternion = Quaternion()


# Written by hand: one look into the array instead of three calls.
def _fromBufferAttribute(self, attribute, index):
    if attribute.normalized or attribute.isInterleavedBufferAttribute:
        return _anyAttribute(self, attribute, index)
    a, i = attribute.array, int(index) * attribute.itemSize
    self.x, self.y, self.z = a[i], a[i + 1], a[i + 2]
    return self


_anyAttribute, Vector3.fromBufferAttribute = Vector3.fromBufferAttribute, _fromBufferAttribute
