# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/street_lamps.js. Do not edit.
"""NEngine Street Lamps by Period and Place (1:1 Metres)

Oil, gas, arc, filament, discharge and LED lamps, from a stone lantern to a new head on an old arm.

  const lamp = createPeriodStreetLamp(K, street, { variant: 'gas_post', height: 3.1 });
  lamp.userData.api.setLit(1);   // 0 by day, 1 at night; dims in between

Posts stand on their origin. Wall lamps have their origin on the wall plane and reach along local +Z.
Strung lamps take `a` and `b`, points on two walls in the parent's frame. Every lamp declares its light
through the emitter contract with a source of its period and owns no `THREE.Light`; it is dark until lit.
"""
import math
from ...js import (Obj, RangeError, at as js_at, default, div, fields, fixed, flat as js_flat, freeze_data, get,
    has_own, irange, iround, join, keys, merge, nil, omit, rem, slice_of, take, text, truthy, undefined)
from ...core import three as T
from ...core.emitter_tags import createEmitterState, paintGlow, tagEmitter
from ...core.light_sources import resolveLightSource
from ..common import uid, expose
from ..bodies import bodySpec
from ..physical import defineVariants, designRow
from ...validation.spatial_tags import tagProp
from .atlas import createSheetAtlas
from .raster import shade
from .surfaces import surfaceMaterial
from .fixings import (cableClip, cableTie, crimpLoop, gland, line, mountPoints, pulley, railKnot, screw, screwEye,
    turnbuckle, pullOf)

OUT = [0, 0, 1]
IRON = "#26292A"

def lantern(c, p, x, y=undefined, z=undefined, opts=undefined):
    """Glazed lantern of `n` sides standing on y; `missing` leaves a pane out. The flame or lamp sits inside."""
    s, n, colour, missing, flat = fields(opts, s=1, n=6, colour=IRON, missing=-1, flat=False)
    k = c.k
    g = k.anchor(p, "lantern", x, y, z)
    h = 0.32 * s
    r0 = 0.088 * s
    r1 = 0.14 * s
    turn = div(math.pi, n)
    def at(i=undefined, r=undefined, *_):
        a = div(i, n) * math.pi * 2 + turn
        return [r * math.cos(a), r * math.sin(a)]
    k.cyl(g, colour, 0, -0.015 * s, 0, r0 * 0.8, 0.03 * s, Obj(segs=n, top=r0 * 1.14,
        metal=True)).rotation.y = 0 if n == 4 else math.pi / 2 - turn
    k.cyl(g, colour, 0, -0.05 * s, 0, 0.013 * s, 0.06 * s, Obj(segs=6, metal=True))
    for i in irange(n):
        ax, az = take(at(i, r0), 2)
        bx, bz = take(at(i, r1), 2)
        cx, cz = take(at(i + 1, r0), 2)
        dx, dz = take(at(i + 1, r1), 2)
        k.rod(g, colour, [ax, 0, az], [bx, h, bz], 0.0085 * s, Obj(segs=5))
        if i != missing:
            c.glass(g, pane([[ax, 0.006, az], [cx, 0.006, cz], [dx, h - 0.006, dz], [bx, h - 0.006, bz]], 0.93))
    k.cyl(g, colour, 0, h + 0.012 * s, 0, r1 * 1.3, 0.024 * s, Obj(segs=n * 2, metal=True))
    if not flat:
        k.cyl(g, colour, 0, h + 0.08 * s, 0, r1 * 1.2, 0.112 * s, Obj(segs=n * 2, top=0.04 * s, metal=True))
        k.lathe(g, colour, [[0, 0], [0.03 * s, 0.004], [0.036 * s, 0.04], [0.02 * s, 0.05], [0.026 * s, 0.075], [0,
            0.1]], 0, h + 0.132 * s, 0, Obj(segs=10))
    c.core(g, 0, h * 0.42, 0, 0.02 * s)
    return g

def pane(q, inset, *_):
    # thin closed pane, drawn in from its frame
    A = [[x * inset, y, z * inset] for x, y, z, *_ in q]
    B = [[x * 0.955, y, z * 0.955] for x, y, z, *_ in A]
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(js_flat([*A, *B]), 3))
    geo.setAttribute("uv", T.Float32BufferAttribute([0.5] * 16, 2))
    geo.setIndex([0, 1, 2, 0, 2, 3, 5, 4, 7, 5, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3,
        4, 0])
    return geo

def plateOnWall(k, g, x, y, w, h, colour=undefined):
    if colour is undefined:
        colour = IRON
    k.box(g, colour, x, y, 0.006, w, h, 0.012, Obj(metal=True))
    for s in [-1, 1]:
        screw(k, g, Obj(at=[x, y + s * h * 0.38, 0.012], normal=OUT, r=0.009, depth=0.05))

def wiring(k, g):
    return k.anchor(g, "fixing.cable", 0, 0, 0)

