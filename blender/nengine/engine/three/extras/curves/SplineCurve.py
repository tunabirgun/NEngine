# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/curves/SplineCurve.js, shortened to the used part. Do not edit.
import math
from ....js import at, length, undefined
from ..core.Curve import Curve
from ..core.Interpolations import CatmullRom
from ...math.Vector2 import Vector2

class SplineCurve(Curve):
    def __init__(self, points=undefined):
        if points is undefined:
            points = []
        super().__init__()

        self.isSplineCurve = True

        self.type = "SplineCurve"

        self.points = points

    def getPoint(self, t, optionalTarget=undefined):
        if optionalTarget is undefined:
            optionalTarget = Vector2()
        point = optionalTarget

        points = self.points
        p = (len(points) - 1) * t

        intPoint = math.floor(p)
        weight = p - intPoint

        p0 = at(points, intPoint if intPoint == 0 else intPoint - 1)
        p1 = points[intPoint]
        p2 = at(points, len(points) - 1 if intPoint > len(points) - 2 else intPoint + 1)
        p3 = at(points, len(points) - 1 if intPoint > len(points) - 3 else intPoint + 2)

        point.set(CatmullRom(weight, p0.x, p1.x, p2.x, p3.x), CatmullRom(weight, p0.y, p1.y, p2.y, p3.y))

        return point

    def copy(self, source, *_):
        super().copy(source)

        self.points = []

        i = 0
        l = length(source.points)
        while i < l:
            point = source.points[i]

            self.points.append(point.clone())
            i += 1

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.points = []

        i = 0
        l = length(self.points)
        while i < l:
            point = self.points[i]
            data.points.append(point.toArray())
            i += 1

        return data

    def fromJSON(self, json, *_):
        super().fromJSON(json)

        self.points = []

        i = 0
        l = length(json.points)
        while i < l:
            point = json.points[i]
            self.points.append(Vector2().fromArray(point))
            i += 1

        return self

