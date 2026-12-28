# SPDX-License-Identifier: MIT
# Translated from src/runtime/scratch_pool.js. Do not edit.
"""NEngine Zero-GC Typed-Array Ring Buffers & Reusable Scratch Math Pool

Keeps per-frame kinematics, IK, spatial validation, and scene evaluation
loops allocation-free so long 60 fps captures and multi-thousand-frame audits
avoid V8 scavenger and major-GC stalls.
"""
import math
from ..js import (Base, Float32Array, Float64Array, JsTypeError, Obj, RangeError, default, div, fields, fill, get,
    merge, rem, undefined)
# ---------------------------------------------------------------------------
# Pre-Allocated Typed-Array Ring Buffers (Float32 / Float64)
# ---------------------------------------------------------------------------
class TypedArrayRingBuffer(Base):
    def __init__(self, ArrayCtor, slots=undefined, stride=undefined):
        if slots is undefined:
            slots = 64
        if stride is undefined:
            stride = 3
        if ArrayCtor != Float32Array and ArrayCtor != Float64Array:
            raise JsTypeError("TypedArrayRingBuffer supports Float32Array or Float64Array")
        count = max(1, math.floor(slots))
        width = max(1, math.floor(stride))

        self._backing = ArrayCtor(count * width)
        self._slots = [undefined] * count
        for i in range(count):
            self._slots[i] = memoryview(self._backing)[i * width:(i + 1) * width]
        self._capacity = count
        self._stride = width
        self._cursor = 0
        self._highWater = 0

    @property
    def capacity(self):
        return self._capacity

    @property
    def stride(self):
        return self._stride

    @property
    def cursor(self):
        return self._cursor

    @property
    def highWater(self):
        return self._highWater

    @property
    def backing(self):
        return self._backing

    def acquire(self, zero=undefined):
        if zero is undefined:
            zero = False
        idx = rem(self._cursor, self._capacity)
        self._cursor += 1
        if self._cursor > self._highWater:
            self._highWater = self._cursor
        view = self._slots[idx]
        if zero:
            fill(view, 0)
        return view

    def mark(self, *_):
        return self._cursor

    def restore(self, savedCursor=undefined):
        self._cursor = savedCursor

    def reset(self):
        self._cursor = 0

def createFloat32Ring(slots=64, stride=3):
    return TypedArrayRingBuffer(Float32Array, slots, stride)

def createFloat64Ring(slots=64, stride=3):
    return TypedArrayRingBuffer(Float64Array, slots, stride)

# ---------------------------------------------------------------------------
# Lightweight Three.js-Compatible Fallback Math Primitives (Zero Hard Dep)
# ---------------------------------------------------------------------------
class ScratchVec3(Base):
    def __init__(self, x=undefined, y=undefined, z=undefined):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        self.x = x
        self.y = y
        self.z = z

    def set(self, x=undefined, y=undefined, z=undefined, *_):
        self.x = x
        self.y = y
        self.z = z
        return self

    def copy(self, v, *_):
        self.x = v.x
        self.y = v.y
        self.z = v.z
        return self

    def add(self, v=undefined, *_):
        self.x += v.x
        self.y += v.y
        self.z += v.z
        return self

    def sub(self, v, *_):
        self.x -= v.x
        self.y -= v.y
        self.z -= v.z
        return self

    def addScaledVector(self, v, s):
        self.x += v.x * s
        self.y += v.y * s
        self.z += v.z * s
        return self

    def multiplyScalar(self, s):
        self.x *= s
        self.y *= s
        self.z *= s
        return self

    def dot(self, v, *_):
        return self.x * v.x + self.y * v.y + self.z * v.z

    def crossVectors(self, a, b):
        ax = a.x
        ay = a.y
        az = a.z
        bx = b.x
        by = b.y
        bz = b.z
        self.x = ay * bz - az * by
        self.y = az * bx - ax * bz
        self.z = ax * by - ay * bx
        return self

    def lengthSq(self):
        return self.x * self.x + self.y * self.y + self.z * self.z

    def length(self):
        return math.hypot(self.x, self.y, self.z)

    def normalize(self, *_):
        len_ = self.length()
        if len_ > 0:
            self.multiplyScalar(1 / len_)
        return self

    def lerp(self, v=undefined, alpha=undefined, *_):
        self.x += (v.x - self.x) * alpha
        self.y += (v.y - self.y) * alpha
        self.z += (v.z - self.z) * alpha
        return self

    def toArray(self, out=undefined, offset=undefined):
        if offset is undefined:
            offset = 0
        out[offset] = self.x
        out[offset + 1] = self.y
        out[offset + 2] = self.z
        return out

