# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/geometries/PlaneGeometry.js, shortened to the used part. Do not edit.
import math
from ...js import Obj, assign, div, undefined
from ..core.BufferGeometry import BufferGeometry
from ..core.BufferAttribute import Float32BufferAttribute

class PlaneGeometry(BufferGeometry):
    def __init__(self, width=undefined, height=undefined, widthSegments=undefined, heightSegments=undefined):
        if width is undefined:
            width = 1
        if height is undefined:
            height = 1
        if widthSegments is undefined:
            widthSegments = 1
        if heightSegments is undefined:
            heightSegments = 1
        super().__init__()

        self.type = "PlaneGeometry"

        self.parameters = Obj(width=width, height=height, widthSegments=widthSegments, heightSegments=heightSegments)

        width_half = width / 2
        height_half = height / 2

        gridX = math.floor(widthSegments)
        gridY = math.floor(heightSegments)

        gridX1 = gridX + 1
        gridY1 = gridY + 1

        segment_width = div(width, gridX)
        segment_height = div(height, gridY)

        indices = []
        vertices = []
        normals = []
        uvs = []

        for iy in range(gridY1):
            y = iy * segment_height - height_half

            for ix in range(gridX1):
                x = ix * segment_width - width_half

                vertices.extend([x, -y, 0])

                normals.extend([0, 0, 1])

                uvs.append(div(ix, gridX))
                uvs.append(1 - div(iy, gridY))

        for iy in range(gridY):
            for ix in range(gridX):
                a = ix + gridX1 * iy
                b = ix + gridX1 * (iy + 1)
                c = ix + 1 + gridX1 * (iy + 1)
                d = ix + 1 + gridX1 * iy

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
        return PlaneGeometry(data.width, data.height, data.widthSegments, data.heightSegments)

