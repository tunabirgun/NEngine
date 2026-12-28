# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/Triangle.js, shortened to the used part. Do not edit.
import math
from ...js import Base, beside, div, has, undefined
from .Vector3 import Vector3
from .Vector4 import Vector4

_v0 = Vector3()
_v1 = Vector3()
_v2 = Vector3()
_v3 = Vector3()

_vab = Vector3()
_vac = Vector3()
_vbc = Vector3()
_vap = Vector3()
_vbp = Vector3()
_vcp = Vector3()

_v40 = Vector4()
_v41 = Vector4()
_v42 = Vector4()

class Triangle(Base):
    def __init__(self, a=undefined, b=undefined, c=undefined):
        if a is undefined:
            a = Vector3()
        if b is undefined:
            b = Vector3()
        if c is undefined:
            c = Vector3()
        self.a = a

        self.b = b

        self.c = c

    @staticmethod
    def getNormal(a, b=undefined, c=undefined, target=undefined, *_):
        target.subVectors(c, b)
        _v0.subVectors(a, b)
        target.cross(_v0)

        targetLengthSq = target.lengthSq()
        if targetLengthSq > 0:
            return target.multiplyScalar(div(1, math.sqrt(targetLengthSq)))

        return target.set(0, 0, 0)

    @staticmethod
    def getBarycoord(point, a, b, c, target, *_):
        _v0.subVectors(c, a)
        _v1.subVectors(b, a)
        _v2.subVectors(point, a)

        dot00 = _v0.dot(_v0)
        dot01 = _v0.dot(_v1)
        dot02 = _v0.dot(_v2)
        dot11 = _v1.dot(_v1)
        dot12 = _v1.dot(_v2)

        denom = dot00 * dot11 - dot01 * dot01

        if denom == 0:
            target.set(0, 0, 0)
            return None

        invDenom = div(1, denom)
        u = (dot11 * dot02 - dot01 * dot12) * invDenom
        v = (dot00 * dot12 - dot01 * dot02) * invDenom

        return target.set(1 - u - v, v, u)

    @staticmethod
    def containsPoint(point, a=undefined, b=undefined, c=undefined, *_):
        if Triangle.getBarycoord(point, a, b, c, _v3) is None:
            return False

        return _v3.x >= 0 and _v3.y >= 0 and _v3.x + _v3.y <= 1

    @staticmethod
    def getInterpolation(point, p1, p2, p3, v1, v2, v3, target, *_):
        if Triangle.getBarycoord(point, p1, p2, p3, _v3) is None:
            target.x = 0
            target.y = 0
            if has(target, "z"):
                target.z = 0
            if has(target, "w"):
                target.w = 0
            return None

        target.setScalar(0)
        target.addScaledVector(v1, _v3.x)
        target.addScaledVector(v2, _v3.y)
        target.addScaledVector(v3, _v3.z)

        return target

    @staticmethod
    def getInterpolatedAttribute(attr, i1, i2, i3, barycoord, target, *_):
        _v40.setScalar(0)
        _v41.setScalar(0)
        _v42.setScalar(0)

        _v40.fromBufferAttribute(attr, i1)
        _v41.fromBufferAttribute(attr, i2)
        _v42.fromBufferAttribute(attr, i3)

        target.setScalar(0)
        target.addScaledVector(_v40, barycoord.x)
        target.addScaledVector(_v41, barycoord.y)
        target.addScaledVector(_v42, barycoord.z)

        return target

    def set(self, a=undefined, b=undefined, c=undefined, *_):
        self.a.copy(a)
        self.b.copy(b)
        self.c.copy(c)

        return self

    def clone(self, *_):
        return type(self)().copy(self)

    def copy(self, triangle, *_):
        self.a.copy(triangle.a)
        self.b.copy(triangle.b)
        self.c.copy(triangle.c)

        return self

    def getArea(self):
        _v0.subVectors(self.c, self.b)
        _v1.subVectors(self.a, self.b)

        return _v0.cross(_v1).length() * 0.5

    @beside(getNormal)
    def getNormal(self, target, *_):
        return Triangle.getNormal(self.a, self.b, self.c, target)

    @beside(getBarycoord)
    def getBarycoord(self, point, target, *_):
        return Triangle.getBarycoord(point, self.a, self.b, self.c, target)

    @beside(getInterpolation)
    def getInterpolation(self, point, v1, v2, v3, target, *_):
        return Triangle.getInterpolation(point, self.a, self.b, self.c, v1, v2, v3, target)

    @beside(containsPoint)
    def containsPoint(self, point, *_):
        return Triangle.containsPoint(point, self.a, self.b, self.c)

    def intersectsBox(self, box):
        return box.intersectsTriangle(self)

    def closestPointToPoint(self, p, target):
        a = self.a
        b = self.b
        c = self.c
        v = w = undefined

        _vab.subVectors(b, a)
        _vac.subVectors(c, a)
        _vap.subVectors(p, a)
        d1 = _vab.dot(_vap)
        d2 = _vac.dot(_vap)
        if d1 <= 0 and d2 <= 0:
            return target.copy(a)

        _vbp.subVectors(p, b)
        d3 = _vab.dot(_vbp)
        d4 = _vac.dot(_vbp)
        if d3 >= 0 and d4 <= d3:
            return target.copy(b)

        vc = d1 * d4 - d3 * d2

        if vc <= 0 and d1 >= 0 and d3 <= 0 and d1 - d3 > 0:
            v = div(d1, d1 - d3)

            return target.copy(a).addScaledVector(_vab, v)

        _vcp.subVectors(p, c)
        d5 = _vab.dot(_vcp)
        d6 = _vac.dot(_vcp)
        if d6 >= 0 and d5 <= d6:
            return target.copy(c)

        vb = d5 * d2 - d1 * d6
        if vb <= 0 and d2 >= 0 and d6 <= 0:
            w = div(d2, d2 - d6)

            return target.copy(a).addScaledVector(_vac, w)

        va = d3 * d6 - d5 * d4
        if va <= 0 and d4 - d3 >= 0 and d5 - d6 >= 0:
            _vbc.subVectors(c, b)
            w = div(d4 - d3, d4 - d3 + (d5 - d6))

            return target.copy(b).addScaledVector(_vbc, w)

        denom = div(1, va + vb + vc)

        v = vb * denom
        w = vc * denom

        return target.copy(a).addScaledVector(_vab, v).addScaledVector(_vac, w)

    def equals(self, triangle, *_):
        return triangle.a.equals(self.a) and triangle.b.equals(self.b) and triangle.c.equals(self.c)

