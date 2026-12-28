# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/curves/LineCurve3.js, shortened to the used part. Do not edit.
from ....js import undefined
from ...math.Vector3 import Vector3
from ..core.Curve import Curve

class LineCurve3(Curve):
    def __init__(self, v1=undefined, v2=undefined):
        if v1 is undefined:
            v1 = Vector3()
        if v2 is undefined:
            v2 = Vector3()
        super().__init__()

        self.isLineCurve3 = True

        self.type = "LineCurve3"

        self.v1 = v1

        self.v2 = v2

    def getPoint(self, t, optionalTarget=undefined):
        if optionalTarget is undefined:
            optionalTarget = Vector3()
        point = optionalTarget

        if t == 1:
            point.copy(self.v2)
        else:
            point.copy(self.v2).sub(self.v1)
            point.multiplyScalar(t).add(self.v1)

        return point

    def getPointAt(self, u, optionalTarget=undefined):
        return self.getPoint(u, optionalTarget)

    def getTangent(self, t, optionalTarget=undefined):
        if optionalTarget is undefined:
            optionalTarget = Vector3()
        return optionalTarget.subVectors(self.v2, self.v1).normalize()

    def getTangentAt(self, u, optionalTarget=undefined):
        return self.getTangent(u, optionalTarget)

    def copy(self, source, *_):
        super().copy(source)

        self.v1.copy(source.v1)
        self.v2.copy(source.v2)

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.v1 = self.v1.toArray()
        data.v2 = self.v2.toArray()

        return data

    def fromJSON(self, json, *_):
        super().fromJSON(json)

        self.v1.fromArray(json.v1)
        self.v2.fromArray(json.v2)

        return self