def wallSupply(k, g, to, x=0.09, y=0.1, down=0.5):
    # cable from the wall along the arm into the lamp
    s = gland(k, g, Obj(at=[x, y - down, 0], normal=OUT, r=0.005)).attach
    k.tube(wiring(k, g), "#1C1B1A", [s, [x, y - down + 0.05, 0.012], [x, y - down * 0.4, 0.006], [x, y - 0.04, 0.012],
        [x * 0.5, y, 0.05], *to], 0.005, Obj(segs=5, steps=34))
    for t in [0.3, 0.7]:
        cableClip(k, g, Obj(at=[x, y - down * t, 0], normal=OUT, along=[0, 1, 0], r=0.005))

def shaft(H, foot=undefined, *_):
    if foot is undefined:
        foot = 0.13
    return [[0, -0.02], [foot, -0.02], [foot, 0.1], [foot * 0.88, 0.13], [foot * 0.77, 0.42], [foot * 0.92, 0.46],
        [foot * 0.58, 0.52], [foot * 0.45, 0.6], [foot * 0.38, H * 0.55], [foot * 0.5, H * 0.555], [foot * 0.5,
        H * 0.575], [foot * 0.34, H * 0.585], [foot * 0.28, H - 0.08], [foot * 0.43, H - 0.06], [foot * 0.43, H - 0.03],
        [foot * 0.24, H], [0, H]]

def baseBolts(k, g, r, y):
    for i in range(4):
        a = math.pi / 4 + i * math.pi / 2
        k.cyl(g, "#6F6A60", r * math.cos(a), y, r * math.sin(a), 0.014, 0.02, Obj(segs=6, metal=True))

def span(k, g=undefined, opts=undefined):
    """Line across a street with real anchors: eye, crimped loop, turnbuckle. Returns the line."""
    a, b, sag, r = opts.a, opts.b, opts.sag, opts.r
    d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    flat = math.hypot(d[0], d[2])
    n = [div(d[0], flat), 0, div(d[2], flat)]
    m = [-v for v in n]
    up = pullOf(a, b, sag)
    back = pullOf(b, a, sag)
    def fn(item):
        p, q, pull = take(item, 3)
        f = k.anchor(g, "plate", p[0], p[1], p[2], math.atan2(q[0], q[2]))
        k.box(f, "#77756E", 0, 0, 0.004, 0.09, 0.13, 0.008, Obj(metal=True))
        for y in [-0.047, 0.047]:
            screw(k, f, Obj(at=[0, y, 0.008], normal=OUT, r=0.009, depth=0.05))
        return screwEye(k, g, Obj(at=[v + q[i] * 0.008 for i, v in enumerate(p)], normal=q, pull=pull, r=r, size=0.02))
    ends = [fn(v) for v in [[a, n, up], [b, m, back]]]
    tb = turnbuckle(k, g, Obj(at=ends[1].attach, pull=back, size=0.16))
    A = crimpLoop(k, g, Obj(eye=ends[0], pull=up, r=r * 0.8))
    B = crimpLoop(k, g, Obj(eye=Obj(attach=tb.attach, axis=tb.axis, wire=tb.wire), pull=back, r=r * 0.8))
    return merge(line(k, g, A, B, Obj(sag=sag, r=r, tone="iron", steps=30)), d=d, flat=flat, n=n)

def stone_lantern(c=undefined, g=undefined, opts=undefined, *_):
    H = opts.height
    # foot, shaft, platform, fire box with four openings, roof, jewel
    def fn(s=undefined, *_):
        def fn(u=undefined, v=undefined, *_):
            q = skin(u, v)
            p = -18 if math.sin(u * 91) * math.sin(v * 87) > 0.86 else 0
            return [q[0] + p, q[1] + p, q[2] + p]
        return s.each(fn)
    k = c.k
    tone = "#8F897B"
    skin = surfaceMaterial("concrete", Obj(tone=tone, seed=5, years=60))
    st = k.face(0.6, 0.6, fn, Obj(ppm=200))
    s = H / 1.9
    def block(y, h, r, top=undefined, segs=undefined, *_):
        if top is undefined:
            top = r
        if segs is undefined:
            segs = 6
        geo = T.CylinderGeometry(top * s, r * s, h * s, segs)
        m = k.piece(g, geo, [[0, geo.attributes.position.count, st, False]], "matte", 0, (y + h / 2) * s, 0)
        return m
    block(0, 0.14, 0.36, 0.33)
    block(0.14, 0.1, 0.24, 0.17)
    block(0.24, 0.72, 0.13, 0.125, 16)
    block(0.96, 0.08, 0.17, 0.28)
    block(1.04, 0.09, 0.31, 0.31)
    for i in range(6):
        a = i * math.pi / 3
        k.box(g, tone, 0.2 * s * math.sin(a), 1.27 * s, 0.2 * s * math.cos(a), 0.09 * s, 0.28 * s,
            0.09 * s).rotation.y = a
    for i in range(6):
        a = (i + 0.5) * math.pi / 3
        q = c.glass(g, T.BoxGeometry(0.13 * s, 0.27 * s, 0.008 * s))
        q.position.set(0.165 * s * math.sin(a), 1.27 * s, 0.165 * s * math.cos(a))
        q.rotation.y = a
    block(1.41, 0.19, 0.45, 0.13)
    block(1.6, 0.06, 0.13, 0.15, 12)
    block(1.66, 0.13, 0.11, 0.1, 14)
    block(1.79, 0.11, 0.1, 0.012, 14)
    c.core(g, 0, 1.24 * s, 0, 0.018)

