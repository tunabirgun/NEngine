# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/geometries/PolyhedronGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, at, div, irange, put, undefined
from ..core.BufferGeometry import BufferGeometry
from ..core.BufferAttribute import Float32BufferAttribute
from ..math.Vector3 import Vector3
from ..math.Vector2 import Vector2

class PolyhedronGeometry(BufferGeometry):
    def __init__(self, vertices=undefined, indices=undefined, radius=undefined, detail=undefined):
        if vertices is undefined:
            vertices = []
        if indices is undefined:
            indices = []
        if radius is undefined:
            radius = 1
        if detail is undefined:
            detail = 0
        super().__init__()

        self.type = "PolyhedronGeometry"

        self.parameters = Obj(vertices=vertices, indices=indices, radius=radius, detail=detail)

        vertexBuffer = []
        uvBuffer = []

        def subdivide(detail):
            a = Vector3()
            b = Vector3()
            c = Vector3()

            for i in range(0, len(indices), 3):
                getVertexByIndex(at(indices, i + 0), a)
                getVertexByIndex(at(indices, i + 1), b)
                getVertexByIndex(at(indices, i + 2), c)

                subdivideFace(a, b, c, detail)

        def getVertexByIndex(index, vertex):
            stride = index * 3

            vertex.x = at(vertices, stride + 0)
            vertex.y = at(vertices, stride + 1)
            vertex.z = at(vertices, stride + 2)

        def subdivideFace(a, b, c, detail):
            cols = detail + 1

            v = []

            for i in irange(0, cols, last=True):
                put(v, i, [])

                aj = a.clone().lerp(c, div(i, cols))
                bj = b.clone().lerp(c, div(i, cols))

                rows = cols - i

                for j in irange(0, rows, last=True):
                    if j == 0 and i == cols:
                        put(v[i], j, aj)
                    else:
                        put(v[i], j, aj.clone().lerp(bj, div(j, rows)))

            for i in irange(cols):
                for j in irange(2 * (cols - i) - 1):
                    k = math.floor(j / 2)

                    if j % 2 == 0:
                        pushVertex(v[i][k + 1])
                        pushVertex(v[i + 1][k])
                        pushVertex(v[i][k])
                    else:
                        pushVertex(v[i][k + 1])
                        pushVertex(v[i + 1][k + 1])
                        pushVertex(v[i + 1][k])

        def pushVertex(vertex):
            vertexBuffer.extend([vertex.x, vertex.y, vertex.z])

        subdivide(detail)

        def applyRadius(radius):
            vertex = Vector3()

            i = 0
            while i < len(vertexBuffer):
                vertex.x = vertexBuffer[i + 0]
                vertex.y = vertexBuffer[i + 1]
                vertex.z = vertexBuffer[i + 2]

                vertex.normalize().multiplyScalar(radius)

                put(vertexBuffer, i + 0, vertex.x)
                put(vertexBuffer, i + 1, vertex.y)
                put(vertexBuffer, i + 2, vertex.z)
                i += 3

        applyRadius(radius)

        def generateUVs():
            vertex = Vector3()

            for i in range(0, len(vertexBuffer), 3):
                vertex.x = vertexBuffer[i + 0]
                vertex.y = vertexBuffer[i + 1]
                vertex.z = vertexBuffer[i + 2]

                u = azimuth(vertex) / 2 / math.pi + 0.5
                v = inclination(vertex) / math.pi + 0.5
                uvBuffer.extend([u, 1 - v])

            correctUVs()

            correctSeam()

        def azimuth(vector):
            return math.atan2(vector.z, -float(vector.x))

        def inclination(vector):
            return math.atan2(-float(vector.y), math.sqrt(vector.x * vector.x + vector.z * vector.z))

        def correctUVs():
            a = Vector3()
            b = Vector3()
            c = Vector3()

            centroid = Vector3()

            uvA = Vector2()
            uvB = Vector2()
            uvC = Vector2()

            i = 0
            j = 0
            while i < len(vertexBuffer):
                a.set(vertexBuffer[i + 0], vertexBuffer[i + 1], vertexBuffer[i + 2])
                b.set(vertexBuffer[i + 3], vertexBuffer[i + 4], vertexBuffer[i + 5])
                c.set(vertexBuffer[i + 6], vertexBuffer[i + 7], vertexBuffer[i + 8])

                uvA.set(uvBuffer[j + 0], uvBuffer[j + 1])
                uvB.set(uvBuffer[j + 2], uvBuffer[j + 3])
                uvC.set(uvBuffer[j + 4], uvBuffer[j + 5])

                centroid.copy(a).add(b).add(c).divideScalar(3)

                azi = azimuth(centroid)

                correctUV(uvA, j + 0, a, azi)
                correctUV(uvB, j + 2, b, azi)
                correctUV(uvC, j + 4, c, azi)
                i += 9
                j += 6

        def correctUV(uv, stride, vector, azimuth):
            if azimuth < 0 and uv.x == 1:
                put(uvBuffer, stride, uv.x - 1)

            if vector.x == 0 and vector.z == 0:
                put(uvBuffer, stride, azimuth / 2 / math.pi + 0.5)

        def correctSeam():
            i = 0
            while i < len(uvBuffer):
                x0 = at(uvBuffer, i + 0)
                x1 = at(uvBuffer, i + 2)
                x2 = at(uvBuffer, i + 4)

                max_ = max(x0, x1, x2)
                min_ = min(x0, x1, x2)

                if max_ > 0.9 and min_ < 0.1:
                    if x0 < 0.2:
                        uvBuffer[i + 0] += 1
                    if x1 < 0.2:
                        uvBuffer[i + 2] += 1
                    if x2 < 0.2:
                        uvBuffer[i + 4] += 1
                i += 6

        generateUVs()

        self.setAttribute("position", Float32BufferAttribute(vertexBuffer, 3))
        self.setAttribute("normal", Float32BufferAttribute(vertexBuffer[:], 3))
        self.setAttribute("uv", Float32BufferAttribute(uvBuffer, 2))

        if detail == 0:
            self.computeVertexNormals()
        else:
            self.normalizeNormals()

    def copy(self, source, *_):
        super().copy(source)

        self.parameters = assign(Obj(), source.parameters)

        return self

    @staticmethod
    def fromJSON(data, *_):
        return PolyhedronGeometry(data.vertices, data.indices, data.radius, data.detail)

