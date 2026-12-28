# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/geometries/BoxGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, div, irange, undefined
from ..core.BufferGeometry import BufferGeometry
from ..core.BufferAttribute import Float32BufferAttribute
from ..math.Vector3 import Vector3

class BoxGeometry(BufferGeometry):
    def __init__(self, width=undefined, height=undefined, depth=undefined, widthSegments=undefined,
            heightSegments=undefined, depthSegments=undefined):
        if width is undefined:
            width = 1
        if height is undefined:
            height = 1
        if depth is undefined:
            depth = 1
        if widthSegments is undefined:
            widthSegments = 1
        if heightSegments is undefined:
            heightSegments = 1
        if depthSegments is undefined:
            depthSegments = 1
        super().__init__()

        self.type = "BoxGeometry"

        self.parameters = Obj(width=width, height=height, depth=depth, widthSegments=widthSegments,
            heightSegments=heightSegments, depthSegments=depthSegments)

        scope = self

        widthSegments = math.floor(widthSegments)
        heightSegments = math.floor(heightSegments)
        depthSegments = math.floor(depthSegments)

        indices = []
        vertices = []
        normals = []
        uvs = []

        numberOfVertices = 0
        groupStart = 0

        def buildPlane(u, v, w, udir, vdir, width, height, depth, gridX, gridY, materialIndex):
            nonlocal groupStart, numberOfVertices
            segmentWidth = div(width, gridX)
            segmentHeight = div(height, gridY)

            widthHalf = width / 2
            heightHalf = height / 2
            depthHalf = depth / 2

            gridX1 = gridX + 1
            gridY1 = gridY + 1

            vertexCounter = 0
            groupCount = 0

            vector = Vector3()

            for iy in irange(gridY1):
                y = iy * segmentHeight - heightHalf

                for ix in irange(gridX1):
                    x = ix * segmentWidth - widthHalf

                    vector[u] = x * udir
                    vector[v] = y * vdir
                    vector[w] = depthHalf

                    vertices.extend([vector.x, vector.y, vector.z])

                    vector[u] = 0
                    vector[v] = 0
                    vector[w] = 1 if depth > 0 else -1

                    normals.extend([vector.x, vector.y, vector.z])

                    uvs.append(div(ix, gridX))
                    uvs.append(1 - div(iy, gridY))

                    vertexCounter += 1

            for iy in irange(gridY):
                for ix in irange(gridX):
                    a = numberOfVertices + ix + gridX1 * iy
                    b = numberOfVertices + ix + gridX1 * (iy + 1)
                    c = numberOfVertices + (ix + 1) + gridX1 * (iy + 1)
                    d = numberOfVertices + (ix + 1) + gridX1 * iy

                    indices.extend([a, b, d])
                    indices.extend([b, c, d])

                    groupCount += 6

            scope.addGroup(groupStart, groupCount, materialIndex)

            groupStart += groupCount

            numberOfVertices += vertexCounter

        buildPlane("z", "y", "x", -1, -1, depth, height, width, depthSegments, heightSegments, 0)
        buildPlane("z", "y", "x", 1, -1, depth, height, -width, depthSegments, heightSegments, 1)
        buildPlane("x", "z", "y", 1, 1, width, depth, height, widthSegments, depthSegments, 2)
        buildPlane("x", "z", "y", 1, -1, width, depth, -height, widthSegments, depthSegments, 3)
        buildPlane("x", "y", "z", 1, -1, width, height, depth, widthSegments, heightSegments, 4)
        buildPlane("x", "y", "z", -1, -1, width, height, -depth, widthSegments, heightSegments, 5)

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
        return BoxGeometry(data.width, data.height, data.depth, data.widthSegments, data.heightSegments,
            data.depthSegments)