def oil_strung(c=undefined, g=undefined, opts=undefined, *_):
    a, b, sag = fields(opts, a=[-3, 5, 0], b=[3, 5, 0], sag=0.35)
    # lantern let down on a rope over a pulley, rope tied off at a cleat
    k = c.k
    d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    flat = math.hypot(d[0], d[2])
    n = [div(d[0], flat), 0, div(d[2], flat)]
    back = [-v for v in n]
    up = pullOf(a, b, sag)
    low = [b[0], b[1] - 2.6, b[2]]
    e = screwEye(k, g, Obj(at=a, normal=n, pull=up, r=0.008, size=0.026, tone="iron"))
    w = pulley(k, g, Obj(at=b, normal=back, pull=pullOf(b, a, sag), pull2=[0, -1, 0], r=0.008, wheel=0.05, reach=0.11))
    ring = railKnot(k, g, Obj(at=e.attach, axis=e.axis, radius=e.wire, pull=up, r=0.008, turns=1))
    rope = line(k, g, ring, Obj(attach=w.attach), Obj(sag=sag, r=0.008, tone="hemp", steps=34))
    bar = [w.attach2[0], low[1], w.attach2[2]]
    k.rod(g, IRON, [b[0], low[1], b[2]], [bar[0] + back[0] * 0.05, bar[1], bar[2] + back[2] * 0.05], 0.011)
    k.box(g, IRON, b[0] + back[0] * 0.006, low[1], b[2] + back[2] * 0.006, 0.07, 0.12, 0.07, Obj(metal=True))
    tie = railKnot(k, g, Obj(at=bar, axis=back, radius=0.011, pull=[0, 1, 0], r=0.008))
    line(k, g, tie, Obj(attach=w.attach2), Obj(sag=0, r=0.008, tone="hemp", steps=12))
    m = rope.point(0.5)
    f = k.anchor(g, "hung", m[0], m[1], m[2])
    railKnot(k, f, Obj(at=[0, 0, 0], axis=n, radius=0.008, pull=[0, -1, 0], r=0.006, turns=2, tail=0.05))
    k.rod(f, IRON, [0, -0.028, 0], [0, -0.14, 0], 0.006)
    lantern(c, f, 0, -0.72, 0, Obj(s=1.35, n=4, colour="#3A3A36"))
    c.origin = f

def oil_bracket(c=undefined, g=undefined, opts=undefined, *_):
    reach = opts.reach
    if reach is undefined:
        reach = 0.55
    k = c.k
    plateOnWall(k, g, 0, 0, 0.08, 0.32)
    k.tube(g, IRON, [[0, -0.1, 0.012], [0, 0.03, reach * 0.35], [0, 0.12, reach * 0.8], [0, 0.1, reach]], 0.012,
        Obj(steps=16))
    k.cyl(g, IRON, 0, 0.075, reach, 0.13, 0.012, Obj(segs=18, metal=True))
    k.lathe(g, "#4B4A45", [[0, 0.16], [0.03, 0.15], [0.05, 0.09], [0.16, 0.02], [0.155, 0.015], [0, 0.04]], 0, 0.28,
        reach, Obj(segs=18))
    for s in [-1, 1]:
        k.rod(g, IRON, [s * 0.12, 0.08, reach], [s * 0.13, 0.305, reach], 0.005)
    c.glass(g, lathe([[0, -0.1], [0.05, -0.09], [0.1, -0.02], [0.112, 0.07], [0.1, 0.16], [0.094, 0.16], [0.105, 0.07],
        [0.094, -0.015], [0.046, -0.083], [0, -0.092]], 20)).position.set(0, 0.1, reach)
    c.core(g, 0, 0.12, reach, 0.014)

def gas_post(c=undefined, g=undefined, opts=undefined, *_):
    H = opts.height
    k = c.k
    top = H - 0.62
    k.lathe(g, "#23322D", shaft(top, 0.15), 0, 0, 0, Obj(segs=16))
    baseBolts(k, g, 0.19, 0.012)
    k.cyl(g, "#8F8B80", 0, 0.004, 0, 0.26, 0.012, Obj(segs=12))
    k.rod(g, "#23322D", [-0.26, top - 0.22, 0], [0.26, top - 0.22, 0], 0.012)  # rest for the lamplighter's ladder
    for s in [-1, 1]:
        k.cyl(g, "#23322D", s * 0.265, top - 0.22, 0, 0.018, 0.03, Obj(segs=8, metal=True)).rotation.z = math.pi / 2
    lantern(c, g, 0, top + 0.07, 0, Obj(s=1.3, n=4, colour="#23322D"))

