# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/fixings.js. Do not edit.
"""NEngine Rope, Wire and Cable Fixings

How a line is really held: no rope or cable has to end in the air.

  const a = screwEye(K, parent, { at: [x, y, z], normal: [1, 0, 0], pull: [0, 0, 1], r: 0.005 });

First argument: the atelier, or a sheet atlas to share its texture. Positions and directions are in the parent's frame, metres.
  at      point on the wall, rail, hook or line where the fixing sits
  normal  outward direction of the wall (wall fixings)
  pull    direction in which the line leaves, from the fixing towards its other end; include the sag
  r       radius of the line
Every fixing returns { group, attach, leave }: start the line's centre at `attach`, first heading `leave` (unit vector).
Shanks run into the wall and knots close round their hook or rail, so nothing hovers. All parts are closed solids.
For a swaying line keep the fixing still and move only the line: `attach` is the fixed end.
"""
import math
from ...js import (Obj, at as js_at, default, div, fields, flat as js_flat, freeze_data, get, iround, merge, sign, take,
    text, truthy, undefined)
from ...core import three as T

TONES = Obj(iron=["#2B2A28", 0.55, 0.45], zinc=["#9DA0A0", 0.48, 0.5], hemp=["#A08A62", 0.92, 0], ceramic=["#DAD6CA",
    0.42, 0.02], rubber=["#1E1D1C", 0.85, 0], wood=["#B08E5E", 0.84, 0], webbing=["#4F5A4A", 0.9, 0], brass=["#A8894B",
    0.42, 0.5])

def V(a=undefined, *_):
    return a.clone() if get(a, "isVector3") else T.Vector3(*a)

def arr(v):
    return [v.x, v.y, v.z]

def unit(a, *_):
    return V(a).normalize()

def across(d, near=undefined, *_):
    """Two unit vectors square to d and to each other; the first keeps as close to `near` as it can."""
    if near is undefined:
        near = [0, 1, 0]
    u = V(near).addScaledVector(d, -V(near).dot(d))
    if u.lengthSq() < 1e-6:
        u.set(1, 0, 0).addScaledVector(d, -d.x)
    if u.lengthSq() < 1e-6:
        u.set(0, 0, 1).addScaledVector(d, -d.z)
    u.normalize()
    return [u, T.Vector3().crossVectors(d, u)]

def maker(host, parent, name):
    """One drawing interface over the atelier (own materials) or a sheet atlas (shared texture)."""
    kit = host if host.K else None
    K = kit.K if truthy(kit) else host
    group = K.anchor(parent, name, 0, 0, 0)
    group.userData.nxFixing = True
    def mat(t=undefined, *_):
        c, a, b = take(default(js_at(TONES, t), [t, 0.9, 0]), 3)
        return K.mat(c, a, b, Obj(name=f"fixing.{text(t)}"))
    def tone(t, *_):
        return default(get(js_at(TONES, t), 0), t)
    def metal(t):
        return default(get(js_at(TONES, t), 2), 0) > 0.1
    def solid(geo, t=undefined, *_):
        K.ensureOutward(geo)
        return js_flat(kit, group, geo, tone(t), Obj(metal=metal(t))) if truthy(kit) else K.solid(K.mesh(group, geo,
            mat(t)))
    def tube(points, r=undefined, t=undefined, opts=undefined, *_):
        segs, steps, closed = fields(opts, segs=7, steps=undefined, closed=False)
        if steps is undefined:
            steps = max(8, len(points) * 4)
        if closed:
            return solid(T.TubeGeometry(T.CatmullRomCurve3([V(v) for v in points], True), steps, r, segs, True), t)
        m = K.pipe(T.Group(), K.m.castIron, [arr(V(p)) for p in points], r, segs, False, steps)
        return solid(m.geometry, t)
    def rod(a=undefined, b=undefined, r=undefined, t=undefined, opts=undefined, *_):
        segs, top = fields(opts, segs=10, top=r)
        A = V(a)
        d = V(b).sub(A)
        geo = T.CylinderGeometry(top, r, d.length(), segs)
        geo.applyQuaternion(T.Quaternion().setFromUnitVectors(T.Vector3(0, 1, 0), d.clone().normalize()))
        geo.translate(*arr(A.addScaledVector(d, 0.5)))
        return solid(geo, t)
    def block(c, x, y, w=undefined, h=undefined, d=undefined, t=undefined, *_):
        """Box with axes x (w), y (h), z (d) given as unit vectors."""
        geo = T.BoxGeometry(w, h, d)
        geo.applyMatrix4(T.Matrix4().makeBasis(x, y, T.Vector3().crossVectors(x, y)))
        geo.translate(*arr(V(c)))
        return solid(geo, t)
    def ring(c=undefined, axis=undefined, R=undefined, r=undefined, t=undefined, segs=undefined, *_):
        if segs is undefined:
            segs = 18
        geo = T.TorusGeometry(R, r, 7, segs)
        geo.applyQuaternion(T.Quaternion().setFromUnitVectors(T.Vector3(0, 0, 1), axis))
        geo.translate(*arr(V(c)))
        return solid(geo, t)
    return Obj(group=group, tube=tube, rod=rod, block=block, ring=ring, solid=solid)

