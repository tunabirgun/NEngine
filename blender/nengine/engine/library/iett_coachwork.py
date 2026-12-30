# SPDX-License-Identifier: MIT
# Translated from src/library/iett_coachwork.js. Do not edit.
"""City buses in metres, +Z forward, +X driver's left. Both halves use the same rest frame."""
import math
from ..js import (Obj, div, freeze_data, get, iround, length as js_length, merge, nil, same, sign as js_sign, take,
    text, truthy, undefined, whole)
from ..core.math import clamp, lerp, pi
from .seating.forms import curve, loft, shell, sweep
from .road_coachwork import roadFinishes
from .iett_fittings import busEnds, busInterior, busLabels, roofEquipment

# Dimensional envelopes from the 2018 Karsan ATAK and Conecto / Conecto G
# technical sheets. Each model uses an estimated common track and pivot setback.
def design(variant, length, width, height, overhang, wheelbase, trackWidth, wheelRadius, tyreWidth, paint, route,
        destination=undefined, fleet=undefined):
    frontZ = length / 2 - overhang
    rearZ = frontZ - wheelbase
    return freeze_data(merge(Obj(variant=variant, length=length, width=width, height=height, frontZ=frontZ, rearZ=rearZ,
        wheelbase=wheelbase, trackWidth=trackWidth, wheelRadius=wheelRadius, tyreWidth=tyreWidth, paint=paint,
        route=route, destination=destination, fleet=fleet), variant == "articulated" and Obj(hingeZ=rearZ - 1.84,
        trailerAxleZ=rearZ - 5.99)))

IETT_BUSES = freeze_data(Obj(midibus=design("midibus", 8.154, 2.436, 3.07, 1.955, 4.58, 2.04, 0.391, 0.225, "#FBC62B",
    "48N", "TAKSİM", "A-948"), solo=design("solo", 12.134, 2.55, 3.12, 2.818, 5.9, 2.08, 0.478, 0.275, "#FFCA26", "15F",
    "KADIKÖY", "M4002"), articulated=design("articulated", 18.124, 2.55, 3.12, 2.818, 5.9, 2.08, 0.478, 0.275,
    "#FFC315", "30D", "YENİKAPI", "M4705")))

# A common mould line for the return of the windscreen, side windows, wheel
# openings and roof skirt. The front has a deeper crown and more rake than the tail.
def mould(spec):
    compact = spec.variant == "midibus"
    bend = spec.variant == "articulated"
    half = spec.width / 2
    end = whole(js_length(spec) / 2)
    belt = 1.127 if compact else 1.207
    sill = 0.225
    eave = 2.665
    def width(y, *_):
        return half - 0.014 - 0.039 * clamp((0.57 - y) / 0.345) ** 3 - 0.013 * clamp((y - 1.02)
            / 0.19) ** 2 - 0.022 * clamp((y - 1.72) / 1.05) ** 2
    def setback(s, x=undefined, y=undefined, *_):
        top = clamp((y - 1.19) / 1.49)
        skirt = clamp((0.65 - y) / 0.425)
        curve = (0.123 if compact else 0.102) if s > 0 else 0.060
        return 0.037 + curve * x * x + (0.102 if s > 0 else 0.028) * top * top + 0.021 * skirt * skirt
    def corner(s, *_):
        return 0.405 if s > 0 else 0.316
    # t in [-1,1] measures distance around the end, including both corner radii.
    def face(s, t=undefined, y=undefined, offset=undefined, *_):
        if offset is undefined:
            offset = 0
        a = abs(t)
        w = width(y)
        shoulder = w - 0.225
        f = clamp((a - 0.75) * 4) * pi / 2
        x = shoulder * min(1, a / 0.75) + 0.225 * math.sin(f)
        d = lerp(setback(s, x, y), corner(s), 1 - math.cos(f))
        return [js_sign(t) * (x + offset * math.sin(f)), y, s * (end - d + offset * math.cos(f))]
    return Obj(compact=compact, bend=bend, half=half, end=end, belt=belt, sill=sill, eave=eave, width=width,
        setback=setback, corner=corner, face=face)

