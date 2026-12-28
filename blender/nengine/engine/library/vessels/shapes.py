# SPDX-License-Identifier: MIT
# Translated from src/library/vessels/shapes.js. Do not edit.
"""Researched silhouettes. Each shape lists its outer wall foot to lip in metres at the recorded
height, digitised from the cited object's photograph and scaled to its recorded height and
diameters, plus wall thickness, inside floor, hollow foot, finish and the parts turned or
pulled separately. `wall` for unweighed ceramics is an assumption of 5 to 12 mm; the glass and
weighed pieces use the thickness their recorded mass implies.

Fields: `H` height, `outer` profile, `wall`, `floorY`, `recess` [radius, depth] of the foot,
`body` finish, `stuff` registry material, `grip` [height, mode] for the hands, `pots(c)` adds
handles and glaze fields through the build context.
"""
import math
from ...js import Obj, default, div, fields, freeze_data, irange, merge, omit, power, sign, take, truthy, undefined
from .forms import (beadGeometry, patchGeometry, placed, sweepGeometry, turnedGeometry)

DEG = math.pi / 180
SIDES = [1, -1]

# Pulled strap handle in the plane of the two sides, mirrored to both.
def sideHandles(c, points, opts=undefined):
    width, thick, part, finish, sides = fields(opts, width=0.022, thick=0.012, part="handle", finish=None, sides=SIDES)
    for sx in sides:
        def fn(item):
            x, y, z = take(item, 3)
            if z is undefined:
                z = 0
            return [x * sx * c.s, y * c.s, z * c.s]
        c.add(part, finish, sweepGeometry(c.K, [fn(v) for v in points], Obj(width=width * c.s, thick=thick * c.s,
            side=[0, 0, 1], radial=10, tubular=len(points) * 5)))

def field(c, finish=undefined, lower=undefined, upper=undefined, opts=undefined):
    if opts is undefined:
        opts = Obj()
    def at(v=undefined, *_):
        return (lambda u=undefined, *_: v(u) * c.s) if callable(v) else v * c.s
    c.add("glaze", finish, patchGeometry(c.K, c.profile, merge(Obj(warp=c.warp), opts, lower=at(lower),
        upper=at(upper))))

def facing(c, finish=undefined, lower=undefined, upper=undefined, half=undefined, opts=undefined):
    if opts is undefined:
        opts = Obj()
    for mid in [0, 180]:
        field(c, finish, lower, upper, merge(opts, Obj({"from": (mid - half) * DEG, "to": (mid + half) * DEG})))

# `count` broad petals standing between two heights; `up` points them at the lip.
def petals(c, finish, y0, y1, count, opts=undefined):
    fill, up, phase, sharp = fields(opts, fill=0.8, up=True, phase=0, sharp=0.6)
    pitch = div(360, count)
    def arch(u, *_):
        return power(max(0, math.sin(math.pi * u)), sharp)
    for i in irange(count):
        mid = phase + i * pitch
        field(c, finish, y0 if up else (lambda u=undefined, *_: y1 - (y1 - y0) * arch(u)), (lambda u=undefined,
            *_: y0 + (y1 - y0) * arch(u)) if up else y1, Obj({"from": (mid - pitch * fill / 2) * DEG,
            "to": (mid + pitch * fill / 2) * DEG, "across": 14}))

# `count` long leaves, pointed at both ends, between two heights; `belly` is where they are widest.
def leaves(c, finish, y0, y1, count, opts_2=undefined):
    opts_2 = default(opts_2, Obj())
    fill = opts_2.fill
    if fill is undefined:
        fill = 0.5
    phase = opts_2.phase
    if phase is undefined:
        phase = 0
    belly = opts_2.belly
    if belly is undefined:
        belly = 0.4
    opts = omit(opts_2, "fill", "phase", "belly")
    pitch = div(360, count)
    mid = y0 + (y1 - y0) * belly
    def arch(u, *_):
        return power(max(0, math.sin(math.pi * u)), 0.62)
    for i in irange(count):
        a = phase + i * pitch
        field(c, finish, lambda u=undefined, *_: mid - (mid - y0) * arch(u), lambda u=undefined,
            *_: mid + (y1 - mid) * arch(u), merge(Obj({"from": (a - pitch * fill / 2) * DEG,
            "to": (a + pitch * fill / 2) * DEG, "across": 26}), opts))

