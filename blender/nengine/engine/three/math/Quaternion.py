# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Quaternion.js, shortened to the used part. Do not edit.
import math
from ...js import Base, div, put, random, text, undefined
from .MathUtils import clamp
from ..utils import warn

class Quaternion(Base):
    def __init__(self, x=undefined, y=undefined, z=undefined, w=undefined):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if w is undefined:
            w = 1
        self.isQuaternion = True

        self._x = x
        self._y = y
        self._z = z
        self._w = w

    @property
    def x(self, *_):
        return self._x

    @x.setter
    def x(self, value):
        self._x = value
        self._onChangeCallback()

    @property
    def y(self, *_):
        return self._y

    @y.setter
    def y(self, value):
        self._y = value
        self._onChangeCallback()

    @property
    def z(self, *_):
        return self._z

    @z.setter
    def z(self, value):
        self._z = value
        self._onChangeCallback()

    @property
    def w(self, *_):
        return self._w

    @w.setter
    def w(self, value):
        self._w = value
        self._onChangeCallback()

    def set(self, x=undefined, y=undefined, z=undefined, w=undefined, *_):
        self._x = x
        self._y = y
        self._z = z
        self._w = w

        self._onChangeCallback()

        return self

    def clone(self, *_):
        return type(self)(self._x, self._y, self._z, self._w)

    def copy(self, quaternion, *_):
        self._x = quaternion.x
        self._y = quaternion.y
        self._z = quaternion.z
        self._w = quaternion.w

        self._onChangeCallback()

        return self

    def setFromEuler(self, euler, update=undefined):
        if update is undefined:
            update = True
        x = euler._x
        y = euler._y
        z = euler._z
        order = euler._order

        cos = math.cos
        sin = math.sin

        c1 = cos(x / 2)
        c2 = cos(y / 2)
        c3 = cos(z / 2)

        s1 = sin(x / 2)
        s2 = sin(y / 2)
        s3 = sin(z / 2)

        if order == "XYZ":
            self._x = s1 * c2 * c3 + c1 * s2 * s3
            self._y = c1 * s2 * c3 - s1 * c2 * s3
            self._z = c1 * c2 * s3 + s1 * s2 * c3
            self._w = c1 * c2 * c3 - s1 * s2 * s3
        elif order == "YXZ":
            self._x = s1 * c2 * c3 + c1 * s2 * s3
            self._y = c1 * s2 * c3 - s1 * c2 * s3
            self._z = c1 * c2 * s3 - s1 * s2 * c3
            self._w = c1 * c2 * c3 + s1 * s2 * s3
        elif order == "ZXY":
            self._x = s1 * c2 * c3 - c1 * s2 * s3
            self._y = c1 * s2 * c3 + s1 * c2 * s3
            self._z = c1 * c2 * s3 + s1 * s2 * c3
            self._w = c1 * c2 * c3 - s1 * s2 * s3
        elif order == "ZYX":
            self._x = s1 * c2 * c3 - c1 * s2 * s3
            self._y = c1 * s2 * c3 + s1 * c2 * s3
            self._z = c1 * c2 * s3 - s1 * s2 * c3
            self._w = c1 * c2 * c3 + s1 * s2 * s3
        elif order == "YZX":
            self._x = s1 * c2 * c3 + c1 * s2 * s3
            self._y = c1 * s2 * c3 + s1 * c2 * s3
            self._z = c1 * c2 * s3 - s1 * s2 * c3
            self._w = c1 * c2 * c3 - s1 * s2 * s3
        elif order == "XZY":
            self._x = s1 * c2 * c3 - c1 * s2 * s3
            self._y = c1 * s2 * c3 - s1 * c2 * s3
            self._z = c1 * c2 * s3 + s1 * s2 * c3
            self._w = c1 * c2 * c3 + s1 * s2 * s3
        else:
            warn("Quaternion: .setFromEuler() encountered an unknown order: " + text(order))

        if update is True:
            self._onChangeCallback()

        return self

    def setFromAxisAngle(self, axis, angle):
        halfAngle = angle / 2
        s = math.sin(halfAngle)

        self._x = axis.x * s
        self._y = axis.y * s
        self._z = axis.z * s
        self._w = math.cos(halfAngle)

        self._onChangeCallback()

        return self

    def setFromRotationMatrix(self, m, *_):
        te = m.elements
        m11 = te[0]
        m12 = te[4]
        m13 = te[8]
        m21 = te[1]
        m22 = te[5]
        m23 = te[9]
        m31 = te[2]
        m32 = te[6]
        m33 = te[10]
        trace = m11 + m22 + m33

        if trace > 0:
            s = div(0.5, math.sqrt(trace + 1.0))

            self._w = div(0.25, s)
            self._x = (m32 - m23) * s
            self._y = (m13 - m31) * s
            self._z = (m21 - m12) * s
        elif m11 > m22 and m11 > m33:
            s = 2.0 * math.sqrt(1.0 + m11 - m22 - m33)

            self._w = div(m32 - m23, s)
            self._x = 0.25 * s
            self._y = div(m12 + m21, s)
            self._z = div(m13 + m31, s)
        elif m22 > m33:
            s = 2.0 * math.sqrt(1.0 + m22 - m11 - m33)

            self._w = div(m13 - m31, s)
            self._x = div(m12 + m21, s)
            self._y = 0.25 * s
            self._z = div(m23 + m32, s)
        else:
            s = 2.0 * math.sqrt(1.0 + m33 - m11 - m22)

            self._w = div(m21 - m12, s)
            self._x = div(m13 + m31, s)
            self._y = div(m23 + m32, s)
            self._z = 0.25 * s

        self._onChangeCallback()

        return self

    def setFromUnitVectors(self, vFrom, vTo):
        r = vFrom.dot(vTo) + 1

        if r < 1e-8:
            r = 0

            if abs(vFrom.x) > abs(vFrom.z):
                self._x = -vFrom.y
                self._y = vFrom.x
                self._z = 0
                self._w = r
            else:
                self._x = 0
                self._y = -vFrom.z
                self._z = vFrom.y
                self._w = r
        else:
            self._x = vFrom.y * vTo.z - vFrom.z * vTo.y
            self._y = vFrom.z * vTo.x - vFrom.x * vTo.z
            self._z = vFrom.x * vTo.y - vFrom.y * vTo.x
            self._w = r

        return self.normalize()

    def angleTo(self, q):
        return 2 * math.acos(abs(clamp(self.dot(q), -1, 1)))

    def rotateTowards(self, q, step):
        angle = self.angleTo(q)

        if angle == 0:
            return self

        t = min(1, div(step, angle))

        self.slerp(q, t)

        return self

    def identity(self):
        return self.set(0, 0, 0, 1)

    def invert(self):
        return self.conjugate()

    def conjugate(self):
        self._x *= -1
        self._y *= -1
        self._z *= -1

        self._onChangeCallback()

        return self

    def dot(self, v, *_):
        return self._x * v._x + self._y * v._y + self._z * v._z + self._w * v._w

    def lengthSq(self):
        return self._x * self._x + self._y * self._y + self._z * self._z + self._w * self._w

    def length(self):
        return math.sqrt(self._x * self._x + self._y * self._y + self._z * self._z + self._w * self._w)

    def normalize(self, *_):
        l = self.length()

        if l == 0:
            self._x = 0
            self._y = 0
            self._z = 0
            self._w = 1
        else:
            l = div(1, l)

            self._x = self._x * l
            self._y = self._y * l
            self._z = self._z * l
            self._w = self._w * l

        self._onChangeCallback()

        return self

    def multiply(self, q):
        return self.multiplyQuaternions(self, q)

    def premultiply(self, q):
        return self.multiplyQuaternions(q, self)

    def multiplyQuaternions(self, a, b):
        qax = a._x
        qay = a._y
        qaz = a._z
        qaw = a._w
        qbx = b._x
        qby = b._y
        qbz = b._z
        qbw = b._w

        self._x = qax * qbw + qaw * qbx + qay * qbz - qaz * qby
        self._y = qay * qbw + qaw * qby + qaz * qbx - qax * qbz
        self._z = qaz * qbw + qaw * qbz + qax * qby - qay * qbx
        self._w = qaw * qbw - qax * qbx - qay * qby - qaz * qbz

        self._onChangeCallback()

        return self

    def slerp(self, qb, t):
        x = qb._x
        y = qb._y
        z = qb._z
        w = qb._w

        dot = self.dot(qb)

        if dot < 0:
            x = -x
            y = -y
            z = -z
            w = -w

            dot = -dot

        s = 1 - t

        if dot < 0.9995:
            theta = math.acos(dot)
            sin = math.sin(theta)

            s = div(math.sin(s * theta), sin)
            t = div(math.sin(t * theta), sin)

            self._x = self._x * s + x * t
            self._y = self._y * s + y * t
            self._z = self._z * s + z * t
            self._w = self._w * s + w * t

            self._onChangeCallback()
        else:
            self._x = self._x * s + x * t
            self._y = self._y * s + y * t
            self._z = self._z * s + z * t
            self._w = self._w * s + w * t

            self.normalize()

        return self

    def slerpQuaternions(self, qa, qb, t):
        return self.copy(qa).slerp(qb, t)

    def random(self):
        theta1 = 2 * math.pi * random()
        theta2 = 2 * math.pi * random()

        x0 = random()
        r1 = math.sqrt(1 - x0)
        r2 = math.sqrt(x0)

        return self.set(r1 * math.sin(theta1), r1 * math.cos(theta1), r2 * math.sin(theta2), r2 * math.cos(theta2))

    def equals(self, quaternion, *_):
        return quaternion._x == self._x and quaternion._y == self._y and quaternion._z == self._z and quaternion._w == self._w

    def fromArray(self, array, offset=undefined):
        if offset is undefined:
            offset = 0
        self._x = array[offset]
        self._y = array[offset + 1]
        self._z = array[offset + 2]
        self._w = array[offset + 3]

        self._onChangeCallback()

        return self

    def toArray(self, array=undefined, offset=undefined):
        if array is undefined:
            array = []
        if offset is undefined:
            offset = 0
        put(array, offset, self._x)
        put(array, offset + 1, self._y)
        put(array, offset + 2, self._z)
        put(array, offset + 3, self._w)

        return array

    def fromBufferAttribute(self, attribute, index):
        self._x = attribute.getX(index)
        self._y = attribute.getY(index)
        self._z = attribute.getZ(index)
        self._w = attribute.getW(index)

        self._onChangeCallback()

        return self

    def toJSON(self, *_):
        return self.toArray()

    def _onChange(self, callback):
        self._onChangeCallback = callback

        return self

    def _onChangeCallback(self):
        pass

    def __iter__(self):
        (yield self._x)
        (yield self._y)
        (yield self._z)
        (yield self._w)