def canopy(c, p, from_=undefined, to=undefined, nose=undefined, tail=undefined):
    K, m, face, width, eave = c.K, c.m, c.face, c.width, c.eave
    levels = [[eave - 0.006, 0], [eave + 0.014, 0], [2.730, 0.006], [2.779, 0.025], [2.821, 0.062], [2.853, 0.121],
        [2.874, 0.213], [2.895, 0.45], [2.90, 0.708]]
    def fn(item):
        y, inset = take(item, 2)
        rim = []
        w = width(eave) + 0.011
        for s in [1, -1]:
            rounded = nose if s > 0 else tail
            z = to if s > 0 else from_
            for i in range(-16, 16 + 1):
                x, _, f = take(face(s, s * i / 16, eave), 3)
                rim.append([div(x * (w - inset), width(eave)), y, f + s * (0.012 - inset) if rounded else z])
        return rim
    rows = [fn(v) for v in levels]
    n = len(rows) - 1
    count = js_length(rows[0])
    loft(K, p, m.roof, lambda u, v: rows[iround(u * n)][iround(v * count)], Obj(nu=n, nv=count)).name = "crownedRoof"
    for side in [-1, 1]:
        K.box(p, m.dark, side * (width(eave) + 0.007), eave - 0.006, (from_ + to) / 2, 0.018, 0.023, to - from_)
    roofEquipment(c, p, from_, to, nose, tail)

# A separate well lining reaches in to the floor. The painted skin and lip
# follow the same arch, leaving the volume below it clear for the steered tyre.
def arch(c, p=undefined, side=undefined, z=undefined):
    K, m, spec, width, belt, sill, radius = c.K, c.m, c.spec, c.width, c.belt, c.sill, c.radius
    r = spec.wheelRadius
    def boundary(u):
        return [z - radius * math.cos(pi * u), r + radius * math.sin(pi * u)]
    def fn(u, v):
        a, h = take(boundary(u), 2)
        y = lerp(h, belt, v)
        return [side * (width(y) + 0.0025 * (1 - v) ** 2), y, a]
    shell(K, p, m.paint, fn, Obj(nu=28, nv=7, thickness=0.023)).name = "bodyPanel"
    def fn_2(u, v):
        a, h = take(boundary(u), 2)
        return [side * lerp(width(h) - 0.016, 0.525, v), h, a]
    shell(K, p, m.well, fn_2, Obj(nu=28, nv=1, thickness=0.023)).name = "wheelArch"
    def fn_3(u, v):
        a, h = take(boundary(u), 2)
        return [side * 0.538, lerp(sill, h, v), a]
    shell(K, p, m.well, fn_3, Obj(nu=28, nv=1, thickness=0.019))
    lip = [[z - radius, sill + 0.014], *[boundary(i / 28) for i in range(29)], [z + radius, sill + 0.014]]
    sweep(K, p, m.dark, [[side * (width(y) + 0.01), y, a] for a, y, *_ in lip], Obj(r=0.018, segments=8, up=[1, 0, 0]))
    for a in [z - radius, z + radius]:
        K.box(p, m.well, side * 0.846, (r + sill) / 2, a, 0.608, r - sill, 0.027)

