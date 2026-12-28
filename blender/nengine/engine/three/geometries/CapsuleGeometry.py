# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/geometries/CapsuleGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, div, irange, undefined
from ..core.BufferGeometry import BufferGeometry
from ..core.BufferAttribute import Float32BufferAttribute
from ..math.Vector3 import Vector3

class CapsuleGeometry(BufferGeometry):
    def __init__(self, radius=undefined, height=undefined, capSegments=undefined, radialSegments=undefined,
            heightSegments=undefined):
        if radius is undefined:
            radius = 1
        if height is undefined:
            height = 1
        if capSegments is undefined:
            capSegments = 4
        if radialSegments is undefined:
            radialSegments = 8
        if heightSegments is undefined:
            heightSegments = 1
        super().__init__()

        self.type = "CapsuleGeometry"

        self.parameters = Obj(radius=radius, height=height, capSegments=capSegments, radialSegments=radialSegments,
            heightSegments=heightSegments)

        height = max(0, height)
        capSegments = max(1, math.floor(capSegments))
        radialSegments = max(3, math.floor(radialSegments))
        heightSegments = max(1, math.floor(heightSegments))

        indices = []
        vertices = []
        normals = []
        uvs = []

        halfHeight = height / 2
        capArcLength = math.pi / 2 * radius
        cylinderPartLength = height
        totalArcLength = 2 * capArcLength + cylinderPartLength

        numVerticalSegments = capSegments * 2 + heightSegments
        verticesPerRow = radialSegments + 1

        normal = Vector3()
        vertex = Vector3()

        for iy in irange(0, numVerticalSegments, last=True):
            currentArcLength = 0
            profileY = 0
            profileRadius = 0
            normalYComponent = 0

            if iy <= capSegments:
                segmentProgress = div(iy, capSegments)
                angle = segmentProgress * math.pi / 2
                profileY = -halfHeight - radius * math.cos(angle)
                profileRadius = radius * math.sin(angle)
                normalYComponent = -radius * math.cos(angle)
                currentArcLength = segmentProgress * capArcLength
            elif iy <= capSegments + heightSegments:
                segmentProgress = div(iy - capSegments, heightSegments)
                profileY = -halfHeight + segmentProgress * height
                profileRadius = radius
                normalYComponent = 0
                currentArcLength = capArcLength + segmentProgress * cylinderPartLength
            else:
                segmentProgress = div(iy - capSegments - heightSegments, capSegments)
                angle = segmentProgress * math.pi / 2
                profileY = halfHeight + radius * math.sin(angle)
                profileRadius = radius * math.cos(angle)
                normalYComponent = radius * math.sin(angle)
                currentArcLength = capArcLength + cylinderPartLength + segmentProgress * capArcLength

            v = max(0, min(1, div(currentArcLength, totalArcLength)))

            uOffset = 0

            if iy == 0:
                uOffset = div(0.5, radialSegments)
            elif iy == numVerticalSegments:
                uOffset = div(-0.5, radialSegments)

            for ix in irange(0, radialSegments, last=True):
                u = div(ix, radialSegments)
                theta = u * math.pi * 2

                sinTheta = math.sin(theta)
                cosTheta = math.cos(theta)

                vertex.x = -profileRadius * cosTheta
                vertex.y = profileY
                vertex.z = profileRadius * sinTheta
                vertices.extend([vertex.x, vertex.y, vertex.z])

                normal.set(-profileRadius * cosTheta, normalYComponent, profileRadius * sinTheta)
                normal.normalize()
                normals.extend([normal.x, normal.y, normal.z])

                uvs.extend([u + uOffset, v])

            if iy > 0:
                prevIndexRow = (iy - 1) * verticesPerRow
                for ix in irange(radialSegments):
                    i1 = prevIndexRow + ix
                    i2 = prevIndexRow + ix + 1
                    i3 = iy * verticesPerRow + ix
                    i4 = iy * verticesPerRow + ix + 1

                    indices.extend([i1, i2, i3])
                    indices.extend([i2, i4, i3])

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
        return CapsuleGeometry(data.radius, data.height, data.capSegments, data.radialSegments, data.heightSegments)