def gas_bracket(c=undefined, g=undefined, opts=undefined, *_):
    reach = opts.reach
    if reach is undefined:
        reach = 0.5
    k = c.k
    plateOnWall(k, g, 0, 0.02, 0.075, 0.36)
    k.tube(g, IRON, [[0, -0.12, 0.012], [0, 0.06, reach * 0.3], [0, 0.17, reach * 0.7], [0, 0.13, reach]], 0.013,
        Obj(steps=16))
    k.tube(g, IRON, [[0, 0.15, 0.012], [0, 0.185, reach * 0.34], [0, 0.11, reach * 0.42], [0, 0.075, reach * 0.33]],
        0.007, Obj(steps=12, segs=6))
    # gas pipe
    k.tube(wiring(k, g), "#7C6A3E", [[0.05, -0.6, -0.02], [0.05, -0.6, 0.02], [0.05, -0.3, 0.012], [0.045, 0.02, 0.014],
        [0.02, 0.12, reach * 0.35], [0.014, 0.19, reach * 0.72], [0, 0.14, reach]], 0.006, Obj(segs=6, steps=34))
    k.rod(g, IRON, [0, 0.13, reach], [0, 0.03, reach], 0.007)
    lantern(c, g, 0, -0.44, reach, Obj(s=0.92))

def arc_mast(c=undefined, g=undefined, opts=undefined, *_):
    H = opts.height
    # tall iron mast, crook, globe on a hoist
    k = c.k
    k.lathe(g, "#2B302F", shaft(H - 0.5, 0.17), 0, 0, 0, Obj(segs=16))
    baseBolts(k, g, 0.22, 0.012)
    k.cyl(g, "#8F8B80", 0, 0.004, 0, 0.3, 0.012, Obj(segs=12))
    k.tube(g, "#2B302F", [[0, H - 0.52, 0], [0, H - 0.1, 0.04], [0, H + 0.12, 0.4], [0, H + 0.02, 0.86], [0, H - 0.12,
        0.92]], 0.024, Obj(steps=22))
    k.tube(g, "#2B302F", [[0, H - 0.9, 0.03], [0, H - 0.5, 0.34], [0, H - 0.1, 0.62], [0, H + 0.03, 0.74]], 0.012,
        Obj(steps=14))
    k.rod(g, "#2B302F", [0, H - 0.13, 0.92], [0, H - 0.3, 0.92], 0.01)
    k.lathe(g, "#3A3F3E", [[0, 0.36], [0.05, 0.35], [0.06, 0.1], [0.19, 0.03], [0.185, 0.02], [0, 0.04]], 0, H - 0.64,
        0.92, Obj(segs=18))
    c.glass(g, sphereGeo(0.17)).position.set(0, H - 0.76, 0.92)
    c.core(g, 0, H - 0.76, 0.92, 0.02)

def dish_bracket(c=undefined, g=undefined, opts=undefined, *_):
    reach, colour = fields(opts, reach=0.8, colour="#35564C")
    # enamel dish on a swan neck
    k = c.k
    plateOnWall(k, g, 0, 0, 0.09, 0.28)
    k.tube(g, "#3A3C3B", [[0, -0.08, 0.012], [0, 0.1, reach * 0.2], [0, 0.3, reach * 0.55], [0, 0.26, reach * 0.92], [0,
        0.12, reach]], 0.014, Obj(steps=20))
    k.lathe(g, colour, [[0, 0.13], [0.04, 0.125], [0.05, 0.05], [0.2, -0.02], [0.24, -0.05], [0.235, -0.056], [0.045,
        0.03], [0, 0.035]], 0, 0.03, reach, Obj(segs=24))
    c.bulb(g, 0, -0.03, reach, 0.042)
    wallSupply(k, g, [[0.02, 0.19, reach * 0.35], [0.016, 0.315, reach * 0.62], [0.014, 0.24, reach * 0.95], [0, 0.15,
        reach]])

def strung_disc(c=undefined, g=undefined, opts=undefined, *_):
    a, b, sag, at, r, colour = fields(opts, a=[-3, 5, 0], b=[3, 5, 0], sag=0.22, at=0.5, r=0.28, colour="#8E9490")
    k = c.k
    wire = 0.005
    s = span(k, g, Obj(a=a, b=b, sag=sag, r=wire))
    p = s.point(at)
    h = k.anchor(g, "disc", p[0], p[1] - 0.05, p[2], math.atan2(s.d[0], s.d[2]))
    w = 0.0045
    side = [s.n[2], 0, -s.n[0]]
    box = [v + side[i] * 0.16 + s.n[i] * 0.03 - (0.1 if i == 1 else 0) for i, v in enumerate(a)]
    q = k.anchor(g, "junction", *box, math.atan2(s.n[0], s.n[2]))
    k.box(q, "#B9B6AA", 0, 0, 0, 0.1, 0.1, 0.06)
    for x in [-0.036, 0.036]:
        screw(k, q, Obj(at=[x, x, 0.03], normal=OUT, r=0.005, depth=0.08))
    out = gland(k, g, Obj(at=[box[0], box[1] + 0.05, box[2]], normal=[0, 1, 0], r=w)).attach
    def beside(t):
        v = s.point(t)
        v[1] -= wire + w
        return v
    n = max(2, iround(s.flat * at * 2))
    pts = [out, [out[0], out[1] + 0.03, out[2]]]
    for i in range(n + 1):
        t = 0.05 + (at - 0.09) * i / n
        pts.append(beside(t))
        cableTie(k, g, Obj(at=s.point(t), axis=s.d, radius=wire, side=[0, -1, 0], r=w))
        if i < n:
            m = beside(t + (at - 0.09) / n / 2)
            m[1] -= 0.022
            pts.append(m)
    pts.extend([[p[0] - s.n[0] * 0.1, p[1] - 0.035, p[2] - s.n[2] * 0.1], [p[0] - s.n[0] * 0.045, p[1] - 0.05,
        p[2] - s.n[2] * 0.045]])
    k.tube(wiring(k, g), "#1C1B1A", pts, w, Obj(segs=5, steps=len(pts) * 4))
    for z in [-0.026, 0.026]:
        k.box(h, "#77756E", 0, 0.035, z, 0.03, 0.05, 0.012, Obj(metal=True))
    k.box(h, IRON, 0, 0.004, 0, 0.055, 0.04, 0.085, Obj(metal=True))
    k.lathe(h, colour, [[0, 0], [0.07, -0.004], [0.1, -0.035], [r * 0.82, -0.082], [r, -0.13], [r - 0.012, -0.136],
        [r * 0.8, -0.1], [0, -0.09]], 0, 0, 0, Obj(segs=26))
    c.glass(h, lathe([[0, -0.096], [r * 0.5, -0.101], [r * 0.42, -0.15], [0, -0.17]], 18))
    c.core(h, 0, -0.13, 0, 0.012)
    c.origin = h
    c.down = True