def flank(c, p, side, from_, to, axles):
    K, m, belt, sill, eave, width, radius, compact = c.K, c.m, c.belt, c.sill, c.eave, c.width, c.radius, c.compact
    def strip(material, a, b, bottom=undefined, top=undefined, offset=undefined, thickness=undefined, nv=undefined):
        def fn(u, v):
            y = lerp(bottom, top, v)
            return [side * (width(y) + offset), y, lerp(a, b, u)]
        return shell(K, p, material, fn, Obj(nu=1, nv=nv, thickness=thickness))
    def skirt(a, b):
        if b - a < 0.001:
            return
        strip(m.paint, a, b, sill, belt, 0, 0.024, 12).name = "bodyPanel"
        strip(m.dark, a, b, sill, sill + 0.048, 0.006, 0.018, 2)
        strip(m.seal, a, b, 0.366, 0.382, 0.011, 0.008, 1)
        bays = math.ceil((b - a) / 1.56)
        for i in range(1, bays):
            z = lerp(a, b, div(i, bays))
            strip(m.seam, z - 0.004, z + 0.004, 0.385, belt - 0.108, 0.012, 0.004, 8)
        if b - a > 0.24:
            K.egg(p, m.amber, side * (width(0.49) + 0.015), 0.49, b - 0.144, 0.014, 0.024, 0.056, 10)
    start = from_
    for z in axles:
        if z > from_ and z < to:
            skirt(start, z - radius)
            arch(c, p, side, z)
            start = z + radius
    skirt(start, to)
    strip(m.seal, from_, to, belt - 0.018, belt + 0.061, 0, 0.034, 2)
    strip(m.glass, from_, to, belt + 0.047, 2.535, -0.002, 0.015, 8).name = "sideGlazing"
    strip(m.seal, from_, to, 2.51, eave, 0, 0.024, 3)
    # Tilt-open ventilators sit inside the bonded window band.
    n = max(1, iround((to - from_) / (1.355 if compact else 1.57)))
    for i in range(n + 1):
        z = lerp(from_, to, div(i, n))
        edge = i == 0 or i == n
        a = max(from_, z - 0.044)
        b = min(to, z + 0.044)
        strip(m.seal, a, b, belt + 0.035, 2.526, 0.001, 0.026, 6)
        if not edge:
            strip(m.dark, z - 0.008, z + 0.008, belt + 0.046, 2.52, 0.017, 0.009, 6)
        if i < n and not i % 2 and to - from_ > 0.91:
            span = (to - from_) / n
            strip(m.seal, b, z + span - 0.044, 2.225, 2.269, 0.004, 0.025, 1)
            K.box(p, m.alloy, side * (width(2.25) + 0.021), 2.248, z + span / 2, 0.011, 0.017, 0.16)
    c.labels.side(p, side, from_, to)
    if side > 0 and from_ < -c.end + 0.4:
        # The high radiator intake sits on the engine side, opposite the exit.
        a = from_ + 0.093
        b = a + (0.645 if compact else 1.271)
        strip(m.seal, a, b, 0.51, 0.995, 0.016, 0.014, 2)
        for i in range(9):
            y = 0.538 + 0.052 * i
            strip(m.dark, a + 0.018, b - 0.018, y, y + 0.023, 0.025, 0.018, 1)

def doorway(c, p, z, span):
    K, m, pivots, half, eave = c.K, c.m, c.pivots, c.half, c.eave
    x = -half + 0.039
    w = span / 2
    h = 2.119
    K.box(p, m.seal, x + 0.035, 2.55, z, 0.135, 2 * (eave - 2.55), span)
    K.box(p, m.dark, x + 0.187, 0.27, z, 0.46, 0.105, span)
    K.box(p, m.alloy, x, 0.315, z, 0.105, 0.021, span)
    K.box(p, m.rail, x + 0.025, 0.327, z, 0.041, 0.005, span)
    for s in [-1, 1]:
        K.box(p, m.seal, x + 0.033, 1.38, z + s * (w - 0.022), 0.139, 2.16, 0.054)
        leaf = K.dynamic(p, "passengerDoor" + text(len(pivots) + 1), x, 0, z + s * w / 2)
        pivots.append(Obj(leaf=leaf, sign=s, reach=w / 2 - 0.058, x=x, z=leaf.position.z))
        edge = w / 2 - 0.043
        K.box(leaf, m.glass, 0, 1.375, 0, 0.025, h - 0.106, w - 0.069)
        for d in [-1, 1]:
            K.box(leaf, m.seal, 0, 1.38, d * edge, 0.068, h, 0.076)
        for y in [0.388, 2.372]:
            K.box(leaf, m.seal, 0, y, 0, 0.069, 0.135, w - 0.016)
        K.box(leaf, m.alloy, -0.036, 0.396, 0, 0.007, 0.042, w - 0.044)
        K.box(leaf, m.dark, 0, 1.066, 0, 0.044, 0.052, w - 0.088)
        # The bowed handrail rotates with the leaf, visible behind the smoked pane.
        sweep(K, leaf, m.rail, curve([[0.025, 1.50, s * edge], [0.067, 1.494, s * edge * 0.62], [0.068, 1.43,
            -s * edge * 0.34], [0.062, 1.32, -s * edge * 0.89], [0.024, 1.22, -s * edge]], 10), Obj(r=0.015,
            segments=8))

