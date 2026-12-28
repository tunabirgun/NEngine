# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/ShapeUtils.js, shortened to the used part. Do not edit.
from ...js import Base, at, for_each, length, pop, slice_of
from .Earcut import Earcut

def removeDupEndPts(points, *_):
    l = len(points)

    if l > 2 and at(points, l - 1).equals(points[0]):
        pop(points)

def addContour(vertices, contour):
    for i in range(len(contour)):
        vertices.append(contour[i].x)
        vertices.append(contour[i].y)

class ShapeUtils(Base):
    @staticmethod
    def area(contour, *_):
        n = len(contour)
        a = 0.0

        p = n - 1
        q = 0
        while q < n:
            a += contour[p].x * contour[q].y - contour[q].x * contour[p].y
            p = (q := q + 1) - 1

        return a * 0.5

    @staticmethod
    def isClockWise(pts, *_):
        return ShapeUtils.area(pts) < 0

    @staticmethod
    def triangulateShape(contour, holes, *_):
        vertices = []
        holeIndices = []
        faces = []

        removeDupEndPts(contour)
        addContour(vertices, contour)

        holeIndex = length(contour)

        for_each(holes, removeDupEndPts)

        for i in range(len(holes)):
            holeIndices.append(holeIndex)
            holeIndex += length(holes[i])
            addContour(vertices, holes[i])

        triangles = Earcut.triangulate(vertices, holeIndices)

        for i in range(0, len(triangles), 3):
            faces.append(slice_of(triangles, i, i + 3))

        return faces

