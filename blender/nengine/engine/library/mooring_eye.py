# SPDX-License-Identifier: MIT
# Translated from src/library/mooring_eye.js. Do not edit.
import math
from ..js import Obj, at, div, undefined
from ..core.math import clamp, glide, lerp
from .mooring_line import sweepMooringLine

# The eye is 2.4 m of line, sampled at 20 mm material intervals. The first
# and last rings meet under the serving where the standing part starts.
half = 60
step = 0.02
gripMark = 8
tail = 48
eyeRadius = 0.024
gripOffset = gripMark * step
# At 110 mm the tube bears on the 3:4 flare. Allow 0.5 mm for the chord
# between rings on the inside of the bend.
bearingRadius = 0.137 - 0.006 * 0.75 + eyeRadius * 1.25 + 0.0005

# Start each half with a straight section between the gloves, then a round
# shoulder and a tangent up to the splice. As the ferry takes up the slack,
# the straight section disappears and the arc bears against the post.
def outline(tension, spread=undefined):
    flat = 0.24 * (1 - tension)
    radius = lerp(lerp(0.058, 0.122, spread), bearingRadius, tension)
    length = half * step - flat
    lo = math.pi / 2
    hi = math.pi
    for i in range(22):
        a = (lo + hi) / 2
        x = flat + radius * math.sin(a) + (length - radius * a) * math.cos(a)
        if x > 0.016:
            lo = a
        else:
            hi = a
    depth = radius * (1 - math.cos(hi)) + (length - radius * hi) * math.sin(hi)
    return Obj(flat=flat, radius=radius, angle=hi, depth=depth)

def createMooringEye(K, parent):
    """A soft spliced eye and its standing part. All inputs are in mesh-local metres."""
    points = [K.V() for _ in range(2 * half + tail + 1)]
    src = sweepMooringLine(K, parent, eyeRadius, points)
    mesh, sweep = src.mesh, src.update
    mesh.name = "mooringEye"
    splice = K.anchor(mesh, "splice")
    twine = K.mat("#627349", 0.9)
    K.lathe(splice, twine, [[0, -0.008], [0.044, -0.008], [0.043, 0.024], [0.029, 0.094], [0.027, 0.119], [0, 0.119]])
    binding = K.mat("#bdb375", 0.95)
    for i in range(4):
        K.cyl(splice, binding, 0, i * 0.007, 0, 0.045, 0.004, 20)
    grips = [Obj(node=mesh, name="right" if side < 0 else "left", origin=[], x=[], y=[], z=[], radius=eyeRadius,
        length=0.15, handPose="handle_grip", closed=False) for side in [-1, 1]]
    up = K.V(0, 1, 0)
    tangent = K.V()
    cross = K.V()

    def update(opts=undefined, *_):
        center, turn, incline, bow, spread, climb, tension, open, lead, sag = opts.center, opts.turn, opts.incline, opts.bow, opts.spread, opts.climb, opts.tension, opts.open, opts.lead, opts.sag
        src = outline(tension, spread)
        flat, radius, angle, depth = src.flat, src.radius, src.angle, src.depth
        # Integrate a changing slope along the two sides. Bending the eye into
        # a belly this way preserves arc length and the material marks at both fists.
        previous = 0
        y = 0
        z = 0
        for i in range(half + 1):
            s = i * step
            a = clamp(div(s - flat, radius), 0, angle)
            run = s - flat - radius * a
            x = flat + radius * math.sin(a) + run * math.cos(a)
            d = radius * (1 - math.cos(a)) + run * math.sin(a)
            pitch = incline + bow * (1 - div(d + previous, depth)) - climb * glide(0.19, 0.46, d)
            y -= (d - previous) * math.sin(pitch)
            z += (d - previous) * math.cos(pitch)
            previous = d
            at(points, half - i).set(-x, y, z).applyQuaternion(turn).add(center)
            points[half + i].set(x, y, z).applyQuaternion(turn).add(center)
        for i in range(2):
            j = half + (gripMark if i else -gripMark)
            grip = grips[i]
            points[j].toArray(grip.origin)
            tangent.subVectors(points[j + 1], at(points, j - 1)).normalize().toArray(grip.y)
            cross.crossVectors(tangent, up).normalize().toArray(grip.x)
            cross.cross(tangent).toArray(grip.z)
            grip.closed = at(open, i) == 0

        end = 2 * half
        splice.position.lerpVectors(points[0], points[end], 0.5)
        cross.subVectors(points[end], splice.position)
        for i in range(1, tail + 1):
            u = div(i, tail)
            p = points[end + i].lerpVectors(splice.position, lead, u)
            p.y -= 4 * sag * u * (1 - u)
            # Merge the two legs gradually under the whipping.
            p.addScaledVector(cross, 1 - glide(0, 0.112, p.distanceTo(splice.position)))
        tangent.subVectors(lead, splice.position)
        tangent.y -= 4 * sag
        splice.quaternion.setFromUnitVectors(up, tangent.normalize())
        sweep()

    return Obj(mesh=mesh, points=points, grips=grips, splice=splice, update=update)

