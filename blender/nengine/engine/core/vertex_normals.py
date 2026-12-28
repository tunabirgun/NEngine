# SPDX-License-Identifier: MIT
# Written by hand for src/core/vertex_normals.js.
"""Vertex normals with numpy: the same 32-bit rounding after every single addition as the loop over all triangles."""
import numpy as np

from . import three as T
from ..js import Float32Array, undefined


def updateVertexNormals(geometry):
    position, index = geometry.getAttribute("position"), geometry.index
    if not position or not index or not isinstance(position.array, Float32Array):
        geometry.computeVertexNormals()
        return geometry
    normal = geometry.getAttribute("normal")
    if normal is undefined or normal.count != position.count:
        normal = T.BufferAttribute(Float32Array(position.count*3), 3)
        geometry.setAttribute("normal", normal)
    p = np.asarray(position.array).reshape(-1, 3).astype(float)
    n = np.asarray(normal.array).reshape(-1, 3)  # a view, so writing fills the attribute
    corners = np.asarray(index.array)[:index.count].reshape(-1, 3)
    a, b, c = p[corners].transpose(1, 0, 2)
    n[:] = 0
    np.add.at(n, corners.ravel(), np.repeat(np.cross(c-b, a-b), 3, axis=0))
    length = np.sqrt((n.astype(float)**2).sum(1, keepdims=True))
    n[:] = n*(1/np.where(length == 0, 1, length))
    normal.needsUpdate = True
    return geometry
