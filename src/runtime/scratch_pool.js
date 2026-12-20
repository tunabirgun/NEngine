/**
 * NEngine Zero-GC Typed-Array Ring Buffers & Reusable Scratch Math Pool
 *
 * Keeps per-frame kinematics, IK, spatial validation, and scene evaluation
 * loops allocation-free so long 60 fps captures and multi-thousand-frame audits
 * avoid V8 scavenger and major-GC stalls.
 */

// ---------------------------------------------------------------------------
// Pre-Allocated Typed-Array Ring Buffers (Float32 / Float64)
// ---------------------------------------------------------------------------

export class TypedArrayRingBuffer {
  constructor(ArrayCtor, slots = 64, stride = 3) {
    if (ArrayCtor !== Float32Array && ArrayCtor !== Float64Array) {
      throw new TypeError('TypedArrayRingBuffer supports Float32Array or Float64Array');
    }
    const count = Math.max(1, Math.floor(slots));
    const width = Math.max(1, Math.floor(stride));

    this._backing = new ArrayCtor(count * width);
    this._slots = new Array(count);
    for (let i = 0; i < count; i++) {
      this._slots[i] = this._backing.subarray(i * width, (i + 1) * width);
    }
    this._capacity = count;
    this._stride = width;
    this._cursor = 0;
    this._highWater = 0;
  }

  get capacity() {
    return this._capacity;
  }

  get stride() {
    return this._stride;
  }

  get cursor() {
    return this._cursor;
  }

  get highWater() {
    return this._highWater;
  }

  get backing() {
    return this._backing;
  }

  acquire(zero = false) {
    const idx = this._cursor % this._capacity;
    this._cursor++;
    if (this._cursor > this._highWater) {
      this._highWater = this._cursor;
    }
    const view = this._slots[idx];
    if (zero) view.fill(0);
    return view;
  }

  mark() {
    return this._cursor;
  }

  restore(savedCursor) {
    this._cursor = savedCursor;
  }

  reset() {
    this._cursor = 0;
  }
}

export function createFloat32Ring(slots = 64, stride = 3) {
  return new TypedArrayRingBuffer(Float32Array, slots, stride);
}

export function createFloat64Ring(slots = 64, stride = 3) {
  return new TypedArrayRingBuffer(Float64Array, slots, stride);
}

// ---------------------------------------------------------------------------
// Lightweight Three.js-Compatible Fallback Math Primitives (Zero Hard Dep)
// ---------------------------------------------------------------------------

export class ScratchVec3 {
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  set(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }

  copy(v) {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }

  add(v) {
    this.x += v.x;
    this.y += v.y;
    this.z += v.z;
    return this;
  }

  sub(v) {
    this.x -= v.x;
    this.y -= v.y;
    this.z -= v.z;
    return this;
  }

  addScaledVector(v, s) {
    this.x += v.x * s;
    this.y += v.y * s;
    this.z += v.z * s;
    return this;
  }

  multiplyScalar(s) {
    this.x *= s;
    this.y *= s;
    this.z *= s;
    return this;
  }

  dot(v) {
    return this.x * v.x + this.y * v.y + this.z * v.z;
  }

  crossVectors(a, b) {
    const ax = a.x, ay = a.y, az = a.z;
    const bx = b.x, by = b.y, bz = b.z;
    this.x = ay * bz - az * by;
    this.y = az * bx - ax * bz;
    this.z = ax * by - ay * bx;
    return this;
  }

  lengthSq() {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  }

  length() {
    return Math.hypot(this.x, this.y, this.z);
  }

  normalize() {
    const len = this.length();
    if (len > 0) this.multiplyScalar(1 / len);
    return this;
  }

  lerp(v, alpha) {
    this.x += (v.x - this.x) * alpha;
    this.y += (v.y - this.y) * alpha;
    this.z += (v.z - this.z) * alpha;
    return this;
  }

  toArray(out, offset = 0) {
    out[offset] = this.x;
    out[offset + 1] = this.y;
    out[offset + 2] = this.z;
    return out;
  }
}

export class ScratchQuat {
  constructor(x = 0, y = 0, z = 0, w = 1) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
  }

  set(x, y, z, w) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    return this;
  }

  identity() {
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.w = 1;
    return this;
  }

  copy(q) {
    this.x = q.x;
    this.y = q.y;
    this.z = q.z;
    this.w = q.w;
    return this;
  }

  normalize() {
    const len = Math.hypot(this.x, this.y, this.z, this.w);
    if (len === 0) return this.identity();
    const inv = 1 / len;
    this.x *= inv;
    this.y *= inv;
    this.z *= inv;
    this.w *= inv;
    return this;
  }

  multiplyQuaternions(a, b) {
    const qax = a.x, qay = a.y, qaz = a.z, qaw = a.w;
    const qbx = b.x, qby = b.y, qbz = b.z, qbw = b.w;
    this.x = qax * qbw + qaw * qbx + qay * qbz - qaz * qby;
    this.y = qay * qbw + qaw * qby + qaz * qbx - qax * qbz;
    this.z = qaz * qbw + qaw * qbz + qax * qby - qay * qbx;
    this.w = qaw * qbw - qax * qbx - qay * qby - qaz * qbz;
    return this;
  }
}

export class ScratchMat4 {
  constructor() {
    this.elements = new Float32Array(16);
    this.identity();
  }