class ScratchQuat(Base):
    def __init__(self, x=undefined, y=undefined, z=undefined, w=undefined):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if w is undefined:
            w = 1
        self.x = x
        self.y = y
        self.z = z
        self.w = w

    def set(self, x=undefined, y=undefined, z=undefined, w=undefined, *_):
        self.x = x
        self.y = y
        self.z = z
        self.w = w
        return self

    def identity(self):
        self.x = 0
        self.y = 0
        self.z = 0
        self.w = 1
        return self

    def copy(self, q, *_):
        self.x = q.x
        self.y = q.y
        self.z = q.z
        self.w = q.w
        return self

    def normalize(self, *_):
        len_ = math.hypot(self.x, self.y, self.z, self.w)
        if len_ == 0:
            return self.identity()
        inv = div(1, len_)
        self.x *= inv
        self.y *= inv
        self.z *= inv
        self.w *= inv
        return self

    def multiplyQuaternions(self, a, b):
        qax = a.x
        qay = a.y
        qaz = a.z
        qaw = a.w
        qbx = b.x
        qby = b.y
        qbz = b.z
        qbw = b.w
        self.x = qax * qbw + qaw * qbx + qay * qbz - qaz * qby
        self.y = qay * qbw + qaw * qby + qaz * qbx - qax * qbz
        self.z = qaz * qbw + qaw * qbz + qax * qby - qay * qbx
        self.w = qaw * qbw - qax * qbx - qay * qby - qaz * qbz
        return self

class ScratchMat4(Base):
    def __init__(self):
        self.elements = Float32Array(16)
        self.identity()

    def identity(self):
        e = self.elements
        e[0] = 1
        e[4] = 0
        e[8] = 0
        e[12] = 0
        e[1] = 0
        e[5] = 1
        e[9] = 0
        e[13] = 0
        e[2] = 0
        e[6] = 0
        e[10] = 1
        e[14] = 0
        e[3] = 0
        e[7] = 0
        e[11] = 0
        e[15] = 1
        return self

    def copy(self, m, *_):
        self.elements.set(m.elements)
        return self

    def set(self, n11=undefined, n12=undefined, n13=undefined, n14=undefined, n21=undefined, n22=undefined,
            n23=undefined, n24=undefined, n31=undefined, n32=undefined, n33=undefined, n34=undefined, n41=undefined,
            n42=undefined, n43=undefined, n44=undefined):
        e = self.elements
        e[0] = n11
        e[4] = n12
        e[8] = n13
        e[12] = n14
        e[1] = n21
        e[5] = n22
        e[9] = n23
        e[13] = n24
        e[2] = n31
        e[6] = n32
        e[10] = n33
        e[14] = n34
        e[3] = n41
        e[7] = n42
        e[11] = n43
        e[15] = n44
        return self