def pots(c, *_):
    sideHandles(c, [[0.05, 1.022], [0.085, 1.028], [0.108, 1.0], [0.113, 0.95], [0.112, 0.89], [0.105, 0.835], [0.095,
        0.812]], Obj(width=0.036, thick=0.021))

def pots_2(c, *_):
    sideHandles(c, [[0.058, 0.642], [0.088, 0.655], [0.108, 0.635], [0.113, 0.6], [0.108, 0.565], [0.1, 0.538]],
        Obj(width=0.017, thick=0.015))
    facing(c, "attic_clay", 0.262, 0.468, 74)
    facing(c, "attic_black", 0.262, 0.274, 74, Obj(lift=0.0011))
    facing(c, "attic_clay", 0.578, 0.628, 52)
    if c.opts.lid:
        c.add("lid", "attic_black", turnedGeometry(c.K, [[p[0] * c.s, p[1] * c.s] for p in [[0, 0.7], [0.104, 0.7],
            [0.116, 0.707], [0.112, 0.716], [0.075, 0.742], [0.03, 0.765], [0.014, 0.778], [0.013, 0.79], [0, 0.79]]],
            40))
        c.add("lid", "attic_clay", turnedGeometry(c.K, [[p[0] * c.s, p[1] * c.s] for p in [[0, 0.786], [0.015, 0.787],
            [0.018, 0.803], [0.0165, 0.826], [0.007, 0.853], [0, 0.863]]], 24))

def pots_3(c, *_):
    # Scroll handles: a strap off the shoulder that rises past the rim and coils inward.
    coil = [[0.206, 0.328], [0.244, 0.33], [0.265, 0.352], [0.272, 0.392], [0.272, 0.43]]
    for i in range(14 + 1):
        a = div(i, 14) * math.pi * 2.7
        r = 0.0335 * math.exp(-0.17 * a)
        coil.append([0.2385 + r * math.cos(a), 0.4585 + r * math.sin(a)])
    sideHandles(c, coil, Obj(width=0.046, thick=0.0115))
    field(c, "attic_clay", 0.202, 0.342)
    field(c, "attic_clay", 0.092, 0.122)
    field(c, "attic_clay", 0.398, 0.426)

def pots_4(c, *_):
    for sx in SIDES:
        loop = [[0.152, 0.262, 0.05], [0.178, 0.276, 0.053], [0.198, 0.297, 0.036], [0.2025, 0.304, 0], [0.198, 0.297,
            -0.036], [0.178, 0.276, -0.053], [0.152, 0.262, -0.05]]
        c.add("handle", None, sweepGeometry(c.K, [[x * sx * c.s, y * c.s, z * c.s] for x, y, z in loop],
            Obj(width=0.0175 * c.s, side=[0, 1, 0], tubular=36)))
    # One upright handle behind, for pouring.
    back = [[0, 0.446, -0.09], [0, 0.474, -0.112], [0, 0.462, -0.142], [0, 0.42, -0.152], [0, 0.37, -0.145], [0, 0.33,
        -0.135]]
    c.add("handle", None, sweepGeometry(c.K, [[v * c.s for v in p] for p in back], Obj(width=0.021 * c.s,
        thick=0.015 * c.s, side=[1, 0, 0], tubular=30)))
    facing(c, "attic_clay", 0.158, 0.302, 58)
    field(c, "attic_clay", 0.326, 0.345, Obj({"from": -60 * DEG, "to": 60 * DEG}))

def pots_5(c, *_):
    for sx in SIDES:
        loop = [[0.088, 0.066, 0.028], [0.112, 0.074, 0.033], [0.133, 0.085, 0.02], [0.138, 0.089, 0], [0.133, 0.085,
            -0.02], [0.112, 0.074, -0.033], [0.088, 0.066, -0.028]]
        c.add("handle", None, sweepGeometry(c.K, [[x * sx * c.s, y * c.s, z * c.s] for x, y, z in loop],
            Obj(width=0.0088 * c.s, side=[0, 1, 0], tubular=40)))
    facing(c, "attic_clay", 0.0445, 0.079, 62)
    field(c, "attic_clay", 0.0012, 0.0045)

