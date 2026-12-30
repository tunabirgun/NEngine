# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/InterleavedBufferAttribute.js, shortened to the used part. Do not edit.
from ...js import Base, Obj, at, div, iround, undefined
from ..math.Vector3 import Vector3
from .BufferAttribute import BufferAttribute
from ..math.MathUtils import denormalize, normalize, getNormalizationScale
from ..utils import log

_vector = Vector3()

class InterleavedBufferAttribute(Base):
    def __init__(self, interleavedBuffer, itemSize, offset, normalized=undefined):
        if normalized is undefined:
            normalized = False
        self.isInterleavedBufferAttribute = True

        self.name = ""

        self.data = interleavedBuffer

        self.itemSize = itemSize

        self.offset = offset

        self.normalized = normalized

        self._normalizationScale = getNormalizationScale(interleavedBuffer.array) if interleavedBuffer is not undefined else undefined

    @property
    def count(self, *_):
        return self.data.count

    @property
    def array(self):
        return self.data.array

    needsUpdate = property(lambda self: undefined)

    @needsUpdate.setter
    def needsUpdate(self, value):
        self.data.needsUpdate = value

    def applyMatrix4(self, m):
        i = 0
        l = self.data.count
        while i < l:
            _vector.fromBufferAttribute(self, i)

            _vector.applyMatrix4(m)

            self.setXYZ(i, _vector.x, _vector.y, _vector.z)
            i += 1

        return self

    def applyNormalMatrix(self, m):
        i = 0
        l = self.count
        while i < l:
            _vector.fromBufferAttribute(self, i)

            _vector.applyNormalMatrix(m)

            self.setXYZ(i, _vector.x, _vector.y, _vector.z)
            i += 1

        return self

    def transformDirection(self, m):
        i = 0
        l = self.count
        while i < l:
            _vector.fromBufferAttribute(self, i)

            _vector.transformDirection(m)

            self.setXYZ(i, _vector.x, _vector.y, _vector.z)
            i += 1

        return self

    def getComponent(self, index, component=undefined):
        value = self.array[index * self.data.stride + self.offset + component]

        if self.normalized:
            value = self._denormalize(value)

        return value

    def setComponent(self, index, component, value=undefined):
        if self.normalized:
            value = self._normalize(value)

        self.data.array[index * self.data.stride + self.offset + component] = value

        return self

    def setX(self, index, x):
        if self.normalized:
            x = self._normalize(x)

        self.data.array[index * self.data.stride + self.offset] = x

        return self

    def setY(self, index, y=undefined):
        if self.normalized:
            y = self._normalize(y)

        self.data.array[index * self.data.stride + self.offset + 1] = y

        return self

    def setZ(self, index, z):
        if self.normalized:
            z = self._normalize(z)

        self.data.array[index * self.data.stride + self.offset + 2] = z

        return self

    def getX(self, index):
        x = self.data.array[index * self.data.stride + self.offset]

        if self.normalized:
            x = self._denormalize(x)

        return x

    def getY(self, index):
        y = self.data.array[index * self.data.stride + self.offset + 1]

        if self.normalized:
            y = self._denormalize(y)

        return y

    def getZ(self, index):
        z = self.data.array[index * self.data.stride + self.offset + 2]

        if self.normalized:
            z = self._denormalize(z)

        return z

    def getW(self, index):
        w = self.data.array[index * self.data.stride + self.offset + 3]

        if self.normalized:
            w = self._denormalize(w)

        return w

    def setXY(self, index=undefined, x=undefined, y=undefined):
        index = index * self.data.stride + self.offset

        if self.normalized:
            x = self._normalize(x)
            y = self._normalize(y)

        self.data.array[index + 0] = x
        self.data.array[index + 1] = y

        return self

    def setXYZ(self, index, x, y, z):
        index = index * self.data.stride + self.offset

        if self.normalized:
            x = self._normalize(x)
            y = self._normalize(y)
            z = self._normalize(z)

        self.data.array[index + 0] = x
        self.data.array[index + 1] = y
        self.data.array[index + 2] = z

        return self

    def setXYZW(self, index, x, y, z, w):
        index = index * self.data.stride + self.offset

        if self.normalized:
            x = self._normalize(x)
            y = self._normalize(y)
            z = self._normalize(z)
            w = self._normalize(w)

        self.data.array[index + 0] = x
        self.data.array[index + 1] = y
        self.data.array[index + 2] = z
        self.data.array[index + 3] = w

        return self

    def clone(self, data=undefined):
        if data is undefined:
            log("InterleavedBufferAttribute.clone(): Cloning an interleaved buffer attribute will de-interleave buffer data.")

            array = []

            i = 0
            while i < self.count:
                index = i * self.data.stride + self.offset

                j = 0
                while j < self.itemSize:
                    array.append(self.data.array[index + j])
                    j += 1
                i += 1

            return BufferAttribute(type(self.array)(array), self.itemSize, self.normalized)
        else:
            if data.interleavedBuffers is undefined:
                data.interleavedBuffers = Obj()

            if at(data.interleavedBuffers, self.data.uuid) is undefined:
                data.interleavedBuffers[self.data.uuid] = self.data.clone(data)

            return InterleavedBufferAttribute(data.interleavedBuffers[self.data.uuid], self.itemSize, self.offset,
                self.normalized)

    def toJSON(self, data=undefined, *_):
        if data is undefined:
            log("InterleavedBufferAttribute.toJSON(): Serializing an interleaved buffer attribute will de-interleave buffer data.")

            array = []

            i = 0
            while i < self.count:
                index = i * self.data.stride + self.offset

                j = 0
                while j < self.itemSize:
                    array.append(self.data.array[index + j])
                    j += 1
                i += 1

            return Obj(itemSize=self.itemSize, type=type(self.array).__name__, array=array, normalized=self.normalized)
        else:
            if data.interleavedBuffers is undefined:
                data.interleavedBuffers = Obj()

            if at(data.interleavedBuffers, self.data.uuid) is undefined:
                data.interleavedBuffers[self.data.uuid] = self.data.toJSON(data)

            return Obj(isInterleavedBufferAttribute=True, itemSize=self.itemSize, data=self.data.uuid,
                offset=self.offset, normalized=self.normalized)

    def _denormalize(self, value):
        scale = self._normalizationScale

        return max(div(value, scale), -1.0) if scale is not undefined else denormalize(value, self.data.array)

    def _normalize(self, value):
        scale = self._normalizationScale

        return iround(value * scale) if scale is not undefined else normalize(value, self.data.array)

