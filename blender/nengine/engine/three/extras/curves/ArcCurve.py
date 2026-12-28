# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/curves/ArcCurve.js, shortened to the used part. Do not edit.
from ....js import undefined
from .EllipseCurve import EllipseCurve

class ArcCurve(EllipseCurve):
    def __init__(self, aX=undefined, aY=undefined, aRadius=undefined, aStartAngle=undefined, aEndAngle=undefined,
            aClockwise=undefined):
        super().__init__(aX, aY, aRadius, aRadius, aStartAngle, aEndAngle, aClockwise)

        self.isArcCurve = True

        self.type = "ArcCurve"

