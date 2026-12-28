# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/core/Path.js, shortened to the used part. Do not edit.
from ....js import length, undefined
from ...math.Vector2 import Vector2
from .CurvePath import CurvePath
from ..curves.EllipseCurve import EllipseCurve

from ..curves.CubicBezierCurve import CubicBezierCurve
from ..curves.QuadraticBezierCurve import QuadraticBezierCurve
from ..curves.LineCurve import LineCurve

class Path(CurvePath):
    def __init__(self, points=undefined):
        super().__init__()

        self.type = "Path"

        self.currentPoint = Vector2()

        if points:
            self.setFromPoints(points)

    def setFromPoints(self, points):
        self.moveTo(points[0].x, points[0].y)

        i = 1
        l = len(points)
        while i < l:
            self.lineTo(points[i].x, points[i].y)
            i += 1

        return self

    def moveTo(self, x, y, *_):
        self.currentPoint.set(x, y)

        return self

    def lineTo(self, x, y):
        curve = LineCurve(self.currentPoint.clone(), Vector2(x, y))
        self.curves.append(curve)

        self.currentPoint.set(x, y)

        return self

    def quadraticCurveTo(self, aCPx, aCPy, aX, aY):
        curve = QuadraticBezierCurve(self.currentPoint.clone(), Vector2(aCPx, aCPy), Vector2(aX, aY))

        self.curves.append(curve)

        self.currentPoint.set(aX, aY)

        return self

    def bezierCurveTo(self, aCP1x=undefined, aCP1y=undefined, aCP2x=undefined, aCP2y=undefined, aX=undefined,
            aY=undefined):
        curve = CubicBezierCurve(self.currentPoint.clone(), Vector2(aCP1x, aCP1y), Vector2(aCP2x, aCP2y), Vector2(aX,
            aY))

        self.curves.append(curve)

        self.currentPoint.set(aX, aY)

        return self

    def arc(self, aX, aY=undefined, aRadius=undefined, aStartAngle=undefined, aEndAngle=undefined, aClockwise=undefined,
            *_):
        x0 = self.currentPoint.x
        y0 = self.currentPoint.y

        self.absarc(aX + x0, aY + y0, aRadius, aStartAngle, aEndAngle, aClockwise)

        return self

    def absarc(self, aX, aY, aRadius, aStartAngle, aEndAngle, aClockwise):
        self.absellipse(aX, aY, aRadius, aRadius, aStartAngle, aEndAngle, aClockwise)

        return self

    def absellipse(self, aX, aY, xRadius, yRadius, aStartAngle, aEndAngle, aClockwise, aRotation=undefined):
        curve = EllipseCurve(aX, aY, xRadius, yRadius, aStartAngle, aEndAngle, aClockwise, aRotation)

        if length(self.curves) > 0:
            firstPoint = curve.getPoint(0)

            if not firstPoint.equals(self.currentPoint):
                self.lineTo(firstPoint.x, firstPoint.y)

        self.curves.append(curve)

        lastPoint = curve.getPoint(1)
        self.currentPoint.copy(lastPoint)

        return self

    def copy(self, source, *_):
        super().copy(source)

        self.currentPoint.copy(source.currentPoint)

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.currentPoint = self.currentPoint.toArray()

        return data

    def fromJSON(self, json, *_):
        super().fromJSON(json)

        self.currentPoint.fromArray(json.currentPoint)

        return self

