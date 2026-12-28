# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/geometries/TubeGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, div, irange, undefined
from ..core.BufferGeometry import BufferGeometry
from ..core.BufferAttribute import Float32BufferAttribute
from ..extras.curves import Curves
from ..math.Vector2 import Vector2
from ..math.Vector3 import Vector3

class TubeGeometry(BufferGeometry):
    def __init__(self, path=undefined, tubularSegments=undefined, radius=undefined, radialSegments=undefined,
            closed=undefined):
        if path is undefined:
            path = Curves["QuadraticBezierCurve3"](Vector3(-1, -1, 0), Vector3(-1, 1, 0), Vector3(1, 1, 0))
        if tubularSegments is undefined:
            tubularSegments = 64
        if radius is undefined:
            radius = 1
        if radialSegments is undefined:
            radialSegments = 8
        if closed is undefined:
            closed = False
        super().__init__()

        self.type = "TubeGeometry"

        self.parameters = Obj(path=path, tubularSegments=tubularSegments, radius=radius, radialSegments=radialSegments,
            closed=closed)

        frames = path.computeFrenetFrames(tubularSegments, closed)

        self.tangents = frames.tangents
        self.normals = frames.normals
        self.binormals = frames.binormals

        vertex = Vector3()
        normal = Vector3()
        uv = Vector2()
        P = Vector3()

        vertices = []
        normals = []
        uvs = []
        indices = []

        def generateBufferData():
            for i in irange(tubularSegments):
                generateSegment(i)

            generateSegment(tubularSegments if closed is False else 0)

            generateUVs()

            generateIndices()

        def generateSegment(i):
            nonlocal P
            P = path.getPointAt(div(i, tubularSegments), P)

            N = frames.normals[i]
            B = frames.binormals[i]

            for j in irange(0, radialSegments, last=True):
                v = div(j, radialSegments) * math.pi * 2

                sin = math.sin(v)
                cos = -math.cos(v)

                normal.x = cos * N.x + sin * B.x
                normal.y = cos * N.y + sin * B.y
                normal.z = cos * N.z + sin * B.z
                normal.normalize()

                normals.extend([normal.x, normal.y, normal.z])

                vertex.x = P.x + radius * normal.x
                vertex.y = P.y + radius * normal.y
                vertex.z = P.z + radius * normal.z

                vertices.extend([vertex.x, vertex.y, vertex.z])

        def generateUVs():
            for i in irange(0, tubularSegments, last=True):
                for j in irange(0, radialSegments, last=True):
                    uv.x = div(i, tubularSegments)
                    uv.y = div(j, radialSegments)

                    uvs.extend([uv.x, uv.y])

        def generateIndices():
            for j in irange(1, tubularSegments, last=True):
                for i in irange(1, radialSegments, last=True):
                    a = (radialSegments + 1) * (j - 1) + (i - 1)
                    b = (radialSegments + 1) * j + (i - 1)
                    c = (radialSegments + 1) * j + i
                    d = (radialSegments + 1) * (j - 1) + i

                    indices.extend([a, b, d])
                    indices.extend([b, c, d])

        generateBufferData()

        self.setIndex(indices)
        self.setAttribute("position", Float32BufferAttribute(vertices, 3))
        self.setAttribute("normal", Float32BufferAttribute(normals, 3))
        self.setAttribute("uv", Float32BufferAttribute(uvs, 2))

    def copy(self, source, *_):
        super().copy(source)

        self.parameters = assign(Obj(), source.parameters)

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.path = self.parameters.path.toJSON()

        return data

    @staticmethod
    def fromJSON(data, *_):
        return TubeGeometry(getattr(Curves, data.path.type)().fromJSON(data.path), data.tubularSegments, data.radius,
            data.radialSegments, data.closed)

