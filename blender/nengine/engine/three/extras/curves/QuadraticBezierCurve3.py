# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/curves/QuadraticBezierCurve3.js, shortened to the used part. Do not edit.
from ....js import undefined
from ..core.Curve import Curve
from ..core.Interpolations import QuadraticBezier
from ...math.Vector3 import Vector3

class QuadraticBezierCurve3(Curve):
    def __init__(self, v0=undefined, v1=undefined, v2=undefined):
        if v0 is undefined:
            v0 = Vector3()
        if v1 is undefined:
            v1 = Vector3()
        if v2 is undefined:
            v2 = Vector3()
        super().__init__()

        self.isQuadraticBezierCurve3 = True

        self.type = "QuadraticBezierCurve3"

        self.v0 = v0

        self.v1 = v1

        self.v2 = v2

    def getPoint(self, t, optionalTarget=undefined):
        if optionalTarget is undefined:
            optionalTarget = Vector3()
        point = optionalTarget

        v0 = self.v0
        v1 = self.v1
        v2 = self.v2

        point.set(QuadraticBezier(t, v0.x, v1.x, v2.x), QuadraticBezier(t, v0.y, v1.y, v2.y), QuadraticBezier(t, v0.z,
            v1.z, v2.z))

        return point

    def copy(self, source, *_):
        super().copy(source)

        self.v0.copy(source.v0)
        self.v1.copy(source.v1)
        self.v2.copy(source.v2)

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.v0 = self.v0.toArray()
        data.v1 = self.v1.toArray()
        data.v2 = self.v2.toArray()

        return data

    def fromJSON(self, json, *_):
        super().fromJSON(json)

        self.v0.fromArray(json.v0)
        self.v1.fromArray(json.v1)
        self.v2.fromArray(json.v2)

        return self