def result(m, attach, leave, extra=undefined):
    if extra is undefined:
        extra = Obj()
    m.group.userData.nxAttach = [arr(V(p)) for p in [v for v in [attach, extra.attach2, extra.near] if truthy(v)]]
    return merge(Obj(group=m.group, attach=arr(V(attach)), leave=arr(unit(leave))), extra)

def coil(c, axis, R=undefined, turns=undefined, pitch=undefined, from_=undefined, n=12):
    """Points of a coil round an axis."""
    u, w = take(across(axis, from_), 2)
    out = []
    for i in range(iround(turns * n) + 1):
        a = div(i, n) * math.pi * 2
        out.append(V(c).addScaledVector(axis, div(i, n) * pitch).addScaledVector(u, R * math.cos(a)).addScaledVector(w,
            R * math.sin(a)))
    return out

def screwEye(host, parent, opts, *_):
    """Eye screwed into a plug: washer, shank 25 mm into the wall, ring turned to the pull."""
    at, normal, pull, r, size, tone, name = fields(opts, at=undefined, normal=undefined, pull=undefined, r=0.004,
        size=undefined, tone="zinc", name="fixing.screwEye")
    if pull is undefined:
        pull = normal
    if size is undefined:
        size = max(0.013, r * 3.2)
    m = maker(host, parent, name)
    n = unit(normal)
    p = unit(pull)
    wire = max(0.0028, size * 0.22)
    c = V(at).addScaledVector(n, 0.012 + size)
    m.group.userData.nxFixing = Obj(at=arr(V(at)), normal=arr(unit(normal)))
    axis = T.Vector3().crossVectors(n, p)
    if axis.lengthSq() < 1e-4:
        axis = across(n)[0]
    axis.normalize()
    m.rod(V(at).addScaledVector(n, -0.025), V(at).addScaledVector(n, 0.012 + wire * 0.6), wire, tone)
    m.rod(V(at).addScaledVector(n, -0.002), V(at).addScaledVector(n, 0.004), size * 0.8, tone)
    m.ring(c, axis, size, wire, tone)
    return result(m, c.clone().addScaledVector(p, size), p, Obj(centre=arr(c), axis=arr(axis), ringRadius=size,
        wire=wire))

