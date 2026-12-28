# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Vector4.js, shortened to the used part. Do not edit.
import math
from ...js import Base, Error, div, iround, put, random, same, text, undefined
from .MathUtils import clamp

class Vector4(Base):
    def __init__(self, x=undefined, y=undefined, z=undefined, w=undefined):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if w is undefined:
            w = 1
        self.x = x

        self.y = y

        self.z = z

        self.w = w

    @property
    def width(self):
        return self.z

    @width.setter
    def width(self, value):
        self.z = value

    @property
    def height(self, *_):
        return self.w

    @height.setter
    def height(self, value, *_):
        self.w = value

    def set(self, x=undefined, y=undefined, z=undefined, w=undefined, *_):
        self.x = x
        self.y = y
        self.z = z
        self.w = w

        return self

    def setScalar(self, scalar):
        self.x = scalar
        self.y = scalar
        self.z = scalar
        self.w = scalar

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
        elif index == 3:
            self.w = value
        else:
            raise Error("THREE.Vector4: index is out of range: " + text(index))

        return self

    def getComponent(self, index, *_):
        if index == 0:
            return self.x
        elif index == 1:
            return self.y
        elif index == 2:
            return self.z
        elif index == 3:
            return self.w
        else:
            raise Error("THREE.Vector4: index is out of range: " + text(index))

    def clone(self, *_):
        return type(self)(self.x, self.y, self.z, self.w)

    def copy(self, v, *_):
        self.x = v.x
        self.y = v.y
        self.z = v.z
        self.w = v.w if v.w is not undefined else 1

        return self

    def add(self, v=undefined, *_):
        self.x += v.x
        self.y += v.y
        self.z += v.z
        self.w += v.w

        return self

    def addScalar(self, s):
        self.x += s
        self.y += s
        self.z += s
        self.w += s

        return self

    def addVectors(self, a, b):
        self.x = a.x + b.x
        self.y = a.y + b.y
        self.z = a.z + b.z
        self.w = a.w + b.w

        return self

    def addScaledVector(self, v, s):
        self.x += v.x * s
        self.y += v.y * s
        self.z += v.z * s
        self.w += v.w * s

        return self

    def sub(self, v, *_):
        self.x -= v.x
        self.y -= v.y
        self.z -= v.z
        self.w -= v.w

        return self

    def subScalar(self, s):
        self.x -= s
        self.y -= s
        self.z -= s
        self.w -= s

        return self

    def subVectors(self, a, b):
        self.x = a.x - b.x
        self.y = a.y - b.y
        self.z = a.z - b.z
        self.w = a.w - b.w

        return self

    def multiply(self, v):
        self.x *= v.x
        self.y *= v.y
        self.z *= v.z
        self.w *= v.w

        return self

    def multiplyScalar(self, scalar):
        self.x *= scalar
        self.y *= scalar
        self.z *= scalar
        self.w *= scalar

        return self

    def applyMatrix4(self, m):
        x = self.x
        y = self.y
        z = self.z
        w = self.w
        e = m.elements

        self.x = e[0] * x + e[4] * y + e[8] * z + e[12] * w
        self.y = e[1] * x + e[5] * y + e[9] * z + e[13] * w
        self.z = e[2] * x + e[6] * y + e[10] * z + e[14] * w
        self.w = e[3] * x + e[7] * y + e[11] * z + e[15] * w

        return self

    def divide(self, v):
        self.x = div(self.x, v.x)
        self.y = div(self.y, v.y)
        self.z = div(self.z, v.z)
        self.w = div(self.w, v.w)

        return self

    def divideScalar(self, scalar):
        return self.multiplyScalar(div(1, scalar))

    def setFromMatrixPosition(self, m):
        e = m.elements

        self.x = e[12]
        self.y = e[13]
        self.z = e[14]
        self.w = e[15]

        return self

    def min(self, v=undefined, *_):
        self.x = min(self.x, v.x)
        self.y = min(self.y, v.y)
        self.z = min(self.z, v.z)
        self.w = min(self.w, v.w)

        return self

    def max(self, v=undefined, *_):
        self.x = max(self.x, v.x)
        self.y = max(self.y, v.y)
        self.z = max(self.z, v.z)
        self.w = max(self.w, v.w)

        return self

    def clamp(self, min_, max_=undefined, *_):
        self.x = clamp(self.x, min_.x, max_.x)
        self.y = clamp(self.y, min_.y, max_.y)
        self.z = clamp(self.z, min_.z, max_.z)
        self.w = clamp(self.w, min_.w, max_.w)

        return self

    def clampLength(self, min_, max_):
        length = self.length()

        return self.divideScalar(length or 1).multiplyScalar(clamp(length, min_, max_))

    def floor(self, *_):
        self.x = math.floor(self.x)
        self.y = math.floor(self.y)
        self.z = math.floor(self.z)
        self.w = math.floor(self.w)

        return self

    def ceil(self, *_):
        self.x = math.ceil(self.x)
        self.y = math.ceil(self.y)
        self.z = math.ceil(self.z)
        self.w = math.ceil(self.w)

        return self

    def round(self, *_):
        self.x = iround(self.x)
        self.y = iround(self.y)
        self.z = iround(self.z)
        self.w = iround(self.w)

        return self

    def negate(self):
        self.x = -self.x
        self.y = -self.y
        self.z = -self.z
        self.w = -self.w

        return self

    def dot(self, v, *_):
        return self.x * v.x + self.y * v.y + self.z * v.z + self.w * v.w

    def lengthSq(self):
        return self.x * self.x + self.y * self.y + self.z * self.z + self.w * self.w

    def length(self):
        return math.sqrt(self.x * self.x + self.y * self.y + self.z * self.z + self.w * self.w)

    def normalize(self, *_):
        return self.divideScalar(self.length() or 1)

    def setLength(self, length):
        return self.normalize().multiplyScalar(length)

    def lerp(self, v=undefined, alpha=undefined, *_):
        self.x += (v.x - self.x) * alpha
        self.y += (v.y - self.y) * alpha
        self.z += (v.z - self.z) * alpha
        self.w += (v.w - self.w) * alpha

        return self

    def lerpVectors(self, v1, v2, alpha):
        self.x = v1.x + (v2.x - v1.x) * alpha
        self.y = v1.y + (v2.y - v1.y) * alpha
        self.z = v1.z + (v2.z - v1.z) * alpha
        self.w = v1.w + (v2.w - v1.w) * alpha

        return self

    def equals(self, v, *_):
        return same(v.x, self.x) and same(v.y, self.y) and same(v.z, self.z) and v.w == self.w

    def fromArray(self, array, offset=undefined):
        if offset is undefined:
            offset = 0
        self.x = array[offset]
        self.y = array[offset + 1]
        self.z = array[offset + 2]
        self.w = array[offset + 3]

        return self

    def toArray(self, array=undefined, offset=undefined):
        if array is undefined:
            array = []
        if offset is undefined:
            offset = 0
        put(array, offset, self.x)
        put(array, offset + 1, self.y)
        put(array, offset + 2, self.z)
        put(array, offset + 3, self.w)

        return array

    def fromBufferAttribute(self, attribute, index):
        self.x = attribute.getX(index)
        self.y = attribute.getY(index)
        self.z = attribute.getZ(index)
        self.w = attribute.getW(index)

        return self

    def random(self):
        self.x = random()
        self.y = random()
        self.z = random()
        self.w = random()

        return self

    def __iter__(self):
        (yield self.x)
        (yield self.y)
        (yield self.z)
        (yield self.w)
Vector4.isVector4 = True

