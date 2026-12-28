# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/core/Shape.js, shortened to the used part. Do not edit.
from ....js import Obj, length, put, undefined
from .Path import Path
from ...math.MathUtils import generateUUID

class Shape(Path):
    def __init__(self, points=undefined):
        super().__init__(points)

        self.uuid = generateUUID()

        self.type = "Shape"

        self.holes = []

    def getPointsHoles(self, divisions):
        holesPts = []

        i = 0
        l = length(self.holes)
        while i < l:
            put(holesPts, i, self.holes[i].getPoints(divisions))
            i += 1

        return holesPts

    def extractPoints(self, divisions):
        return Obj(shape=self.getPoints(divisions), holes=self.getPointsHoles(divisions))

    def copy(self, source, *_):
        super().copy(source)

        self.holes = []

        i = 0
        l = length(source.holes)
        while i < l:
            hole = source.holes[i]

            self.holes.append(hole.clone())
            i += 1

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.uuid = self.uuid
        data.holes = []

        i = 0
        l = length(self.holes)
        while i < l:
            hole = self.holes[i]
            data.holes.append(hole.toJSON())
            i += 1

        return data

    def fromJSON(self, json, *_):
        super().fromJSON(json)

        self.uuid = json.uuid
        self.holes = []

        i = 0
        l = length(json.holes)
        while i < l:
            hole = json.holes[i]
            self.holes.append(Path().fromJSON(hole))
            i += 1

        return self

