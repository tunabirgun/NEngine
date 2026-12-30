# SPDX-License-Identifier: MIT
# Translated from src/library/istanbul_fittings.js. Do not edit.
import math
from ..js import Obj, RangeError, at, div, irange, is_finite, length as js_length, merge, reverse, take, text, undefined
from ..core.math import clamp, lerp, pi, tau
from .arch.geometry import emit, loft, outward, profileX, tri
from .common import gripAnchor
from .anchors import tagAnchors
from .ferry_surfaces import dressSurface
from .flags import createFlag

sides = [-1, 1]

def sample(n, fn=undefined, *_):
    return [fn(div(i, n), i) for i in irange(n + 1)]

def finishes(K):
    def paint(name, color=undefined, roughness=0.39, metalness=undefined, extra=undefined):
        if metalness is undefined:
            metalness = 0.12
        return K.mat(color, roughness, metalness, merge(Obj(name="ferry." + text(name)), extra))
    return Obj(ivory=paint("ivory", "#F7F4E9"), steel=paint("steel", "#B9C5C6", 0.27, 0.71), bronze=paint("bronze",
        "#B88945", 0.33, 0.66), rail=paint("rail", "#DDDCD0"), black=paint("coal", "#192125", 0.48),
        oxide=paint("oxide", "#71352E", 0.68), rubber=paint("rubber", "#2E3130", 0.8, 0), green=paint("boot",
        "#236054"), ochre=paint("ochre", "#EBA12D"), vermilion=paint("buoy", "#EE4E24"), turquoise=paint("turquoise",
        "#008C93"), glass=paint("glazing", "#274253", 0.15, 0.26), port=paint("port", "#FD3423", 0.18, 0.05,
        Obj(emissive=0xc31306)), starboard=paint("starboard", "#15CB77", 0.18, 0.05, Obj(emissive=0x06a849)),
        light=paint("masthead", "#FFFBDA", 0.19, 0.05, Obj(emissive=0xffdd92)), wood=K.m.mahogany, deck=K.m.pine)

