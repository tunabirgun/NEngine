# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/InstancedBufferAttribute.js, shortened to the used part. Do not edit.
from ...js import undefined
from .BufferAttribute import BufferAttribute

class InstancedBufferAttribute(BufferAttribute):
    def __init__(self, array=undefined, itemSize=undefined, normalized=undefined, meshPerAttribute=undefined):
        if meshPerAttribute is undefined:
            meshPerAttribute = 1
        super().__init__(array, itemSize, normalized)

        self.isInstancedBufferAttribute = True

        self.meshPerAttribute = meshPerAttribute

    def copy(self, source, *_):
        super().copy(source)

        self.meshPerAttribute = source.meshPerAttribute

        return self

    def toJSON(self, *_):
        data = super().toJSON()

        data.meshPerAttribute = self.meshPerAttribute

        data.isInstancedBufferAttribute = True

        return data