def hookKnot(host=undefined, parent=undefined, opts=undefined, *_):
    """Rope tied on a wall hook: two turns round the shank, a crossing turn and a loose tail."""
    at, normal, pull, r, hook, tail, rope, name = fields(opts, at=undefined, normal=undefined, pull=undefined, r=0.006,
        hook=True, tail=0.09, rope="hemp", name="fixing.hookKnot")
    m = maker(host, parent, name)
    n = unit(normal)
    p = unit(pull)
    R = max(0.006, r * 0.9)
    up = across(n)[0]
    A = V(at)
    reach = 0.02 + r * 5
    m.group.userData.nxFixing = Obj(at=arr(V(at)), normal=arr(unit(normal)))
    if hook:
        m.rod(A.clone().addScaledVector(n, -0.002), A.clone().addScaledVector(n, 0.005), R * 2.6, "iron")
        m.tube([A.clone().addScaledVector(n, -0.025), A.clone().addScaledVector(n, reach), A.clone().addScaledVector(n,
            reach + 0.018).addScaledVector(up, 0.006), A.clone().addScaledVector(n, reach + 0.024).addScaledVector(up,
            0.034)], R, "iron", Obj(steps=18))
    q = R + r * 0.92
    base = A.clone().addScaledVector(n, reach - r * 4.4)
    turns = coil(base, n, q, 2.25, r * 2.02, p.toArray())
    m.tube(turns, r, rope, Obj(steps=len(turns) * 2))
    mid = base.clone().addScaledVector(n, r * 2.1)
    side = T.Vector3().crossVectors(n, p).normalize()
    exit = mid.clone().addScaledVector(p, q + r * 2.6)
    # half hitch round the standing part
    m.tube(coil(exit.clone().addScaledVector(p, -r * 1.6), p, r * 1.75, 1.3, r * 1.9, side.toArray()), r * 0.95, rope,
        Obj(steps=26))
    t0 = exit.clone().addScaledVector(side, r * 1.7)
    m.tube([t0, t0.clone().addScaledVector(side, r * 2).add(T.Vector3(0, -tail * 0.3, 0)),
        t0.clone().addScaledVector(side, r * 1.2).add(T.Vector3(0, -tail, 0))], r * 0.92, rope)
    m.tube([mid.clone().addScaledVector(p, q * 0.6), exit, exit.clone().addScaledVector(p, r * 3)], r, rope)
    return result(m, exit.clone().addScaledVector(p, r * 2), p)

def railKnot(host, parent, opts, *_):
    """Two half hitches round a rail, branch or pole. axis: direction of the rail; radius: its radius; at: on its centre line."""
    at, axis, radius, pull, r, turns, tail, rope, name = fields(opts, at=undefined, axis=undefined, radius=undefined,
        pull=undefined, r=0.006, turns=2, tail=0.1, rope="hemp", name="fixing.railKnot")
    m = maker(host, parent, name)
    a = unit(axis)
    p = unit(pull)
    flat = p.clone().addScaledVector(a, -p.dot(a))
    if flat.lengthSq() < 0.02:
        flat.copy(across(a)[0])
    flat.normalize()
    R = radius + r * 0.92
    c = V(at)
    start = c.clone().addScaledVector(a, -r * turns)
    wraps = coil(start, a, R, turns + 0.02, r * 2.02, flat.toArray(), 16)
    m.tube(wraps, r, rope, Obj(steps=len(wraps) * 2))
    exit = c.clone().addScaledVector(flat, R + r * 2.2)
    side = T.Vector3().crossVectors(a, p).normalize()
    m.tube([c.clone().addScaledVector(flat, R), exit, exit.clone().addScaledVector(p, r * 4)], r, rope)
    for k in [0, 1]:
        m.tube(coil(exit.clone().addScaledVector(p, r * (k * 2.3 - 0.8)), p, r * 1.78, 1.1, r * 1.5, side.toArray()),
            r * 0.95, rope, Obj(steps=24))
    t = exit.clone().addScaledVector(p, r * 2.6).addScaledVector(side, r * 1.8)
    m.tube([t, t.clone().addScaledVector(side, r * 3).add(T.Vector3(0, -tail * 0.35, 0)),
        t.clone().addScaledVector(side, r * 2).add(T.Vector3(0, -tail, 0))], r * 0.9, rope)
    return result(m, exit.clone().addScaledVector(p, r * 3), p)

def crimpLoop(host, parent, opts, *_):
    """Wire rope: thimble loop through an eye, closed with a crimped sleeve and a cut tail. eye: result of screwEye, or give at (centre of the bar it passes round)."""
    eye, at, pull, r, loop, wire, name = fields(opts, eye=undefined, at=undefined, pull=undefined, r=0.003,
        loop=undefined, wire="zinc", name="fixing.crimpLoop")
    if at is undefined:
        at = eye.attach
    if loop is undefined:
        loop = max(0.03, r * 9)
    m = maker(host, parent, name)
    p = unit(pull)
    near = eye.axis if eye else [0, 1, 0]
    u = js_at(across(p, near), 0)
    bar = default(get(eye, "wire"), 0.004) + r
    A = V(at)
    w = loop * 0.26
    def P(x, y=undefined):
        return A.clone().addScaledVector(p, x).addScaledVector(u, y)
    end = P(loop, 0)
    m.tube([P(loop, r), P(loop * 0.55, w), P(0.1 * loop, w * 0.95), P(-bar, 0), P(0.1 * loop, -w * 0.95), P(loop * 0.55,
        -w), P(loop, -r)], r, wire, Obj(steps=34))
    m.block(P(loop + r * 4, 0), p, u, r * 9, r * 5.4, r * 3.6, "zinc")
    for k in [2, 4, 6]:
        m.block(P(loop + r * k, 0), p, u, r * 0.8, r * 5.8, r * 4, "iron")
    m.rod(P(loop + r * 7, -r * 1.4), P(loop + r * 14, -r * 1.7), r, wire, Obj(segs=6))
    return result(m, P(loop + r * 8, r * 0.6), p, Obj(end=arr(end)))

