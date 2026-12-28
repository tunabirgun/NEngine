# SPDX-License-Identifier: MIT
# Translated from src/library/sweep.js. Do not edit.
"""NEngine Swept Solids

One watertight tube along a curve with a section that changes along the way: cane crooks,
pipe stems, turned shafts and natural staffs. The tube is a single closed surface, so wood
grain and highlights run through a bend without a joint.
"""
import math
from ..js import Obj, RangeError, at as js_at, div, fields, irange, merge, reverse, take, truthy, undefined, whole
from ..core import three as T

TAU = math.pi * 2

def smooth(u, *_):
    return u * u * (3 - 2 * u)

def arcPoints(cx, cy, r, a0, a1, steps=12):
    """Points of a circular arc in the XY plane, from angle `a0` to `a1` (radians, +X toward +Y)."""
    def fn(_, i):
        a = a0 + div((a1 - a0) * i, steps)
        return [cx + r * math.cos(a), cy + r * math.sin(a), 0]
    return [fn(undefined, i) for i in irange(steps + 1)]

def sweepTube(K, parent, material, opts):
    """Sweeps an elliptical section along `points` (`[x, y, z]` in metres).

      radii    a number, `[[u, r], ...]` knots over arc length u in [0, 1], or a function of u.
               A radius may be `[a, b]`: `a` lies in the plane of the curve, `b` across it
      across   axis the `b` radius follows, default +Z (curves drawn in the XY plane)
      caps     `[start, end]`: 0 flat, 1 a hemisphere, values between flatten the dome
      straight keep the given points as corners instead of rounding a curve through them
    """
    points, radii, across, caps, sides, segments, straight = fields(opts, points=undefined, radii=undefined, across=[0,
        0, 1], caps=[0, 0], sides=18, segments=0, straight=False)
    if not isinstance(points, list) or len(points) < 2:
        raise RangeError("sweepTube: at least two points are required")
    v = [T.Vector3(p[0], p[1], p[2]) for p in points]
    curve = undefined
    if straight or len(v) == 2:
        curve = T.CurvePath()
        for i in range(1, len(v)):
            curve.add(T.LineCurve3(js_at(v, i - 1), v[i]))
    else:
        curve = T.CatmullRomCurve3(v, False, "centripetal")
    length = curve.getLength()
    rings = segments or max(8, len(points) * 4)
    def radiusAt(u):
        r = radii
        if callable(radii):
            r = radii(u)
        elif isinstance(radii, list) and isinstance(radii[0], list):
            i = 1
            while i < len(radii) - 1 and radii[i][0] < u:
                i += 1
            u0, r0 = take(js_at(radii, i - 1), 2)
            u1, r1 = take(radii[i], 2)
            w = smooth(min(1, max(0, (u - u0) / max(1e-9, u1 - u0))))
            a = r0 if isinstance(r0, list) else [r0, r0]
            b = r1 if isinstance(r1, list) else [r1, r1]
            r = [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w]
        return r if isinstance(r, list) else [r, r]

    # Frames carry the `across` axis along by parallel transport, so a bend adds no twist.
    sections = []
    B = T.Vector3(*across).normalize()
    for i in irange(0, rings, last=True):
        u = i / rings
        at = curve.getPointAt(u)
        t = curve.getTangentAt(u).normalize()
        B.addScaledVector(t, -B.dot(t)).normalize()
        a, b = take(radiusAt(u), 2)
        sections.append(Obj(at=at, t=t, n=T.Vector3().crossVectors(B, t).normalize(), b=B.clone(), ra=a, rb=b,
            s=u * length))
    def dome(s, bulge, sign=undefined):
        if not bulge > 0:
            return []
        depth = min(s.ra, s.rb) * bulge
        steps = 5
        def fn(_, i):
            a = (i + 1) / steps * (math.pi / 2)
            return merge(s, at=s.at.clone().addScaledVector(s.t, sign * depth * math.sin(a)), ra=s.ra * math.cos(a),
                rb=s.rb * math.cos(a), s=s.s + sign * depth * math.sin(a))
        return [fn(undefined, i) for i in range(steps - 1)]
    first = sections[0]
    last = sections[rings]
    all_ = [*reverse(dome(first, caps[0], -1)), *sections, *dome(last, caps[1], 1)]
    poles = [first.at.clone().addScaledVector(first.t, -min(first.ra, first.rb) * caps[0]),
        last.at.clone().addScaledVector(last.t, min(last.ra, last.rb) * caps[1])]

    stride = sides + 1
    pos = []
    uv = []
    idx = []
    for s in all_:
        for j in irange(0, sides, last=True):
            a = div(j, sides) * TAU
            c = math.cos(a) * s.ra
            d = math.sin(a) * s.rb
            pos.extend([s.at.x + s.n.x * c + s.b.x * d, s.at.y + s.n.y * c + s.b.y * d, s.at.z + s.n.z * c + s.b.z * d])
            uv.extend([s.s, div(j, sides) * TAU * max(s.ra, s.rb)])
    i = 0
    while i + 1 < len(all_):
        for j in irange(sides):
            a = i * stride + j
            b = a + 1
            c = a + stride
            d = c + 1
            idx.extend([a, b, c, b, d, c])
        i += 1
    tail = (len(all_) - 1) * stride
    # A flat end gets its own rim, so the edge stays crisp.
    def close(pole, ring=undefined, bulge=undefined, front=undefined, *_):
        base = ring
        if not bulge > 0:
            base = whole(len(pos) / 3)
            for j in irange(0, sides, last=True):
                k = (ring + j) * 3
                pos.extend([pos[k], pos[k + 1], pos[k + 2]])
                uv.extend([uv[(ring + j) * 2], uv[(ring + j) * 2 + 1]])
        centre = whole(len(pos) / 3)
        pos.extend([pole.x, pole.y, pole.z])
        uv.extend([uv[ring * 2], 0])
        for j in irange(sides):
            if front:
                idx.extend([centre, base + j + 1, base + j])
            else:
                idx.extend([centre, base + j, base + j + 1])
    close(poles[0], 0, caps[0], True)
    close(poles[1], tail, caps[1], False)

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uv, 2))
    geo.setIndex(idx)
    K.ensureOutward(geo)
    geo.computeVertexNormals()
    # Both copies of the seam share one normal.
    nrm = geo.attributes.normal
    for i in range(len(all_)):
        a = i * stride
        b = a + sides
        x = nrm.getX(a) + nrm.getX(b)
        y = nrm.getY(a) + nrm.getY(b)
        z = nrm.getZ(a) + nrm.getZ(b)
        l = got if truthy(got := math.hypot(x, y, z)) else 1
        nrm.setXYZ(a, x / l, y / l, z / l)
        nrm.setXYZ(b, x / l, y / l, z / l)
    return K.solid(K.mesh(parent, geo, material))

