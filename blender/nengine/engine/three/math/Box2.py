# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Box2.js, shortened to the used part. Do not edit.
import math
from ...js import Base, undefined
from .Vector2 import Vector2

_vector = Vector2()

class Box2(Base):
    def __init__(self, min_=undefined, max_=undefined):
        if min_ is undefined:
            min_ = Vector2(math.inf, math.inf)
        if max_ is undefined:
            max_ = Vector2(-math.inf, -math.inf)
        self.isBox2 = True

        self.min = min_

        self.max = max_

    def set(self, min_=undefined, max_=undefined, *_):
        self.min.copy(min_)
        self.max.copy(max_)

        return self

    def setFromPoints(self, points):
        self.makeEmpty()

        i = 0
        il = len(points)
        while i < il:
            self.expandByPoint(points[i])
            i += 1

        return self

    def clone(self, *_):
        return type(self)().copy(self)

    def copy(self, box, *_):
        self.min.copy(box.min)
        self.max.copy(box.max)

        return self

    def makeEmpty(self):
        self.min.x = self.min.y = math.inf
        self.max.x = self.max.y = -math.inf

        return self

    def isEmpty(self):
        return self.max.x < self.min.x or self.max.y < self.min.y

    def getCenter(self, target):
        return target.set(0, 0) if self.isEmpty() else target.addVectors(self.min, self.max).multiplyScalar(0.5)

    def getSize(self, target):
        return target.set(0, 0) if self.isEmpty() else target.subVectors(self.max, self.min)

    def expandByPoint(self, point):
        self.min.min(point)
        self.max.max(point)

        return self

    def expandByScalar(self, scalar):
        self.min.addScalar(-scalar)
        self.max.addScalar(scalar)

        return self

    def containsPoint(self, point, *_):
        return point.x >= self.min.x and point.x <= self.max.x and point.y >= self.min.y and point.y <= self.max.y

    def intersectsBox(self, box):
        return box.max.x >= self.min.x and box.min.x <= self.max.x and box.max.y >= self.min.y and box.min.y <= self.max.y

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

    def translate(self, offset=undefined, *_):
        self.min.add(offset)
        self.max.add(offset)

        return self

    def equals(self, box, *_):
        return box.min.equals(self.min) and box.max.equals(self.max)