def turnbuckle(host, parent, opts, *_):
    """Turnbuckle in a tensioned wire. Returns attach (far end) and near (the end facing the eye)."""
    at, pull, size, name = fields(opts, at=undefined, pull=undefined, size=0.11, name="fixing.turnbuckle")
    m = maker(host, parent, name)
    p = unit(pull)
    u, w = take(across(p), 2)
    A = V(at)
    def P(x, y=0):
        return A.clone().addScaledVector(p, x).addScaledVector(u, y)
    k = size
    for s in [-1, 1]:
        m.rod(P(k * 0.24, s * k * 0.09), P(k * 0.76, s * k * 0.09), k * 0.028, "zinc", Obj(segs=7))
    for x in [0.22, 0.78]:
        m.block(P(k * x), p, u, k * 0.07, k * 0.25, k * 0.09, "zinc")
    m.rod(P(k * 0.1), P(k * 0.36), k * 0.036, "zinc", Obj(segs=7))
    m.rod(P(k * 0.64), P(k * 0.9), k * 0.036, "zinc", Obj(segs=7))
    m.ring(P(k * 0.05), w, k * 0.055, k * 0.022, "zinc", 12)
    m.ring(P(k * 0.95), w, k * 0.055, k * 0.022, "zinc", 12)
    return result(m, P(k), p, Obj(near=arr(A), axis=arr(w), wire=k * 0.022))

def pulley(host, parent, opts, *_):
    """Grooved wheel on a wall bracket. Two lines run off it: give both directions. Returns attach/leave for pull and attach2/leave2 for pull2."""
    at, normal, pull, pull2, r, wheel, reach, name = fields(opts, at=undefined, normal=undefined, pull=undefined,
        pull2=[0, -1, 0], r=0.005, wheel=0.045, reach=0.09, name="fixing.pulley")
    m = maker(host, parent, name)
    n = unit(normal)
    p = unit(pull)
    q = unit(pull2)
    m.group.userData.nxFixing = Obj(at=arr(V(at)), normal=arr(unit(normal)))
    ax = T.Vector3().crossVectors(p, q)
    if ax.lengthSq() < 1e-4:
        ax = T.Vector3().crossVectors(n, across(n)[0])
    ax.normalize()
    c = V(at).addScaledVector(n, reach)
    up = across(n)[0]
    R = wheel
    geo = T.LatheGeometry([T.Vector2(a, b) for a, b in [[0, -0.009], [R * 0.95, -0.009], [R, -0.007], [R - r * 0.9, 0],
        [R, 0.007], [R * 0.95, 0.009], [0, 0.009]]], 26)
    geo.applyQuaternion(T.Quaternion().setFromUnitVectors(T.Vector3(0, 1, 0), ax))
    geo.translate(*arr(c))
    m.solid(geo, "zinc")
    m.rod(c.clone().addScaledVector(ax, -0.02), c.clone().addScaledVector(ax, 0.02), 0.0055, "iron")
    for s_2 in [-1, 1]:
        m.rod(V(at).addScaledVector(ax, s_2 * 0.0145).addScaledVector(n, 0.004), c.clone().addScaledVector(ax,
            s_2 * 0.0145).addScaledVector(n, 0.012), 0.005, "iron", Obj(segs=6))
    m.block(V(at).addScaledVector(n, 0.003), up, n, 0.1, 0.008, 0.05, "iron")
    for s_2 in [-1, 1]:
        m.rod(V(at).addScaledVector(up, s_2 * 0.036).addScaledVector(n, -0.025), V(at).addScaledVector(up,
            s_2 * 0.036).addScaledVector(n, 0.011), 0.005, "zinc", Obj(segs=6))
    # tangent points in the groove
    g = R - r * 0.9 + r
    def off(d, s):
        return c.clone().addScaledVector(T.Vector3().crossVectors(ax, d).normalize(), s * g)
    s = -1 if sign(T.Vector3().crossVectors(ax, p).dot(q)) > 0 else 1
    a1 = off(p, s)
    a2 = off(q, -s)
    # line lying in the groove between the two runs
    v1 = a1.clone().sub(c)
    v2 = a2.clone().sub(c)
    arc = []
    ang = math.atan2(T.Vector3().crossVectors(v1, v2).dot(ax), v1.dot(v2))
    mid = v1.clone().applyAxisAngle(ax, ang / 2)
    if mid.dot(p) + mid.dot(q) > 0:
        ang += -math.pi * 2 if ang > 0 else math.pi * 2
    for i in range(14 + 1):
        arc.append(c.clone().add(v1.clone().applyAxisAngle(ax, ang * i / 14)))
    m.tube(arc, r, "hemp", Obj(steps=28))
    return result(m, a1, p, Obj(attach2=arr(a2), leave2=arr(q), centre=arr(c), axis=arr(ax), radius=g))