def section(c, parent=undefined, nose=undefined, tail=undefined, axles=undefined, stops=undefined):
    K, spec, end, corner, m, half = c.K, c.spec, c.end, c.corner, c.m, c.half
    p = K.group(parent)
    min_ = -end if tail else spec.hingeZ + 0.48
    max_ = end if nose else spec.hingeZ - 0.48
    from_ = min_ + (corner(-1) if tail else 0)
    to = max_ - (corner(1) if nose else 0)
    canopy(c, p, from_, to, nose, tail)
    flank(c, p, 1, from_, to, axles)
    next_ = to
    for z, span, *_ in stops:
        flank(c, p, -1, z + span / 2, next_, axles)
        doorway(c, p, z, span)
        next_ = z - span / 2
    flank(c, p, -1, from_, next_, axles)
    busInterior(c, p, from_, to, axles, stops, nose, tail)
    if nose:
        busEnds(c, p, 1)
    if tail:
        busEnds(c, p, -1)
    if c.bend:
        z = min_ + 0.022 if nose else max_ - 0.022
        K.roundedBox(p, m.dark, 0, 1.535, z, 2 * half - 0.045, 2.61, 0.044, Obj(radius=0.018, segments=2))
    K.bakeStaticGroup(p)
    def fn(o, *_):
        if not get(o, "isMesh"):
            return
        if same(o.material, m.brake):
            o.name = "brakeLamp"
        elif same(o.material, m.paint):
            o.name = "bodyPanel"
        elif truthy(o.material.name):
            o.name = o.material.name
    p.traverse(fn)

def buildBusBody(K, front, rear, spec, opts=undefined):
    if opts is undefined:
        opts = Obj()
    m = roadFinishes(K, spec.paint if nil(opts.paint) else opts.paint)
    m.glass.opacity = 0.79
    m.roof = K.mat("#F2F1E7", 0.35, 0.15)
    m.seal = K.mat("#11181E", 0.34, 0.17)
    m.seam = K.mat("#80682B", 0.48)
    m.rail = K.mat("#FFB90D", 0.36, 0.17)
    m.fabric = K.mat("#234064", 0.86)
    pivots = []
    c = merge(Obj(K=K, m=m, spec=spec), mould(spec), radius=spec.wheelRadius + 0.101, pivots=pivots)
    c.labels = busLabels(c, opts)
    compact, bend, end = c.compact, c.bend, c.end
    stops = [[end - 0.925, 0.89], [-1.051, 1.20]] if compact else [[end - 1.277, 1.32], [spec.frontZ - 3.38, 1.32]]
    last = [-end + 1.657, 1.32]
    if not compact and not bend:
        stops.append(last)
    section(c, front, True, not bend, [spec.rearZ, spec.frontZ], stops)
    if bend:
        section(c, rear, False, True, [spec.trailerAxleZ], [[spec.hingeZ - 1.81, 1.32], last])
    doors = [it.leaf for it in pivots]

    def setDoors(value, *_):
        a = clamp(value) * pi / 2
        for item in pivots:
            leaf, sign, reach, x, z = item.leaf, item.sign, item.reach, item.x, item.z
            leaf.rotation.y = -sign * a
            leaf.position.x = x + reach * math.sin(a)
            leaf.position.z = z + sign * reach * (1 - math.cos(a))

    def setBrake(value, *_):
        m.brake.emissiveIntensity = 0.12 + 1.8 * clamp(value)

    return Obj(doors=doors, setDoors=setDoors, setBrake=setBrake, steering=c.steering)