def concrete_post(c=undefined, g=undefined, opts=undefined, *_):
    H, reach = fields(opts, height=undefined, reach=1.1)
    k = c.k
    tone = "#A39E92"
    skin = surfaceMaterial("concrete", Obj(tone=tone, seed=7, years=45))
    f = k.face(0.7, 2, lambda s=undefined, *_: s.each(lambda u=undefined, v=undefined, *_: skin(u, v)), Obj(ppm=120))
    geo = T.CylinderGeometry(0.07, 0.13, H - 0.3, 8)
    k.piece(g, geo, [[0, geo.attributes.position.count, f, False]], "matte", 0, (H - 0.3) / 2, 0)
    k.box(g, "#5E6162", 0, 0.75, 0.112, 0.09, 0.3, 0.014, Obj(metal=True))
    k.tube(g, tone, [[0, H - 0.32, 0], [0, H - 0.02, 0.06], [0, H + 0.16, reach * 0.45], [0, H + 0.2, reach]], 0.05,
        Obj(steps=18, segs=10, metal=False))
    k.lathe(g, "#7D8283", [[0, 0.1], [0.05, 0.09], [0.13, 0.03], [0.14, 0], [0, 0]], 0, H + 0.12, reach + 0.04,
        Obj(segs=18))
    c.glass(g, lathe([[0, 0], [0.12, 0], [0.13, -0.09], [0.08, -0.17], [0, -0.19]], 18)).position.set(0, H + 0.119,
        reach + 0.04)
    c.core(g, 0, H + 0.04, reach + 0.04, 0.02)
    c.down = True

def steel_cobra(c=undefined, g=undefined, opts=undefined, *_):
    H, reach, heads, colour = fields(opts, height=undefined, reach=1.2, heads=1, colour="#8B9296")
    k = c.k
    k.cyl(g, "#A19B8E", 0, 0.006, 0, 0.26, 0.02, Obj(segs=12))
    k.box(g, shade(colour, -18), 0, 0.023, 0, 0.28, 0.014, 0.28, Obj(metal=True))
    baseBolts(k, g, 0.16, 0.04)
    k.cyl(g, colour, 0, 0.63, 0, 0.085, 1.2, Obj(segs=12, top=0.08, metal=True))
    k.cyl(g, colour, 0, 1.23 + (H - 1.23) / 2, 0, 0.066, H - 1.23, Obj(segs=10, top=0.04, metal=True))
    k.box(g, shade(colour, -26), 0, 0.75, 0.081, 0.08, 0.32, 0.012, Obj(metal=True))
    for i in irange(heads):
        s = -1 if i else 1
        k.tube(g, colour, [[0, H - 0.02, 0], [0, H + 0.14, s * reach * 0.2], [0, H + 0.25, s * reach * 0.65], [0,
            H + 0.27, s * reach]], 0.026, Obj(steps=14))
        q = k.anchor(g, "head", 0, H + 0.265, s * (reach + 0.24))
        m = k.lathe(q, shade(colour, 14), [[0, -0.28], [0.05, -0.25], [0.11, -0.02], [0.12, 0.14], [0.07, 0.3], [0,
            0.32]], 0, 0, 0, Obj(segs=14))
        m.rotation.x = s * math.pi / 2
        m.scale.z = 0.5
        l = c.glass(q, lathe([[0, 0], [0.085, 0], [0.07, -0.05], [0, -0.07]], 14))
        l.position.set(0, -0.04, s * 0.06)
        l.scale.z = 1.7
        c.core(q, 0, -0.07, s * 0.06, 0.014)
    c.down = True

