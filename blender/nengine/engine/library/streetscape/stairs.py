# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/stairs.js. Do not edit.
"""NEngine Mended Stairs

Mended steps. A frame sits at the foot of one riser: local x along the step, y up, z towards the walker; the tread
runs back along -z. A replaced step takes the old one's place: give `nose`, the distance by which the old tread
stands forward of its riser, and the new face lies in line with its neighbours. The few millimetres added to the
tread are returned as heightStep, so the climb keeps its rhythm.
"""
import math
from ...js import Obj, default, div, fields, flat, merge, pairs, rem, sign, truthy, undefined
from .raster import (rgb, mix, step, noise, fbm, hex, shade)
from .surfaces import surfaceMaterial as material
from .patches import LEVEL_CHANGE_MAX

KINDS = Obj(
# tread material, riser material, height added (m), how much of the width it covers
concrete=Obj(top="concrete", front="concrete", proud=0.0025,
    why="the stone split and was cast again in place"), brick=Obj(top="brickOnEdge", front="brickOnEdge", proud=0.0025,
    why="the step collapsed and was rebuilt with bricks on edge"), marble=Obj(top="marble", front="marble", proud=0.003,
    why="an offcut from a doorstep or a kitchen top was bedded in"), slab=Obj(top="slabs", front="concrete",
    proud=0.003, why="pavement slabs were cut down to fit"), block=Obj(top="interlock", front="concrete", proud=0.0025,
    why="left-over road blocks were used"))

def options(kind, seed, age, tone):
    return merge(Obj(seed=seed, years=age), Obj(tone=tone) if tone else Obj(), Obj(unit=[0.068,
        0.24]) if kind == "brickOnEdge" else Obj())

def createStepRepair(kit, stair, opts=undefined):
    opts = default(opts, Obj())
    kind = opts.kind
    if kind is undefined:
        kind = "concrete"
    w = opts.w
    if w is undefined:
        w = 0.8
    rise = opts.rise
    if rise is undefined:
        rise = 0.1
    run = opts.run
    if run is undefined:
        run = 0.4
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    to = opts.to
    if to is undefined:
        to = 1
    age = opts.age
    if age is undefined:
        age = 15
    seed = opts.seed
    if seed is undefined:
        seed = 1
    tone = opts.tone
    nose = opts.nose
    if nose is undefined:
        nose = 0.004
    tilt = opts.tilt
    if tilt is undefined:
        tilt = 0
    K = KINDS[kind]
    a = -w / 2 + w * from_
    L = w * (to - from_)
    g = kit.anchor(stair, f"step.{kind}", a + L / 2, 0, 0)
    top = material(K.top, options(K.top, seed, age, tone))
    front = material(K.front, options(K.front, seed + 1, age, tone))
    d = run + nose - 0.004
    def edge(m, W=undefined, H=undefined):
        def fn(s=undefined, *_):
            def fn(u=undefined, v=undefined, *_):
                c = m(u, v)
                e = min(u, W - u)
                k = -34 * math.exp(-e / 0.01) - 24 * math.exp(-v / 0.016) * (1 if H > 0.2 else 0) + 12 * math.exp(-(H
                    - v) / 0.03) * (1 if H > 0.2 else 0) - 22 * fbm(u * 5, v * 5, seed) * (age / 40)
                crack = -50 if kind == "concrete" and abs(u - W * 0.63 - 0.05 * noise(v * 9, 2, seed)) < 0.003 else 0
                return [c[0] + k + crack, c[1] + k + crack, c[2] + k + crack]
            return s.each(fn)
        return fn
    faceTop = kit.face(L, d, edge(top, L, d), Obj(ppm=230))
    faceFront = kit.face(L, rise + K.proud, edge(front, L, rise), Obj(ppm=230))
    b = kit.box(g, shade(hex(front(0.05, 0.04)), -8), 0, (rise + K.proud) / 2, nose - d / 2, L, rise + K.proud, d,
        Obj(faces=Obj(py=faceTop, pz=faceFront, px=faceFront, nx=faceFront)))
    b.rotation.z = tilt
    for x in [-L / 2 if from_ > 0.01 else None, L / 2 if to < 0.99 else None]:
        if x is not None:
            # the end butts against old stone in a mortar joint, struck level with both
            kit.box(g, "#6E695E", x + sign(x) * 0.007, (rise + 0.0015) / 2, nose - 0.001 - d / 2, 0.014, rise + 0.0015,
                d - 0.002)
    g.userData.nxPatches = [Obj(cause="step", material=kind, heightStep=K.proud, walkable=K.proud <= LEVEL_CHANGE_MAX)]
    return Obj(kind=kind, why=K.why, heightStep=K.proud, width=L)

def createNosing(kit, stair, opts=undefined):
    """Cement rounded over a worn front edge."""
    opts = default(opts, Obj())
    w = opts.w
    if w is undefined:
        w = 0.8
    rise = opts.rise
    if rise is undefined:
        rise = 0.1
    depth = opts.depth
    if depth is undefined:
        depth = 0.075
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    to = opts.to
    if to is undefined:
        to = 1
    seed = opts.seed
    if seed is undefined:
        seed = 1
    tone = opts.tone
    if tone is undefined:
        tone = "#A8A396"
    paint = opts.paint
    if paint is undefined:
        paint = None
    L = w * (to - from_)
    x = -w / 2 + w * from_ + L / 2
    m = material("concrete", Obj(seed=seed, tone=tone, years=12))
    p = paint and rgb(paint)
    def fn(s=undefined, *_):
        def fn(u=undefined, v=undefined, *_):
            c = m(u, v)
            k = 0.9 * step(0.36, 0.46, fbm(u * 9, v * 14, seed)) if truthy(p) else 0
            e = -30 * math.exp(-v / 0.008)
            return [mix(c[0], p[0], k) + e, mix(c[1], p[1], k) + e, mix(c[2], p[2], k) + e] if truthy(p) else [c[0] + e,
                c[1] + e, c[2] + e]
        return s.each(fn)
    skin = kit.face(L, depth, fn, Obj(ppm=230))
    kit.box(stair, tone, x, rise - 0.016, 0.026 - depth / 2, L, 0.04, depth, Obj(faces=Obj(py=skin, pz=skin)))
    return Obj(kind="nosing", why="the worn edge was made up in cement", heightStep=0.004)

