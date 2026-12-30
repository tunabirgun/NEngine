# SPDX-License-Identifier: MIT
# Translated from src/library/pier_signals.js. Do not edit.
import math
from ..js import JsTypeError, Obj, RangeError, Regex, div, fields, irange, is_finite, merge, rem, undefined
from ..core.emitter_tags import createEmitterState, tagEmitter
from .common import expose
from .arch.geometry import bar, concat, emit

tau = 2 * math.pi
sides = [-1, 1]

def gallery(K, g, material, radius, y, height, count, tube):
    stanchions = []
    for i in irange(count):
        a = div(tau * i, count)
        x = radius * math.sin(a)
        z = radius * math.cos(a)
        stanchions.append(bar([x, y, z], [x, y + height, z], tube, 8))
    emit(K, g, material, concat(*stanchions), Obj(name="stanchions"))
    for f in [0.46, 1]:
        K.ring(g, material, 0, y + height * f, 0, radius, tube, count * 3)

def tower(K, g, stripe):
    src = K.m
    travertine, wetSlate, steel, castIron, verdigris = src.travertine, src.wetSlate, src.steel, src.castIron, src.verdigris
    white = K.mat("#E3E2D8", 0.82, 0.01, Obj(name="limewash"))
    K.cyl(g, wetSlate, 0, -0.5, 0, 3.9, 3.2, 20, 3.05).name = "caisson"
    for i in range(23):
        a = tau * i / 23
        rock = K.mesh(g, K.T.DodecahedronGeometry(1), K.m.ashlar if i % 3 else wetSlate, 3.64 * math.cos(a),
            0.04 + 0.21 * math.sin(7 * a), 3.64 * math.sin(a))
        rock.name = "armourStone"
        rock.scale.set(0.91, 0.82 + 0.27 * math.sin(3 * a), 0.89)
        rock.rotation.set(a * 5, a * 2, a)
        K.solid(rock)
    K.cylOn(g, travertine, 0, 1.04, 0, 3.35, 0.45, 32)
    K.cylOn(g, wetSlate, 0, 1.49, 0, 1.6, 0.29, 32, 1.38)
    K.cylOn(g, white, 0, 1.78, 0, 1.31, 3.55, 32, 1.12).name = "lowerTower"
    K.cylOn(g, stripe, 0, 5.33, 0, 1.12, 0.88, 32, 1.073).name = "daymark"
    K.cylOn(g, white, 0, 6.21, 0, 1.073, 2.33, 32, 0.95)
    door = K.group(g, 0, 1.49, 1.293)
    door.rotation.x = -0.054
    K.roundedBox(door, castIron, 0, 1.09, 0, 1.045, 2.18, 0.17, Obj(radius=0.059, segments=2))
    K.box(door, stripe, 0, 1.058, 0.09, 0.86, 2.035, 0.054)
    K.egg(door, K.m.brass, 0.314, 1.007, 0.141, 0.042)
    for y in [4.48, 7.31]:
        z = 1.31 - (y - 1.78) * 0.054
        K.cyl(g, K.m.slate, 0, y, z, 0.204, 0.12, 24).rotation.x = math.pi / 2
        K.ring(g, steel, 0, y, z + 0.06, 0.219, 0.036).rotation.x = 0
    for s in sides:
        K.rod(g, steel, [s * 0.215, 1.49, -1.45], [s * 0.215, 8.58, -1.116], 0.028)
    for i in range(24):
        y = 1.78 + i * 0.29
        z = -1.45 + (y - 1.49) * 0.047
        K.rod(g, steel, [-0.215, y, z], [0.215, y, z], 0.017, 8)
        if i % 5 == 0:
            for s in sides:
                K.rod(g, steel, [s * 0.215, y, z], [s * 0.215, y, z + 0.31], 0.023)
    K.cylOn(g, white, 0, 8.54, 0, 0.95, 0.48, 32, 1.68)
    K.cylOn(g, stripe, 0, 9.02, 0, 1.75, 0.15, 32)
    gallery(K, g, castIron, 1.626, 9.17, 0.98, 16, 0.026)
    K.cylOn(g, white, 0, 9.17, 0, 0.91, 0.67, 16)
    K.cylOn(g, castIron, 0, 9.84, 0, 0.967, 0.105, 16)
    for i in range(8):
        a = tau * i / 8
        K.cylOn(g, castIron, 0.805 * math.cos(a), 9.945, 0.805 * math.sin(a), 0.039, 1.003, 8)
    K.cyl(g, K.m.fresnelGlass, 0, 10.445, 0, 0.795, 1, 16)
    K.lathe(g, verdigris, [[0, 10.94], [1.047, 10.94], [1.047, 11.035], [0.93, 11.08], [0.72, 11.34], [0.415, 11.53],
        [0.128, 11.602], [0.087, 11.75], [0, 11.75]], 0, 0, 0, 32)
    K.cylOn(g, castIron, 0, 11.73, 0, 0.033, 0.89, 10, 0.013)
    K.egg(g, K.m.brass, 0, 11.793, 0, 0.095)
    return Obj(gallery=K.anchor(g, "gallery", 0, 9.17, 1.26))

