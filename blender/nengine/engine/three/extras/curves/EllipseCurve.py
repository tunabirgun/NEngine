# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/curves/EllipseCurve.js, shortened to the used part. Do not edit.
import math
from ....js import undefined
from ..core.Curve import Curve
from ...math.Vector2 import Vector2

class EllipseCurve(Curve):
    def __init__(self, aX=undefined, aY=undefined, xRadius=undefined, yRadius=undefined, aStartAngle=undefined,
            aEndAngle=undefined, aClockwise=undefined, aRotation=undefined):
        if aX is undefined:
            aX = 0
        if aY is undefined:
            aY = 0
        if xRadius is undefined:
            xRadius = 1
        if yRadius is undefined:
            yRadius = 1
        if aStartAngle is undefined:
            aStartAngle = 0
        if aEndAngle is undefined:
            aEndAngle = math.pi * 2
        if aClockwise is undefined:
            aClockwise = False
        if aRotation is undefined:
            aRotation = 0
        super().__init__()

        self.isEllipseCurve = True

        self.type = "EllipseCurve"

        self.aX = aX

        self.aY = aY

        self.xRadius = xRadius

        self.yRadius = yRadius

        self.aStartAngle = aStartAngle

        self.aEndAngle = aEndAngle

        self.aClockwise = aClockwise

        self.aRotation = aRotation

    def getPoint(self, t, optionalTarget=undefined):
        if optionalTarget is undefined:
            optionalTarget = Vector2()
        point = optionalTarget

        twoPi = math.pi * 2
        deltaAngle = self.aEndAngle - self.aStartAngle
        samePoints = abs(deltaAngle) < 2.0**-52

        while deltaAngle < 0:
            deltaAngle += twoPi
        while deltaAngle > twoPi:
            deltaAngle -= twoPi

        if deltaAngle < 2.0**-52:
            if samePoints:
                deltaAngle = 0
            else:
                deltaAngle = twoPi

        if self.aClockwise is True and not samePoints:
            if deltaAngle == twoPi:
                deltaAngle = -twoPi
            else:
                deltaAngle = deltaAngle - twoPi

        angle = self.aStartAngle + t * deltaAngle
        x = self.aX + self.xRadius * math.cos(angle)
        y = self.aY + self.yRadius * math.sin(angle)

        if self.aRotation != 0:
            cos = math.cos(self.aRotation)
            sin = math.sin(self.aRotation)

            tx = x - self.aX
            ty = y - self.aY

            x = tx * cos - ty * sin + self.aX
            y = tx * sin + ty * cos + self.aY

        return point.set(x, y)

    def copy(self, source, *_):
        super().copy(source)

        self.aX = source.aX
        self.aY = source.aY

        self.xRadius = source.xRadius
        self.yRadius = source.yRadius

        self.aStartAngle = source.aStartAngle
        self.aEndAngle = source.aEndAngle

        self.aClockwise = source.aClockwise

        self.aRotation = source.aRotation

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.aX = self.aX
        data.aY = self.aY

        data.xRadius = self.xRadius
        data.yRadius = self.yRadius

        data.aStartAngle = self.aStartAngle
        data.aEndAngle = self.aEndAngle

        data.aClockwise = self.aClockwise

        data.aRotation = self.aRotation

        return data

    def fromJSON(self, json, *_):
        super().fromJSON(json)

        self.aX = json.aX
        self.aY = json.aY

        self.xRadius = json.xRadius
        self.yRadius = json.yRadius

        self.aStartAngle = json.aStartAngle
        self.aEndAngle = json.aEndAngle

        self.aClockwise = json.aClockwise

        self.aRotation = json.aRotation

        return self

