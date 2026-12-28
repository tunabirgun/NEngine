# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/core/Interpolations.js, shortened to the used part. Do not edit.
def CatmullRom(t, p0, p1, p2, p3, *_):
    v0 = (p2 - p0) * 0.5
    v1 = (p3 - p1) * 0.5
    t2 = t * t
    t3 = t * t2
    return (2 * p1 - 2 * p2 + v0 + v1) * t3 + (-3 * p1 + 3 * p2 - 2 * v0 - v1) * t2 + v0 * t + p1

def QuadraticBezierP0(t, p):
    k = 1 - t
    return k * k * p

def QuadraticBezierP1(t, p):
    return 2 * (1 - t) * t * p

def QuadraticBezierP2(t, p):
    return t * t * p

def QuadraticBezier(t, p0, p1, p2, *_):
    return QuadraticBezierP0(t, p0) + QuadraticBezierP1(t, p1) + QuadraticBezierP2(t, p2)

def CubicBezierP0(t, p):
    k = 1 - t
    return k * k * k * p

def CubicBezierP1(t, p):
    k = 1 - t
    return 3 * k * k * t * p

def CubicBezierP2(t, p):
    return 3 * (1 - t) * t * t * p

def CubicBezierP3(t, p):
    return t * t * t * p

def CubicBezier(t, p0, p1, p2, p3, *_):
    return CubicBezierP0(t, p0) + CubicBezierP1(t, p1) + CubicBezierP2(t, p2) + CubicBezierP3(t, p3)