def led_post(c=undefined, g=undefined, opts=undefined, *_):
    H, reach = fields(opts, height=undefined, reach=0.5)
    k = c.k
    k.cyl(g, "#9A968C", 0, 0.005, 0, 0.24, 0.016, Obj(segs=12))
    baseBolts(k, g, 0.15, 0.022)
    k.cyl(g, "#4A4E50", 0, H / 2, 0, 0.07, H, Obj(segs=14, top=0.05, metal=True))
    k.box(g, "#4A4E50", 0, H - 0.06, reach / 2, 0.05, 0.05, reach, Obj(metal=True))
    k.box(g, "#5B6062", 0, H - 0.05, reach + 0.24, 0.26, 0.05, 0.56, Obj(metal=True))
    for i in range(6):
        k.box(g, "#6B7072", 0, H - 0.012, reach + 0.07 + i * 0.07, 0.22, 0.026, 0.012, Obj(metal=True))
    l = c.glass(g, T.BoxGeometry(0.21, 0.008, 0.46))
    l.position.set(0, H - 0.08, reach + 0.24)
    c.core(g, 0, H - 0.09, reach + 0.24, 0.006)
    c.down = True

def led_retrofit(c=undefined, g=undefined, opts=undefined, *_):
    reach, colour = fields(opts, reach=0.85, colour="#5E5A50")
    # new head clamped to an arm that carried another lamp
    k = c.k
    k.box(g, colour, 0, 0, 0.01, 0.12, 0.26, 0.018, Obj(metal=True))
    for x, y in [[-0.04, 0.1], [0.04, 0.1], [-0.04, -0.1]]:
        screw(k, g, Obj(at=[x, y, 0.019], normal=OUT, r=0.011, tone="iron", depth=0.06))
    k.tube(g, colour, [[0, -0.06, 0.012], [0, 0.1, reach * 0.25], [0, 0.26, reach * 0.62], [0, 0.27, reach]], 0.019,
        Obj(steps=14))
    k.box(g, "#9DA0A0", 0, 0.262, reach + 0.02, 0.07, 0.055, 0.1, Obj(metal=True))
    k.box(g, "#C3C5C2", 0, 0.255, reach + 0.21, 0.17, 0.034, 0.32, Obj(metal=True))
    l = c.glass(g, T.BoxGeometry(0.13, 0.01, 0.25))
    l.position.set(0, 0.234, reach + 0.21)
    c.core(g, 0, 0.225, reach + 0.21, 0.005)
    c.down = True
    wallSupply(k, g, [[0.02, 0.13, reach * 0.4], [0.026, 0.22, reach * 0.72], [0.02, 0.24, reach]], 0.1, 0.04, 0.55)
    cableTie(k, g, Obj(at=[0, 0.262, reach * 0.8], axis=[0, 0, 1], radius=0.019, side=[1, -1, 0], r=0.005))
BUILD = Obj(stone_lantern=stone_lantern, oil_strung=oil_strung, oil_bracket=oil_bracket, gas_post=gas_post,
    gas_bracket=gas_bracket, arc_mast=arc_mast, dish_bracket=dish_bracket, strung_disc=strung_disc,
    concrete_post=concrete_post, steel_cobra=steel_cobra, led_post=led_post, led_retrofit=led_retrofit)

def lathe(pts, segs, *_):
    return T.LatheGeometry([T.Vector2(x, y) for x, y, *_ in pts], segs)

def sphereGeo(r):
    def fn(_, i):
        a = -math.pi / 2 + i * math.pi / 12
        return [r * math.cos(a) if truthy(rem(i, 12)) else 0, r * math.sin(a)]
    return lathe([fn(undefined, i) for i in range(13)], 24)

def M(matte, metal, fill=0.35):
    return Obj(material=Obj({"sheet.matte": Obj(material=matte), "sheet.metal": Obj(material=metal, fill=fill),
        "streetlamp.glass": Obj(material="sodaGlass", fill=0.25), "streetlamp.core": Obj(mode="skip")}), fallback=metal)
