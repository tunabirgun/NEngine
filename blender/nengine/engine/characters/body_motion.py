# SPDX-License-Identifier: MIT
# Translated from src/characters/body_motion.js. Do not edit.
import math
from ..js import Obj, RangeError, div, every, fields, irange, is_finite, is_integer, text, undefined
from ..core.three import Vector3
from .figures import RIG

X = Vector3(1, 0, 0)
DIGITS = ["thumb", "index", "middle", "ring", "little"]

def frame(position, x=undefined, y=undefined, z=undefined):
    return [x.x, y.x, z.x, position.x, x.y, y.y, z.y, position.y, x.z, y.z, z.z, position.z, 0, 0, 0, 1]

def place(node=undefined, scale=undefined, *_):
    e = node.matrixWorld.elements
    if not every(e, is_finite):
        raise RangeError("nonfinite world matrix")
    p = Vector3(div(e[12], scale), div(e[13], scale), div(e[14], scale))
    x = Vector3(e[0], e[1], e[2])
    y = Vector3(e[4], e[5], e[6])
    z = Vector3(e[8], e[9], e[10])
    if not all(is_finite(n) and n > 0 for n in [x.length(), y.length(), z.length()]):
        raise RangeError("degenerate world matrix")
    x.normalize()
    y.normalize()
    z.normalize()
    if abs(x.dot(y)) > 1e-6 or abs(x.dot(z)) > 1e-6 or abs(y.dot(z)) > 1e-6 or x.clone().cross(y).dot(z) < 1 - 1e-6:
        raise RangeError("world matrix must have a rigid rotation")
    result = frame(p, x, y, z)
    if not every(result, is_finite):
        raise RangeError("nonfinite joint matrix")
    return result

def point(node, scale=undefined, *_):
    e = node.matrixWorld.elements
    return Vector3(div(e[12], scale), div(e[13], scale), div(e[14], scale))

def along(position, direction=undefined, axis=undefined):
    if not is_finite(direction.length()) or direction.length() < 1e-12:
        raise RangeError("degenerate limb")
    y = direction.clone().normalize()
    x = axis.clone().addScaledVector(y, -axis.dot(y))
    if x.length() < 1e-8:
        x.copy(X).addScaledVector(y, -y.x)
    if x.length() < 1e-8:
        raise RangeError("degenerate limb frame")
    x.normalize()
    return frame(position, x, y, x.clone().cross(y))

def limb(out, side, chain, upper, lower, scale):
    base = point(chain.start, scale)
    mid = point(chain.joint, scale)
    tip = point(chain.end, scale)
    a = mid.clone().sub(base)
    b = tip.clone().sub(mid)
    axis = a.clone().cross(b) if upper == "thigh" else b.clone().cross(a)
    n = axis.length()
    if upper != "thigh":
        size = a.length() * b.length()
        sin = n / max(size, 1e-12)
        if sin < 0.85:
            u = max(0, min(1, sin / 0.85))
            axis.addScaledVector(X, (1 - u * u * (3 - 2 * u)) * 0.85 * size)
            n = axis.length()
    if n < 1e-8:
        axis.copy(X)
    else:
        axis.divideScalar(n)
    out[upper + side] = along(base, a, axis)
    out[lower + side] = along(mid, b, axis)

def fingers(out, hand, side, scale=undefined):
    src = hand.frame
    points, dirs, pads = src.points, src.dirs, src.pads
    world = hand.root.matrixWorld
    def read(a=undefined, i=undefined, *_):
        return Vector3(-hand.side * a[i], a[i + 1], a[i + 2])
    for i in range(15):
        digit = math.floor(i / 3)
        p = read(points, (i + digit) * 3).applyMatrix4(world).divideScalar(scale)
        y = read(pads, i * 3).negate().transformDirection(world)
        z = read(dirs, i * 3).transformDirection(world)
        x = y.clone().cross(z).normalize()
        if not is_finite(p.lengthSq()) or not x.lengthSq() > 0:
            raise RangeError("Invalid finger frame")
        out[f"hand{text(side)}_{text(DIGITS[digit])}{i % 3 + 1}"] = frame(p, x, z.clone().cross(x), z)

def sampleBodyMotion(figure, evaluate, opts=undefined):
    """Sample world-space body joints in row-major, Y-up matrices for a 1.72 m body."""
    fps, frames = fields(opts, fps=30, frames=undefined)
    if not is_finite(fps) or fps <= 0 or not is_integer(frames) or frames < 1 or not callable(evaluate) or not figure or not is_finite(figure.scale) or figure.scale <= 0:
        raise RangeError("expected a figure, evaluator, positive fps and positive integer frames")
    scale = figure.scale * RIG.height / 1.72
    if not is_finite(scale) or scale <= 0 or not is_finite(div(frames - 1, fps)):
        raise RangeError("invalid sampling range")
    samples = []
    for i in irange(frames):
        evaluate(div(i, fps))
        figure.root.updateWorldMatrix(True, True)
        out = Obj()
        for name in ["hips", "lumbar", "thoracic", "cervical", "head"]:
            out[name] = place(figure[name], scale)
        for index, side in enumerate(["R", "L"]):
            leg = figure.legs[index]
            arm = figure.arms[index]
            limb(out, side, leg, "thigh", "shin", scale)
            limb(out, side, arm, "upper", "forearm", scale)
            out["ankle" + text(side)] = place(leg.end, scale)
            out["toe" + text(side)] = place(leg.toePivot, scale)
            out["hand" + text(side)] = place(arm.rig.root, scale)
            if arm.rig.articulated:
                fingers(out, arm.rig, side, scale)
        samples.append(out)
    return Obj(format="nengine-motion-1", fps=fps, frames=samples)