def pots_6(c, *_):
    field(c, "cobalt", lambda u=undefined, *_: 0.262 + 0.02 * abs(math.sin(math.pi * 4 * u)), 0.3165, Obj(across=72))
    petals(c, "cobalt", 0.018, 0.094, 8, Obj(fill=0.7, sharp=0.34))
    field(c, "cobalt", 0.108, 0.113)
    field(c, "cobalt", 0.247, 0.251)

def pots_7(c, *_):
    sideHandles(c, [[0.019, 0.2285], [0.04, 0.236], [0.058, 0.23], [0.062, 0.212], [0.062, 0.193], [0.069, 0.176],
        [0.072, 0.164]], Obj(width=0.009, thick=0.0062))
    field(c, "gilt", 0.0025, 0.0065, Obj(lift=0.0003))
    field(c, "cobalt", 0.2015, 0.2075, Obj(lift=0.0003))

def pots_8(c, *_):
    # The applied fish handles, reduced to a leaf-shaped lug.
    sideHandles(c, [[0.0135, 0.143], [0.0225, 0.1455], [0.0285, 0.138], [0.0275, 0.1275], [0.0232, 0.119], [0.0245,
        0.111], [0.0135, 0.1075]], Obj(width=0.0068, thick=0.0072))

def pots_9(c, *_):
    field(c, "porcelain_white", 0.0015, 0.018)
    leaves(c, "porcelain_white", 0.036, 0.122, 7, Obj(fill=0.36, belly=0.45))
    leaves(c, "turquoise", 0.044, 0.104, 7, Obj(fill=0.42, phase=180 / 7, belly=0.45))
    field(c, "porcelain_white", 0.132, 0.14)
    field(c, "turquoise", 0.2445, 0.2645, Obj(lift=0.0007))
    leaves(c, "porcelain_white", 0.278, 0.368, 4, Obj(fill=0.45))

def pots_10(c, *_):
    field(c, "cobalt", 0.066, 0.158)
    field(c, "ochre", 0.166, 0.182)
    field(c, "ochre", 0.0385, 0.049)
    facing(c, "tin_white", lambda u=undefined, *_: 0.112 - 0.03 * math.sqrt(max(0, 1 - (2 * u - 1) ** 2)),
        lambda u=undefined, *_: 0.112 + 0.03 * math.sqrt(max(0.001, 1 - (2 * u - 1) ** 2)), 34, Obj(lift=0.0011,
        across=24))

def pots_11(c, *_):
    field(c, "cobalt", lambda u=undefined, *_: 0.026 + 0.007 * math.sin(math.pi * 10 * u) ** 2, lambda u=undefined,
        *_: 0.076 - 0.007 * math.cos(math.pi * 10 * u) ** 2, Obj(across=90))
    leaves(c, "tin_white", 0.035, 0.068, 5, Obj(fill=0.62, belly=0.5, lift=0.0011, sink=0.0004))
    field(c, "cobalt", 0.12, 0.139)
    petals(c, "cobalt", 0.152, 0.186, 5, Obj(fill=0.7, sharp=0.9))

def pots_12(c, *_):
    c.add("plinth", None, c.block(0.15, 0.058, 0.15), placed(0, 0.029 * c.s, 0))
    sideHandles(c, [[0.036, 0.418], [0.072, 0.43], [0.104, 0.418], [0.121, 0.385], [0.12, 0.345], [0.103, 0.306],
        [0.094, 0.29]], Obj(width=0.013, thick=0.014))
    c.add("relief", None, patchGeometry(c.K, c.profile, Obj(lower=0.247 * c.s, upper=0.2555 * c.s, lift=0.0016 * c.s,
        sink=0.002 * c.s)))
    c.add("relief", None, patchGeometry(c.K, c.profile, Obj(lower=0.288 * c.s, upper=0.2935 * c.s, lift=0.0016 * c.s,
        sink=0.002 * c.s)))