def cableClip(host, parent, opts, *_):
    """Cable saddle with its nail, over a cable lying on the wall. at: point on the wall under the cable; along: cable direction. attach is the cable's centre."""
    at, normal, along, r, tone, name = fields(opts, at=undefined, normal=undefined, along=undefined, r=0.006,
        tone="ceramic", name="fixing.cableClip")
    m = maker(host, parent, name)
    n = unit(normal)
    a = unit(along)
    s = T.Vector3().crossVectors(n, a).normalize()
    A = V(at)
    def P(x, y=undefined):
        return A.clone().addScaledVector(s, x).addScaledVector(n, y)
    m.tube([P(-r * 1.4, 0), P(-r * 1.35, r), P(0, r * 2.35), P(r * 1.35, r), P(r * 1.4, 0.001), P(r * 3.6, 0.0015)],
        max(0.0016, r * 0.34), tone, Obj(steps=18, segs=5))
    m.rod(P(r * 2.7, -0.018), P(r * 2.7, 0.0045), 0.0015, "zinc", Obj(segs=6))
    m.rod(P(r * 2.7, 0.003), P(r * 2.7, 0.0055), 0.0035, "zinc", Obj(segs=8))
    return result(m, P(0, r), a)

def insulator(host=undefined, parent=undefined, opts=undefined, *_):
    """Ceramic bobbin on an iron spike; the line passes in its groove and is bound with thin wire."""
    at, normal, pull, r, size, name = fields(opts, at=undefined, normal=undefined, pull=undefined, r=0.005, size=0.03,
        name="fixing.insulator")
    m = maker(host, parent, name)
    n = unit(normal)
    p = unit(pull)
    up = across(n, [1, 0, 0] if abs(n.y) > 0.9 else [0, 1, 0])[0]
    c = V(at).addScaledVector(n, 0.05).addScaledVector(up, 0.045)
    m.group.userData.nxFixing = Obj(at=arr(V(at)), normal=arr(unit(normal)))
    m.tube([V(at).addScaledVector(n, -0.03), V(at).addScaledVector(n, 0.042), V(at).addScaledVector(n,
        0.05).addScaledVector(up, 0.012), c], 0.006, "iron", Obj(steps=14))
    s = size
    geo = T.LatheGeometry([T.Vector2(a, b) for a, b in [[0, -s * 0.8], [s * 0.62, -s * 0.8], [s * 0.72, -s * 0.35],
        [s * 0.42, -s * 0.05], [s * 0.42, s * 0.08], [s * 0.66, s * 0.36], [s * 0.6, s * 0.7], [0, s * 0.86]]], 16)
    geo.applyQuaternion(T.Quaternion().setFromUnitVectors(T.Vector3(0, 1, 0), up))
    geo.translate(*arr(c))
    m.solid(geo, "ceramic")
    flat = p.clone().addScaledVector(up, -p.dot(up))
    if flat.lengthSq() < 0.01:
        flat.copy(n)
    flat.normalize()
    R = s * 0.42 + r * 0.9
    m.ring(c, up, R, r, "rubber", 18)
    e = c.clone().addScaledVector(flat, R)
    m.tube(coil(e.clone().addScaledVector(p, 0.006), p, r * 1.3, 4, r * 0.9, up.toArray(), 8), r * 0.32, "zinc",
        Obj(segs=5, steps=48))
    return result(m, e, p)

