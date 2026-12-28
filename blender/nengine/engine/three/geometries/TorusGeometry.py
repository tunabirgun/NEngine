# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/geometries/TorusGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, div, irange, undefined
from ..core.BufferGeometry import BufferGeometry
from ..core.BufferAttribute import Float32BufferAttribute
from ..math.Vector3 import Vector3

class TorusGeometry(BufferGeometry):
    def __init__(self, radius=undefined, tube=undefined, radialSegments=undefined, tubularSegments=undefined,
            arc=undefined, thetaStart=undefined, thetaLength=undefined):
        if radius is undefined:
            radius = 1
        if tube is undefined:
            tube = 0.4
        if radialSegments is undefined:
            radialSegments = 12
        if tubularSegments is undefined:
            tubularSegments = 48
        if arc is undefined:
            arc = math.pi * 2
        if thetaStart is undefined:
            thetaStart = 0
        if thetaLength is undefined:
            thetaLength = math.pi * 2
        super().__init__()

        self.type = "TorusGeometry"

        self.parameters = Obj(radius=radius, tube=tube, radialSegments=radialSegments, tubularSegments=tubularSegments,
            arc=arc, thetaStart=thetaStart, thetaLength=thetaLength)

        radialSegments = math.floor(radialSegments)
        tubularSegments = math.floor(tubularSegments)

        indices = []
        vertices = []
        normals = []
        uvs = []

        center = Vector3()
        vertex = Vector3()
        normal = Vector3()

        for j in irange(0, radialSegments, last=True):
            v = thetaStart + div(j, radialSegments) * thetaLength

            for i in irange(0, tubularSegments, last=True):
                u = div(i, tubularSegments) * arc

                vertex.x = (radius + tube * math.cos(v)) * math.cos(u)
                vertex.y = (radius + tube * math.cos(v)) * math.sin(u)
                vertex.z = tube * math.sin(v)

                vertices.extend([vertex.x, vertex.y, vertex.z])

                center.x = radius * math.cos(u)
                center.y = radius * math.sin(u)
                normal.subVectors(vertex, center).normalize()

                normals.extend([normal.x, normal.y, normal.z])

                uvs.append(div(i, tubularSegments))
                uvs.append(div(j, radialSegments))

        for j in irange(1, radialSegments, last=True):
            for i in irange(1, tubularSegments, last=True):
                a = (tubularSegments + 1) * j + i - 1
                b = (tubularSegments + 1) * (j - 1) + i - 1
                c = (tubularSegments + 1) * (j - 1) + i
                d = (tubularSegments + 1) * j + i

                indices.extend([a, b, d])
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
        return TorusGeometry(data.radius, data.tube, data.radialSegments, data.tubularSegments, data.arc,
            data.thetaStart, data.thetaLength)