def pots_13(c, *_):
    field(c, "cameo_dark", 0.0015, lambda u=undefined, *_: 0.05 + 0.02 * math.sin(2 * math.pi * (3 * u + 0.1)) + 0.012
        * math.sin(2 * math.pi * (7 * u + 0.6)), Obj(across=72, along=22, lift=0.0009))
    field(c, "cameo_dark", lambda u=undefined, *_: 0.306 + 0.014 * math.sin(2 * math.pi * (4 * u + 0.3)) + 0.007
        * math.sin(2 * math.pi * (9 * u)), 0.341, Obj(across=72))
    for i in range(4):
        a = (div(i, 4) + 0.125) * math.pi * 2
        c.add("cabochon", "celadon", beadGeometry(0.0062 * c.s, 0.0062 * c.s, 0.0042 * c.s, 14),
            placed(math.sin(a) * 0.0285 * c.s, 0.3585 * c.s, math.cos(a) * 0.0285 * c.s, 0, a, 0))

def warp(p, inside, th, s=undefined, *_):
    u = max(0, (div(p[1], s) - 0.2) / 0.13)
    side = abs(math.sin(th))
    p[1] += s * u * u * (0.029 * (1 - side ** 3) + 0.0035 * math.cos(9 * th))
    p[2] += s * u * u * 0.005 * math.cos(9 * th) * sign(got if truthy(got := math.cos(th)) else 1)

def pots_14(c, *_):
    leaves(c, "favrile_feather", 0.02, 0.322, 9, Obj(fill=0.42, belly=0.72, lift=0.0004, sink=0.0008))

def warp_2(p, inside, th, s=undefined, *_):
    u = max(0, min(1.15, div(p[1], s) / 0.145))
    w = power(u, 1.5)
    corner = power(0.5 + 0.5 * math.cos(4 * th + 0.6 + 0.35 * math.sin(th)), 1.6)
    uneven = 1 + 0.16 * math.cos(th + 0.8)
    k = 1 + w * (0.3 * corner * uneven - 0.2) + 0.035 * w * math.cos(12 * th + 1.1)
    p[0] *= k
    p[2] *= k * 0.95
    p[1] += s * w * u * (0.046 * corner * uneven - 0.013)

def pots_15(c, *_):
    # White threads laid in the clear glass, reduced to broad even stripes.
    for i in range(28):
        field(c, "latticino_white", 0.0085, 0.1445, Obj({"from": (i - 0.2) / 28 * 2 * math.pi,
            "to": (i + 0.2) / 28 * 2 * math.pi, "lift": 0.0002, "sink": 0.0024}))

def pots_16(c, *_):
    field(c, "grey_glaze", lambda u=undefined, *_: 0.0355 + 0.002 * math.sin(4 * math.pi * u), 0.0605, Obj(lift=0.00035,
        sink=0.0004))

def pots_17(c, *_):
    field(c, "oxide", 0.0008, 0.0085, Obj(lift=0.0003))
    field(c, "oxide", 0.1598, 0.1642, Obj(lift=0.0006, along=8))

def pots_18(c, *_):
    field(c, "oxide", lambda u=undefined, *_: 0.288 + 0.01 * math.sin(2 * math.pi * (2 * u + 0.2)) + 0.004 * math.sin(2
        * math.pi * 7 * u), 0.3255, Obj(lift=0.0003, across=64))

def pots_19(c, *_):
    # Opaque white drawn up inside the clear wall in four soft folds.
    inner = [[p[0], p[1], p[2], 0] for p in c.inner]
    c.add("glaze", "porcelain_white", patchGeometry(c.K, inner, Obj(lower=0.0585 * c.s, upper=lambda u,
        *_: (0.1 + 0.07 * math.sin(math.pi * 4 * u) ** 2) * c.s, lift=0.0014 * c.s, sink=0.0002 * c.s, across=64,
        along=12)))