def strapBuckle(host=undefined, parent=undefined, opts=undefined, *_):
    """Strap with a buckle round a post or pipe, with a ring for the line. at: centre of the post at that height; axis: its direction."""
    at, axis, radius, pull, r, width, name = fields(opts, at=undefined, axis=[0, 1, 0], radius=undefined,
        pull=undefined, r=0.005, width=0.03, name="fixing.strapBuckle")
    m = maker(host, parent, name)
    a = unit(axis)
    p = unit(pull)
    c = V(at)
    flat = p.clone().addScaledVector(a, -p.dot(a))
    if flat.lengthSq() < 0.01:
        flat.copy(across(a)[0])
    flat.normalize()
    geo = T.LatheGeometry([T.Vector2(x, y) for x, y in [[radius - 0.001, -width / 2], [radius + 0.004, -width / 2],
        [radius + 0.004, width / 2], [radius - 0.001, width / 2], [radius - 0.001, -width / 2]]], 24)
    geo.applyQuaternion(T.Quaternion().setFromUnitVectors(T.Vector3(0, 1, 0), a))
    geo.translate(*arr(c))
    m.solid(geo, "webbing")
    side = T.Vector3().crossVectors(a, flat).normalize()
    b = c.clone().addScaledVector(side, radius + 0.006)
    for s in [-1, 1]:
        m.block(b.clone().addScaledVector(a, s * width * 0.6), a, side, 0.004, 0.006, width * 1.2, "zinc")
    for s in [-1, 0, 1]:
        m.block(b.clone().addScaledVector(flat, s * width * 0.55), flat, side, 0.004, 0.007, width * 1.3, "zinc")
    m.block(b.clone().addScaledVector(flat, -width * 1.3).addScaledVector(side, -0.002 - div((width * 1.3) ** 2,
        2 * radius)), flat, side, width * 1.2, 0.003, width * 0.85, "webbing")
    R = max(0.012, r * 3)
    e = c.clone().addScaledVector(flat, radius + 0.003 + R)
    m.block(c.clone().addScaledVector(flat, radius + 0.004), a, flat, width * 0.7, 0.008, 0.012, "zinc")
    face = T.Vector3().crossVectors(flat, p)  # the ring swings into the line of pull
    if face.lengthSq() < 1e-3:
        face.copy(a)
    face.normalize()
    m.ring(e, face, R, 0.003, "zinc", 16)
    return result(m, e.clone().addScaledVector(p, R), p, Obj(axis=arr(face), wire=0.003))

def clothesPeg(host=undefined, parent=undefined, opts=undefined, *_):
    """Wooden peg on a line. at: point on the line; along: line direction; hang: way the cloth falls. attach is where the cloth's top edge is held, in the jaws."""
    at, along, hang, r, size, tone, name = fields(opts, at=undefined, along=undefined, hang=[0, -1, 0], r=0.004,
        size=0.072, tone="wood", name="fixing.clothesPeg")
    m = maker(host, parent, name)
    a = unit(along)
    h = unit(hang)
    d = h.clone().addScaledVector(a, -h.dot(a)).normalize()
    s = T.Vector3().crossVectors(a, d).normalize()
    A = V(at)
    k = size
    # jaws ride on the line and close 1.2 mm either side of the cloth
    grip = r + k * 0.16
    slope = div(r * 0.96 - 0.0012, grip)
    half = k * 0.0425
    for q in [-1, 1]:
        x = d.clone().addScaledVector(s, -q * slope).normalize()
        y = T.Vector3().crossVectors(x, a).normalize()
        up = k * 0.24
        m.block(A.clone().addScaledVector(d, -up).addScaledVector(s, q * (r * 0.96 + half * math.hypot(1,
            slope) + slope * up)), x, y, k, half * 2, k * 0.14, tone)
    m.rod(A.clone().addScaledVector(d, -k * 0.2).addScaledVector(a, -k * 0.09), A.clone().addScaledVector(d,
        -k * 0.2).addScaledVector(a, k * 0.09), k * 0.055, "zinc", Obj(segs=8))
    return result(m, A.clone().addScaledVector(d, grip), d)