def float_(K, g, stripe):
    src = K.m
    castIron, steel, porcelain = src.castIron, src.steel, src.porcelain
    K.cyl(g, castIron, 0, -0.725, 0, 0.112, 0.94, 16)
    K.cyl(g, castIron, 0, -1.16, 0, 0.31, 0.22, 16, 0.195)
    K.ring(g, steel, 0, -1.347, 0, 0.103, 0.032).rotation.x = 0
    K.lathe(g, stripe, [[0, -0.42], [0.51, -0.42], [0.793, -0.145], [0.817, 0.335], [0.743, 0.414], [0.577, 0.49], [0,
        0.49]], 0, 0, 0, 32).name = "float"
    K.ring(g, K.m.rubber, 0, 0.141, 0, 0.807, 0.043, 32)
    K.ring(g, stripe, 0, 0.331, 0, 0.807, 0.031, 32)
    K.cylOn(g, castIron, 0, 0.49, 0, 0.216, 0.045)
    for s in sides:
        K.ring(g, steel, s * 0.465, 0.5, 0, 0.078, 0.023, 16).rotation.x = 0
        for end in sides:
            K.rod(g, stripe, [s * 0.32, 0.46, end * 0.32], [s * 0.174, 1.83, end * 0.174], 0.039)
            K.rod(g, stripe, [s * 0.306, 0.575, end * 0.306], [end * 0.195, 1.608, -s * 0.195], 0.019)
    K.cylOn(g, stripe, 0, 1.72, 0, 0.396, 0.425, 20).name = "daymark"
    K.cylOn(g, porcelain, 0, 1.917, 0, 0.398, 0.117, 20)
    K.cylOn(g, stripe, 0, 2.145, 0, 0.422, 0.056, 20)
    K.cylOn(g, steel, 0, 2.201, 0, 0.173, 0.179, 16)
    gallery(K, g, stripe, 0.386, 2.201, 0.347, 8, 0.012)
    K.cylOn(g, stripe, 0, 2.807, 0, 0.185, 0.075, 16, 0.106)
    return Obj(mooring=K.anchor(g, "mooring", 0, -1.347, 0))

def buildSignal(K, g, opts, buoy):
    color, phase, period, lit = fields(opts, color=undefined, phase=0, period=undefined, lit=True)
    if color is undefined:
        color = "#F43319" if buoy else "#1DD680"
    if period is undefined:
        period = 3 if buoy else 4
    if not is_finite(period) or period <= 0 or not is_finite(phase):
        raise RangeError("Expected positive period and finite phase")
    if not isinstance(lit, bool):
        raise JsTypeError("Expected boolean lit")
    if not isinstance(color, str) or not Regex("^#[0-9a-f]{6}$", "i").test(color):
        raise RangeError("Expected #RRGGBB signal color")
    stripe = K.mat(K.blend(color, "#0C1821", 0.58), 0.48, 0.12, Obj(name="signalEnamel"))
    anchors = float_(K, g, stripe) if buoy else tower(K, g, stripe)
    lanternY = 2.6 if buoy else 10.4
    radius = 0.138 if buoy else 0.376
    lantern = K.dynamic(g, "lantern", 0, lanternY, 0)
    lens = K.mat(color, 0.24, 0.035, Obj(name="signalLens", emissive=color, unique=True))
    h = 0.432 if buoy else 0.89
    K.cyl(lantern, lens, 0, 0, 0, radius, h, 24).name = "lens"
    for i in range(-3, 3 + 1):
        K.ring(lantern, lens, 0, i * h / 8, 0, radius, radius * 0.083)
    def fn(level=undefined, *_):
        lens.emissiveIntensity = 3.5 * level
    state = createEmitterState(fn)
    state.on = lit
    tagEmitter(g, Obj(source="led_cool", anchor=lantern, color=color, state=state, lumens=440 if buoy else 5500,
        shape="sphere", size=[2 * radius, h], shadow=False))

    def seek(seconds, *_):
        if not is_finite(seconds):
            raise RangeError("Expected finite seconds")
        cycle = rem(div(rem(seconds, period), period) + div(rem(phase, period), period) + 2, 1)
        # Flat crest at the cycle boundary and short, symmetric transitions at either edge.
        t = max(0, min(1, (0.15 - min(cycle, 1 - cycle)) / 0.04))
        state.level = t * t * (3 - 2 * t)

    def setLit(on, *_):
        if not isinstance(on, bool):
            raise JsTypeError("Expected boolean lit")
        state.on = on

    seek(0)
    return expose(g, Obj(seek=seek, setLit=setLit), merge(anchors, lantern=lantern, waterline=K.anchor(g, "waterline")),
        Obj(color=color, period=period, phase=phase, lanternY=lanternY, radius=0.85 if buoy else 4.6))