# key: form, light source, lumens, height, period, places, style, materials, mass rules, label, note
ROWS = Obj(stone_lantern=["stone", "olive_oil_lamp", 20, 1.9, [1600, None], ["japanese"], "japanese", ["granite",
    "paper"], M("granite", "steel"), "Stone lantern with a six-sided fire box",
    "Papered openings; lit with a small oil flame."], oil_strung=["strung", "whale_oil_lamp", 60, None, [1745, 1840],
    ["french", "belgian"], "neoclassical", ["wroughtIron", "sodaGlass"], M("pine", "wroughtIron", 0.3),
    "Oil lantern let down on a rope across the street",
    "The rope runs over a pulley to a cleat, where the lamplighter unties it."], oil_bracket=["bracket",
    "whale_oil_lamp", 20, None, [1720, 1830], ["english", "american"], "georgian", ["wroughtIron", "sodaGlass"],
    M("pine", "wroughtIron", 0.5), "Glass-bowl oil lamp on a wall bracket", None], gas_post=["post", "gas_flame", 201,
    3.1, [1814, 1920], ["english", "european", "american"], "victorian", ["castIron", "sodaGlass"], M("concrete",
    "castIron", 0.3), "Cast-iron gas post with a square lantern and ladder rest",
    "Posts of 8 to 10 feet were usual in the surveyed English town."], gas_bracket=["bracket", "gas_mantle", 700, None,
    [1890, 1950], ["european", "levantine"], "victorian", ["wroughtIron", "sodaGlass"], M("pine", "wroughtIron", 0.5),
    "Six-sided gas lantern on a scrolled bracket", None], arc_mast=["post", "carbon_arc", None, 7.5, [1878, 1925],
    ["american", "french", "english"], "industrial", ["castIron", "sodaGlass"], M("concrete", "castIron", 0.22),
    "Open-arc globe on a tall iron mast", None], dish_bracket=["bracket", "tungsten", 800, None, [1908, 1965],
    ["american", "european", "levantine"], "industrial", ["steel", "sodaGlass"], M("pine", "steel", 0.3),
    "Enamel dish on a swan-neck wall arm", None], strung_disc=["strung", "tungsten", 1500, None, [1930, None],
    ["turkish", "italian", "european"], "vernacular", ["steel", "sodaGlass"], M("abs", "steel", 0.45),
    "Enamel disc on a tensioned wire across a lane", None], concrete_post=["post", "mercury", 6000, 6, [1950, 1990],
    ["british", "east_european"], "modernist", ["concrete", "steel"], M("concrete", "steel", 0.3),
    "Precast concrete column with a mercury bowl", None], steel_cobra=["post", "sodium_high", 10000, 8, [1967, None],
    ["american", "european", "asian"], "modern", ["steel", "polycarbonate"], M("concrete", "steel", 0.2),
    "Galvanised column with a sodium head", None], led_post=["post", "led_cool", 6000, 5, [2009, None], ["european",
    "asian", "american"], "contemporary", ["aluminium", "polycarbonate"], M("concrete", "aluminium", 0.25),
    "Slim column with a flat LED head", None], led_retrofit=["bracket", "led_cool", 3500, None, [2009, None],
    ["turkish", "european"], "contemporary", ["steel", "aluminium"], M("concrete", "steel", 0.3),
    "New LED head on an old wall arm", None])
# Default size [w, d, h] in metres and mass in kilograms, measured from the default geometry of each row.
MEASURED = Obj(stone_lantern=[0.779, 0.9, 1.9, 519], oil_strung=[6.054, 0.491, 2.719, 43.3], oil_bracket=[0.315, 0.748,
    0.6, 15.7], gas_post=[0.56, 0.52, 3.258, 142], gas_bracket=[0.335, 0.705, 0.808, 26.5], arc_mast=[0.6, 1.41, 7.669,
    221], dish_bracket=[0.48, 1.078, 0.736, 11.4], strung_disc=[6.084, 0.556, 0.529, 36.9], concrete_post=[0.276, 1.41,
    6.247, 419], steel_cobra=[0.52, 2.02, 8.329, 157], led_post=[0.48, 1.26, 5.004, 50.1], led_retrofit=[0.197, 1.261,
    0.815, 9.3])

def variantRow(key, r, m):
    return designRow(Obj(id=f"streetlamp.{text(key)}", family="streetlamp", form=r[0], label=r[9], eraStart=r[4][0],
        eraEnd=r[4][1], culture=r[5], style=r[6], materials=r[7], factory="createPeriodStreetLamp",
        options=Obj(variant=key), body=r[8], size=slice_of(m, 0, 3), kg=m[3], range=Obj(w=[m[0] * 0.5, m[0] * 2.5],
        d=[m[1] * 0.5, m[1] * 2.5], h=[m[2] * 0.6, m[2] * 1.8]),
        note=f"{f"{text(r[10])} " if js_at(r, 10) else ""}A composite period form; dates are working assumptions within the years of its light source."))
STREET_LAMP_VARIANTS = defineVariants([variantRow(k, ROWS[k], MEASURED[k]) for k in [k for k in keys(ROWS)
    if MEASURED[k]]])
STREET_LAMP_KEYS = freeze_data(keys(ROWS))

def streetLampMatter(key):
    return default(get(js_at(ROWS, key), 8), None)