def gland(host, parent, opts, *_):
    """Cable gland into a box, lamp or wall: hex nut, rubber cone. The cable ends inside."""
    at, normal, pull, r, tone, name = fields(opts, at=undefined, normal=undefined, pull=undefined, r=0.006,
        tone="rubber", name="fixing.gland")
    if pull is undefined:
        pull = normal
    m = maker(host, parent, name)
    n = unit(normal)
    A = V(at)
    def P(x, *_):
        return A.clone().addScaledVector(n, x)
    m.rod(P(-0.004), P(r * 1.6), r * 2.4, tone, Obj(segs=6))
    m.rod(P(r * 1.4), P(r * 3.2), r * 1.9, tone, Obj(segs=10, top=r * 1.25))
    m.rod(P(-0.012), P(r * 3.6), r, "rubber", Obj(segs=8))
    return result(m, P(r * 3.2), pull)

def wireNail(host, parent, opts, *_):
    """Wire twisted round a nail: the quick repair."""
    at, normal, pull, r, name = fields(opts, at=undefined, normal=undefined, pull=undefined, r=0.0018,
        name="fixing.wireNail")
    m = maker(host, parent, name)
    n = unit(normal)
    p = unit(pull)
    A = V(at)
    k = 0.003
    reach = 0.026
    m.group.userData.nxFixing = Obj(at=arr(V(at)), normal=arr(unit(normal)))
    m.rod(A.clone().addScaledVector(n, -0.03), A.clone().addScaledVector(n, reach), k, "iron", Obj(segs=7))
    m.rod(A.clone().addScaledVector(n, reach - 0.001), A.clone().addScaledVector(n, reach + 0.0015), k * 2.2, "iron",
        Obj(segs=8))
    c = A.clone().addScaledVector(n, 0.01)
    w = coil(c, n, k + r, 3, r * 2.1, p.toArray(), 10)
    e = c.clone().addScaledVector(n, r * 3).addScaledVector(p, k + r)
    m.tube(w, r, "zinc", Obj(segs=5, steps=56))
    m.tube(coil(e, p, r * 1.05, 4, r * 3.6, n.toArray(), 8), r * 0.95, "zinc", Obj(segs=5, steps=50))
    m.tube([e, e.clone().addScaledVector(p, r * 15)], r, "zinc", Obj(segs=5))
    return result(m, e.clone().addScaledVector(p, r * 14), p)

def cableTie(host, parent, opts, *_):
    """Plastic tie round a pole or pipe and the cable beside it. at: pole centre; side: direction from the pole to the cable. attach is the cable's centre."""
    at, axis, radius, side, r, tone, name = fields(opts, at=undefined, axis=[0, 1, 0], radius=undefined, side=undefined,
        r=0.006, tone="rubber", name="fixing.cableTie")
    m = maker(host, parent, name)
    a = unit(axis)
    s = V(side).addScaledVector(a, -V(side).dot(a)).normalize()
    c = V(at)
    w = T.Vector3().crossVectors(a, s)
    d = radius + r
    pts = []
    t = math.asin(min(1, div(radius - r, d)))  # tight band over two circles
    for i in range(14 + 1):
        q = math.pi / 2 - t + (math.pi + 2 * t) * i / 14
        pts.append(c.clone().addScaledVector(s, (radius + 0.001) * math.cos(q)).addScaledVector(w,
            (radius + 0.001) * math.sin(q)))
    for i in range(8 + 1):
        q = -(math.pi / 2 - t) + (math.pi - 2 * t) * i / 8
        pts.append(c.clone().addScaledVector(s, d + (r + 0.001) * math.cos(q)).addScaledVector(w,
            (r + 0.001) * math.sin(q)))
    m.tube(pts, 0.0016, tone, Obj(segs=5, steps=50, closed=True))
    h = c.clone().addScaledVector(w, radius + 0.004)
    m.block(h, a, s, 0.007, 0.006, 0.006, tone)
    m.rod(h, h.clone().addScaledVector(w, 0.03).addScaledVector(s, 0.012), 0.0013, tone, Obj(segs=5))
    return result(m, c.clone().addScaledVector(s, d), a)

