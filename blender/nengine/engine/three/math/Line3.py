# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Line3.js, shortened to the used part. Do not edit.
from ...js import Base, div, undefined
from .Vector3 import Vector3
from .MathUtils import clamp

_startP = Vector3()
_startEnd = Vector3()

_d1 = Vector3()
_d2 = Vector3()
_r = Vector3()
_c1 = Vector3()
_c2 = Vector3()

class Line3(Base):
    def __init__(self, start=undefined, end=undefined):
        if start is undefined:
            start = Vector3()
        if end is undefined:
            end = Vector3()
        self.start = start

        self.end = end

    def set(self, start=undefined, end=undefined, *_):
        self.start.copy(start)
        self.end.copy(end)

        return self

    def copy(self, line, *_):
        self.start.copy(line.start)
        self.end.copy(line.end)

        return self

    def getCenter(self, target):
        return target.addVectors(self.start, self.end).multiplyScalar(0.5)

    def delta(self, target):
        return target.subVectors(self.end, self.start)

    def distance(self):
        return self.start.distanceTo(self.end)

    def at(self, t=undefined, target=undefined, *_):
        return self.delta(target).multiplyScalar(t).add(self.start)

    def closestPointToPointParameter(self, point, clampToLine):
        _startP.subVectors(point, self.start)
        _startEnd.subVectors(self.end, self.start)

        startEnd2 = _startEnd.dot(_startEnd)

        if startEnd2 == 0:
            return 0

        startEnd_startP = _startEnd.dot(_startP)

        t = div(startEnd_startP, startEnd2)

        if clampToLine:
            t = clamp(t, 0, 1)

        return t

    def closestPointToPoint(self, point, clampToLine, target=undefined):
        t = self.closestPointToPointParameter(point, clampToLine)

        return self.delta(target).multiplyScalar(t).add(self.start)

    def distanceSqToLine3(self, line, c1=undefined, c2=undefined):
        if c1 is undefined:
            c1 = _c1
        if c2 is undefined:
            c2 = _c2
        EPSILON = 1e-8 * 1e-8
        s = t = undefined

        p1 = self.start
        p2 = line.start
        q1 = self.end
        q2 = line.end

        _d1.subVectors(q1, p1)
        _d2.subVectors(q2, p2)
        _r.subVectors(p1, p2)

        a = _d1.dot(_d1)
        e = _d2.dot(_d2)
        f = _d2.dot(_r)

        if a <= EPSILON and e <= EPSILON:
            c1.copy(p1)
            c2.copy(p2)

            return c1.distanceToSquared(c2)

        if a <= EPSILON:
            s = 0
            t = div(f, e)
            t = clamp(t, 0, 1)
        else:
            c = _d1.dot(_r)

            if e <= EPSILON:
                t = 0
                s = clamp(div(-c, a), 0, 1)
            else:
                b = _d1.dot(_d2)
                denom = a * e - b * b

                if denom != 0:
                    s = clamp(div(b * f - c * e, denom), 0, 1)
                else:
                    s = 0

                t = div(b * s + f, e)

                if t < 0:
                    t = 0.
                    s = clamp(div(-c, a), 0, 1)
                elif t > 1:
                    t = 1
                    s = clamp(div(b - c, a), 0, 1)

        c1.copy(p1).addScaledVector(_d1, s)
        c2.copy(p2).addScaledVector(_d2, t)

        return c1.distanceToSquared(c2)

    def applyMatrix4(self, matrix):
        self.start.applyMatrix4(matrix)
        self.end.applyMatrix4(matrix)

        return self

    def equals(self, line, *_):
        return line.start.equals(self.start) and line.end.equals(self.end)

    def clone(self, *_):
        return type(self)().copy(self)

