# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/InstancedBufferGeometry.js, shortened to the used part. Do not edit.
import math
from .BufferGeometry import BufferGeometry

class InstancedBufferGeometry(BufferGeometry):
    def __init__(self):
        super().__init__()

        self.isInstancedBufferGeometry = True

        self.type = "InstancedBufferGeometry"

        self.instanceCount = math.inf

    def copy(self, source, *_):
        super().copy(source)

        self.instanceCount = source.instanceCount

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.instanceCount = self.instanceCount

        data.isInstancedBufferGeometry = True

        return data

