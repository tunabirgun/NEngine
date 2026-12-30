# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/BufferAttribute.js, shortened to the used part. Do not edit.
from ...js import (Float32Array, JsTypeError, Obj, Uint16Array, Uint32Array, at, define_property, div, iround,
    set_length, undefined)
from ..math.Vector3 import Vector3
from ..math.Vector2 import Vector2
from ..math.MathUtils import denormalize, normalize, getNormalizationScale
from ..constants import StaticDrawUsage, FloatType

from .EventDispatcher import EventDispatcher

_vector = Vector3()
_vector2 = Vector2()

_id = 0

class BufferAttribute(EventDispatcher):
    def __init__(self, array=undefined, itemSize=undefined, normalized=undefined):
        global _id
        if normalized is undefined:
            normalized = False
        super().__init__()

        if isinstance(array, list):
            raise JsTypeError("THREE.BufferAttribute: array should be a Typed Array.")

        self.isBufferAttribute = True

        define_property(self, "id", Obj(value=(_id := _id + 1) - 1))

        self.name = ""

        self.array = array

        self.itemSize = itemSize

        self.count = div(len(array), itemSize) if array is not undefined else 0

        self.normalized = normalized

        self.usage = StaticDrawUsage

        self.updateRanges = []

        self.gpuType = FloatType

        self.version = 0

        self._normalizationScale = getNormalizationScale(array) if array is not undefined else undefined

    needsUpdate = property(lambda self: undefined)

    @needsUpdate.setter
    def needsUpdate(self, value):
        if value is True:
            self.version += 1

    def setUsage(self, value):
        self.usage = value

        return self

    def addUpdateRange(self, start, count):
        self.updateRanges.append(Obj(start=start, count=count))

    def clearUpdateRanges(self):
        set_length(self.updateRanges, 0)

    def copy(self, source, *_):
        self.name = source.name
        self.array = type(source.array)(source.array)
        self.itemSize = source.itemSize
        self.count = source.count
        self.normalized = source.normalized

        self.usage = source.usage
        self.gpuType = source.gpuType

        self._normalizationScale = source._normalizationScale

        return self

    def applyMatrix3(self, m):
        if self.itemSize == 2:
            i = 0
            l = self.count
            while i < l:
                _vector2.fromBufferAttribute(self, i)
                _vector2.applyMatrix3(m)

                self.setXY(i, _vector2.x, _vector2.y)
                i += 1
        elif self.itemSize == 3:
            i = 0
            l = self.count
            while i < l:
                _vector.fromBufferAttribute(self, i)
                _vector.applyMatrix3(m)

                self.setXYZ(i, _vector.x, _vector.y, _vector.z)
                i += 1

        return self

    def applyMatrix4(self, m):
        i = 0
        l = self.count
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

    def set(self, value=undefined, offset=undefined, *_):
        if offset is undefined:
            offset = 0
        self.array.set(value, offset)

        return self

    def getComponent(self, index, component=undefined):
        value = at(self.array, index * self.itemSize + component)

        if self.normalized:
            value = self._denormalize(value)

        return value

    def setComponent(self, index, component, value=undefined):
        if self.normalized:
            value = self._normalize(value)

        self.array[index * self.itemSize + component] = value

        return self

    def getX(self, index):
        x = at(self.array, index * self.itemSize)

        if self.normalized:
            x = self._denormalize(x)

        return x

    def setX(self, index, x):
        if self.normalized:
            x = self._normalize(x)

        self.array[index * self.itemSize] = x

        return self

    def getY(self, index):
        y = at(self.array, index * self.itemSize + 1)

        if self.normalized:
            y = self._denormalize(y)

        return y

    def setY(self, index, y=undefined):
        if self.normalized:
            y = self._normalize(y)

        self.array[index * self.itemSize + 1] = y

        return self

    def getZ(self, index):
        z = at(self.array, index * self.itemSize + 2)

        if self.normalized:
            z = self._denormalize(z)

        return z

    def setZ(self, index, z):
        if self.normalized:
            z = self._normalize(z)

        self.array[index * self.itemSize + 2] = z

        return self

    def getW(self, index):
        w = at(self.array, index * self.itemSize + 3)

        if self.normalized:
            w = self._denormalize(w)

        return w

    def setXY(self, index=undefined, x=undefined, y=undefined):
        index *= self.itemSize

        if self.normalized:
            x = self._normalize(x)
            y = self._normalize(y)

        self.array[index + 0] = x
        self.array[index + 1] = y

        return self

    def setXYZ(self, index, x, y, z):
        index *= self.itemSize

        if self.normalized:
            x = self._normalize(x)
            y = self._normalize(y)
            z = self._normalize(z)

        self.array[index + 0] = x
        self.array[index + 1] = y
        self.array[index + 2] = z

        return self

    def setXYZW(self, index, x, y, z, w):
        index *= self.itemSize

        if self.normalized:
            x = self._normalize(x)
            y = self._normalize(y)
            z = self._normalize(z)
            w = self._normalize(w)

        self.array[index + 0] = x
        self.array[index + 1] = y
        self.array[index + 2] = z
        self.array[index + 3] = w

        return self

    def clone(self, *_):
        return type(self)(self.array, self.itemSize).copy(self)

    def toJSON(self, *_):
        data = Obj(itemSize=self.itemSize, type=type(self.array).__name__, array=list(self.array),
            normalized=self.normalized)

        data.name = self.name
        data.usage = self.usage
        data.gpuType = self.gpuType

        return data

    def dispose(self):
        self.dispatchEvent(Obj(type="dispose"))

    def _denormalize(self, value):
        scale = self._normalizationScale

        return max(div(value, scale), -1.0) if scale is not undefined else denormalize(value, self.array)

    def _normalize(self, value):
        scale = self._normalizationScale

        return iround(value * scale) if scale is not undefined else normalize(value, self.array)

class Uint16BufferAttribute(BufferAttribute):
    def __init__(self, array=undefined, itemSize=undefined, normalized=undefined):
        super().__init__(Uint16Array(array), itemSize, normalized)

class Uint32BufferAttribute(BufferAttribute):
    def __init__(self, array=undefined, itemSize=undefined, normalized=undefined):
        super().__init__(Uint32Array(array), itemSize, normalized)

class Float32BufferAttribute(BufferAttribute):
    def __init__(self, array=undefined, itemSize=undefined, normalized=undefined):
        super().__init__(Float32Array(array), itemSize, normalized)