VESSEL_SHAPES = Obj(amphora_transport=Obj(H=1.098, body="terracotta_pale", stuff="earthenware", wall=0.0115,
    floorY=0.165, recess=None, pointed=True, outer=[[0.026, 0, None, 1], [0.034, 0.012], [0.031, 0.05], [0.034, 0.095],
    [0.066, 0.145], [0.104, 0.205], [0.127, 0.29], [0.137, 0.42], [0.142, 0.56], [0.141, 0.68], [0.133, 0.765], [0.112,
    0.815], [0.078, 0.85], [0.06, 0.885], [0.054, 0.95], [0.054, 1.03], [0.058, 1.05], [0.071, 1.06], [0.074, 1.08],
    [0.069, 1.098]], pots=pots, grips=[Obj(kind="handle", at=[0.113, 0.94], radius=0.014, length=0.09), Obj(kind="neck",
    y=0.98)]), amphora_panathenaic=Obj(H=0.705, body="attic_black", stuff="earthenware", wall=0.0065, floorY=0.052,
    recess=[0.05, 0.012], outer=[[0.07, 0, None, 1], [0.0705, 0.014], [0.062, 0.031], [0.048, 0.042], [0.0455, 0.052],
    [0.06, 0.082], [0.082, 0.125], [0.115, 0.175], [0.142, 0.222], [0.165, 0.272], [0.18, 0.322], [0.187, 0.372],
    [0.186, 0.418], [0.176, 0.462], [0.153, 0.502], [0.118, 0.532], [0.084, 0.55], [0.0655, 0.57], [0.0625, 0.605],
    [0.067, 0.64], [0.082, 0.668], [0.103, 0.685], [0.1145, 0.692], [0.116, 0.7], [0.111, 0.705]], pots=pots_2,
    grips=[Obj(kind="handle", at=[0.112, 0.6], radius=0.009, length=0.07), Obj(kind="belly", y=0.34)]),
    krater_volute=Obj(H=0.462, topY=0.492, body="attic_black", stuff="earthenware", wall=0.008, floorY=0.076,
    recess=[0.085, 0.02], outer=[[0.117, 0, None, 1], [0.119, 0.014], [0.106, 0.028], [0.076, 0.046], [0.0595, 0.062],
    [0.068, 0.076], [0.1, 0.098], [0.142, 0.13], [0.178, 0.17], [0.203, 0.212], [0.219, 0.256], [0.2265, 0.3], [0.222,
    0.335], [0.198, 0.358], [0.172, 0.366], [0.166, 0.378], [0.168, 0.41], [0.172, 0.432], [0.1885, 0.438, None, 1],
    [0.192, 0.45], [0.187, 0.462]], pots=pots_3, grips=[Obj(kind="handle", at=[0.272, 0.41], radius=0.012, length=0.09),
    Obj(kind="belly", y=0.27)]), hydria_attic=Obj(H=0.462, topY=0.483, body="attic_black", stuff="earthenware",
    wall=0.006, floorY=0.05, recess=[0.06, 0.012], outer=[[0.084, 0, None, 1], [0.085, 0.012], [0.07, 0.026], [0.048,
    0.038], [0.049, 0.048], [0.074, 0.076], [0.108, 0.125], [0.137, 0.18], [0.157, 0.24], [0.1665, 0.292], [0.163,
    0.318], [0.142, 0.334], [0.108, 0.346], [0.081, 0.356], [0.0715, 0.372], [0.069, 0.4], [0.074, 0.428], [0.092,
    0.446], [0.126, 0.452], [0.1335, 0.456], [0.1325, 0.462]], pots=pots_4, grips=[Obj(kind="loop", at=[0.202, 0.303],
    radius=0.0088, length=0.06), Obj(kind="back", at=[0.151, 0.415], radius=0.0095, length=0.09)]),
    kylix_attic=Obj(H=0.088, body="attic_black", stuff="earthenware", wall=0.0035, floorY=0.0375, recess=[0.028, 0.012],
    outer=[[0.041, 0, None, 1], [0.0415, 0.004], [0.036, 0.0085], [0.02, 0.013], [0.0125, 0.02], [0.012, 0.027],
    [0.0185, 0.0325], [0.04, 0.0375], [0.065, 0.0455], [0.086, 0.057], [0.099, 0.07], [0.104, 0.081], [0.1045, 0.088]],
    pots=pots_5, grips=[Obj(kind="loop", at=[0.137, 0.0885], radius=0.0045, length=0.03), Obj(kind="stem", y=0.0225)]),
    meiping_yuan=Obj(H=0.356, body="porcelain_white", stuff="porcelain", wall=0.006, floorY=0.014, recess=[0.045,
    0.006], outer=[[0.0575, 0, None, 1], [0.0585, 0.012], [0.0565, 0.035], [0.0565, 0.06], [0.0605, 0.088], [0.0695,
    0.12], [0.0815, 0.15], [0.0945, 0.18], [0.1045, 0.208], [0.1098, 0.235], [0.1095, 0.262], [0.1025, 0.286], [0.0865,
    0.306], [0.0605, 0.32], [0.036, 0.327], [0.0245, 0.333], [0.0225, 0.341], [0.0265, 0.349], [0.0285, 0.353], [0.0265,
    0.356]], pots=pots_6, grips=[Obj(kind="belly", y=0.2), Obj(kind="neck", y=0.334)]), maebyeong_goryeo=Obj(H=0.351,
    body="celadon_grey", stuff="stoneware", wall=0.0065, floorY=0.014, recess=[0.048, 0.006], outer=[[0.06, 0, None, 1],
    [0.0615, 0.01], [0.064, 0.04], [0.07, 0.075], [0.0785, 0.11], [0.0895, 0.145], [0.1, 0.178], [0.1085, 0.21], [0.112,
    0.238], [0.1105, 0.264], [0.1025, 0.288], [0.087, 0.308], [0.064, 0.321], [0.036, 0.328], [0.026, 0.334], [0.0275,
    0.342], [0.0335, 0.347], [0.0325, 0.351]], grips=[Obj(kind="belly", y=0.21)]), moon_flask_qing=Obj(H=0.264,
    body="porcelain_white", stuff="porcelain", wall=0.0045, floorY=0.026, recess=[0.03, 0.012], outer=[[0.0385, 0,
    0.026, 1], [0.0385, 0.018, 0.026], [0.0395, 0.024, 0.028, 1], [0.06, 0.045, 0.042], [0.077, 0.069, 0.051], [0.0865,
    0.094, 0.0548], [0.0895, 0.114, 0.0555], [0.0865, 0.136, 0.0545], [0.076, 0.16, 0.05], [0.057, 0.183, 0.0405],
    [0.032, 0.1975, 0.028], [0.0205, 0.203, 0.0195], [0.021, 0.21, 0.02], [0.0265, 0.221, 0.0245], [0.0235, 0.234,
    0.022], [0.0155, 0.243, 0.0145], [0.0145, 0.252, 0.0138], [0.0178, 0.261, 0.0168], [0.017, 0.264, 0.016]],
    pots=pots_7, grips=[Obj(kind="belly", y=0.115), Obj(kind="neck", y=0.243)]), mallet_longquan=Obj(H=0.167,
    body="celadon", stuff="porcelain", wall=0.0042, floorY=0.008, recess=[0.025, 0.004], outer=[[0.0305, 0, None, 1],
    [0.0325, 0.004], [0.0335, 0.03], [0.0355, 0.062], [0.0365, 0.08], [0.0355, 0.087], [0.0305, 0.0925], [0.021,
    0.0965], [0.0168, 0.101], [0.0158, 0.112], [0.0156, 0.145], [0.0166, 0.152], [0.0215, 0.157], [0.028, 0.1615],
    [0.0298, 0.1645], [0.029, 0.167]], pots=pots_8, grips=[Obj(kind="body", y=0.05)]), bottle_iznik=Obj(H=0.39,
    body="cobalt", stuff="fritware", wall=0.005, floorY=0.022, recess=[0.037, 0.012], outer=[[0.0475, 0, None, 1],
    [0.0485, 0.01], [0.0475, 0.022, None, 1], [0.0565, 0.033], [0.0685, 0.052], [0.0765, 0.074], [0.0775, 0.09],
    [0.0735, 0.109], [0.063, 0.127], [0.05, 0.145], [0.0385, 0.163], [0.0295, 0.184], [0.0235, 0.206], [0.0198, 0.229],
    [0.0192, 0.241], [0.024, 0.247], [0.0258, 0.2545], [0.024, 0.262], [0.0186, 0.268], [0.0174, 0.29], [0.0172, 0.325],
    [0.0184, 0.355], [0.0212, 0.378], [0.0236, 0.388], [0.0226, 0.39]], pots=pots_9, grips=[Obj(kind="neck", y=0.21),
    Obj(kind="belly", y=0.08)]), albarello_maiolica=Obj(H=0.252, body="tin_white", stuff="earthenware", wall=0.0065,
    floorY=0.012, recess=[0.044, 0.005], outer=[[0.0555, 0, None, 1], [0.0575, 0.006], [0.0585, 0.022], [0.0655, 0.034,
    None, 1], [0.0605, 0.05], [0.0565, 0.082], [0.0548, 0.12], [0.0562, 0.158], [0.0598, 0.188], [0.066, 0.2085, None,
    1], [0.057, 0.2225], [0.0478, 0.2335], [0.0466, 0.242], [0.0515, 0.2485], [0.0515, 0.252]], pots=pots_10,
    grips=[Obj(kind="body", y=0.12)]), gourd_delft=Obj(H=0.21, body="tin_white", stuff="earthenware", wall=0.0048,
    floorY=0.01, recess=[0.027, 0.005], outer=[[0.034, 0, None, 1], [0.0345, 0.005], [0.0335, 0.009, None, 1], [0.0425,
    0.019], [0.0498, 0.036], [0.0525, 0.054], [0.0498, 0.071], [0.0415, 0.084], [0.028, 0.0935], [0.0186, 0.099],
    [0.0182, 0.105], [0.0245, 0.115], [0.0292, 0.128], [0.0282, 0.143], [0.0218, 0.157], [0.0138, 0.1685], [0.0098,
    0.179], [0.0086, 0.193], [0.0092, 0.206], [0.0098, 0.21]], pots=pots_11, grips=[Obj(kind="body", y=0.1)]),
    urn_basalt=Obj(H=0.457, body="basalt", stuff="stoneware", wall=0.0145, floorY=0.165, recess=None, outer=[[0.052,
    0.058, None, 1], [0.054, 0.066], [0.045, 0.076], [0.028, 0.09], [0.0205, 0.106], [0.024, 0.116], [0.034, 0.121],
    [0.05, 0.14], [0.076, 0.18], [0.0955, 0.225], [0.1035, 0.268], [0.1005, 0.3], [0.086, 0.322], [0.06, 0.336], [0.041,
    0.346], [0.0355, 0.365], [0.036, 0.395], [0.043, 0.422], [0.057, 0.438], [0.064, 0.447], [0.061, 0.457]],
    pots=pots_12, grips=[Obj(kind="handle", at=[0.121, 0.37], radius=0.007, length=0.07), Obj(kind="belly", y=0.23)]),
    cameo_nancy=Obj(H=0.375, body="cameo_amber", stuff="sodaGlass", wall=0.0042, floorY=0.115, recess=[0.05, 0.01],
    outer=[[0.071, 0, None, 1], [0.074, 0.006], [0.071, 0.014], [0.054, 0.026], [0.037, 0.043], [0.0285, 0.066],
    [0.0245, 0.095], [0.0245, 0.125], [0.0278, 0.165], [0.033, 0.21], [0.0392, 0.246], [0.0495, 0.272], [0.057, 0.294],
    [0.0585, 0.312], [0.0535, 0.328], [0.0375, 0.3395], [0.0278, 0.346], [0.0272, 0.355], [0.0285, 0.368], [0.0275,
    0.375]], pots=pots_13, grips=[Obj(kind="neck", y=0.12)]), favrile_flower=Obj(H=0.359, body="favrile",
    stuff="sodaGlass", wall=0.0042, floorY=0.018, recess=[0.03, 0.006], outer=[[0.043, 0, None, 1], [0.052, 0.008],
    [0.0605, 0.028], [0.0595, 0.05], [0.0485, 0.072], [0.0345, 0.095], [0.0262, 0.122], [0.0232, 0.152], [0.0245, 0.182,
    0.0238], [0.031, 0.214, 0.0268], [0.046, 0.246, 0.0318], [0.072, 0.274, 0.0385], [0.104, 0.298, 0.046], [0.131,
    0.318, 0.053], [0.1425, 0.33, 0.057]], 
# The mouth folds into a fan: highest at the middle, dipping to the two points.
warp=warp, pots=pots_14, lipLow=0.3265, grips=[Obj(kind="neck", y=0.15)]),
    fazzoletto_murano=Obj(H=0.178, body="glass:latticino", stuff="sodaGlass", wall=0.0042, floorY=0.0065, recess=None, outer=[[0.034,
    0, None, 1], [0.042, 0.005], [0.048, 0.018], [0.053, 0.045], [0.0595, 0.078], [0.068, 0.108], [0.0765, 0.132],
    [0.082, 0.145]], 
# A square cloth hung upside down: four corners rise and lean out, the edges between sink in.
warp=warp_2, pots=pots_15, lipLow=0.13, grips=[Obj(kind="body", y=0.04)]),
    pot_bauhaus=Obj(H=0.062, body="red_stoneware", stuff="stoneware", wall=0.0032, floorY=0.0085, recess=[0.0145,
    0.003], outer=[[0.0195, 0, None, 1], [0.0195, 0.0045, None, 1], [0.0265, 0.0105], [0.0355, 0.0175], [0.0396,
    0.0255], [0.0378, 0.0335], [0.0335, 0.039], [0.0332, 0.0425], [0.0365, 0.0495], [0.042, 0.0565], [0.046, 0.0605],
    [0.0455, 0.062]], pots=pots_16, grips=[Obj(kind="body", y=0.026)]),
    bottle_studio=Obj(H=0.165, body="pitted_white", stuff="stoneware", wall=0.0055, floorY=0.0115, recess=[0.0235,
    0.005], outer=[[0.0305, 0, None, 1], [0.031, 0.008], [0.0315, 0.016], [0.0365, 0.024], [0.049, 0.034], [0.0565,
    0.0435], [0.0572, 0.052], [0.053, 0.065], [0.0475, 0.085], [0.0436, 0.108], [0.0406, 0.132], [0.0388, 0.153],
    [0.0392, 0.162], [0.0378, 0.165]], pots=pots_17, grips=[Obj(kind="body", y=0.115)]),
    spade_form=Obj(H=0.328, body="slip_white", stuff="stoneware", wall=0.005, floorY=0.012, recess=None, outer=[[0.0335,
    0, 0.0335, 1], [0.0352, 0.012, 0.035], [0.0358, 0.06, 0.0355], [0.036, 0.1, 0.0355], [0.0385, 0.1075, 0.036, 1],
    [0.0945, 0.1125, 0.0365], [0.097, 0.118, 0.037], [0.0955, 0.14, 0.0365], [0.0905, 0.19, 0.0335], [0.0835, 0.25,
    0.029], [0.0785, 0.3, 0.0252], [0.0755, 0.3255, 0.0235], [0.0745, 0.328,
    0.0228]], pots=pots_18, grips=[Obj(kind="body", y=0.06)]),
    cylinder_glass=Obj(H=0.2, body="glass:amethyst", stuff="sodaGlass", wall=0.0024, floorY=0.0125, recess=None, outer=[[0.029,
    0, None, 1], [0.0312, 0.0025], [0.0315, 0.012], [0.0315, 0.1], [0.0315, 0.198], [0.0308,
    0.2]], grips=[Obj(kind="body", y=0.09)]),
    bud_vase_smaland=Obj(H=0.22, body="glass:clear", stuff="leadGlass", wall=lambda y, *_: 0.0062 - 0.0036 * min(1,
    y / 0.2), floorY=0.052, recess=None, outer=[[0.0252, 0, None, 1], [0.0268, 0.004], [0.0262, 0.024], [0.0274, 0.034,
    None, 1], [0.0405, 0.0525], [0.0525, 0.077], [0.0578, 0.103], [0.0568, 0.127], [0.051, 0.152], [0.0418, 0.178],
    [0.0305, 0.203], [0.0222, 0.2145], [0.0198, 0.2185], [0.0188, 0.22]], pots=pots_19, grips=[Obj(kind="body",
    y=0.045)]))

GLASS_BODIES = freeze_data(Obj(clear=Obj(tint="#E2EAE6", body=0.045, rim=0.85), amethyst=Obj(tint="#7A5F8C", body=0.3,
    rim=0.95), latticino=Obj(tint="#DDE1DE", body=0.1, rim=0.8)))
