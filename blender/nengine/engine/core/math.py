# SPDX-License-Identifier: MIT
# Translated from src/core/math.js. Do not edit.
"""NEngine Core Frame-Pure Math, Deterministic Hashing, FNV-1a Digests & OKLab Blending"""
import math
from ..js import (Float64Array, Obj, Uint8Array, at, char_code, div, freeze_data, i32, imul, irange, iround, length,
    max_pair, min_pair, number, rem, slice_of, take, text as js_text, to_string, truthy, u32, undefined)
from ..themes.index import linearToOklab, oklabToLinear, hexToLinear, linearToSrgbChannel

pi = math.pi
tau = math.pi * 2
sin = math.sin
cos = math.cos
DEG = math.pi / 180

def clamp(x, a=undefined, b=undefined):
    if a is undefined:
        a = 0
    if b is undefined:
        b = 1
    return max_pair(a, min_pair(b, x))

def lerp(a=undefined, b=undefined, t=undefined):
    return a + (b - a) * t

# Smoothstep window.
def ease(a, b=undefined, t=undefined):
    u = clamp(div(t - a, b - a))
    return u * u * (3 - 2 * u)

# Minimum-jerk step: zero velocity and acceleration at both ends.
def glide(a, b, t):
    u = clamp(div(t - a, b - a))
    return u * u * u * (10 - 15 * u + 6 * u * u)

# Plateau: ramps over [a, a + r], holds, ramps down over [b - r, b].
def held(a, b=undefined, r=undefined, t=undefined):
    return glide(a, a + r, t) * (1 - glide(b - r, b, t))

# Raised-cosine ease, zero slope at both ends.
def cosEase(u):
    return 0.5 - 0.5 * math.cos(pi * clamp(u))

# CSS cubic-bezier(x1, y1, x2, y2) evaluated at progress u.
def cubicBezier(u, item):
    x1, y1, x2, y2 = take(item, 4)
    x = clamp(u)
    if x <= 0 or x >= 1:
        return x
    def bez(t, p1, p2):
        m = 1 - t
        return 3 * m * m * t * p1 + 3 * m * t * t * p2 + t * t * t
    lo = 0
    hi = 1
    for i in range(40):
        mid = 0.5 * (lo + hi)
        if bez(mid, x1, x2) < x:
            lo = mid
        else:
            hi = mid
    return bez(0.5 * (lo + hi), y1, y2)

# Weighted editorial glide curve: cubic-bezier(0.45, 0, 0.15, 1).
WEIGHTED_GLIDE = freeze_data([0.45, 0.0, 0.15, 1.0])

def weightedGlide(frame, start, duration, curve=undefined):
    if curve is undefined:
        curve = WEIGHTED_GLIDE
    if not duration > 0:
        return 1 if frame >= start else 0
    return cubicBezier(div(frame - start, duration), curve)

def wrapAngle(rad):
    x = rem(rad + pi, tau)
    if x < 0:
        x += tau
    return x - pi

def lerpAngle(a, b, u):
    return a + wrapAngle(b - a) * u

# Deterministic integer lattice hash in [0, 1].
def hash2(x, y, seed=undefined):
    if seed is undefined:
        seed = 1729
    h = i32(x * 374761393.0 + y * 668265263.0 + seed * 1442695041.0)
    h = i32(i32(h ^ (h & 0xFFFFFFFF) >> 13) * 1274126177.0)
    return div(h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 16, 4294967295)

# Tileable smooth value noise on a freqX x freqY lattice, u and v in [0, 1].
def smoothNoise2(u, v, freqX, freqY, seed=undefined):
    if seed is undefined:
        seed = 1729
    fx = u * freqX
    fy = v * freqY
    x0 = math.floor(fx)
    y0 = math.floor(fy)
    tx = fx - x0
    ty = fy - y0
    sx = tx * tx * (3 - 2 * tx)
    sy = ty * ty * (3 - 2 * ty)
    def wx(i):
        return rem(rem(i, freqX) + freqX, freqX)
    def wy(j):
        return rem(rem(j, freqY) + freqY, freqY)
    n00 = hash2(wx(x0), wy(y0), seed)
    n10 = hash2(wx(x0 + 1), wy(y0), seed)
    n01 = hash2(wx(x0), wy(y0 + 1), seed)
    n11 = hash2(wx(x0 + 1), wy(y0 + 1), seed)
    return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy)