def screw(host, parent, opts, *_):
    """Wall plug and round-head screw; for plates, brackets and boards. depth: length below the head; it has to pass the board and enter the wall."""
    at, normal, r, depth, tone, name = fields(opts, at=undefined, normal=undefined, r=0.006, depth=0.03, tone="zinc",
        name="fixing.screw")
    m = maker(host, parent, name)
    n = unit(normal)
    A = V(at)
    def P(x, *_):
        return A.clone().addScaledVector(n, x)
    m.group.userData.nxFixing = Obj(at=arr(V(at)), normal=arr(unit(normal)))
    m.rod(P(-depth), P(0.001), r * 0.5, tone, Obj(segs=6))
    m.rod(P(-0.001), P(r * 0.5), r, tone, Obj(segs=9, top=r * 0.72))
    return result(m, P(r * 0.5), n)

def chain(host, parent, opts=undefined, *_):
    """Short chain between two points; links alternate."""
    from_ = opts["from"]
    to = opts.to
    r = opts.r
    if r is undefined:
        r = 0.0022
    link = opts.link
    if link is undefined:
        link = 0.022
    tone = opts.tone
    if tone is undefined:
        tone = "zinc"
    name = opts.name
    if name is undefined:
        name = "fixing.chain"
    m = maker(host, parent, name)
    A = V(from_)
    d = V(to).sub(A)
    l = d.length()
    n = max(1, iround(div(l, link * 0.74)))
    p = d.clone().normalize()
    u, w = take(across(p), 2)
    step = l / n
    for i in range(n):
        c = A.clone().addScaledVector(p, step * (i + 0.5))
        y = u if i % 2 else w
        h = step * 0.5 + r
        q = link * 0.3
        m.tube([c.clone().addScaledVector(p, a).addScaledVector(y, b) for a, b in [[-h, 0], [-h * 0.6, q], [h * 0.6, q],
            [h, 0], [h * 0.6, -q], [-h * 0.6, -q]]], r, tone, Obj(segs=5, steps=14, closed=True))
    return result(m, to, p)

def line(host, parent=undefined, a=undefined, b=undefined, opts=undefined, *_):
    """Hanging line between two fixings (or two points). Ends exactly on their attach points. Returns point(t)."""
    sag, r, tone, steps, segs, name = fields(opts, sag=0.05, r=0.005, tone="rubber", steps=28, segs=6, name="line")
    m = maker(host, parent, name)
    A = V(default(get(a, "attach"), a))
    B = V(default(get(b, "attach"), b))
    def point(t, *_):
        return [A.x + (B.x - A.x) * t, A.y + (B.y - A.y) * t - 4 * sag * t * (1 - t), A.z + (B.z - A.z) * t]
    m.tube([point(i / 12) for i in range(13)], r, tone, Obj(segs=segs, steps=steps))
    m.group.userData.nxLine = Obj(a=arr(A), b=arr(B))
    return Obj(group=m.group, point=point)

def pullOf(a, b, sag=undefined):
    """Direction in which a sagging line leaves `a` towards `b`: use it as `pull`."""
    if sag is undefined:
        sag = 0.05
    return arr(T.Vector3(b[0] - a[0], b[1] - a[1] - 4 * sag, b[2] - a[2]).normalize())

def mountPoints(root):
    """Points on the mounting plane where a fixing enters the wall, in the object's frame."""
    root.updateMatrixWorld(True)
    inverse = root.matrixWorld.clone().invert()
    out = []
    def fn(o, *_):
        f = o.userData.nxFixing
        if not get(f, "at"):
            return
        m = inverse.clone().multiply(o.matrixWorld)
        p = T.Vector3(*f.at).applyMatrix4(m)
        n = T.Vector3(*f.normal).transformDirection(m)
        out.append(Obj(at=arr(p), normal=arr(n)))
    root.traverse(fn)
    return out

FIXING_CATALOG = freeze_data(Obj(screwEye=screwEye, hookKnot=hookKnot, railKnot=railKnot, crimpLoop=crimpLoop,
    turnbuckle=turnbuckle, pulley=pulley, cableClip=cableClip, insulator=insulator, strapBuckle=strapBuckle,
    clothesPeg=clothesPeg, gland=gland, wireNail=wireNail, cableTie=cableTie, screw=screw, chain=chain))
