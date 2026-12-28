# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/geometries/LatheGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, div, irange, undefined
from ..core.BufferAttribute import Float32BufferAttribute
from ..core.BufferGeometry import BufferGeometry
from ..math.Vector3 import Vector3
from ..math.Vector2 import Vector2
from ..math.MathUtils import clamp

class LatheGeometry(BufferGeometry):
    def __init__(self, points=undefined, segments=undefined, phiStart=undefined, phiLength=undefined):
        if points is undefined:
            points = [Vector2(0, -0.5), Vector2(0.5, 0), Vector2(0, 0.5)]
        if segments is undefined:
            segments = 12
        if phiStart is undefined:
            phiStart = 0
        if phiLength is undefined:
            phiLength = math.pi * 2
        super().__init__()

        self.type = "LatheGeometry"

        self.parameters = Obj(points=points, segments=segments, phiStart=phiStart, phiLength=phiLength)

        segments = math.floor(segments)

        phiLength = clamp(phiLength, 0, math.pi * 2)

        indices = []
        vertices = []
        uvs = []
        initNormals = []
        normals = []

        inverseSegments = div(1.0, segments)
        vertex = Vector3()
        uv = Vector2()
        normal = Vector3()
        curNormal = Vector3()
        prevNormal = Vector3()
        dx = 0
        dy = 0

        for j in range(len(points) - 1 + 1):
            if j == 0:
                dx = points[j + 1].x - points[j].x
                dy = points[j + 1].y - points[j].y

                normal.x = dy * 1.0
                normal.y = -dx
                normal.z = dy * 0.0

                prevNormal.copy(normal)

                normal.normalize()

                initNormals.extend([normal.x, normal.y, normal.z])
            elif j == len(points) - 1:
                prevNormal.normalize()

                initNormals.extend([prevNormal.x, prevNormal.y, prevNormal.z])
            else:
                dx = points[j + 1].x - points[j].x
                dy = points[j + 1].y - points[j].y

                normal.x = dy * 1.0
                normal.y = -dx
                normal.z = dy * 0.0

                curNormal.copy(normal)

                normal.x += prevNormal.x
                normal.y += prevNormal.y
                normal.z += prevNormal.z

                normal.normalize()

                initNormals.extend([normal.x, normal.y, normal.z])

                prevNormal.copy(curNormal)

        for i in irange(0, segments, last=True):
            phi = phiStart + i * inverseSegments * phiLength

            sin = math.sin(phi)
            cos = math.cos(phi)

            for j in range(len(points) - 1 + 1):
                vertex.x = points[j].x * sin
                vertex.y = points[j].y
                vertex.z = points[j].x * cos

                vertices.extend([vertex.x, vertex.y, vertex.z])

                uv.x = div(i, segments)
                uv.y = div(j, len(points) - 1)

                uvs.extend([uv.x, uv.y])

                x = initNormals[3 * j + 0] * sin
                y = initNormals[3 * j + 1]
                z = initNormals[3 * j + 0] * cos

                normals.extend([x, y, z])

        for i in irange(segments):
            for j in range(len(points) - 1):
                base = j + i * len(points)

                a = base
                b = base + len(points)
                c = base + len(points) + 1
                d = base + 1

                indices.extend([a, b, d])
                indices.extend([c, d, b])

        self.setIndex(indices)
        self.setAttribute("position", Float32BufferAttribute(vertices, 3))
        self.setAttribute("uv", Float32BufferAttribute(uvs, 2))
        self.setAttribute("normal", Float32BufferAttribute(normals, 3))

    def copy(self, source, *_):
        super().copy(source)

        self.parameters = assign(Obj(), source.parameters)

        return self

    @staticmethod
    def fromJSON(data, *_):
        return LatheGeometry(data.points, data.segments, data.phiStart, data.phiLength)

