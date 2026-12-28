# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Euler.js, shortened to the used part. Do not edit.
import math
from ...js import Base, at, put, text, undefined
from .Matrix4 import Matrix4
from .MathUtils import clamp
from ..utils import warn

_matrix = Matrix4()

class Euler(Base):
    def __init__(self, x=undefined, y=undefined, z=undefined, order=undefined):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if order is undefined:
            order = Euler.DEFAULT_ORDER
        self.isEuler = True

        self._x = x
        self._y = y
        self._z = z
        self._order = order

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
    def order(self):
        return self._order

    @order.setter
    def order(self, value):
        self._order = value
        self._onChangeCallback()

    def set(self, x=undefined, y=undefined, z=undefined, order=undefined, *_):
        if order is undefined:
            order = self._order
        self._x = x
        self._y = y
        self._z = z
        self._order = order

        self._onChangeCallback()

        return self

    def clone(self, *_):
        return type(self)(self._x, self._y, self._z, self._order)

    def copy(self, euler, *_):
        self._x = euler._x
        self._y = euler._y
        self._z = euler._z
        self._order = euler._order

        self._onChangeCallback()

        return self

    def setFromRotationMatrix(self, m, order=undefined, update=undefined):
        if order is undefined:
            order = self._order
        if update is undefined:
            update = True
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

        if order == "XYZ":
            self._y = math.asin(clamp(m13, -1, 1))

            if abs(m13) < 0.9999999:
                self._x = math.atan2(-float(m23), m33)
                self._z = math.atan2(-float(m12), m11)
            else:
                self._x = math.atan2(m32, m22)
                self._z = 0
        elif order == "YXZ":
            self._x = math.asin(-clamp(m23, -1, 1))

            if abs(m23) < 0.9999999:
                self._y = math.atan2(m13, m33)
                self._z = math.atan2(m21, m22)
            else:
                self._y = math.atan2(-float(m31), m11)
                self._z = 0
        elif order == "ZXY":
            self._x = math.asin(clamp(m32, -1, 1))

            if abs(m32) < 0.9999999:
                self._y = math.atan2(-float(m31), m33)
                self._z = math.atan2(-float(m12), m22)
            else:
                self._y = 0
                self._z = math.atan2(m21, m11)
        elif order == "ZYX":
            self._y = math.asin(-clamp(m31, -1, 1))

            if abs(m31) < 0.9999999:
                self._x = math.atan2(m32, m33)
                self._z = math.atan2(m21, m11)
            else:
                self._x = 0
                self._z = math.atan2(-float(m12), m22)
        elif order == "YZX":
            self._z = math.asin(clamp(m21, -1, 1))

            if abs(m21) < 0.9999999:
                self._x = math.atan2(-float(m23), m22)
                self._y = math.atan2(-float(m31), m11)
            else:
                self._x = 0
                self._y = math.atan2(m13, m33)
        elif order == "XZY":
            self._z = math.asin(-clamp(m12, -1, 1))

            if abs(m12) < 0.9999999:
                self._x = math.atan2(m32, m22)
                self._y = math.atan2(m13, m11)
            else:
                self._x = math.atan2(-float(m23), m33)
                self._y = 0
        else:
            warn("Euler: .setFromRotationMatrix() encountered an unknown order: " + text(order))

        self._order = order

        if update is True:
            self._onChangeCallback()

        return self

    def setFromQuaternion(self, q, order=undefined, update=undefined):
        _matrix.makeRotationFromQuaternion(q)

        return self.setFromRotationMatrix(_matrix, order, update)

    def equals(self, euler, *_):
        return euler._x == self._x and euler._y == self._y and euler._z == self._z and euler._order == self._order

    def fromArray(self, array, *_):
        self._x = array[0]
        self._y = array[1]
        self._z = array[2]
        if at(array, 3) is not undefined:
            self._order = array[3]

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
        put(array, offset + 3, self._order)

        return array

    def _onChange(self, callback):
        self._onChangeCallback = callback

        return self

    def _onChangeCallback(self):
        pass

    def __iter__(self):
        (yield self._x)
        (yield self._y)
        (yield self._z)
        (yield self._order)

Euler.DEFAULT_ORDER = "XYZ"
