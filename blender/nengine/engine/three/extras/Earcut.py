# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/Earcut.js, shortened to the used part. Do not edit.
from ...js import Base, undefined
from .lib.earcut import default_export as earcut

class Earcut(Base):
    @staticmethod
    def triangulate(data, holeIndices, dim=undefined, *_):
        if dim is undefined:
            dim = 2
        return earcut(data, holeIndices, dim)