def createPeriodStreetLamp(K, parent, opts=undefined):
    """Builds a street lamp. `height` for posts, `reach` for arms, `a`, `b` and `sag` for strung lamps, `missing`
    for a lost pane, `lumens` and `source` to override the period's light, `atlas` to share a street's texture.
    API: `setLit(u)`, 0 dark to 2. Anchors: `light`.
    """
    if opts is undefined:
        opts = Obj()
    variant = opts.variant
    if variant is undefined:
        variant = "gas_post"
    shared = opts.atlas
    if shared is undefined:
        shared = None
    x = opts.x
    if x is undefined:
        x = 0
    y = opts.y
    if y is undefined:
        y = 0
    z = opts.z
    if z is undefined:
        z = 0
    yaw = opts.yaw
    if yaw is undefined:
        yaw = 0
    lit = opts.lit
    if lit is undefined:
        lit = 0
    priority = opts.priority
    if priority is undefined:
        priority = 1
    o = omit(opts, "variant", "atlas", "x", "y", "z", "yaw", "lit", "priority")
    if not has_own(ROWS, variant):
        raise RangeError(f"createPeriodStreetLamp: unknown variant \"{text(variant)}\" (expected {join(STREET_LAMP_KEYS, ", ")})")
    form, period, flux, tall = take(ROWS[variant], 4)
    source = default(o.source, period)
    src = resolveLightSource(source)
    name = uid("PeriodStreetLamp", opts.name)
    k = createSheetAtlas(K, Obj(width=1024)) if nil(shared) else shared
    height = default(o.height, tall)
    if tall and not (height >= tall * 0.6 and height <= tall * 1.7):
        raise RangeError(f"createPeriodStreetLamp: {text(variant)} stands {fixed(tall * 0.6, 1)} to {fixed(tall * 1.7, 1)} m high (got {text(height)})")
    if form == "strung" and (truthy(o.a) or truthy(o.b)) and not math.hypot(default(get(o.b, 0), 0) - default(get(o.a,
            0), 0), default(get(o.b, 2), 0) - default(get(o.a, 2), 0)) > 1:
        raise RangeError(f"createPeriodStreetLamp: {text(variant)} needs a and b more than 1 m apart")
    g = K.anchor(parent, name, x, y, z)
    g.rotation.y = yaw
    def own(label=undefined, tone=undefined):
        m = K.mat(tone, 0.4, 0, Obj(unique=True, name=label, emissive="#000000", emissiveIntensity=0))
        return m
    paper = variant == "stone_lantern"
    glass = own("streetlamp.glass", "#D9CFB4" if paper else "#CBC6B5")
    core = own("streetlamp.core", "#E9E4D4")
    cores = []
    def glass_2(p, geo, *_):
        K.ensureOutward(geo)
        if not truthy(geo.attributes.normal):
            geo.computeVertexNormals()
        m = K.solid(K.mesh(p, geo, glass))
        m.userData.nxNoBake = True
        return m
    def core_2(p, u=undefined, v=undefined, w=undefined, r=undefined, *_):
        cores.append([p, u, v, w])
        m = K.solid(K.mesh(p, sphereGeo(r), core, u, v, w))
        m.userData.nxNoBake = True
        return m
    def bulb(p, u, v, w, r, *_):
        cores.append([p, u, v, w])
        m = K.solid(K.mesh(p, sphereGeo(r), glass, u, v, w))
        m.userData.nxNoBake = True
        return m
    c = Obj(k=k, origin=g, down=False, glass=glass_2, core=core_2, bulb=bulb)
    BUILD[variant](c, g, merge(o, height=height))
    light = K.anchor(cores[0][0], f"{text(name)}.light", cores[0][1], cores[0][2], cores[0][3])
    # An authored look for rigs without photometry; the flux itself comes from the emitter.
    tone = "#FFB35C" if src.kelvin.value < 2300 else "#FFD9A0" if src.kelvin.value < 3300 else "#E9F0F5"
    def show(u=undefined, *_):
        for m, w in [[glass, 0.55], [core, 1.6]]:
            m.emissive.set(tone)
            m.emissiveIntensity = w * u
    state = createEmitterState(show, 0)
    state.on = lit > 0
    state.level = lit
    def drive(f, level=undefined, glow=undefined, *_):
        if glow:
            paintGlow(glass, glow, f.gain * level * 0.3, 0.1)
            paintGlow(core, glow, f.gain * level, 0.4)
    tagEmitter(g, merge(Obj(id=name, source=source, anchor=light, axis=[0, -1, 0],
        lumens=src.lumens.value if nil(got := default(o.lumens, flux)) else got, priority=priority, state=state),
        Obj(beam=Obj(angle=1.25, penumbra=0.8)) if c.down else Obj(), look=Obj(color=tone, intensity=min(30,
        2 + (src.lumens.value if nil(got_2 := default(o.lumens, flux)) else got_2) / 400), distance=0, decay=2),
        drive=drive))
    row = js_at(STREET_LAMP_VARIANTS, f"streetlamp.{text(variant)}")
    tagProp(g, merge(Obj(id=name, mounted=form != "post" and form != "stone"), bodySpec(g, row) if row else Obj()))
    def fn(item):
        at, s = take(item, 2)
        A = default(o.a, [-3, 5, 0])
        B = default(o.b, [3, 5, 0])
        f = math.hypot(B[0] - A[0], B[2] - A[2])
        return Obj(at=at, normal=[div(s * (B[0] - A[0]), f), 0, div(s * (B[2] - A[2]), f)])
    mounts = [Obj(at=[m.at[0], m.at[1], 0], normal=[0, 0, 1]) for m in [m for m in mountPoints(g) if m.normal[2] > 0.99
        and m.at[2] < 0.05]] if form == "bracket" else [fn(v) for v in [[default(o.a, [-3, 5, 0]), 1], [default(o.b, [3,
        5, 0]), -1]]] if form == "strung" else []
    g.userData.nx.streetlamp = Obj(variant=variant, mount=Obj(post="standing", stone="standing", strung="strung",
        bracket="screwed")[form], source=source, mounts=mounts, era=ROWS[variant][4])
    if not shared:
        k.finish(g)

    def setLit(u, *_):
        if not (u >= 0 and u <= 2):
            raise RangeError(f"setLit: level must lie within 0 and 2 (got {text(u)})")
        state.level = u
        state.on = u > 0

    return expose(g, Obj(setLit=setLit), Obj(light=light), Obj(variant=variant, height=height, source=source,
        lumens=src.lumens.value if nil(got_3 := default(o.lumens, flux)) else got_3))

