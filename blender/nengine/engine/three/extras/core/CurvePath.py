# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/core/CurvePath.js, shortened to the used part. Do not edit.
from ....js import div, get, irange, length, undefined
from .Curve import Curve
from ..curves import Curves

class CurvePath(Curve):
    def __init__(self):
        super().__init__()

        self.type = "CurvePath"

        self.curves = []

        self.autoClose = False

        self.cacheLengths = None

    def add(self, curve=undefined, *_):
        self.curves.append(curve)

    def closePath(self):
        startPoint = self.curves[0].getPoint(0)
        endPoint = self.curves[length(self.curves) - 1].getPoint(1)

        if not startPoint.equals(endPoint):
            lineType = "LineCurve" if get(startPoint, "isVector2") is True else "LineCurve3"
            self.curves.append(getattr(Curves, lineType)(endPoint, startPoint))

        return self

    def getPoint(self, t, optionalTarget=undefined):
        d = t * self.getLength()
        curveLengths = self.getCurveLengths()
        i = 0

        while i < len(curveLengths):
            if curveLengths[i] >= d:
                diff = curveLengths[i] - d
                curve = self.curves[i]

                segmentLength = curve.getLength()
                u = 0 if segmentLength == 0 else 1 - div(diff, segmentLength)

                return curve.getPointAt(u, optionalTarget)

            i += 1

        return None

    def getLength(self):
        lens = self.getCurveLengths()
        return lens[length(lens) - 1]

    def getCurveLengths(self):
        if self.cacheLengths and length(self.cacheLengths) == length(self.curves):
            return self.cacheLengths

        lengths = []
        sums = 0

        i = 0
        l = length(self.curves)
        while i < l:
            sums += self.curves[i].getLength()
            lengths.append(sums)
            i += 1

        self.cacheLengths = lengths

        return lengths

    def getSpacedPoints(self, divisions=undefined):
        if divisions is undefined:
            divisions = 40
        points = []

        for i in irange(0, divisions, last=True):
            points.append(self.getPoint(div(i, divisions)))

        if self.autoClose:
            points.append(points[0])

        return points

    def getPoints(self, divisions=undefined):
        if divisions is undefined:
            divisions = 12
        points = []
        last = undefined

        i = 0
        curves = self.curves
        while i < len(curves):
            curve = curves[i]
            resolution = divisions * 2 if get(curve, "isEllipseCurve") else 1 if get(curve, "isLineCurve") or get(curve,
                "isLineCurve3") else divisions * length(curve.points) if get(curve, "isSplineCurve") else divisions

            pts = curve.getPoints(resolution)

            for j in range(len(pts)):
                point = pts[j]

                if last and last.equals(point):
                    continue

                points.append(point)
                last = point
            i += 1

        if self.autoClose and len(points) > 1 and not points[len(points) - 1].equals(points[0]):
            points.append(points[0])

        return points

    def copy(self, source, *_):
        super().copy(source)

        self.curves = []

        i = 0
        l = length(source.curves)
        while i < l:
            curve = source.curves[i]

            self.curves.append(curve.clone())
            i += 1

        self.autoClose = source.autoClose

        self.cacheLengths = None

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.autoClose = self.autoClose
        data.curves = []

        i = 0
        l = length(self.curves)
        while i < l:
            curve = self.curves[i]
            data.curves.append(curve.toJSON())
            i += 1

        return data

    def fromJSON(self, json, *_):
        super().fromJSON(json)

        self.autoClose = json.autoClose
        self.curves = []

        i = 0
        l = length(json.curves)
        while i < l:
            curve = json.curves[i]
            self.curves.append(getattr(Curves, curve.type)().fromJSON(curve))
            i += 1

        self.cacheLengths = None

        return self

