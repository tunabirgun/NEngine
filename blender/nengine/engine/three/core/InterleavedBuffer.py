# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/core/InterleavedBuffer.js, shortened to the used part. Do not edit.
from ...js import Base, Obj, Uint32Array, at, div, length, set_length, slice_of, text, undefined
from ..math.MathUtils import generateUUID
from ..constants import StaticDrawUsage

def getArrayKey(array):
    if array.buffer._uuid is undefined:
        array.buffer._uuid = generateUUID()

    if array.byteOffset == 0 and array.byteLength == array.buffer.byteLength:
        return array.buffer._uuid

    return text(array.buffer._uuid) + ":" + text(array.byteOffset) + ":" + text(array.byteLength)

class InterleavedBuffer(Base):
    def __init__(self, array, stride):
        self.isInterleavedBuffer = True

        self.array = array

        self.stride = stride

        self.count = div(length(array), stride) if array is not undefined else 0

        self.usage = StaticDrawUsage

        self.updateRanges = []

        self.version = 0

        self.uuid = generateUUID()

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
        self.array = type(source.array)(source.array)
        self.count = source.count
        self.stride = source.stride
        self.usage = source.usage

        return self

    def set(self, value=undefined, offset=undefined, *_):
        if offset is undefined:
            offset = 0
        self.array.set(value, offset)

        return self

    def clone(self, data=undefined):
        if data.arrayBuffers is undefined:
            data.arrayBuffers = Obj()

        key = getArrayKey(self.array)

        if at(data.arrayBuffers, key) is undefined:
            data.arrayBuffers[key] = slice_of(self.array, 0).buffer

        array = type(self.array)(data.arrayBuffers[key])

        ib = type(self)(array, self.stride)
        ib.setUsage(self.usage)

        return ib

    def toJSON(self, data=undefined, *_):
        if data.arrayBuffers is undefined:
            data.arrayBuffers = Obj()

        key = getArrayKey(self.array)

        if at(data.arrayBuffers, key) is undefined:
            data.arrayBuffers[key] = list(Uint32Array(slice_of(self.array, 0).buffer))

        json = Obj(uuid=self.uuid, buffer=key, type=type(self.array).__name__, stride=self.stride)

        json.usage = self.usage

        return json

