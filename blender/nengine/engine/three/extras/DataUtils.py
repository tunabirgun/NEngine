# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/DataUtils.js, shortened to the used part. Do not edit.
from ...js import ArrayBuffer, Base, Float32Array, Obj, Uint32Array, i32, u32
from ..math.MathUtils import clamp
from ..utils import warn

def _generateTables():
    buffer = ArrayBuffer(4)
    floatView = Float32Array(buffer)
    uint32View = Uint32Array(buffer)

    baseTable = Uint32Array(512)
    shiftTable = Uint32Array(512)

    for i in range(256):
        e = i - 127

        if e < -27:
            baseTable[i] = 0x0000
            baseTable[i32(u32(i) | 0x100)] = 0x8000
            shiftTable[i] = 24
            shiftTable[i32(u32(i) | 0x100)] = 24
        elif e < -14:
            baseTable[i] = 0x0400 >> (-e - 14 & 31)
            baseTable[i32(u32(i) | 0x100)] = i32(u32(0x0400 >> (-e - 14 & 31)) | 0x8000)
            shiftTable[i] = -e - 1
            shiftTable[i32(u32(i) | 0x100)] = -e - 1
        elif e <= 15:
            baseTable[i] = i32(u32(e + 15) << 10 & 0xFFFFFFFF)
            baseTable[i32(u32(i) | 0x100)] = i32(u32(e + 15) << 10 & 0xFFFFFFFF | 0x8000)
            shiftTable[i] = 13
            shiftTable[i32(u32(i) | 0x100)] = 13
        elif e < 128:
            baseTable[i] = 0x7c00
            baseTable[i32(u32(i) | 0x100)] = 0xfc00
            shiftTable[i] = 24
            shiftTable[i32(u32(i) | 0x100)] = 24
        else:
            baseTable[i] = 0x7c00
            baseTable[i32(u32(i) | 0x100)] = 0xfc00
            shiftTable[i] = 13
            shiftTable[i32(u32(i) | 0x100)] = 13

    mantissaTable = Uint32Array(2048)
    exponentTable = Uint32Array(64)
    offsetTable = Uint32Array(64)

    for i in range(1, 1024):
        m = i32(u32(i) << 13 & 0xFFFFFFFF)
        e = 0

        while m & 0xFFFFFFFF & 0x00800000 == 0:
            m = i32((m & 0xFFFFFFFF) << 1 & 0xFFFFFFFF)
            e -= 0x00800000

        m = i32(m & u32(~i32(0x00800000)))
        e += 0x38800000

        mantissaTable[i] = i32(m | u32(e))

    for i in range(1024, 2048):
        mantissaTable[i] = 0x38000000 + i32(u32(i - 1024) << 13 & 0xFFFFFFFF)

    for i in range(1, 31):
        exponentTable[i] = i32(u32(i) << 23 & 0xFFFFFFFF)

    exponentTable[31] = 0x47800000
    exponentTable[32] = 0x80000000

    for i in range(33, 63):
        exponentTable[i] = 0x80000000 + i32(u32(i - 32) << 23 & 0xFFFFFFFF)

    exponentTable[63] = 0xc7800000

    for i in range(1, 64):
        if i != 32:
            offsetTable[i] = 1024

    return Obj(floatView=floatView, uint32View=uint32View, baseTable=baseTable, shiftTable=shiftTable,
        mantissaTable=mantissaTable, exponentTable=exponentTable, offsetTable=offsetTable)

_tables = _generateTables()

def toHalfFloat(val, *_):
    if abs(val) > 65504:
        warn("DataUtils.toHalfFloat(): Value out of range.")

    val = clamp(val, -65504, 65504)

    _tables.floatView[0] = val
    f = _tables.uint32View[0]
    e = u32(i32(f) >> 23) & 0x1ff
    return _tables.baseTable[e] + (i32(u32(f) & 0x007fffff) >> (_tables.shiftTable[e] & 31))

class DataUtils(Base):
    @staticmethod
    def toHalfFloat(val, *_):
        return toHalfFloat(val)

