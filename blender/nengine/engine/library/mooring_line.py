# SPDX-License-Identifier: MIT
# Translated from src/library/mooring_line.js. Do not edit.
import math
from ..js import Float32Array, Obj, Uint8Array, at, div, undefined
from ..core import three as T
from ..core.math import tau
from .common import markDynamic

turns = 160
bend = 8
fall = 36
span = 48
sides = 14
stations = turns + bend + fall + 3 + span + 1

# Three green strands and a lighter tracer. U follows the material, so the
# lay travels with a closed hand and slips under an open one.
def cordage(K):
    w = 256
    h = 64
    data = Uint8Array(w * h * 4)
    for j in range(h):
        for i in range(w):
            u = div(i, w)
            strand = tau * (div(j, h) - 2 * u)
            valley = (0.5 + 0.5 * math.cos(3 * strand)) ** 4
            tracer = (0.5 - 0.5 * math.cos(strand)) ** 18
            light = 1 - 0.44 * valley + 0.07 * math.sin(27 * strand + tau * 4 * u)
            data.set([(73 + 91 * tracer) * light, (133 + 42 * tracer) * light, (80 + 22 * tracer) * light, 255],
                4 * (j * w + i))
    map = T.DataTexture(data, w, h)
    map.colorSpace = T.SRGBColorSpace
    map.wrapS = map.wrapT = T.RepeatWrapping
    map.magFilter = T.LinearFilter
    map.minFilter = T.LinearMipmapLinearFilter
    map.generateMipmaps = True
    map.needsUpdate = True
    return K.mat("#ffffff", 0.91, 0, Obj(map=map))

def sweepMooringLine(K, parent, radius, points):
    stations = len(points)
    geometry = T.BufferGeometry()
    index = []
    stride = sides + 1
    def attribute(key, size, *_):
        a = T.BufferAttribute(Float32Array(stations * stride * size), size)
        geometry.setAttribute(key, a.setUsage(T.DynamicDrawUsage))
        return a
    pos = attribute("position", 3)
    normal = attribute("normal", 3)
    uv = attribute("uv", 2)
    for i in range(stations - 1):
        for j in range(sides):
            a = i * stride + j
            b = a + stride
            index.extend([a, a + 1, b, b, a + 1, b + 1])
    end = (stations - 1) * stride
    for j in range(1, sides - 1):
        index.extend([0, j + 1, j, end, end + j, end + j + 1])
    geometry.setIndex(index)
    mesh = markDynamic(K.mesh(parent, geometry, cordage(K)))
    mesh.name = "mooringLine"
    tangent = K.V()
    up = K.V()
    across = K.V()
    n = K.V()
    circle = [[math.cos(tau * j / sides), math.sin(tau * j / sides)] for j in range(stride)]

    def update(*_):
        # Transport the first deck normal along the centreline from scratch on every seek.
        up.set(0, 1, 0)
        length = 0
        for i in range(stations):
            p = at(points, i)
            if i:
                length += p.distanceTo(at(points, i - 1))
            tangent.subVectors(at(points, i + 1) or p, at(points, i - 1) or p).normalize()
            across.crossVectors(tangent, up).normalize()
            up.crossVectors(across, tangent)
            for j in range(sides + 1):
                k = i * stride + j
                n.copy(up).multiplyScalar(circle[j][0]).addScaledVector(across, circle[j][1])
                normal.setXYZ(k, n.x, n.y, n.z)
                pos.setXYZ(k, p.x + radius * n.x, p.y + radius * n.y, p.z + radius * n.z)
                uv.setXY(k, length / 0.42, div(j, sides))
        pos.needsUpdate = normal.needsUpdate = uv.needsUpdate = True
        geometry.computeBoundingSphere()
        if geometry.boundingBox:
            geometry.computeBoundingBox()

    return Obj(mesh=mesh, update=update)

def createMooringLine(K, parent, opts):
    """Deck-local running line, from the eye of the coil through both palms to the fairlead."""
    radius, scale = opts.radius, opts.scale
    points = [K.V() for _ in range(stations)]
    tube = sweepMooringLine(K, parent, radius, points)
    drop = T.CubicBezierCurve3()
    out = T.CubicBezierCurve3()
    a = K.V()
    b = K.V()
    tangent = K.V()
    bendRadius = 4 * radius
    step = tau / (4 * bend)
    inner = 0.128
    pitch = div(2 * radius + 0.016, tau)
    def spiral(p, angle, *_):
        r = inner + angle * pitch
        theta = angle - 18
        return p.set(-0.86 + r * math.cos(theta), radius, 0.51 + r * math.sin(theta))

    # Match the wound and suspended lengths to the same mark on the rope.
    # The chord sum for the spiral uses the same angular step as the mesh.
    def setBend(angle):
        r = inner + angle * pitch
        theta = angle - 18
        spiral(drop.v0, angle)
        tangent.set(pitch * math.cos(theta) - r * math.sin(theta), 0, pitch * math.sin(theta) + r
            * math.cos(theta)).setLength(bendRadius)
        drop.v0.add(tangent).y += bendRadius
        drop.v1.copy(drop.v0).y += 0.32 * scale

    def lengthToGrip(angle):
        setBend(angle)
        d = angle / turns
        length = turns * math.hypot(pitch * d, (2 * inner + angle * pitch) * math.sin(d
            / 2)) + bend * 2 * bendRadius * math.sin(step / 2)
        a.copy(drop.v0)
        for j in range(1, fall + 1):
            drop.getPoint(div(j, fall), b)
            length += a.distanceTo(b)
            a.copy(b)
        return length

    def update(opts=undefined, lead=undefined, *_):
        contacts, axis, paid, tension = opts.contacts, opts.axis, opts.paid, opts.tension
        left = turns + bend + fall
        right = left + 3
        clearance = 0.078 * scale
        points[left + 1].copy(contacts[0])
        points[left + 2].copy(contacts[1])
        points[left].copy(contacts[0]).addScaledVector(axis, -clearance)
        points[right].copy(contacts[1]).addScaledVector(axis, clearance)
        drop.v3.copy(points[left])
        drop.v2.copy(drop.v3).addScaledVector(axis, -0.26 * scale)
        lo = 0
        hi = 4 * tau
        for j in range(18):
            angle_2 = (lo + hi) / 2
            if lengthToGrip(angle_2) < paid - clearance:
                lo = angle_2
            else:
                hi = angle_2
        angle = (lo + hi) / 2
        setBend(angle)
        for j in range(turns + 1):
            spiral(points[j], angle * j / turns)
        # Lift the running turn off the deck on a quarter circle before it
        # bends toward the hands. This keeps the inner surface from folding.
        for j in range(1, bend):
            p = points[turns + j].copy(points[turns]).addScaledVector(tangent, math.sin(step * j))
            p.y += bendRadius * (1 - math.cos(step * j))
        for j in range(fall):
            drop.getPoint(div(j, fall), points[turns + bend + j])

        # Keep the first few centimetres tangent to the fist. The slack belly
        # straightens as the shoulders come back and sags again on recovery.
        out.v0.copy(points[right])
        out.v1.copy(out.v0).addScaledVector(axis, 0.13 * scale)
        out.v2.lerpVectors(out.v0, lead, 0.54)
        out.v2.y = max(radius, out.v2.y - (1 - 0.83 * tension) * 0.24 * out.v0.distanceTo(lead))
        out.v3.copy(lead)
        for j in range(1, span + 1):
            out.getPoint(div(j, span), points[right + j])
        tube.update()

    return Obj(mesh=tube.mesh, update=update)

