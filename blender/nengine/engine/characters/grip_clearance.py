# SPDX-License-Identifier: MIT
# Translated from src/characters/grip_clearance.js. Do not edit.
"""Plan a smooth approach in the object's frame, starting at the loaded hand
and working backwards. This keeps a finger on the same side of a narrow bar
as the aperture opens. The track is immutable and can be read in either order.
"""
import math
from ..js import Obj, at, div, get, map_with, truthy, undefined
from ..core.three import Quaternion, Vector3
from ..core.math import glide
from .hand_model import createHandFrame, solveHandFrame
from .hand_grasp import fitGrasp, graspDistance

STEPS = 48

def vec(*_):
    return Vector3()
epsilon = 0.00001

def project(row, object_=undefined, u=undefined, normal=undefined, margin=undefined):
    points, delta = row.points, row.delta
    air = margin * (1 - glide(0.65, 0.97, u))
    for step in range(10):
        depth = 0.00001
        x = 0
        y = 0
        z = 0
        for i in range(0, len(points), 4):
            a = points[i] + delta.x
            b = points[i + 1] + delta.y
            c = points[i + 2] + delta.z
            d = points[i + 3] + air - graspDistance(object_, a, b, c)
            if d > depth:
                depth = d
                x = a
                y = b
                z = c
        if depth <= 0.00001:
            break
        base = graspDistance(object_, x, y, z)
        normal.set(graspDistance(object_, x + epsilon, y, z) - base, graspDistance(object_, x, y + epsilon, z) - base,
            graspDistance(object_, x, y, z + epsilon) - base).normalize()
        delta.addScaledVector(normal, depth)

def planGripClearance(figure, hand, anchor, reference, position, sample):
    src = fitGrasp(anchor, Obj(figure=figure))
    object_, shape, profile = src.object, src.shape, src.profile
    rig = figure.arms[hand].rig
    scale = figure.scale * figure.dims.handScale
    inverse = reference.clone().invert()
    pivot = vec().fromArray(position)
    fk = createHandFrame(rig.form)
    ball = vec()
    normal = vec()
    mirror = -1 if hand else 1
    rows = []
    margin = 0.002 if get(profile, "id") <= 4 else 0.003
    for i in range(STEPS + 1):
        u = div(i, STEPS)
        h = sample(u)
        origin = vec().fromArray(h.pos).sub(pivot).applyQuaternion(inverse).multiplyScalar(div(1, scale))
        q = Quaternion().fromArray(h.quat if truthy(h.quat) else [0, 0, 0, 1]).premultiply(inverse)
        points = []
        if u > 0.32 and u < 1:
            c = h.shape.contact
            solveHandFrame(h.shape.joints, fk)
            for d in range(5):
                j = (16 * d + fk.form["from"][d]) * 4
                while j < 64 * (d + 1):
                    b = fk.balls
                    ball.set((b[j] - c[0]) * mirror, b[j + 1] - c[1], b[j + 2] - c[2]).applyQuaternion(q).add(origin)
                    points.extend([ball.x * mirror + shape.contact[0], ball.y + shape.contact[1],
                        ball.z + shape.contact[2], b[j + 3]])
                    j += 4
        rows.append(Obj(points=points, delta=vec(), turn=q))
    # Approach from the open palm side. Without this initial bend a straight
    # line can reach the back of a sphere before the fingertips have spread.
    # Lead with the thumb edge around a disk so the little finger does not
    # have to cross its broad face on the way to the rim.
    outward = Vector3(1.5 * mirror if get(profile, "geometry") == "disk" else 0, 1, 0).applyQuaternion(rows[STEPS].turn)
    outward.x *= mirror
    for i in range(STEPS - 1, 1 - 1, -1):
        row = rows[i]
        u = div(i, STEPS)
        row.delta.copy(outward).multiplyScalar(0.085 * glide(0.14, 0.5, u) * (1 - glide(0.50, 0.93, u)))
        project(row, object_, div(i, STEPS), normal, margin)
    # Relax adjacent samples together. Re-project each pass to preserve the
    # necessary clearance, leaving zero corrections at idle and at contact.
    for pass_ in range(52):
        for j in range(1, STEPS):
            i = j if pass_ % 2 else STEPS - j
            row = rows[i]
            row.delta.add(at(rows, i - 1).delta).add(rows[i + 1].delta).multiplyScalar(0.332)
            project(row, object_, div(i, STEPS), normal, margin)
    def fn(row, i):
        delta = vec()
        for j in range(-2, 2 + 1):
            delta.addScaledVector(rows[max(0, min(STEPS, i + j))].delta, [1, 4, 6, 4, 1][j + 2] / 16)
        delta.x *= mirror
        return delta.multiplyScalar(scale * glide(0, 0.24, i / STEPS) * (1 - glide(0.94, 1, i / STEPS)))
    path = map_with(rows, fn)
    def correct_2(h=undefined, orientation=undefined, u=undefined, *_):
        t = u * STEPS
        i = min(STEPS - 1, math.floor(t))
        off = vec().lerpVectors(path[i], path[i + 1], t - i).applyQuaternion(orientation)
        h.pos[0] += off.x
        h.pos[1] += off.y
        h.pos[2] += off.z
    return correct_2