# Seed (string or number) plus salt to uint32.
def hashSeed(seed, salt=undefined, *_):
    if salt is undefined:
        salt = 0
    h = 2166136261 ^ u32(salt)
    text = seed if isinstance(seed, str) else js_text(iround((got if truthy(got := number(seed)) else 0) * 10007))
    for i in irange(length(text)):
        h = i32(h ^ u32(char_code(text, i)))
        h = (h & 0xFFFFFFFF) * 16777619 & 0xFFFFFFFF
    h = u32(h + 0x9e3779b9)
    h = (h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 16) * 0x85ebca6b & 0xFFFFFFFF
    h = (h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 13) * 0xc2b2ae35 & 0xFFFFFFFF
    return h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 16

def hash01(seed, salt=undefined):
    if salt is undefined:
        salt = 0
    return div(hashSeed(seed, salt), 4294967296)

# Numerical Recipes LCG; seed 1729 drives deterministic shuffled seek verification.
def lcg(seed=undefined):
    if seed is undefined:
        seed = 1729
    state = u32(seed)
    def fn(*_):
        nonlocal state
        state = u32(imul(state, 1664525) + 1013904223)
        return div(state, 4294967296)
    return fn

def shuffled(items, seed=1729):
    out = slice_of(items)
    next_ = lcg(seed)
    for i in range(len(out) - 1, 0, -1):
        j = math.floor(next_() * (i + 1))
        tmp = out[i]
        out[i] = out[j]
        out[j] = tmp
    return out

def createDigest():
    """Streaming 64-bit FNV-1a over the IEEE-754 bytes of every mixed float64
    (offset basis 0xcbf29ce484222325, prime 0x100000001b3).

    The 64-bit state lives in two uint32 halves; -0 is folded onto +0 and
    nothing else is rounded, so equal digests mean bit-identical state.
    """
    hi = 0xcbf29ce4
    lo = 0x84222325
    f64 = Float64Array(1)
    bytes = Uint8Array(f64.buffer)

    def step(byte, *_):
        nonlocal lo, hi
        lo = lo ^ u32(byte)
        t0 = (lo & 0xffff) * 0x1b3
        t1 = (lo >> 16) * 0x1b3 + (u32(t0) >> 16)
        hi = u32(imul(hi, 0x1b3) + (u32(t1) >> 16) + (lo << 8 & 0xFFFFFFFF))
        lo = (u32(t1) & 0xffff) << 16 & 0xFFFFFFFF | u32(t0) & 0xffff

    def reset(*_):
        nonlocal hi, lo
        hi = 0xcbf29ce4
        lo = 0x84222325
    def mix(value, *_):
        f64[0] = 0 if value == 0 else value
        for i in range(8):
            step(bytes[i])
    def mixArray(arr, stride=undefined, *_):
        if stride is undefined:
            stride = 1
        i = 0
        while i < length(arr):
            f64[0] = 0 if at(arr, i) == 0 else arr[i]
            for b in range(8):
                step(bytes[b])
            i += stride
    def mixBytes(text, *_):
        s = js_text(text)
        for i in range(len(s)):
            step(u32(char_code(s, i)) & 0xff)
    return Obj(reset=reset, mix=mix, mixArray=mixArray, mixBytes=mixBytes, parts=lambda *_: [hi, lo],
        hex=lambda *_: to_string(hi, 16).rjust(8, "0") + to_string(lo, 16).rjust(8, "0"))

# Linear-RGB triples blended through OKLab so crossfades preserve perceived luminance and hue.
def mixOklab(a, b, t):
    if t <= 0:
        return a
    if t >= 1:
        return b
    A = linearToOklab(a)
    B = linearToOklab(b)
    out = oklabToLinear([lerp(A[0], B[0], t), lerp(A[1], B[1], t), lerp(A[2], B[2], t)])
    return [max_pair(0, out[0]), max_pair(0, out[1]), max_pair(0, out[2])]

def linearToSrgb8(rgb):
    return [iround(clamp(linearToSrgbChannel(rgb[0])) * 255), iround(clamp(linearToSrgbChannel(rgb[1])) * 255),
        iround(clamp(linearToSrgbChannel(rgb[2])) * 255)]

