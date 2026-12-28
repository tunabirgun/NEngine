# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/math/MathUtils.js, shortened to the used part. Do not edit.
import math
from ...js import (Error, Float32Array, Int16Array, Int32Array, Int8Array, Obj, Uint16Array, Uint32Array, Uint8Array,
    Uint8ClampedArray, div, i32, imul, iround, is_integer, max_pair, min_pair, power, random, rem, text, u32, undefined)
from ..utils import warn

_lut = ["00", "01", "02", "03", "04", "05", "06", "07", "08", "09", "0a", "0b", "0c", "0d", "0e", "0f", "10", "11",
    "12", "13", "14", "15", "16", "17", "18", "19", "1a", "1b", "1c", "1d", "1e", "1f", "20", "21", "22", "23", "24",
    "25", "26", "27", "28", "29", "2a", "2b", "2c", "2d", "2e", "2f", "30", "31", "32", "33", "34", "35", "36", "37",
    "38", "39", "3a", "3b", "3c", "3d", "3e", "3f", "40", "41", "42", "43", "44", "45", "46", "47", "48", "49", "4a",
    "4b", "4c", "4d", "4e", "4f", "50", "51", "52", "53", "54", "55", "56", "57", "58", "59", "5a", "5b", "5c", "5d",
    "5e", "5f", "60", "61", "62", "63", "64", "65", "66", "67", "68", "69", "6a", "6b", "6c", "6d", "6e", "6f", "70",
    "71", "72", "73", "74", "75", "76", "77", "78", "79", "7a", "7b", "7c", "7d", "7e", "7f", "80", "81", "82", "83",
    "84", "85", "86", "87", "88", "89", "8a", "8b", "8c", "8d", "8e", "8f", "90", "91", "92", "93", "94", "95", "96",
    "97", "98", "99", "9a", "9b", "9c", "9d", "9e", "9f", "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9",
    "aa", "ab", "ac", "ad", "ae", "af", "b0", "b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9", "ba", "bb", "bc",
    "bd", "be", "bf", "c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "ca", "cb", "cc", "cd", "ce", "cf",
    "d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8", "d9", "da", "db", "dc", "dd", "de", "df", "e0", "e1", "e2",
    "e3", "e4", "e5", "e6", "e7", "e8", "e9", "ea", "eb", "ec", "ed", "ee", "ef", "f0", "f1", "f2", "f3", "f4", "f5",
    "f6", "f7", "f8", "f9", "fa", "fb", "fc", "fd", "fe", "ff"]

_seed = 1234567

DEG2RAD = math.pi / 180
RAD2DEG = 180 / math.pi

def generateUUID(*_):
    d0 = i32(random() * 4294967295.0)
    d1 = i32(random() * 4294967295.0)
    d2 = i32(random() * 4294967295.0)
    d3 = i32(random() * 4294967295.0)
    uuid = text(_lut[d0 & 0xFFFFFFFF & 0xff] + _lut[u32(i32(d0) >> 8) & 0xff] + _lut[u32(i32(d0) >> 16) & 0xff]
        + _lut[u32(i32(d0) >> 24) & 0xff]) + "-" + text(_lut[d1 & 0xFFFFFFFF & 0xff]) + text(_lut[u32(i32(d1) >> 8) & 0xff]) + "-" + text(_lut[i32(u32(i32(d1) >> 16) & 0x0f | 0x40)]) + text(_lut[u32(i32(d1) >> 24) & 0xff]) + "-" + text(_lut[i32(d2 & 0x3f | 0x80)]) + text(_lut[u32(i32(d2) >> 8) & 0xff]) + "-" + text(_lut[u32(i32(d2) >> 16) & 0xff]) + text(_lut[u32(i32(d2) >> 24) & 0xff]) + text(_lut[d3 & 0xFFFFFFFF & 0xff]) + text(_lut[u32(i32(d3) >> 8) & 0xff]) + text(_lut[u32(i32(d3) >> 16) & 0xff]) + text(_lut[u32(i32(d3) >> 24) & 0xff])

    return uuid.lower()

def clamp(value, min_=undefined, max_=undefined, *_):
    return max_pair(min_, min_pair(max_, value))

def euclideanModulo(n, m, *_):
    return rem(rem(n, m) + m, m)

def mapLinear(x=undefined, a1=undefined, a2=undefined, b1=undefined, b2=undefined, *_):
    return b1 + div((x - a1) * (b2 - b1), a2 - a1)

def inverseLerp(x=undefined, y=undefined, value=undefined, *_):
    if x != y:
        return div(value - x, y - x)
    else:
        return 0

def lerp(x=undefined, y=undefined, t=undefined, *_):
    return (1 - t) * x + t * y

def damp(x, y, lambda_=undefined, dt=undefined, *_):
    return lerp(x, y, 1 - math.exp(-lambda_ * dt))

def pingpong(x=undefined, length=undefined, *_):
    if length is undefined:
        length = 1
    return length - abs(euclideanModulo(x, length * 2) - length)

