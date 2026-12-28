# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/geometries/SphereGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, at, div, irange, undefined
from ..core.BufferGeometry import BufferGeometry
from ..core.BufferAttribute import Float32BufferAttribute
from ..math.Vector3 import Vector3

class SphereGeometry(BufferGeometry):
    def __init__(self, radius=undefined, widthSegments=undefined, heightSegments=undefined, phiStart=undefined,
            phiLength=undefined, thetaStart=undefined, thetaLength=undefined):
        if radius is undefined:
            radius = 1
        if widthSegments is undefined:
            widthSegments = 32
        if heightSegments is undefined:
            heightSegments = 16
        if phiStart is undefined:
            phiStart = 0
        if phiLength is undefined:
            phiLength = math.pi * 2
        if thetaStart is undefined:
            thetaStart = 0
        if thetaLength is undefined:
            thetaLength = math.pi
        super().__init__()

        self.type = "SphereGeometry"

        self.parameters = Obj(radius=radius, widthSegments=widthSegments, heightSegments=heightSegments,
            phiStart=phiStart, phiLength=phiLength, thetaStart=thetaStart, thetaLength=thetaLength)

        widthSegments = max(3, math.floor(widthSegments))
        heightSegments = max(2, math.floor(heightSegments))

        thetaEnd = min(thetaStart + thetaLength, math.pi)

        index = 0
        grid = []

        vertex = Vector3()
        normal = Vector3()

        indices = []
        vertices = []
        normals = []
        uvs = []

        for iy in irange(0, heightSegments, last=True):
            verticesRow = []

            v = div(iy, heightSegments)
            theta = thetaStart + v * thetaLength

            y = radius * math.cos(theta)
            ringRadius = math.sqrt(radius * radius - y * y)

            uOffset = 0

            if iy == 0 and thetaStart == 0:
                uOffset = div(0.5, widthSegments)
            elif iy == heightSegments and thetaEnd == math.pi:
                uOffset = div(-0.5, widthSegments)

            for ix in irange(0, widthSegments, last=True):
                u = div(ix, widthSegments)
                phi = phiStart + u * phiLength

                vertex.x = -ringRadius * math.cos(phi)
                vertex.y = y
                vertex.z = ringRadius * math.sin(phi)

                vertices.extend([vertex.x, vertex.y, vertex.z])

                normal.copy(vertex).normalize()
                normals.extend([normal.x, normal.y, normal.z])

                uvs.extend([u + uOffset, 1 - v])

                verticesRow.append((index := index + 1) - 1)

            grid.append(verticesRow)

        for iy in irange(heightSegments):
            for ix in irange(widthSegments):
                a = at(grid[iy], ix + 1)
                b = grid[iy][ix]
                c = grid[iy + 1][ix]
                d = at(grid[iy + 1], ix + 1)

                if iy != 0 or thetaStart > 0:
                    indices.extend([a, b, d])
                if iy != heightSegments - 1 or thetaEnd < math.pi:
                    indices.extend([b, c, d])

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
        return SphereGeometry(data.radius, data.widthSegments, data.heightSegments, data.phiStart, data.phiLength,
            data.thetaStart, data.thetaLength)

