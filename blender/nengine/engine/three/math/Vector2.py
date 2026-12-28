# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Vector2.js, shortened to the used part. Do not edit.
import math
from ...js import Base, Error, div, iround, put, random, same, text, undefined
from .MathUtils import clamp

class Vector2(Base):
    def __init__(self, x=undefined, y=undefined):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        self.x = x

        self.y = y

    @property
    def width(self):
        return self.x

    @width.setter
    def width(self, value):
        self.x = value

    @property
    def height(self, *_):
        return self.y

    @height.setter
    def height(self, value, *_):
        self.y = value

    def set(self, x=undefined, y=undefined, *_):
        self.x = x
        self.y = y

        return self

    def setScalar(self, scalar):
        self.x = scalar
        self.y = scalar

        return self

    def setX(self, x, *_):
        self.x = x

        return self

    def setY(self, y, *_):
        self.y = y

        return self

    def setComponent(self, index, value, *_):
        if index == 0:
            self.x = value
        elif index == 1:
            self.y = value
        else:
            raise Error("THREE.Vector2: index is out of range: " + text(index))

        return self

    def getComponent(self, index, *_):
        if index == 0:
            return self.x
        elif index == 1:
            return self.y
        else:
            raise Error("THREE.Vector2: index is out of range: " + text(index))

    def clone(self, *_):
        return type(self)(self.x, self.y)

    def copy(self, v, *_):
        self.x = v.x
        self.y = v.y

        return self

    def add(self, v=undefined, *_):
        self.x += v.x
        self.y += v.y

        return self

    def addScalar(self, s):
        self.x += s
        self.y += s

        return self

    def addVectors(self, a, b):
        self.x = a.x + b.x
        self.y = a.y + b.y

        return self

    def addScaledVector(self, v, s):
        self.x += v.x * s
        self.y += v.y * s

        return self

    def sub(self, v, *_):
        self.x -= v.x
        self.y -= v.y

        return self

    def subScalar(self, s):
        self.x -= s
        self.y -= s

        return self

    def subVectors(self, a, b):
        self.x = a.x - b.x
        self.y = a.y - b.y

        return self

    def multiply(self, v):
        self.x *= v.x
        self.y *= v.y

        return self

    def multiplyScalar(self, scalar):
        self.x *= scalar
        self.y *= scalar

        return self

    def divide(self, v):
        self.x = div(self.x, v.x)
        self.y = div(self.y, v.y)

        return self

    def divideScalar(self, scalar):
        return self.multiplyScalar(div(1, scalar))

    def applyMatrix3(self, m):
        x = self.x
        y = self.y
        e = m.elements

        self.x = e[0] * x + e[3] * y + e[6]
        self.y = e[1] * x + e[4] * y + e[7]

        return self

    def min(self, v=undefined, *_):
        self.x = min(self.x, v.x)
        self.y = min(self.y, v.y)

        return self

    def max(self, v=undefined, *_):
        self.x = max(self.x, v.x)
        self.y = max(self.y, v.y)

        return self

    def clamp(self, min_, max_=undefined, *_):
        self.x = clamp(self.x, min_.x, max_.x)
        self.y = clamp(self.y, min_.y, max_.y)

        return self

    def clampLength(self, min_, max_):
        length = self.length()

        return self.divideScalar(length or 1).multiplyScalar(clamp(length, min_, max_))

    def floor(self, *_):
        self.x = math.floor(self.x)
        self.y = math.floor(self.y)

        return self

    def ceil(self, *_):
        self.x = math.ceil(self.x)
        self.y = math.ceil(self.y)

        return self

    def round(self, *_):
        self.x = iround(self.x)
        self.y = iround(self.y)

        return self

    def negate(self):
        self.x = -self.x
        self.y = -self.y

        return self

    def dot(self, v, *_):
        return self.x * v.x + self.y * v.y

    def cross(self, v, *_):
        return self.x * v.y - self.y * v.x

    def lengthSq(self):
        return self.x * self.x + self.y * self.y

    def length(self):
        return math.sqrt(self.x * self.x + self.y * self.y)

    def normalize(self, *_):
        return self.divideScalar(self.length() or 1)

    def angle(self, *_):
        angle = math.atan2(-float(self.y), -float(self.x)) + math.pi

        return angle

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
        return dx * dx + dy * dy

    def setLength(self, length):
        return self.normalize().multiplyScalar(length)

    def lerp(self, v=undefined, alpha=undefined, *_):
        self.x += (v.x - self.x) * alpha
        self.y += (v.y - self.y) * alpha

        return self

    def lerpVectors(self, v1, v2, alpha):
        self.x = v1.x + (v2.x - v1.x) * alpha
        self.y = v1.y + (v2.y - v1.y) * alpha

        return self

    def equals(self, v, *_):
        return same(v.x, self.x) and same(v.y, self.y)

    def fromArray(self, array, offset=undefined):
        if offset is undefined:
            offset = 0
        self.x = array[offset]
        self.y = array[offset + 1]

        return self

    def toArray(self, array=undefined, offset=undefined):
        if array is undefined:
            array = []
        if offset is undefined:
            offset = 0
        put(array, offset, self.x)
        put(array, offset + 1, self.y)

        return array

    def fromBufferAttribute(self, attribute, index):
        self.x = attribute.getX(index)
        self.y = attribute.getY(index)

        return self

    def rotateAround(self, center, angle):
        c = math.cos(angle)
        s = math.sin(angle)

        x = self.x - center.x
        y = self.y - center.y

        self.x = x * c - y * s + center.x
        self.y = x * s + y * c + center.y

        return self

    def random(self):
        self.x = random()
        self.y = random()

        return self

    def __iter__(self):
        (yield self.x)
        (yield self.y)
Vector2.isVector2 = True

