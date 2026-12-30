# SPDX-License-Identifier: MIT
# Translated from src/library/sticks.js. Do not edit.
"""NEngine Staffs, Walking Sticks & Canes

Seventeen sticks from a Middle Kingdom traveller's staff to a trekking pole, and a stand for
them. Every stick stands on its ferrule at the local origin with the shaft along +Y; the front
is +X, so bent handles run back toward -X and the palm sits a little behind the shaft.

Two families of length: a support cane is sized to the wrist crease (Bradley & Hernandez 2011),
while surviving dress canes stand 0.2 to 0.4 m taller and carry no weight. `fitStickLength`
gives both, and every factory takes the result as `length`.
"""
import math
from ..js import (Obj, RangeError, at as js_at, default, div, fields, freeze_data, get, is_number, join, keys,
    length as js_length, merge, nil, omit, power, sign, slice_of, text, truthy, undefined)
from ..validation.spatial_tags import tagFurniture, tagProp
from .common import (expose, gripAnchor, seat, solidBox, uid)
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants, designRow, frictionBetween
from .sweep import arcPoints, sweepTube

PI = math.pi
UP = [0, 1, 0]
FRONT = [1, 0, 0]

STICK_SOURCES = freeze_data(Obj(SWETNAM="Wikipedia contributors, Quarterstaff (Swetnam 1615 and later lengths)",
    KUMAR1995="Kumar, R. et al. (1995), Methods for estimating the proper length of a cane",
    TREKKING="Retail listings of adjustable trekking poles, not opened"))

# Shares of stature on the figure rig: wrist crease with the arm hanging (`0.418`), handle-centre
# share (`0.402`) plus typical handle top radius (`0.011 m`) so the grip scales identically across
# heights and keeps the loaded elbow inside the clinical bend range, elbow height, and dress canes.
WRIST_CREASE = 0.418
SUPPORT_CENTRE = 0.3975
HANDLE_TOP_PAD = 0.011
ELBOW = 0.6125
DRESS_CANE_SPAN = freeze_data([0.52, 0.67])

def fitStickLength(figureOrHeight, use=undefined):
    """Stick length in metres for a figure (or a stature in metres).

      support  sized by the wrist-crease rule so the loaded elbow flexes 15 to 30 degrees
      dress    a walking stick held out from the body, 0.55 of stature
      pole     hand at elbow height with the grip's top above it
      staff    as tall as the walker
    """
    if use is undefined:
        use = "support"
    height = figureOrHeight if is_number(figureOrHeight) else get(get(figureOrHeight, "dims"), "height")
    if not height > 0:
        raise RangeError("fitStickLength: expected a figure or a stature in metres")
    if use == "support":
        # Mitt hands seat the grip ~13 mm closer to the wrist than articulated hands, so they take a
        # slightly taller cane to keep the exact same loaded elbow angle.
        mitt = bool(get(get(get(figureOrHeight, "arms"), 0), "rig") and not figureOrHeight.arms[0].rig.articulated)
        return (SUPPORT_CENTRE + 0.005 if mitt else SUPPORT_CENTRE) * height + HANDLE_TOP_PAD
    if use == "dress":
        return 0.55 * height
    if use == "pole":
        return ELBOW * height + 0.06
    if use == "staff":
        return height
    raise RangeError(f"fitStickLength: unknown use \"{use}\" (expected support, dress, pole or staff)")

# ── Shared parts ─────────────────────────────────────────────────────────────
def metalFerrule(K, g, name, r, opts=undefined):
    material, length, spike = fields(opts, material=undefined, length=0.03, spike=0)
    if material is undefined:
        material = K.m.brass
    tip = max(0.0042, r * 0.72)
    K.lathe(g, K.m.castIron if spike else K.m.steel, [[0, 0], [0.0022, 0.004], [tip, spike], [0,
        spike]] if spike else [[0, 0], [tip * 0.8, 0], [tip, 0.0012], [tip, 0.006], [0, 0.006]], 0, 0, 0,
        20).name = f"{text(name)}.tip"
    y0 = spike or 0.005
    K.lathe(g, material, [[0, y0], [r * 0.92, y0], [r * 1.06, y0 + 0.003], [r * 1.1, y0 + length], [r * 0.9,
        y0 + length + 0.0008], [0, y0 + length + 0.0008]], 0, 0, 0, 26).name = f"{text(name)}.ferrule"
    return Obj(radius=tip, substance="steel", top=y0 + length)

def rubberTip(K, g, name, r):
    K.lathe(g, K.m.rubber, [[0, 0], [r * 1.42, 0], [r * 1.5, 0.002], [r * 1.3, 0.006], [r * 1.38, 0.0085], [r * 1.24,
        0.0125], [r * 1.16, 0.04], [r * 1.02, 0.042], [0, 0.042]], 0, 0, 0, 28).name = f"{text(name)}.ferrule"
    return Obj(radius=r * 1.42, substance="rubber", top=0.04)

def shaftOf(K, g, name, material, y0, y1, radii, extra=undefined):
    if extra is undefined:
        extra = Obj()
    o = sweepTube(K, g, material, merge(Obj(points=[[0, y0, 0], [0, y1, 0]], radii=radii, sides=24, segments=24),
        extra))
    o.name = f"{text(name)}.shaft"
    return o

def collar(K, g, name, material, y, r, h):
    K.lathe(g, material, [[r * 0.8, y], [r * 1.1, y], [r * 1.16, y + h * 0.2], [r * 1.16, y + h * 0.8], [r * 1.1,
        y + h], [r * 0.8, y + h], [r * 0.8, y]], 0, 0, 0, 28).name = f"{text(name)}.collar"

# Slow, irregular swelling of a natural stick, with low knots where branches were trimmed.
def naturalRadius(r0, r1, knots, amount=0.05):
    def fn(u, *_):
        r = r0 + (r1 - r0) * u
        r *= 1 + amount * (0.6 * math.sin(9.1 * u + 0.7) + 0.4 * math.sin(21.7 * u + 2.1))
        for i in range(len(knots)):
            r += 0.0026 * math.exp(-((u - knots[i]) / 0.012) ** 2)
        return r
    return fn