# ---------------------------------------------------------------------------
# Scoped Zero-GC Scratch Pool Factory (Works With or Without Three.js)
# ---------------------------------------------------------------------------
def createScratchPool(opts=undefined):
    THREE, vec3Count, quatCount, mat4Count, f32Slots, f32Stride, f64Slots, f64Stride, throwOnOverflow = fields(opts,
        THREE=None, vec3Count=32, quatCount=16, mat4Count=16, f32Slots=64, f32Stride=3, f64Slots=64, f64Stride=3,
        throwOnOverflow=True)
    Vec3Ctor = default(get(THREE, "Vector3"), ScratchVec3)
    QuatCtor = default(get(THREE, "Quaternion"), ScratchQuat)
    Mat4Ctor = default(get(THREE, "Matrix4"), ScratchMat4)

    vCount = max(1, math.floor(vec3Count))
    qCount = max(1, math.floor(quatCount))
    mCount = max(1, math.floor(mat4Count))

    vec3s = [Vec3Ctor() for _ in range(vCount)]
    quats = [QuatCtor() for _ in range(qCount)]
    mat4s = [Mat4Ctor() for _ in range(mCount)]

    f32Ring = createFloat32Ring(f32Slots, f32Stride)
    f64Ring = createFloat64Ring(f64Slots, f64Stride)

    vCursor = 0
    qCursor = 0
    mCursor = 0
    vHighWater = 0
    qHighWater = 0
    mHighWater = 0

    def acquireVec3(x=undefined, y=undefined, z=undefined, *_):
        nonlocal vCursor, vHighWater
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if throwOnOverflow and vCursor >= vCount:
            raise RangeError(f"ScratchPool vec3 capacity exceeded ({vCount})")
        v = vec3s[rem(vCursor, vCount)]
        vCursor += 1
        if vCursor > vHighWater:
            vHighWater = vCursor
        return v.set(x, y, z)

    def acquireQuat(x=undefined, y=undefined, z=undefined, w=undefined, *_):
        nonlocal qCursor, qHighWater
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if w is undefined:
            w = 1
        if throwOnOverflow and qCursor >= qCount:
            raise RangeError(f"ScratchPool quat capacity exceeded ({qCount})")
        q = quats[rem(qCursor, qCount)]
        qCursor += 1
        if qCursor > qHighWater:
            qHighWater = qCursor
        return q.set(x, y, z, w)

    def acquireMat4(*_):
        nonlocal mCursor, mHighWater
        if throwOnOverflow and mCursor >= mCount:
            raise RangeError(f"ScratchPool mat4 capacity exceeded ({mCount})")
        m = mat4s[rem(mCursor, mCount)]
        mCursor += 1
        if mCursor > mHighWater:
            mHighWater = mCursor
        return m.identity()

    def acquireF32(zero=undefined, *_):
        if zero is undefined:
            zero = False
        return f32Ring.acquire(zero)

    def acquireF64(zero=undefined, *_):
        if zero is undefined:
            zero = False
        return f64Ring.acquire(zero)

    def reset(*_):
        nonlocal vCursor, qCursor, mCursor
        vCursor = 0
        qCursor = 0
        mCursor = 0
        f32Ring.reset()
        f64Ring.reset()

    def withScope(fn=undefined, *_):
        nonlocal vCursor, qCursor, mCursor
        sv = vCursor
        sq = qCursor
        sm = mCursor
        sf32 = f32Ring.mark()
        sf64 = f64Ring.mark()
        try:
            return fn(pool)
        finally:
            vCursor = sv
            qCursor = sq
            mCursor = sm
            f32Ring.restore(sf32)
            f64Ring.restore(sf64)

    def stats(*_):
        return Obj(usesThree=bool(THREE), vec3=Obj(used=vCursor, capacity=vCount, highWater=vHighWater),
            quat=Obj(used=qCursor, capacity=qCount, highWater=qHighWater), mat4=Obj(used=mCursor, capacity=mCount,
            highWater=mHighWater), f32=Obj(used=f32Ring.cursor, capacity=f32Ring.capacity, stride=f32Ring.stride,
            highWater=f32Ring.highWater), f64=Obj(used=f64Ring.cursor, capacity=f64Ring.capacity, stride=f64Ring.stride,
            highWater=f64Ring.highWater))

    pool = Obj(acquireVec3=acquireVec3, acquireQuat=acquireQuat, acquireMat4=acquireMat4, acquireF32=acquireF32,
        acquireF64=acquireF64, f32Ring=f32Ring, f64Ring=f64Ring, beginFrame=reset, reset=reset, withScope=withScope,
        stats=stats)

    return pool

def createThreeScratchPool(THREE, options=undefined):
    if options is undefined:
        options = Obj()
    if not THREE or not THREE.Vector3 or not THREE.Quaternion or not THREE.Matrix4:
        raise JsTypeError("createThreeScratchPool requires a Three.js namespace with Vector3, Quaternion, and Matrix4")
    return createScratchPool(merge(options, THREE=THREE))