# Sections are horizontal, from the keel up. Use the same stations for paint,
# fenders and deck edges so the stripes meet even on the flared shoulders.
def layer(a, b):
    """Hull or deck layer between two mirrored rings. Its faces run from station to station,
    so a deck that rises forward keeps its height over the full breadth."""
    n = len(a)
    out = []
    for j in range(n):
        k = (j + 1) % n
        tri(out, a[j], a[k], b[k])
        tri(out, a[j], b[k], b[j])
    for j in range(n // 2 - 1):
        i, k, m = j + 1, n - 2 - j, n - 1 - j
        for ring, flip in [[a, False], [b, True]]:
            for p, q, r in [[j, k, i], [j, m, k]]:
                tri(out, ring[p], ring[r] if flip else ring[q], ring[q] if flip else ring[r])
    return outward(out)

def courses(c, levels, stations):
    K, g = c.K, c.g
    def fn(item):
        _, _, y, aft, fore, width = take(item, 6)
        def fn(t):
            z = lerp(aft, fore, (t + 1) / 2)
            return [width(t), y(t) if callable(y) else y, z]
        half = [fn(v) for v in stations]
        return [*half, *[[-x, h, z] for x, h, z, *_ in reverse(half[:])]]
    rings = [fn(v) for v in levels]
    for i in range(1, len(rings)):
        name, material = take(levels[i], 2)
        mesh = emit(K, g, material, layer(rings[i - 1], rings[i]), Obj(name=name, crease=0.82))
        if material == c.m.deck:
            dressSurface(mesh)

def railing(c, points, height=1.03, metal=undefined, cap=undefined):
    if metal is undefined:
        metal = c.m.rail
    if cap is undefined:
        cap = c.m.wood
    K, g = c.K, c.g
    for x, y, z, *_ in points:
        K.cylOn(g, metal, x, y, z, 0.026, height, 7)
    for h in [0.32, 0.64, 1]:
        line = [[x, y + h * height, z] for x, y, z, *_ in points]
        mat, r = take([cap, 0.036] if h == 1 else [metal, 0.015], 2)
        if len(line) == 2:
            K.rod(g, mat, *line, r, 8)
        else:
            K.pipe(g, mat, line, r, 7, False, len(line) * 2)

# Four reflective bands across a torus. Its hole stays open at grazing angles.
def lifeRing(opts, x, y, z, yaw=undefined):
    K, g, m = opts.K, opts.g, opts.m
    if yaw is undefined:
        yaw = pi / 2
    ring = K.ring(g, m.vermilion, x, y, z, 0.315, 0.068, 24, 7)
    ring.name = "lifering"
    ring.rotation.set(0, yaw, 0)
    for i in range(4):
        a = pi * (0.25 + div(i, 2))
        h = 0.315 * math.cos(a)
        band = K.cyl(g, m.ivory, x + h * math.cos(yaw), y + 0.315 * math.sin(a), z - h * math.sin(yaw), 0.071, 0.104, 9)
        band.rotation.set(0, yaw, a, "YXZ")

def bench(opts, x, y, z=undefined, facing=undefined, length=undefined, *_):
    K, g, m, anchors = opts.K, opts.g, opts.m, opts.anchors
    if length is undefined:
        length = 2.6
    for sign in sides:
        end = z + sign * (length / 2 - 0.18)
        for offset in sides:
            K.cylOn(g, m.rail, x + offset * 0.16, y, end, 0.035, 0.427, 7)
        K.box(g, m.rail, x, y + 0.39, end, 0.49, 0.06, 0.07)
        K.rod(g, m.rail, [x - facing * 0.224, y + 0.39, end], [x - facing * 0.294, y + 0.91, end], 0.028)
    for i in range(4):
        K.box(g, m.wood, x + (i - 1.5) * 0.116, y + 0.44, z, 0.105, 0.04, length).name = "benchSlat"
    for i in range(3):
        K.box(g, m.wood, x - facing * (0.213 + i * 0.017), y + 0.586 + i * 0.131, z, 0.04, 0.112,
            length).rotation.z = facing * 0.134
    seat = K.anchor(g, text(g.name) + ".bench" + text(js_length(anchors.seats)), x, y + 0.46, z)
    seat.rotation.y = facing * pi / 2
    anchors.seats.append(seat)

def lightPair(opts, x, y, z):
    K, g, m, anchors = opts.K, opts.g, opts.m, opts.anchors
    for sign in sides:
        key = "starboard" if sign == 1 else "port"
        mount = K.anchor(g, text(g.name) + "." + key + "Light", sign * x, y, z)
        anchors[key + "Light"] = mount
        K.box(mount, m.black, -sign * 0.075, 0, 0, 0.09, 0.22, 0.29)
        K.cyl(mount, m["port" if sign == 1 else "starboard"], 0, 0, 0, 0.083, 0.145, 12).name = key + "Lens"      # looking to the bow, +x is the port side
        for dir in sides:
            K.cyl(mount, m.black, 0, dir * 0.088, 0, 0.099, 0.033, 12)

# Turn about the raked staff so the whole sleeve stays on it at every yaw.
def ensign(c, y, z, size):
    K, g, m, anchors, spec = c.K, c.g, c.m, c.anchors, c.spec
    top = [0, y + 2.65 * size, z - 0.48 * size]
    K.rod(g, m.steel, [0, y, z], top, 0.028 * size)
    K.egg(g, m.bronze, *top, 0.059 * size)
    flag = K.dynamic(g, text(g.name) + ".flag", *top)
    flag.rotation.x = -math.atan2(0.48, 2.65)
    anchors.flag = flag
    c.ensign = createFlag(K, flag, Obj(name=text(g.name) + ".ensign", variant="turkish", seed=spec.label,
        wind=spec.cruiseSpeed, width=1.5 * size, height=size, y=-1.07 * size, yaw=pi / 2))

def landing(opts, sign, x, y, z, width, *_):
    """Opposed leaves swing inboard on the two end posts."""
    K, g, m, gates, anchors = opts.K, opts.g, opts.m, opts.gates, opts.anchors
    side = "starboard" if sign == 1 else "port"
    step = K.anchor(g, text(g.name) + "." + side + "Landing", sign * x, y, z)
    anchors[side + "Landing"] = step
    K.box(g, m.steel, sign * (x - 0.18), y - 0.013, z, 0.53, 0.038, width + 0.1).name = "sill"
    tagAnchors(g, Obj(rest=Obj(node=step, at=[0, 0, 0], y=[0, 1, 0], z=[sign, 0, 0], name=side + "Landing", kind="foot",
        width=width, depth=0.48)))
    span = width / 2
    for end in sides:
        post = [sign * x, y, z + end * span]
        K.cylOn(g, m.steel, *post, 0.048, 1.09, 9)
        handle = gripAnchor(K, g, text(g.name) + "." + side + "Grab" + text(end), sign * x, y + 0.86, post[2])
        tagAnchors(g, Obj(grips=Obj(node=handle, at=[0, 0, 0], y=[0, 1, 0], z=[sign, 0, 0], radius=0.048, length=0.31,
            hands=1, handPose="handle_grip", role="support", name=side + text(end))))
        panel = K.dynamic(g, text(g.name) + "." + side + "Gate" + text(end), *post)
        gates.append(Obj(side=side, panel=panel, direction=sign * end))
        for h in [0.14, 1.01]:
            K.cyl(panel, m.rail, 0, h, 0, 0.062, 0.093, 10)
        for h in [0.14, 0.43, 0.72, 1.01]:
            K.box(panel, m.ochre if h > 1 else m.rail, 0, h, -end * span / 2, 0.06, 0.053, span - 0.008)
        for u in sample(math.ceil(span / 0.65), lambda t, *_: t):
            K.box(panel, m.rail, 0, 0.574, -end * lerp(0.035, span - 0.035, u), 0.056, 0.94, 0.054)

# Blade sections twist from the boss to a swept tip. The shafts counter-rotate.
def propulsion(opts):
    K, g, m, anchors, spec, taxi = opts.K, opts.g, opts.m, opts.anchors, opts.spec, opts.taxi
    length, beam, draft = spec.length, spec.beam, spec.draft
    radius = draft * 0.354
    y = -0.597 * draft
    z = -length * (0.388 if taxi else 0.427)
    stock = z - 0.99 * draft
    for sign in sides:
        x = sign * beam * 0.191
        K.rod(g, m.black, [x, y, z], [x, y + draft * 0.32, -0.292 * length], radius * 0.154, 10)
        K.rod(g, m.steel, [x, y, z + 0.43 * radius], [0.69 * x, 0, z + 1.03 * radius], radius * 0.09, 8)
        screw = K.dynamic(g, text(g.name) + ".propeller" + text(sign), x, y, z)
        anchors.propellers.append(screw)
        K.cyl(screw, m.bronze, 0, 0, 0, 0.19 * radius, radius * 0.64, 14, 0.14 * radius).rotation.x = -pi / 2
        for i in range(4):
            sections = [[0.1, 0.085, 0], [0.42, 0.195, 0.035], [0.73, 0.236, 0.11], [0.89, 0.167, 0.17], [0.97, 0.045,
                0.195]]
            def fn(item):
                r, w, offset = take(item, 3)
                def fn_2(_, j):
                    a = tau * j / 10
                    pitch = sign * (0.86 - 0.59 * r)
                    u = w * math.cos(a)
                    v = 0.032 * math.sin(a)
                    return [radius * (sign * offset + u * math.cos(pitch) - v * math.sin(pitch)), r * radius,
                        radius * (u * math.sin(pitch) + v * math.cos(pitch))]
                return [fn_2(undefined, i) for i in range(10)]
            blade = loft([fn(v) for v in sections])
            emit(K, screw, m.bronze, blade, Obj(name="screwBlade")).rotation.z = i * pi / 2
        rudder = K.dynamic(g, text(g.name) + ".rudder" + text(sign), x, 0, stock)
        anchors.rudders.append(rudder)
        K.cyl(rudder, m.black, 0, -0.235 * draft, 0, 0.057 * draft, 0.88 * draft, 12)
        fin = [[0.1, -0.12], [0.12, -0.78], [-0.18, -0.91], [-0.35, -0.76], [-0.32, -0.13]]
        emit(K, rudder, m.black, profileX([[u * draft, v * draft] for u, v in fin], draft * 0.086),
            Obj(name="rudderBlade"))

def finite(value=undefined, field=undefined, *_):
    if not is_finite(value):
        raise RangeError("createIstanbulFerry: " + text(field) + " must be finite")
    return value

def controls(opts):
    anchors, gates, ensign = opts.anchors, opts.gates, opts.ensign
    def setPropellerSpin(rad, *_):
        finite(rad, "propellerSpin")
        anchors.propellerPort.rotation.z = rad
        anchors.propellerStarboard.rotation.z = -rad
    def setRudder(rad, *_):
        angle = clamp(finite(rad, "rudder"), -0.61, 0.61)
        for rudder in anchors.rudders:
            rudder.rotation.y = angle
    def setGate(fraction, side=undefined, *_):
        if side is undefined:
            side = "both"
        if not side in ("both", "port", "starboard",):
            raise RangeError("setGate: invalid side")
        open = clamp(finite(fraction, "gate"))
        for gate in gates:
            if side == "both" or gate.side == side:
                gate.panel.rotation.y = gate.direction * open * pi / 2
    def setRadar(rad, *_):
        anchors.radar.rotation.y = finite(rad, "radar")
    def setFlagYaw(rad, *_):
        anchors.flag.rotation.y = finite(rad, "flagYaw")
    def setFlagTime(t, wind, *_):
        ensign.userData.api.update(t, Obj(wind=wind))
    return Obj(setPropellerSpin=setPropellerSpin, setRudder=setRudder, setGate=setGate, setRadar=setRadar,
        setFlagYaw=setFlagYaw, setFlagTime=setFlagTime)