def createPaintedRiser(kit, stair, opts=undefined):
    """Old colours on a riser, worn at the foot and where shoes touch."""
    w, rise, colour, wear, seed = fields(opts, w=0.8, rise=0.1, colour="#3E7F9B", wear=0.45, seed=1)
    c = rgb(colour)
    def fn(s=undefined, *_):
        def fn(u=undefined, v=undefined, *_):
            n = 0.7 * fbm(u * 8, v * 14, seed) + 0.3 * noise(u * 60, v * 60, seed + 1) + 0.2 * step(0.02, 0.0,
                abs(v - (rise - 0.024))) * 1
            k = (noise(u * 40, v * 40, seed + 2) - 0.5) * 12 - 16 * fbm(u * 4, v * 4, seed + 3)
            return [c[0] + k, c[1] + k, c[2] + k, 0.95 * (1 - step(1 - wear - 0.06, 1 - wear + 0.04, n))]
        return s.each(fn)
    kit.decal(stair, w, rise - 0.024, fn, Obj(y=(rise - 0.024) / 2, z=0.0, lift=0.0025, ppm=230))

def createCartRamp(kit, stair, opts=undefined):
    """Narrow strip of cement cast over the noses of n steps for a cart or pushchair. Frame at the foot of the first riser; it needs one tread of level ground in front."""
    n, w, x, rise, run, thick, seed, patch = fields(opts, n=4, w=0.24, x=0, rise=0.1, run=0.4, thick=0.03, seed=1,
        patch=True)
    T = kit.T
    g = div(rise, run)
    end = -run * (n - 1)
    foot = run + div(thick, g)
    def over(p=undefined, *_):
        return rise - p * g + thick
    m = material("concrete", Obj(seed=seed, years=22))
    later = material("concrete", Obj(seed=seed + 5, years=3))
    # p runs down the flight: noses at p = -run * i. The underside follows the inner corners, so no hollow is left below.
    s = T.Shape([T.Vector2(p, q) for p, q in [[foot, 0], [end, over(end)], [end - 0.05, rise * n], [end,
        rise * n - 0.01], [end, rise * (n - 1)], [0, 0]]])
    geo = T.ExtrudeGeometry(s, Obj(depth=w, bevelEnabled=False))
    geo.rotateY(-math.pi / 2)
    geo.translate(w / 2, 0, 0)
    kit.K.ensureOutward(geo)
    flat(kit, stair, geo, "#8F8B80", Obj(x=x))
    def fn(q=undefined, *_):
        def fn(u=undefined, v=undefined, *_):
            f = patch and v > l * 0.36 and v < l * 0.52
            c = (later if f else m)(u, v)
            groove = -20 if abs(rem(v / 0.07, 1) - 0.5) < 0.09 and not f else 0
            e = -26 * math.exp(-min(u, w - u) / 0.012) + (-40 if f and min(v - l * 0.36, l * 0.52 - v) < 0.008 else 0)
            return [c[0] + groove + e, c[1] + groove + e, c[2] + groove + e]
        return q.each(fn)
    l = math.hypot(foot - end, over(end))
    skin = kit.face(w, l, fn, Obj(ppm=200))
    f = kit.anchor(stair, "cartRamp.skin", x, over(end) / 2, (foot + end) / 2)
    f.rotation.x = -math.pi / 2 + math.atan(g)
    kit.piece(f, T.PlaneGeometry(w, l), [[0, 4, skin, False]], "matte", 0, 0, 0.0025, False)
    f.userData.nxPatches = [Obj(cause="cartRamp", material="concrete", heightStep=thick, walkable=False)]
    return Obj(kind="cartRamp", why="a strip for a barrow, a cart or a pushchair", heightStep=thick,
        note="smooth and sloping: keep walkers off this strip", needs=[w, run + div(thick, g)])

def createHandrail(kit, stair, posts, opts=undefined):
    """Handrail on posts; one length and one post replaced with another pipe. points: post feet [x, y, z] in the frame."""
    height, r, colour, later, swap = fields(opts, height=0.86, r=0.02, colour="#4A6A5A", later="#A9ADAE", swap=1)
    top = [[x, y + height, z] for x, y, z, *_ in posts]
    for i, p in pairs(posts):
        odd = i == swap + 1
        kit.rod(stair, later if odd else colour, p, top[i], r * 0.75 if odd else r, Obj(segs=6 if odd else 9))
        kit.cyl(stair, "#8F8B80", p[0], p[1] + 0.008, p[2], 0.07, 0.022, Obj(segs=9))
    for i in range(len(top) - 1):
        odd = i == swap
        drop = 0.012 if odd else 0
        kit.rod(stair, later if odd else colour, [top[i][0], top[i][1] - drop, top[i][2]], [top[i + 1][0],
            top[i + 1][1] - drop, top[i + 1][2]], r * 0.72 if odd else r, Obj(segs=9))
        if odd:
            for k in [i, i + 1]:
                kit.box(stair, "#6A5B4C", top[k][0], top[k][1], top[k][2], r * 3.4, r * 3.4, r * 3.6, Obj(metal=True))
    return Obj(kind="handrail", why="a length was torn off and welded back in water pipe", heightStep=0)