def smoothstep(x, min_=undefined, max_=undefined, *_):
    if x <= min_:
        return 0
    if x >= max_:
        return 1

    x = div(x - min_, max_ - min_)

    return x * x * (3 - 2 * x)

def smootherstep(x, min_, max_, *_):
    if x <= min_:
        return 0
    if x >= max_:
        return 1

    x = div(x - min_, max_ - min_)

    return x * x * x * (x * (x * 6 - 15) + 10)

def randInt(low=undefined, high=undefined, *_):
    return low + math.floor(random() * (high - low + 1))

def randFloat(low=undefined, high=undefined, *_):
    return low + random() * (high - low)

def randFloatSpread(range_=undefined, *_):
    return range_ * (0.5 - random())

def seededRandom(s=undefined, *_):
    global _seed
    if s is not undefined:
        _seed = s

    t = (_seed := _seed + 0x6D2B79F5)

    t = imul(u32(t) ^ u32(t) >> 15, u32(t) | 1)

    t = i32(u32(t) ^ u32(t + imul(u32(t) ^ u32(t) >> 7, u32(t) | 61)))

    return div(u32(t) ^ u32(t) >> 14, 4294967296)

def degToRad(degrees=undefined, *_):
    return degrees * DEG2RAD

def radToDeg(radians=undefined, *_):
    return radians * RAD2DEG

def isPowerOfTwo(value=undefined, *_):
    return value > 0 and is_integer(value) and power(2, iround(math.log2(value))) == value

def ceilPowerOfTwo(value=undefined, *_):
    return power(2, math.ceil(math.log(value) / math.log(2)))

def floorPowerOfTwo(value=undefined, *_):
    return power(2, math.floor(math.log(value) / math.log(2)))

def setQuaternionFromProperEuler(q=undefined, a=undefined, b=undefined, c=undefined, order=undefined, *_):
    cos = math.cos
    sin = math.sin

    c2 = cos(b / 2)
    s2 = sin(b / 2)

    c13 = cos((a + c) / 2)
    s13 = sin((a + c) / 2)

    c1_3 = cos((a - c) / 2)
    s1_3 = sin((a - c) / 2)

    c3_1 = cos((c - a) / 2)
    s3_1 = sin((c - a) / 2)

    if order == "XYX":
        q.set(c2 * s13, s2 * c1_3, s2 * s1_3, c2 * c13)
    elif order == "YZY":
        q.set(s2 * s1_3, c2 * s13, s2 * c1_3, c2 * c13)
    elif order == "ZXZ":
        q.set(s2 * c1_3, s2 * s1_3, c2 * s13, c2 * c13)
    elif order == "XZX":
        q.set(c2 * s13, s2 * s3_1, s2 * c3_1, c2 * c13)
    elif order == "YXY":
        q.set(s2 * c3_1, c2 * s13, s2 * s3_1, c2 * c13)
    elif order == "ZYZ":
        q.set(s2 * s3_1, s2 * c3_1, c2 * s13, c2 * c13)
    else:
        warn("MathUtils: .setQuaternionFromProperEuler() encountered an unknown order: " + text(order))

def getNormalizationScale(array, *_):
    case = type(array)
    if case == Uint32Array:
        return 4294967295.0
    elif case == Uint16Array:
        return 65535.0
    elif case == Uint8Array or case == Uint8ClampedArray:
        return 255.0
    elif case == Int32Array:
        return 2147483647.0
    elif case == Int16Array:
        return 32767.0
    elif case == Int8Array:
        return 127.0
    else:
        return undefined

def denormalize(value, array, *_):
    if type(array) == Float32Array:
        return value

    scale = getNormalizationScale(array)

    if scale is undefined:
        raise Error("THREE.MathUtils: Invalid component type.")

    return max_pair(div(value, scale), -1.0)

def normalize(value=undefined, array=undefined, *_):
    if type(array) == Float32Array:
        return value

    scale = getNormalizationScale(array)

    if scale is undefined:
        raise Error("THREE.MathUtils: Invalid component type.")

    return iround(value * scale)

MathUtils = Obj(DEG2RAD=DEG2RAD, RAD2DEG=RAD2DEG, generateUUID=generateUUID, clamp=clamp,
    euclideanModulo=euclideanModulo, mapLinear=mapLinear, inverseLerp=inverseLerp, lerp=lerp, damp=damp,
    pingpong=pingpong, smoothstep=smoothstep, smootherstep=smootherstep, randInt=randInt, randFloat=randFloat,
    randFloatSpread=randFloatSpread, seededRandom=seededRandom, degToRad=degToRad, radToDeg=radToDeg,
    isPowerOfTwo=isPowerOfTwo, ceilPowerOfTwo=ceilPowerOfTwo, floorPowerOfTwo=floorPowerOfTwo,
    setQuaternionFromProperEuler=setQuaternionFromProperEuler, normalize=normalize, denormalize=denormalize)
