# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/curves/CatmullRomCurve3.js, shortened to the used part. Do not edit.
import math
from ....js import Obj, at, div, length, power, rem, undefined
from ...math.Vector3 import Vector3
from ..core.Curve import Curve

def CubicPoly(*_):
    c0 = 0
    c1 = 0
    c2 = 0
    c3 = 0

    def init(x0=undefined, x1=undefined, t0=undefined, t1=undefined):
        nonlocal c0, c1, c2, c3
        c0 = x0
        c1 = t0
        c2 = -3 * x0 + 3 * x1 - 2 * t0 - t1
        c3 = 2 * x0 - 2 * x1 + t0 + t1

    def initCatmullRom(x0, x1, x2, x3, tension, *_):
        init(x1, x2, tension * (x2 - x0), tension * (x3 - x1))
    def initNonuniformCatmullRom(x0, x1, x2, x3, dt0, dt1, dt2, *_):
        t1 = div(x1 - x0, dt0) - div(x2 - x0, dt0 + dt1) + div(x2 - x1, dt1)
        t2 = div(x2 - x1, dt1) - div(x3 - x1, dt1 + dt2) + div(x3 - x2, dt2)

        t1 *= dt1
        t2 *= dt1

        init(x1, x2, t1, t2)
    def calc(t, *_):
        t2 = t * t
        t3 = t2 * t
        return c0 + c1 * t + c2 * t2 + c3 * t3
    return Obj(initCatmullRom=initCatmullRom, initNonuniformCatmullRom=initNonuniformCatmullRom, calc=calc)

tmp = Vector3()
tmp2 = Vector3()
px = CubicPoly()
py = CubicPoly()
pz = CubicPoly()

class CatmullRomCurve3(Curve):
    def __init__(self, points=undefined, closed=undefined, curveType=undefined, tension=undefined):
        if points is undefined:
            points = []
        if closed is undefined:
            closed = False
        if curveType is undefined:
            curveType = "centripetal"
        if tension is undefined:
            tension = 0.5
        super().__init__()

        self.isCatmullRomCurve3 = True

        self.type = "CatmullRomCurve3"

        self.points = points

        self.closed = closed

        self.curveType = curveType

        self.tension = tension

    def getPoint(self, t, optionalTarget=undefined):
        if optionalTarget is undefined:
            optionalTarget = Vector3()
        point = optionalTarget

        points = self.points
        l = len(points)

        p = (l - (0 if self.closed else 1)) * t
        intPoint = math.floor(p)
        weight = p - intPoint

        if self.closed:
            intPoint += 0 if intPoint > 0 else (math.floor(div(abs(intPoint), l)) + 1) * l
        elif weight == 0 and intPoint == l - 1:
            intPoint = l - 2
            weight = 1

        p0 = p3 = undefined

        if self.closed or intPoint > 0:
            p0 = at(points, rem(intPoint - 1, l))
        else:
            tmp2.subVectors(points[0], points[1]).add(points[0])
            p0 = tmp2

        p1 = points[rem(intPoint, l)]
        p2 = points[rem(intPoint + 1, l)]

        if self.closed or intPoint + 2 < l:
            p3 = points[rem(intPoint + 2, l)]
        else:
            tmp.subVectors(at(points, l - 1), at(points, l - 2)).add(at(points, l - 1))
            p3 = tmp

        if self.curveType == "centripetal" or self.curveType == "chordal":
            pow = 0.5 if self.curveType == "chordal" else 0.25
            dt0 = power(p0.distanceToSquared(p1), pow)
            dt1 = power(p1.distanceToSquared(p2), pow)
            dt2 = power(p2.distanceToSquared(p3), pow)

            if dt1 < 1e-4:
                dt1 = 1.0
            if dt0 < 1e-4:
                dt0 = dt1
            if dt2 < 1e-4:
                dt2 = dt1

            px.initNonuniformCatmullRom(p0.x, p1.x, p2.x, p3.x, dt0, dt1, dt2)
            py.initNonuniformCatmullRom(p0.y, p1.y, p2.y, p3.y, dt0, dt1, dt2)
            pz.initNonuniformCatmullRom(p0.z, p1.z, p2.z, p3.z, dt0, dt1, dt2)
        elif self.curveType == "catmullrom":
            px.initCatmullRom(p0.x, p1.x, p2.x, p3.x, self.tension)
            py.initCatmullRom(p0.y, p1.y, p2.y, p3.y, self.tension)
            pz.initCatmullRom(p0.z, p1.z, p2.z, p3.z, self.tension)

        point.set(px.calc(weight), py.calc(weight), pz.calc(weight))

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

        self.closed = source.closed
        self.curveType = source.curveType
        self.tension = source.tension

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

        data.closed = self.closed
        data.curveType = self.curveType
        data.tension = self.tension

        return data

    def fromJSON(self, json, *_):
        super().fromJSON(json)

        self.points = []

        i = 0
        l = length(json.points)
        while i < l:
            point = json.points[i]
            self.points.append(Vector3().fromArray(point))
            i += 1

        self.closed = json.closed
        self.curveType = json.curveType
        self.tension = json.tension

        return self

