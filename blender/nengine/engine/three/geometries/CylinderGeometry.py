# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/geometries/CylinderGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, at, div, irange, undefined
from ..core.BufferGeometry import BufferGeometry
from ..core.BufferAttribute import Float32BufferAttribute
from ..math.Vector3 import Vector3
from ..math.Vector2 import Vector2

class CylinderGeometry(BufferGeometry):
    def __init__(self, radiusTop=undefined, radiusBottom=undefined, height=undefined, radialSegments=undefined,
            heightSegments=undefined, openEnded=undefined, thetaStart=undefined, thetaLength=undefined):
        if radiusTop is undefined:
            radiusTop = 1
        if radiusBottom is undefined:
            radiusBottom = 1
        if height is undefined:
            height = 1
        if radialSegments is undefined:
            radialSegments = 32
        if heightSegments is undefined:
            heightSegments = 1
        if openEnded is undefined:
            openEnded = False
        if thetaStart is undefined:
            thetaStart = 0
        if thetaLength is undefined:
            thetaLength = math.pi * 2
        super().__init__()

        self.type = "CylinderGeometry"

        self.parameters = Obj(radiusTop=radiusTop, radiusBottom=radiusBottom, height=height,
            radialSegments=radialSegments, heightSegments=heightSegments, openEnded=openEnded, thetaStart=thetaStart,
            thetaLength=thetaLength)

        scope = self

        radialSegments = math.floor(radialSegments)
        heightSegments = math.floor(heightSegments)

        indices = []
        vertices = []
        normals = []
        uvs = []

        index = 0
        indexArray = []
        halfHeight = height / 2
        groupStart = 0

        def generateTorso():
            nonlocal groupStart, index
            normal = Vector3()
            vertex = Vector3()

            groupCount = 0

            slope = div(radiusBottom - radiusTop, height)

            for y in irange(0, heightSegments, last=True):
                indexRow = []

                v = div(y, heightSegments)

                radius = v * (radiusBottom - radiusTop) + radiusTop

                for x in irange(0, radialSegments, last=True):
                    u = div(x, radialSegments)

                    theta = u * thetaLength + thetaStart

                    sinTheta = math.sin(theta)
                    cosTheta = math.cos(theta)

                    vertex.x = radius * sinTheta
                    vertex.y = -v * height + halfHeight
                    vertex.z = radius * cosTheta
                    vertices.extend([vertex.x, vertex.y, vertex.z])

                    normal.set(sinTheta, slope, cosTheta).normalize()
                    normals.extend([normal.x, normal.y, normal.z])

                    uvs.extend([u, 1 - v])

                    indexRow.append((index := index + 1) - 1)

                indexArray.append(indexRow)

            for x in irange(radialSegments):
                for y in irange(heightSegments):
                    a = indexArray[y][x]
                    b = indexArray[y + 1][x]
                    c = at(indexArray[y + 1], x + 1)
                    d = at(indexArray[y], x + 1)

                    if radiusTop > 0 or y != 0:
                        indices.extend([a, b, d])
                        groupCount += 3

                    if radiusBottom > 0 or y != heightSegments - 1:
                        indices.extend([b, c, d])
                        groupCount += 3

            scope.addGroup(groupStart, groupCount, 0)

            groupStart += groupCount

        generateTorso()

        def generateCap(top):
            nonlocal groupStart, index
            centerIndexStart = index

            uv = Vector2()
            vertex = Vector3()

            groupCount = 0

            radius = radiusTop if top is True else radiusBottom
            sign = 1 if top is True else -1

            for x in irange(1, radialSegments, last=True):
                vertices.extend([0, halfHeight * sign, 0])

                normals.extend([0, sign, 0])

                uvs.extend([0.5, 0.5])

                index += 1

            centerIndexEnd = index

            for x in irange(0, radialSegments, last=True):
                u = div(x, radialSegments)
                theta = u * thetaLength + thetaStart

                cosTheta = math.cos(theta)
                sinTheta = math.sin(theta)

                vertex.x = radius * sinTheta
                vertex.y = halfHeight * sign
                vertex.z = radius * cosTheta
                vertices.extend([vertex.x, vertex.y, vertex.z])

                normals.extend([0, sign, 0])

                uv.x = cosTheta * 0.5 + 0.5
                uv.y = sinTheta * 0.5 * sign + 0.5
                uvs.extend([uv.x, uv.y])

                index += 1

            for x in irange(radialSegments):
                c = centerIndexStart + x
                i = centerIndexEnd + x

                if top is True:
                    indices.extend([i, i + 1, c])
                else:
                    indices.extend([i + 1, i, c])

                groupCount += 3

            scope.addGroup(groupStart, groupCount, 1 if top is True else 2)

            groupStart += groupCount

        if openEnded is False:
            if radiusTop > 0:
                generateCap(True)
            if radiusBottom > 0:
                generateCap(False)

        self.setIndex(indices)
        self.setAttribute("position", Float32BufferAttribute(vertices, 3))
        self.setAttribute("normal", Float32BufferAttribute(normals, 3))
        self.setAttribute("uv", Float32BufferAttribute(uvs, 2))

    def copy(self, source, *_):
        super().copy(source)

        self.parameters = assign(Obj(), source.parameters)

        return self

    @staticmethod
    def fromJSON(data, *_):
        return CylinderGeometry(data.radiusTop, data.radiusBottom, data.height, data.radialSegments,
            data.heightSegments, data.openEnded, data.thetaStart, data.thetaLength)