# ── Forms: each returns its frames and the substance of its tip ──────────────
def crook(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    wood = K.mat("#7A4B2B", 0.42, 0.01)
    r = 0.0112
    tip = rubberTip(K, g, name, r)
    # A broad hook with a level top, so the palm bears on a straight span.
    a = 0.053
    b = 0.05
    cy = h - r - b
    pts = [[0, 0.036, 0], [0, h * 0.4, 0], [0, cy - 0.05, 0]]
    for i in range(20 + 1):
        t = div(i, 20) * PI
        c = math.cos(t)
        s = math.sin(t)
        p = 2 / 2.7
        pts.append([-a + a * sign(c) * power(abs(c), p), cy + b * power(abs(s), p), 0])
    pts.append([-2 * a - 0.0005, cy - 0.024, 0])
    sweepTube(K, g, wood, Obj(points=pts, radii=[[0, r * 0.92], [0.5, r], [0.93, r * 1.04], [1, r * 0.98]], caps=[0,
        0.85], sides=24, segments=150)).name = f"{text(name)}.shaft"
    collar(K, g, name, K.m.silver, cy - 0.075, r, 0.016)
    return Obj(tip=tip, shaftR=r, handle=Obj(at=[-a, h - r, 0], radius=r * 1.03, length=0.085, pose="cane_crook",
        kind="bar"), hook=Obj(at=[-a, h - 2 * r - 0.0005, 0], radius=a - r))

def derby(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    wood = K.m.ebony
    dark = K.mat("#2E1D15", 0.3, 0.02)
    r = 0.0102
    top = h - 0.0145
    tip = rubberTip(K, g, name, r)
    shaftOf(K, g, name, wood, 0.036, top - 0.004, [[0, r * 0.9], [1, r]])
    collar(K, g, name, K.m.silver, top - 0.036, r, 0.014)
    sweepTube(K, g, dark, Obj(points=[[0.037, top + 0.0065, 0], [0.0285, top - 0.0015, 0], [0.012, top - 0.002, 0],
        [-0.012, top + 0.0015, 0], [-0.042, top + 0.0005, 0], [-0.07, top - 0.006, 0], [-0.0905, top - 0.0165, 0]],
        radii=[[0, [0.0052, 0.0068]], [0.16, [0.0088, 0.0092]], [0.38, [0.0118, 0.0108]], [0.66, [0.0128, 0.0142]],
        [0.9, [0.0098, 0.0132]], [1, [0.0072, 0.0098]]], caps=[0.9, 0.7], sides=26,
        segments=60)).name = f"{text(name)}.handle"
    return Obj(tip=tip, shaftR=r, handle=Obj(at=[-0.032, top + 0.001, 0], radius=0.0128, length=0.085,
        pose="cane_derby", kind="bar"))

def fritz(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    wood = K.m.walnut
    r = 0.0105
    top = h - 0.0125
    tip = rubberTip(K, g, name, r)
    shaftOf(K, g, name, wood, 0.036, top - 0.004, [[0, r * 0.9], [1, r]])
    collar(K, g, name, K.m.brass, top - 0.034, r, 0.011)
    sweepTube(K, g, wood, Obj(points=[[0.031, top - 0.0025, 0], [0.008, top, 0], [-0.03, top, 0], [-0.066, top - 0.0045,
        0], [-0.0915, top - 0.0135, 0]], radii=[[0, [0.0098, 0.0086]], [0.3, [0.0122, 0.0102]], [0.65, [0.0112,
        0.0118]], [1, [0.0076, 0.0108]]], caps=[0.5, 0.6], sides=26, segments=46)).name = f"{text(name)}.handle"
    return Obj(tip=tip, shaftR=r, handle=Obj(at=[-0.03, top, 0], radius=0.0118, length=0.085, pose="cane_derby",
        kind="bar"))

def tee(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    wood = K.mat("#5E3A22", 0.4, 0.01)
    r = 0.0108
    top = h - 0.0122
    tip = rubberTip(K, g, name, r)
    shaftOf(K, g, name, wood, 0.036, top - 0.004, [[0, r * 0.92], [1, r]])
    collar(K, g, name, K.m.bronzeDark, top - 0.032, r, 0.01)
    sweepTube(K, g, K.m.oak, Obj(points=[[0.056, top - 0.002, 0], [0.03, top, 0], [-0.03, top, 0], [-0.056, top - 0.002,
        0]], radii=[[0, [0.0088, 0.0094]], [0.25, [0.0114, 0.0112]], [0.5, [0.0121, 0.0114]], [0.75, [0.0114, 0.0112]],
        [1, [0.0088, 0.0094]]], caps=[0.8, 0.8], sides=26, segments=40)).name = f"{text(name)}.handle"
    return Obj(tip=tip, shaftR=r, handle=Obj(at=[-0.012, top, 0], radius=0.0118, length=0.085, pose="cane_derby",
        kind="bar"))

def knob(K, g, name, h, row, *_):
    o = row.build
    r = o.shaft
    tip = metalFerrule(K, g, name, r * 0.8, Obj(length=o.ferrule))
    wood = K.mat(o.color, 0.3, 0.01)
    head = K.m.gold if o.head == "gold" else K.mat("#D8CBB0", 0.34,
        0) if o.head == "ivory" else K.m.silver if o.head == "silver" else K.mat("#4A2A18", 0.3, 0.02)
    R = o.knob / 2
    H = o.headH
    y0 = h - H
    shaftOf(K, g, name, wood, tip.top - 0.004, y0 + 0.004, [[0, r * 0.78], [1, r]])
    if truthy(o.nodes):
        for u in o.nodes:
            K.lathe(g, wood, [[r * 0.7, -0.0022], [r * (0.8 + 0.22 * u) * 1.02, -0.0022], [r * (0.8 + 0.22 * u) * 1.09,
                0], [r * (0.8 + 0.22 * u) * 1.02, 0.0022], [r * 0.7, 0.0022], [r * 0.7, -0.0022]], 0,
                tip.top + u * (y0 - tip.top), 0, 22).name = f"{text(name)}.node"
    collar(K, g, name, K.m.copper if o.head == "wood" else head, y0 - 0.0065, r, 0.0075)
    neck = r * 1.1
    K.lathe(g, head, [[0, y0], [neck, y0], [neck * 0.98, y0 + H * 0.12], [R * 0.72, y0 + H * 0.24], [R * 0.95,
        y0 + H * 0.4], [R, y0 + H * 0.56], [R * 0.92, y0 + H * 0.76], [R * 0.66, y0 + H * 0.92], [R * 0.3,
        y0 + H * 0.99], [0, h]] if o.round else [[0, y0], [neck, y0], [neck * 1.02, y0 + H * 0.3], [neck * 1.16,
        y0 + H * 0.55], [R * 0.94, y0 + H * 0.8], [R, y0 + H * 0.88], [R * 0.94, y0 + H * 0.96], [R * 0.6, h - 0.0006],
        [0, h]], 0, 0, 0, 34).name = f"{text(name)}.head"
    if o.eyelets:
        hole = K.ring(g, head, 0, y0 - 0.055, 0, r * 1.06, 0.0014, 26, 8)
        hole.name = f"{text(name)}.eyelet"
    return Obj(tip=tip, shaftR=r, handle=Obj(at=[0, h - (H * 0.44 if o.round else R), 0], radius=R, length=0.05,
        pose="power_25", kind="knob"))

def adjustable(K=undefined, g=undefined, name=undefined, h=undefined, row=undefined, *_):
    tube = K.m.stainless
    dark = K.m.rubber
    r = 0.009
    quad = bool(row.build.quad)
    top = h - 0.0135
    tip = undefined
    if quad:
        hub = 0.075
        for x, z in [[0.088, 0.058], [0.088, -0.058], [-0.062, 0.058], [-0.062, -0.058]]:
            sweepTube(K, g, tube, Obj(points=[[0, hub, 0], [x * 0.45, hub - 0.004, z * 0.45], [x * 0.92, hub - 0.022,
                z * 0.92], [x, 0.034, z], [x, 0.012, z]], radii=0.0062, sides=14,
                segments=26)).name = f"{text(name)}.leg"
            K.lathe(g, dark, [[0, 0], [0.0135, 0], [0.0142, 0.002], [0.0115, 0.008], [0.0098, 0.028], [0, 0.028]], x, 0,
                z, 20).name = f"{text(name)}.foot"
        K.lathe(g, dark, [[0, hub - 0.014], [0.0135, hub - 0.014], [0.0142, hub + 0.012], [0.0112, hub + 0.02], [0,
            hub + 0.02]], 0, 0, 0, 24).name = f"{text(name)}.hub"
        tip = Obj(radius=0.0135, substance="rubber", top=hub + 0.01)
    else:
        tip = rubberTip(K, g, name, r)
    shaftOf(K, g, name, tube, tip.top - 0.004, h * 0.52, r * 0.84)
    sweepTube(K, g, tube, Obj(points=[[0, h * 0.5, 0], [0, top - 0.004, 0]], radii=r, sides=24,
        segments=6)).name = f"{text(name)}.outer"
    K.lathe(g, dark, [[r * 0.8, h * 0.5 - 0.006], [r * 1.3, h * 0.5 - 0.004], [r * 1.34, h * 0.5 + 0.012], [r * 1.04,
        h * 0.5 + 0.017], [r * 0.8, h * 0.5 + 0.017], [r * 0.8, h * 0.5 - 0.006]], 0, 0, 0,
        24).name = f"{text(name)}.lock"
    for i in range(6):
        K.cyl(g, K.m.brass, r * 0.99, h * 0.55 + i * 0.024, 0, 0.0021, 0.0016, 10).rotation.z = PI / 2
    sweepTube(K, g, dark, Obj(points=[[0.03, top - 0.0015, 0], [0.008, top, 0], [-0.03, top + 0.0005, 0], [-0.066,
        top - 0.003, 0], [-0.088, top - 0.0095, 0]], radii=[[0, [0.0092, 0.0102]], [0.3, [0.0118, 0.0112]], [0.65,
        [0.0128, 0.0152]], [0.9, [0.0108, 0.0168]], [1, [0.0082, 0.0132]]], caps=[0.7, 0.7], sides=26,
        segments=46)).name = f"{text(name)}.handle"
    return Obj(tip=tip, shaftR=r, handle=Obj(at=[-0.03, top, 0], radius=0.0128, length=0.085, pose="cane_derby",
        kind="bar"))

def quarterstaff(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    wood = K.mat("#A17B4F", 0.55, 0.01)
    r = 0.0155
    tip = metalFerrule(K, g, name, r * 0.94, Obj(material=K.m.castIron, length=0.036))
    shaftOf(K, g, name, wood, tip.top - 0.004, h - 0.03, [[0, r * 0.95], [0.5, r], [1, r * 0.95]])
    K.lathe(g, K.m.castIron, [[0, h - 0.036], [r * 1.04, h - 0.036], [r * 1.02, h - 0.004], [r * 0.8, h], [0, h]], 0, 0,
        0, 26).name = f"{text(name)}.cap"
    return Obj(tip=tip, shaftR=r, staff=True)

def shepherd(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    wood = K.mat("#6B4429", 0.6, 0.01)
    horn = K.mat("#B79A6B", 0.3, 0.01)
    r = 0.0135
    tip = metalFerrule(K, g, name, r * 0.92, Obj(length=0.034))
    cy = h - 0.0605 - 0.0095
    a = 0.052
    shaftOf(K, g, name, wood, tip.top - 0.004, cy - 0.03, naturalRadius(r * 0.92, r, [0.22, 0.47, 0.71]),
        Obj(segments=90))
    collar(K, g, name, K.m.brass, cy - 0.044, r, 0.012)
    pts = [[0, cy - 0.036, 0], [0.001, cy - 0.008, 0], *arcPoints(-a + 0.002, cy, a, 0, PI * 1.02, 18), [-2 * a - 0.004,
        cy - 0.028, 0], [-2 * a - 0.018, cy - 0.044, 0], [-2 * a - 0.032, cy - 0.044, 0]]
    for i, p in enumerate(pts):
        if i >= 2 and i <= 20:
            p[1] = cy + (p[1] - cy) * 1.16
    sweepTube(K, g, horn, Obj(points=pts, radii=[[0, 0.0132], [0.2, 0.0118], [0.6, 0.0098], [0.9, 0.0072], [1, 0.0058]],
        caps=[0.3, 0.9], sides=22, segments=110)).name = f"{text(name)}.hook"
    return Obj(tip=tip, shaftR=r, staff=True, hook=Obj(at=[-a + 0.002, h - 0.0195, 0], radius=a - 0.012))

def pilgrim(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    wood = K.mat("#80593A", 0.66, 0)
    r = 0.0142
    tip = metalFerrule(K, g, name, r * 0.9, Obj(material=K.m.castIron, length=0.04, spike=0.04))
    shaftOf(K, g, name, wood, tip.top - 0.004, h - 0.035, naturalRadius(r * 0.94, r, [0.18, 0.52], 0.025),
        Obj(segments=80))
    # The two turned knops of the bourdon.
    def knop(y, R, H, part):
        K.lathe(g, wood, [[0, y - H / 2], [r * 1.02, y - H / 2], [r * 1.12, y - H * 0.34], [R * 0.86, y - H * 0.18], [R,
            y], [R * 0.86, y + H * 0.18], [r * 1.12, y + H * 0.34], [r * 1.02, y + H / 2], [0, y + H / 2]], 0, 0, 0,
            30).name = f"{text(name)}.{text(part)}"
    knop(h - 0.215, 0.025, 0.056, "knop")
    K.lathe(g, wood, [[0, h - 0.062], [r * 1.02, h - 0.062], [r * 1.14, h - 0.054], [0.0235, h - 0.042], [0.027,
        h - 0.026], [0.0235, h - 0.009], [0.0125, h - 0.001], [0, h]], 0, 0, 0, 30).name = f"{text(name)}.pommel"
    return Obj(tip=tip, shaftR=r, staff=True)

def traveller(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    wood = K.mat("#8C6A45", 0.82, 0)
    r = 0.0135
    tip = Obj(radius=r * 0.8, substance="oak", top=0)
    def bend(y=undefined, *_):
        return 0.006 * math.sin(div(y, h) * PI * 1.7 + 0.3) - 0.006 * math.sin(0.3)
    fork = h * 0.905
    x0 = bend(fork)
    def fn(_, i):
        y = fork * i / 8
        return [bend(y), y, 0]
    pts = [fn(undefined, i) for i in range(9)]
    sweepTube(K, g, wood, Obj(points=[*pts, [x0 + 0.014, h * 0.95, 0], [x0 + 0.03, h - 0.006, 0]], radii=lambda u,
        *_: naturalRadius(r * 0.84, r * 0.92, [0.2, 0.37, 0.64])(u) * (1 - 2.4 * (u - 0.9) if u > 0.9 else 1),
        caps=[0.25, 0.6], sides=22, segments=110)).name = f"{text(name)}.shaft"
    sweepTube(K, g, wood, Obj(points=[[x0 - 0.001, fork - 0.02, 0], [x0 - 0.013, h * 0.94, 0], [x0 - 0.031, h - 0.018,
        0]], radii=[[0, r * 0.72], [0.5, r * 0.68], [1, r * 0.52]], caps=[0.4, 0.6], sides=18,
        segments=24)).name = f"{text(name)}.fork"
    return Obj(tip=tip, shaftR=r * 0.92, staff=True)

def crosier(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    gilt = K.m.gold
    pale = K.mat("#CFC2A2", 0.42, 0.01)
    r = 0.0125
    tip = metalFerrule(K, g, name, r * 0.92, Obj(length=0.05, spike=0.03, material=gilt))
    base = h - 0.395
    shaftOf(K, g, name, K.mat("#4B2C1B", 0.4, 0.01), tip.top - 0.004, base + 0.004, [[0, r * 0.94], [1, r]])
    for y in [base - 0.42, base - 0.86]:
        collar(K, g, name, gilt, y, r, 0.022)
    K.lathe(g, gilt, [[0, base], [r * 1.1, base], [r * 1.25, base + 0.012], [r * 1.05, base + 0.024], [0.022,
        base + 0.036], [0.031, base + 0.052], [0.022, base + 0.068], [r * 1.05, base + 0.08], [r * 1.2, base + 0.092],
        [0.0098, base + 0.104], [0, base + 0.104]], 0, 0, 0, 36).name = f"{text(name)}.knop"
    for i in range(6):
        a = div(i, 6) * 2 * PI
        K.egg(g, gilt, 0.0295 * math.cos(a), base + 0.052, 0.0295 * math.sin(a), 0.0072, 0.0085, 0.0072,
            14).name = f"{text(name)}.boss"
    # Volute: the crook leaves the shaft, rises and winds inward.
    cx = -0.052
    cy = h - 0.0925
    pts = [[0, base + 0.1, 0], [0.004, base + 0.15, 0], [0.012, cy - 0.055, 0]]
    for i in range(44 + 1):
        t = div(i, 44)
        a = -0.42 + t * PI * 3.35
        R = 0.083 * (1 - 0.8 * power(t, 0.9))
        pts.append([cx + R * math.cos(a), cy + R * math.sin(a), 0])
    sweepTube(K, g, pale, Obj(points=pts, radii=[[0, 0.0098], [0.35, 0.0094], [0.75, 0.0068], [1, 0.004]], caps=[0.3,
        1], sides=22, segments=190)).name = f"{text(name)}.crook"
    K.egg(g, gilt, cx - 0.002, cy, 0, 0.0135, 0.0135, 0.0105, 18).name = f"{text(name)}.flower"
    for i in range(6):
        a = -0.1 + i * 0.52
        R = 0.0835 * (1 - 0.8 * power((a + 0.42) / (PI * 3.35), 0.9)) + 0.0105
        b = K.egg(g, gilt, cx + R * math.cos(a), cy + R * math.sin(a), 0, 0.0088, 0.0055, 0.0062, 14)
        b.rotation.z = a
        b.name = f"{text(name)}.crocket"
    return Obj(tip=tip, shaftR=r, staff=True)

def drop_crosier(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    gilt = K.m.gold
    bronze = K.m.bronzeDark
    r = 0.0135
    tip = metalFerrule(K, g, name, r * 0.9, Obj(length=0.06, spike=0.025, material=gilt))
    a = 0.055
    cy = h - 0.0145 - a
    shaftOf(K, g, name, bronze, tip.top - 0.004, cy - 0.02, r)
    for y in [0.27, 0.5, 0.73]:
        K.lathe(g, gilt, [[r * 0.8, -0.022], [r * 1.12, -0.022], [r * 1.5, -0.01], [r * 1.62, 0], [r * 1.5, 0.01],
            [r * 1.12, 0.022], [r * 0.8, 0.022], [r * 0.8, -0.022]], 0, h * y, 0, 32).name = f"{text(name)}.knop"
    sweepTube(K, g, bronze, Obj(points=[[0, cy - 0.03, 0], *arcPoints(-a, cy, a, 0, PI * 0.93, 16), [-2 * a - 0.0035,
        cy - 0.02, 0], [-2 * a - 0.0035, cy - 0.062, 0]], radii=[[0, [0.0135, 0.0125]], [0.5, [0.0145, 0.0115]], [1,
        [0.0145, 0.0135]]], caps=[0, 0.15], sides=24, segments=70)).name = f"{text(name)}.crook"
    K.lathe(g, gilt, [[0, -0.004], [0.0125, -0.004], [0.0165, 0], [0.0165, 0.007], [0.0125, 0.011], [0, 0.011]],
        -2 * a - 0.0035, cy - 0.066, 0, 26).name = f"{text(name)}.drop"
    return Obj(tip=tip, shaftR=r, staff=True)

def trekking(K=undefined, g=undefined, name=undefined, h=undefined, *_):
    tube = K.mat("#3C4A4F", 0.36, 0.35)
    cork = K.mat("#A87B4E", 0.9, 0)
    dark = K.m.rubber
    K.lathe(g, K.m.steel, [[0, 0], [0.0012, 0.0008], [0.0026, 0.006], [0.0038, 0.022], [0, 0.022]], 0, 0, 0,
        16).name = f"{text(name)}.tip"
    K.lathe(g, dark, [[0, 0.02], [0.0052, 0.02], [0.0072, 0.05], [0.0074, 0.062], [0, 0.062]], 0, 0, 0,
        22).name = f"{text(name)}.ferrule"
    K.lathe(g, dark, [[0.0068, 0.0635], [0.0245, 0.0625], [0.0265, 0.0645], [0.0245, 0.0665], [0.0068, 0.0685], [0.0068,
        0.0635]], 0, 0, 0, 30).name = f"{text(name)}.basket"
    shaftOf(K, g, name, tube, 0.058, h * 0.4, 0.0062)
    sweepTube(K, g, tube, Obj(points=[[0, h * 0.385, 0], [0, h * 0.7, 0]], radii=0.0072, sides=20,
        segments=6)).name = f"{text(name)}.middle"
    sweepTube(K, g, tube, Obj(points=[[0, h * 0.685, 0], [0, h - 0.12, 0]], radii=0.0082, sides=20,
        segments=6)).name = f"{text(name)}.outer"
    for y in [h * 0.385, h * 0.685]:
        K.lathe(g, dark, [[0.006, y - 0.006], [0.0102, y - 0.004], [0.0106, y + 0.016], [0.0086, y + 0.02], [0.006,
            y + 0.02], [0.006, y - 0.006]], 0, 0, 0, 22).name = f"{text(name)}.lock"
    sweepTube(K, g, cork, Obj(points=[[0, h - 0.128, 0], [0.0008, h - 0.09, 0], [0.0004, h - 0.05, 0], [0.003,
        h - 0.018, 0]], radii=[[0, 0.0118], [0.3, 0.0148], [0.6, 0.0136], [0.86, 0.0158], [1, 0.0142]], caps=[0.2, 0.2],
        sides=24, segments=30)).name = f"{text(name)}.grip"
    K.lathe(g, dark, [[0, h - 0.018], [0.0162, h - 0.018], [0.0176, h - 0.01], [0.014, h - 0.002], [0, h]], 0.003, 0, 0,
        26).name = f"{text(name)}.pommel"
    sweepTube(K, g, dark, Obj(points=[[-0.012, h - 0.02, 0], [-0.04, h - 0.05, 0.004], [-0.05, h - 0.11, 0.006],
        [-0.036, h - 0.15, 0.002], [-0.024, h - 0.11, -0.004], [-0.011, h - 0.034, -0.002]], radii=[[0, [0.0009,
        0.0068]], [1, [0.0009, 0.0068]]], caps=[0.5, 0.5], sides=12, segments=60)).name = f"{text(name)}.strap"
    return Obj(tip=Obj(radius=0.0026, substance="steel", top=0.06), shaftR=0.0082, handle=Obj(at=[0.0008, h - 0.075, 0],
        radius=0.0145, length=0.09, pose="power_16", kind="shaft"))
FORMS = Obj(crook=crook, derby=derby, fritz=fritz, tee=tee, 
# Dress canes: a turned head on a slim, tapering shaft.
knob=knob, adjustable=adjustable, 
# Long staffs, held on the shaft.
quarterstaff=quarterstaff, shepherd=shepherd, pilgrim=pilgrim, traveller=traveller, crosier=crosier, drop_crosier=drop_crosier, trekking=trekking)

def createStick(K=undefined, parent=undefined, opts=undefined, *_):
    """Builds a stick of any `stick.*` row. `length` overrides the row's own (see `fitStickLength`).

    Grip frames: `handle` (where there is one), `balance` at the centre of mass for carrying, and
    on staffs `high`, `mid` and `low` along the shaft. `anchors.tip` and `anchors.handle` are scene
    nodes; `info.hook` gives the opening of a crook.
    """
    if opts is undefined:
        opts = Obj()
    variant = default(opts.variant, "cane_crook")
    row = js_at(STICK_VARIANTS, f"stick.{text(variant)}")
    if not row:
        raise RangeError(f"createStick: unknown variant \"{text(variant)}\" (expected {join([slice_of(k, 6) for k in [k for k in keys(STICK_VARIANTS) if k.startswith("stick.")]], ", ")})")
    h = row.dims.h if nil(js_length(opts)) else js_length(opts)
    if not (h > 0.4 and h < 4):
        raise RangeError("createStick: length must lie between 0.4 and 4 m")
    g = seat(K.anchor(parent, uid("Stick", opts.name)), opts)
    name = g.name
    f = FORMS[row.build.form](K, g, name, h, row)
    spec = bodySpec(g, row)
    frames = []
    def add(label=undefined, at=undefined, opts=undefined, *_):
        y, z, radius, length, pose, role, hands = fields(opts, y=undefined, z=undefined, radius=undefined,
            length=undefined, pose=undefined, role="support", hands=1)
        node = gripAnchor(K, g, f"{text(name)}.{text(label)}", at[0], at[1], at[2], pose)
        frames.append(Obj(name=label, node=node, y=y, z=z, radius=radius, length=length, hands=hands, role=role,
            handPose=pose))
        return node
    r = f.shaftR
    anchors = Obj(tip=K.anchor(g, f"{text(name)}.tip"))
    if truthy(f.handle):
        H = f.handle
        bar = H.kind != "shaft"
        # On a bar or knob the palm bears from above, thumb side forward; a pole is gripped like a rail.
        anchors.handle = add("handle", H.at, Obj(y=FRONT if bar else UP, z=UP if bar else [-1, 0, 0], radius=H.radius,
            length=js_length(H), pose=H.pose))
    shaftPose = "power_16" if r > 0.013 else "power_10"
    along = Obj(y=UP, z=[-1, 0, 0], radius=r * 1.06, pose=shaftPose)
    com = spec.body.com[1]
    anchors.balance = add("balance", [0, min(com, h - 0.16), 0], merge(along, length=0.1))
    if f.staff:
        anchors.high = add("high", [0, h * 0.78, 0], merge(along, length=0.1, role="support"))
        anchors.mid = add("mid", [0, h * 0.62, 0], merge(along, length=0.1, role="support"))
        anchors.low = add("low", [0, h * 0.46, 0], merge(along, length=0.1, role="steady"))
        anchors.handle = anchors.high
    mu = frictionBetween(f.tip.substance, "oak").muS.value
    tagAnchors(g, Obj(grips=frames, ferrule=Obj(node=g, y=UP, z=FRONT, radius=f.tip.radius, mu=mu)))
    tagProp(g, merge(Obj(id=name, held=default(opts.held, True), com="measured"), spec))
    if f.hook:
        anchors.hook = K.anchor(g, f"{text(name)}.hook", *f.hook.at)
    return expose(g, Obj(), anchors, Obj(kind="stick", form=row.build.form, use=row.build.use, length=h, shaftRadius=r,
        tipRadius=f.tip.radius, mu=mu, handleKind=default(get(f.handle, "kind"), "shaft"), balance=com,
        hook=Obj(at=slice_of(f.hook.at), radius=f.hook.radius) if f.hook else None))

def createCaneStand(K=undefined, parent=undefined, opts=undefined, *_):
    """Iron cane stand: drip tray, four posts and a ring top. `info.slots` lists where sticks stand:
    `at` is the ferrule and `lean` the shaft direction, both in the stand's own frame.
    """
    if opts is undefined:
        opts = Obj()
    row = STICK_VARIANTS["stand.cane_stand"]
    g = seat(K.anchor(parent, uid("CaneStand", opts.name)), opts)
    name = g.name
    iron = K.m.castIron
    src = row.dims
    w, h = src.w, src.h
    R = w / 2
    K.lathe(g, iron, [[0, 0], [R, 0], [R, 0.014], [R * 0.93, 0.034], [R * 0.86, 0.034], [R * 0.82, 0.012], [0, 0.012]],
        0, 0, 0, 40).name = f"{text(name)}.tray"
    for i in range(4):
        a = PI / 4 + i * PI / 2
        x = math.cos(a) * R * 0.88
        z = math.sin(a) * R * 0.88
        K.rod(g, iron, [x, 0.03, z], [x, h - 0.02, z], 0.0062, 14).name = f"{text(name)}.post"
        K.egg(g, K.m.brass, x, h - 0.006, z, 0.0115, 0.0125, 0.0115, 16).name = f"{text(name)}.finial"
    for y, part in [[h - 0.045, "ringTop"], [h * 0.42, "ringMid"]]:
        K.ring(g, iron, 0, y, 0, R * 0.88, 0.0055, 40, 10).name = f"{text(name)}.{text(part)}"
    for yaw in [0, PI / 2]:
        bar = K.rod(g, iron, [-R * 0.88, h - 0.045, 0], [R * 0.88, h - 0.045, 0], 0.0038, 10)
        turn = K.anchor(g, f"{text(name)}.cross")
        turn.add(bar)
        turn.rotation.y = yaw
        bar.name = f"{text(name)}.bar"
    def fn(i):
        a = i * PI / 2 + PI / 4
        x = math.cos(a) * R * 0.34
        z = math.sin(a) * R * 0.34
        y1 = h - 0.045
        # Leaning out until the shaft meets the ring.
        dx = math.cos(a) * R * 0.3
        dz = math.sin(a) * R * 0.3
        n = math.hypot(dx, y1, dz)
        return freeze_data(Obj(at=freeze_data([x, 0.0125, z]), lean=freeze_data([div(dx, n), div(y1, n), div(dz, n)])))
    slots = [fn(v) for v in [0, 1, 2, 3]]
    tagFurniture(g, merge(Obj(id=name, kind="stand", solids=[solidBox("tray", 0, 0.017, 0, w, 0.034, w), solidBox("top",
        0, h - 0.03, 0, w * 0.9, 0.06, w * 0.9)], com="measured"), bodySpec(g, row)))
    return expose(g, Obj(), Obj(rim=K.anchor(g, f"{text(name)}.rim", 0, h - 0.045, R * 0.88)),
        Obj(slots=freeze_data(slots), rimY=h - 0.045, radius=R))

# ── Variant rows ─────────────────────────────────────────────────────────────
def stickRow(id, label, form, use, dims, mass, extra):
    shape = extra.shape
    if shape is undefined:
        shape = "cane"
    loose = extra.loose
    if loose is undefined:
        loose = False
    build = extra.build
    if build is undefined:
        build = Obj()
    era = extra.era
    status = extra.status
    if status is undefined:
        status = "original"
    rest = omit(extra, "shape", "loose", "build", "era", "status")
    return merge(Obj(id=f"stick.{text(id)}", family="stick"), Obj() if loose else Obj(form=shape), Obj(label=label,
        factory="createStick", options=Obj(variant=id), build=merge(Obj(form=form, use=use), build), eraStart=era[0],
        eraEnd=era[1], status=status, dims=dims, mass=mass), rest)

def size(w=undefined, d=undefined, h=undefined, basis=undefined, src=undefined, range_=undefined):
    return merge(Obj(w=w, d=d, h=h, basis=basis, src=src), Obj(range=range_) if range_ else Obj())

def kg(value, lo, hi, basis, src):
    return Obj(value=value, lo=lo, hi=hi, basis=basis, src=src)
FITTED = Obj(h=[0.6, 0.95])

# Variant rows of every stick and of the stand.
STICK_VARIANTS = defineVariants([stickRow("cane_crook", "Steam-bent crook cane", "crook", "support", size(0.134, 0.034,
    0.72, "assumed", "ASSUMED", FITTED), kg(0.274, 0.16, 0.4, "est", "WOODDB"), Obj(era=[1880, None],
    culture=["british", "european"], style="crook", status="reconstruction", materials=["beech", "silver", "rubber"],
    src=["BRADLEY2011", "WOODDB"], body=Obj(mesh=Obj(shaft=Obj(material="beech"), collar=Obj(material="silver",
    fill=0.5)), fallback="rubber"), note="Sized to the wrist crease of a 1.72 m figure. No measured record opened.")),
    stickRow("cane_derby", "Derby cane in ebonised wood", "derby", "support", size(0.139, 0.032, 0.72, "assumed",
    "ASSUMED", FITTED), kg(0.27, 0.16, 0.42, "est", "WOODDB"), Obj(era=[1850, None], culture=["british"], style="derby",
    status="reconstruction", materials=["ebony", "silver", "rubber"], src=["BRADLEY2011", "WOODDB"],
    body=Obj(mesh=Obj(shaft=Obj(material="ebony"), handle=Obj(material="ebony"), collar=Obj(material="silver",
    fill=0.5)), fallback="rubber"), note="No measured record opened.")), stickRow("cane_fritz",
    "Fritz cane with level handle", "fritz", "support", size(0.1345, 0.032, 0.72, "assumed", "ASSUMED", FITTED),
    kg(0.191, 0.12, 0.33, "est", "WOODDB"), Obj(era=[1860, None], culture=["german", "austrian"], style="fritz",
    status="reconstruction", materials=["walnut", "brass", "rubber"], src=["BRADLEY2011", "WOODDB"],
    body=Obj(mesh=Obj(shaft=Obj(material="walnut"), handle=Obj(material="walnut"), collar=Obj(material="brass",
    fill=0.5)), fallback="rubber"), note="No measured record opened.")), stickRow("cane_tee", "T-handled cane", "tee",
    "support", size(0.127, 0.0325, 0.72, "assumed", "ASSUMED", FITTED), kg(0.193, 0.14, 0.36, "est", "WOODDB"),
    Obj(era=[1700, None], culture=["european", "american"], style="tau_handle", status="reconstruction",
    materials=["cherry", "oak", "bronze", "rubber"], src=["BRADLEY2011", "WOODDB"],
    body=Obj(mesh=Obj(shaft=Obj(material="cherry"), handle=Obj(material="oak"), collar=Obj(material="bronze",
    fill=0.5)), fallback="rubber"), note="No measured record opened.")), stickRow("cane_malacca_knob",
    "Elbow-high malacca with ivory knob", "knob", "dress", size(0.0285, 0.0285, 1.155, "rec", "VAM", Obj(h=[0.85,
    1.25])), kg(0.2, 0.12, 0.34, "est", "WOODDB"), Obj(era=[1700, 1800], culture=["british"], style="georgian",
    materials=["rattan", "ivory", "gold", "brass"], src=["VAM", "WOODDB"], build=Obj(knob=0.028, headH=0.038,
    shaft=0.0093, ferrule=0.05, color="#8B5A2E", head="ivory", round=True, eyelets=True),
    body=Obj(mesh=Obj(shaft=Obj(material="rattan"), head=Obj(material="ivory"), collar=Obj(material="brass", fill=0.5),
    eyelet=Obj(material="brass"), ferrule=Obj(material="brass", fill=0.35)), fallback="steel"),
    note="V&A 1319-1900, about 1760. A dress cane, not for weight.")), stickRow("cane_gold_head",
    "Malacca with chased gold head", "knob", "dress", size(0.0325, 0.0325, 0.903, "rec", "VAM", Obj(h=[0.8, 1.2])),
    kg(0.22, 0.12, 0.36, "est", "WOODDB"), Obj(era=[1700, 1790], culture=["german", "british"], style="baroque",
    materials=["rattan", "gold", "brass"], src=["VAM", "WOODDB"], build=Obj(knob=0.032, headH=0.061, shaft=0.0098,
    ferrule=0.045, color="#9A6432", head="gold", round=False, eyelets=True),
    body=Obj(mesh=Obj(shaft=Obj(material="rattan"), head=Obj(material="brass", fill=0.25), collar=Obj(material="brass",
    fill=0.4), eyelet=Obj(material="brass"), ferrule=Obj(material="brass", fill=0.35)), fallback="steel"),
    note="V&A 848-1882. The head is a thin shell over a core.")), stickRow("cane_physician",
    "Physician's cane with wooden knob", "knob", "dress", size(0.0435, 0.0435, 0.92, "rec", "SMG", Obj(h=[0.8, 1.2])),
    kg(0.22, 0.15, 0.32, "rec", "SMG"), Obj(era=[1800, 1910], culture=["british", "european"], style="physician",
    materials=["rattan", "walnut", "copper"], src=["SMG"], build=Obj(knob=0.043, headH=0.05, shaft=0.0098, ferrule=0.04,
    color="#6E4524", head="wood", round=True), body=Obj(mesh=Obj(shaft=Obj(density=680), head=Obj(material="walnut"),
    collar=Obj(material="copper", fill=0.7), ferrule=Obj(material="brass", fill=0.7)), fallback="steel"),
    note="Science Museum Group A651610, 1850 to 1900.")), stickRow("stick_slim",
    "Slim promenade stick with silver head", "knob", "dress", size(0.0242, 0.0242, 0.906, "rec", "SMG", Obj(h=[0.8,
    1.2])), kg(0.16, 0.1, 0.24, "rec", "SMG"), Obj(era=[1830, 1935], culture=["british", "french", "american"],
    style="promenade", materials=["bamboo", "silver", "steel"], src=["SMG", "WOODDB"], build=Obj(knob=0.024,
    headH=0.034, shaft=0.0079, ferrule=0.05, color="#4A2B1A", head="silver", round=True, nodes=[0.12, 0.26, 0.39, 0.51,
    0.62, 0.72, 0.81, 0.89]), body=Obj(mesh=Obj(shaft=Obj(density=740), node=Obj(density=740),
    head=Obj(material="silver", fill=0.32), collar=Obj(material="silver", fill=0.6), ferrule=Obj(material="brass",
    fill=0.45)), fallback="steel"), note="Length and weight after Science Museum Group A661275.")),
    stickRow("cane_adjustable", "Adjustable aluminium cane", "adjustable", "support", size(0.128, 0.034, 0.8, "rec",
    "VAM", Obj(h=[0.6, 1.01])), kg(0.37, 0.24, 0.5, "rec", "VAM"), Obj(era=[1960, None], culture=["british", "european",
    "american"], style="medical", materials=["aluminium", "rubber", "brass"], src=["VAM", "BRADLEY2011"],
    body=Obj(mesh=Obj(shaft=Obj(material="aluminium", fill=0.62), outer=Obj(material="aluminium", fill=0.68),
    handle=Obj(material="rubber")), material=Obj(stainless=Obj(material="aluminium", fill=0.35)), fallback="rubber"),
    note="V&A T.82:1, 2-2026: 0.73 to 1.01 m, 0.432 kg.")), stickRow("cane_quad", "Quad-base support cane",
    "adjustable", "support", size(0.19, 0.1445, 0.8, "assumed", "ASSUMED", Obj(h=[0.6, 1.01])), kg(0.5, 0.36, 0.85,
    "est", "VAM"), Obj(loose=True, build=Obj(quad=True), era=[1960, None], culture=["american", "european"],
    style="medical", status="reconstruction", materials=["aluminium", "steel", "rubber", "brass"], src=["VAM",
    "BRADLEY2011", "ASSUMED"], body=Obj(mesh=Obj(shaft=Obj(material="aluminium", fill=0.3),
    outer=Obj(material="aluminium", fill=0.36), handle=Obj(material="rubber"), leg=Obj(material="steel", fill=0.42)),
    material=Obj(stainless=Obj(material="aluminium", fill=0.3)), fallback="rubber"),
    note="Shaft after the adjustable cane; the four-footed base is assumed.")), stickRow("staff_traveller",
    "Forked traveller's staff", "traveller", "staff", size(0.0835, 0.0285, 1.13, "rec", "MET", Obj(w=[0.06, 0.11], h=[1,
    1.25])), kg(0.376, 0.25, 0.62, "est", "WOODDB"), Obj(era=[-2124, -1504], culture=["egyptian"],
    style="middle_kingdom", materials=["oak"], src=["MET", "WOODDB"], body=Obj(fallback="oak"),
    note="Met 27.3.47, tamarisk, weighed here as oak. Only the length is recorded.")), stickRow("staff_quarter",
    "Ash quarterstaff with iron ferrules", "quarterstaff", "staff", size(0.0325, 0.0325, 2.25, "rec", "SWETNAM",
    Obj(h=[1.8, 2.7])), kg(1.19, 0.9, 1.75, "calc", "WOODDB"), Obj(shape="staff", era=[1500, 1750], culture=["english"],
    style="martial", materials=["ashWood", "castIron"], src=["SWETNAM", "WOODDB"],
    body=Obj(mesh=Obj(shaft=Obj(material="ashWood"), ferrule=Obj(material="castIron", fill=0.3),
    cap=Obj(material="castIron", fill=0.3)), fallback="steel"), note="Diameter assumed at 31 mm.")),
    stickRow("staff_shepherd", "Shepherd's crook with horn head", "shepherd", "staff", size(0.1615, 0.0315, 1.4,
    "assumed", "ASSUMED", Obj(h=[1.3, 1.65])), kg(0.735, 0.38, 0.9, "est", "WOODDB"), Obj(shape="staff", era=[1600,
    None], culture=["british"], style="pastoral", status="reconstruction", materials=["beech", "bone", "brass"],
    src=["ASSUMED", "WOODDB"], body=Obj(mesh=Obj(shaft=Obj(material="beech"), hook=Obj(material="bone"),
    collar=Obj(material="brass", fill=0.5), ferrule=Obj(material="brass", fill=0.3)), fallback="steel"),
    note="No measured record opened. Hazel weighed as beech, horn as bone.")), stickRow("staff_pilgrim",
    "Pilgrim's bourdon with two knops", "pilgrim", "staff", size(0.054, 0.054, 1.68, "assumed", "ASSUMED", Obj(h=[1.45,
    1.95])), kg(0.85, 0.5, 1.2, "est", "WOODDB"), Obj(shape="staff", era=[1100, 1700], culture=["french", "spanish",
    "european"], style="pilgrimage", status="reconstruction", materials=["ashWood", "wroughtIron"], src=["ASSUMED",
    "WOODDB"], body=Obj(mesh=Obj(ferrule=Obj(material="wroughtIron", fill=0.3), tip=Obj(material="wroughtIron")),
    fallback="ashWood"), note="Form after medieval images of pilgrims; no measured record opened.")),
    stickRow("crosier_volute", "Crosier with ivory volute", "crosier", "staff", size(0.1545, 0.067, 2.019, "rec", "MET",
    Obj(w=[0.12, 0.2], h=[1.8, 2.15])), kg(1.31, 0.95, 2.3, "est", "WOODDB"), Obj(shape="crosier", era=[1200, 1600],
    culture=["italian", "french", "german"], style="gothic", materials=["walnut", "ivory", "copper", "brass"],
    src=["MET", "VAM", "WOODDB"], body=Obj(mesh=Obj(shaft=Obj(material="walnut"), crook=Obj(material="ivory"),
    knop=Obj(material="copper", fill=0.35), boss=Obj(material="copper", fill=0.35), collar=Obj(material="brass",
    fill=0.5), ferrule=Obj(material="brass", fill=0.35), crocket=Obj(material="brass", fill=0.3),
    flower=Obj(material="brass", fill=0.3)), fallback="steel"),
    note="Length after Met 25.120.216; knop after V&A 7950-1862.")), stickRow("crosier_drop",
    "Drop-headed Irish crosier", "drop_crosier", "staff", size(0.159, 0.044, 1.181, "rec", "MET", Obj(w=[0.12, 0.18])),
    kg(1.55, 1, 2.4, "est", "ETBMETAL"), Obj(shape="crosier", era=[1000, 1200], culture=["irish"], style="insular",
    status="replica", materials=["bronze", "yew"], src=["MET", "ETBMETAL"], body=Obj(mesh=Obj(shaft=Obj(density=1500),
    crook=Obj(density=2100), knop=Obj(material="bronze", fill=0.35), drop=Obj(material="bronze", fill=0.5),
    ferrule=Obj(material="bronze", fill=0.35)), fallback="steel"),
    note="Met 08.23.22, a replica of an 11th-century original. Bronze sheets over a wooden core.")),
    stickRow("pole_trekking", "Telescoping trekking pole", "trekking", "pole", size(0.079, 0.053, 1.12, "assumed",
    "TREKKING", Obj(w=[0.06, 0.1], h=[0.95, 1.35])), kg(0.206, 0.17, 0.33, "est", "TREKKING"), Obj(era=[1974, None],
    culture=["european", "american", "japanese"], style="outdoor", materials=["aluminium", "cork", "rubber", "steel"],
    src=["TREKKING", "NISTX"], body=Obj(mesh=Obj(shaft=Obj(material="aluminium", fill=0.4),
    middle=Obj(material="aluminium", fill=0.34), outer=Obj(material="aluminium", fill=0.3), grip=Obj(material="cork"),
    strap=Obj(density=400)), fallback="rubber"),
    note="Size and weight from unopened retail listings; verify before use.")), designRow(Obj(id="stand.cane_stand",
    family="stand", label="Cast-iron cane stand", factory="createCaneStand", eraStart=1840, eraEnd=1930,
    culture=["british", "french", "european"], style="victorian", size=[0.27, 0.27, 0.56], kg=8.65,
    materials=["castIron", "brass"], body=Obj(mesh=Obj(tray=Obj(fill=0.8)), fallback="castIron"),
    note="Composite period form."))], Obj(sources=STICK_SOURCES))

STICK_CATALOG = freeze_data(Obj(createStick=createStick, createCaneStand=createCaneStand))