  identity() {
    const e = this.elements;
    e[0] = 1; e[4] = 0; e[8] = 0;  e[12] = 0;
    e[1] = 0; e[5] = 1; e[9] = 0;  e[13] = 0;
    e[2] = 0; e[6] = 0; e[10] = 1; e[14] = 0;
    e[3] = 0; e[7] = 0; e[11] = 0; e[15] = 1;
    return this;
  }

  copy(m) {
    this.elements.set(m.elements);
    return this;
  }

  set(
    n11, n12, n13, n14,
    n21, n22, n23, n24,
    n31, n32, n33, n34,
    n41, n42, n43, n44,
  ) {
    const e = this.elements;
    e[0] = n11; e[4] = n12; e[8] = n13;  e[12] = n14;
    e[1] = n21; e[5] = n22; e[9] = n23;  e[13] = n24;
    e[2] = n31; e[6] = n32; e[10] = n33; e[14] = n34;
    e[3] = n41; e[7] = n42; e[11] = n43; e[15] = n44;
    return this;
  }
}

// ---------------------------------------------------------------------------
// Scoped Zero-GC Scratch Pool Factory (Works With or Without Three.js)
// ---------------------------------------------------------------------------

export function createScratchPool({
  THREE = null,
  vec3Count = 32,
  quatCount = 16,
  mat4Count = 16,
  f32Slots = 64,
  f32Stride = 3,
  f64Slots = 64,
  f64Stride = 3,
  throwOnOverflow = true,
} = {}) {
  const Vec3Ctor = THREE?.Vector3 ?? ScratchVec3;
  const QuatCtor = THREE?.Quaternion ?? ScratchQuat;
  const Mat4Ctor = THREE?.Matrix4 ?? ScratchMat4;

  const vCount = Math.max(1, Math.floor(vec3Count));
  const qCount = Math.max(1, Math.floor(quatCount));
  const mCount = Math.max(1, Math.floor(mat4Count));

  const vec3s = Array.from({ length: vCount }, () => new Vec3Ctor());
  const quats = Array.from({ length: qCount }, () => new QuatCtor());
  const mat4s = Array.from({ length: mCount }, () => new Mat4Ctor());

  const f32Ring = createFloat32Ring(f32Slots, f32Stride);
  const f64Ring = createFloat64Ring(f64Slots, f64Stride);

  let vCursor = 0;
  let qCursor = 0;
  let mCursor = 0;
  let vHighWater = 0;
  let qHighWater = 0;
  let mHighWater = 0;

  function acquireVec3(x = 0, y = 0, z = 0) {
    if (throwOnOverflow && vCursor >= vCount) {
      throw new RangeError(`ScratchPool vec3 capacity exceeded (${vCount})`);
    }
    const v = vec3s[vCursor % vCount];
    vCursor++;
    if (vCursor > vHighWater) vHighWater = vCursor;
    return v.set(x, y, z);
  }

  function acquireQuat(x = 0, y = 0, z = 0, w = 1) {
    if (throwOnOverflow && qCursor >= qCount) {
      throw new RangeError(`ScratchPool quat capacity exceeded (${qCount})`);
    }
    const q = quats[qCursor % qCount];
    qCursor++;
    if (qCursor > qHighWater) qHighWater = qCursor;
    return q.set(x, y, z, w);
  }

  function acquireMat4() {
    if (throwOnOverflow && mCursor >= mCount) {
      throw new RangeError(`ScratchPool mat4 capacity exceeded (${mCount})`);
    }
    const m = mat4s[mCursor % mCount];
    mCursor++;
    if (mCursor > mHighWater) mHighWater = mCursor;
    return m.identity();
  }

  function acquireF32(zero = false) {
    return f32Ring.acquire(zero);
  }

  function acquireF64(zero = false) {
    return f64Ring.acquire(zero);
  }

  function reset() {
    vCursor = 0;
    qCursor = 0;
    mCursor = 0;
    f32Ring.reset();
    f64Ring.reset();
  }

  function withScope(fn) {
    const sv = vCursor;
    const sq = qCursor;
    const sm = mCursor;
    const sf32 = f32Ring.mark();
    const sf64 = f64Ring.mark();
    try {
      return fn(pool);
    } finally {
      vCursor = sv;
      qCursor = sq;
      mCursor = sm;
      f32Ring.restore(sf32);
      f64Ring.restore(sf64);
    }
  }

  function stats() {
    return {
      usesThree: Boolean(THREE),
      vec3: { used: vCursor, capacity: vCount, highWater: vHighWater },
      quat: { used: qCursor, capacity: qCount, highWater: qHighWater },
      mat4: { used: mCursor, capacity: mCount, highWater: mHighWater },
      f32: { used: f32Ring.cursor, capacity: f32Ring.capacity, stride: f32Ring.stride, highWater: f32Ring.highWater },
      f64: { used: f64Ring.cursor, capacity: f64Ring.capacity, stride: f64Ring.stride, highWater: f64Ring.highWater },
    };
  }

  const pool = {
    acquireVec3,
    acquireQuat,
    acquireMat4,
    acquireF32,
    acquireF64,
    f32Ring,
    f64Ring,
    beginFrame: reset,
    reset,
    withScope,
    stats,
  };

  return pool;
}

export function createThreeScratchPool(THREE, options = {}) {
  if (!THREE || !THREE.Vector3 || !THREE.Quaternion || !THREE.Matrix4) {
    throw new TypeError('createThreeScratchPool requires a Three.js namespace with Vector3, Quaternion, and Matrix4');
  }
  return createScratchPool({ ...options, THREE });
}
