# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/curves/CubicBezierCurve3.js, shortened to the used part. Do not edit.
from ....js import undefined
from ..core.Curve import Curve
from ..core.Interpolations import CubicBezier
from ...math.Vector3 import Vector3

class CubicBezierCurve3(Curve):
    def __init__(self, v0=undefined, v1=undefined, v2=undefined, v3=undefined):
        if v0 is undefined:
            v0 = Vector3()
        if v1 is undefined:
            v1 = Vector3()
        if v2 is undefined:
            v2 = Vector3()
        if v3 is undefined:
            v3 = Vector3()
        super().__init__()

        self.isCubicBezierCurve3 = True

        self.type = "CubicBezierCurve3"

        self.v0 = v0

        self.v1 = v1

        self.v2 = v2

        self.v3 = v3

    def getPoint(self, t, optionalTarget=undefined):
        if optionalTarget is undefined:
            optionalTarget = Vector3()
        point = optionalTarget

        v0 = self.v0
        v1 = self.v1
        v2 = self.v2
        v3 = self.v3

        point.set(CubicBezier(t, v0.x, v1.x, v2.x, v3.x), CubicBezier(t, v0.y, v1.y, v2.y, v3.y), CubicBezier(t, v0.z,
            v1.z, v2.z, v3.z))

        return point

    def copy(self, source, *_):
        super().copy(source)

        self.v0.copy(source.v0)
        self.v1.copy(source.v1)
        self.v2.copy(source.v2)
        self.v3.copy(source.v3)

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.v0 = self.v0.toArray()
        data.v1 = self.v1.toArray()
        data.v2 = self.v2.toArray()
        data.v3 = self.v3.toArray()

        return data

    def fromJSON(self, json, *_):
        super().fromJSON(json)

        self.v0.fromArray(json.v0)
        self.v1.fromArray(json.v1)
        self.v2.fromArray(json.v2)
        self.v3.fromArray(json.v3)

        return self

