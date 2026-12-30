# SPDX-License-Identifier: MIT
# Translated from src/library/ships.js. Do not edit.
"""Original vessels at full scale. Waterline amidships is (0,0,0), bow +Z,
starboard +X. Dimensions follow the Mein Schiff 6, Le Lapérouse and
ASD 2813 classes. Speeds are nominal passage references, in m/s.
"""
import math
from ..js import (Obj, RangeError, div, filter_with, freeze_data, has_own, irange, is_finite, length as js_length,
    merge, rem, reverse, take, text, undefined, whole)
from .common import uid, seat, expose, markDynamic
from .ship_geometry import paint as p, plan, shipyard, sides

knot = div(1852, 3600)
SHIPS = freeze_data(Obj(ocean_cruise=freeze_data(Obj(length=295.3, beam=35.8, draft=8.05, cruiseSpeed=21.7 * knot)),
    expedition=freeze_data(Obj(length=131.5, beam=18, draft=4.6, cruiseSpeed=12.5 * knot)),
    harbour_tug=freeze_data(Obj(length=27.59, beam=12.93, draft=6.15, cruiseSpeed=12.7 * knot))))

horizontal = [math.pi / 2, 0, 0]
transverse = [0, 0, math.pi / 2]
sideOn = [0, math.pi / 2, 0]

# Long parallel midbody, elliptical transom shoulders, fine entrance. The
# underwater run shortens progressively to leave clearance for the screws.
def waterline(w, aft, fore, shoulder, run, full=undefined):
    if full is undefined:
        full = False
    side = []
    for i in range(12 + 1):
        a = i * math.pi / 24
        side.append([w * (0.53 + 0.47 * math.sin(a)), aft + run * (1 - math.cos(a))])
    for i in range(30 + 1):
        t = div(i, 30)
        width = 0.24 + 0.76 * math.cos(t * math.pi / 2) if full else 1 - 0.99 * t * t
        z = shoulder + (fore - shoulder) * (math.sin(t * math.pi / 2) if full else t)
        side.append([w * width, z])
    return [*side, *[[-x, z] for x, z, *_ in reverse(side[:])]]

def hull(b, spec=undefined, tug=undefined, large=undefined):
    w = spec.beam / 2
    l = whole(js_length(spec) / 2)
    d = spec.draft
    deck = 2.25 if tug else 10 if large else 5.2
    tint = 0x1d5365 if tug else 0x173346 if large else 0x204954
    def line(width, aft=undefined, fore=undefined, shoulder=undefined, run=undefined, *_):
        return waterline(w * width, l * aft, l * fore, l * shoulder, l * run, tug)
    sea = line(0.91 if tug else 0.994, -0.972, 0.92 if tug else 0.94, 0.48 if tug else 0.55, 0.26)
    rim = line(0.94 if tug else 1, -0.964 if tug else -1, 0.957 if tug else 0.976, 0.5 if tug else 0.635,
        0.33 if tug else 0.165)
    keel = -3.1 if tug else -d
    b.loft(0x934234, [[keel, line(0.42, -0.55, 0.68, 0.32, 0.18)], [keel * 0.92, line(0.72, -0.625, 0.81, 0.34, 0.19)],
        [keel * 0.72, line(0.89, -0.68, 0.9, 0.4, 0.24)], [keel * 0.33, line(0.91, -0.88 if tug else -0.76, 0.92, 0.51,
        0.25)], [0, sea]])
    if not tug:
        b.ball(0x934234, 0, -d * 0.59, l * 0.907, w * 0.18, d * 0.305, l * 0.07)
    stripe = 0.16 if tug else 0.42
    b.slab(p.black, 0, stripe, sea)
    b.loft(tint, [[stripe, sea], [deck, rim]], 0x69898a if tug else p.teak)
    if tug:
        # A deep centre skeg and the two steerable nozzles define the aft draft.
        b.loft(0x934234, [[-d, plan(0.19, -5, 1, 0.12)], [-2.9, plan(0.35, -6.6, 7, 0.25)]])
        return deck
    bowHeight = 4.95 if large else 2.78
    bow = waterline(w, -l, l, 0.635 * l, 0.165 * l)
    def cut(curve, *_):
        def fn(item):
            _, z = take(item, 2)
            return z >= 0.635 * l
        return filter_with(curve, fn)
    b.loft(tint, [[deck, cut(rim)], [deck + bowHeight, cut(bow)]], p.teak)
    b.rails(cut(bow), deck + bowHeight, 1.05, False)
    def fn(item):
        _, z = take(item, 2)
        return z <= 0.635 * l
    b.rails(filter_with(rim, fn), deck)
    sill = deck + bowHeight
    for s in sides:
        # Locate the hawse and stockless anchor on the flared bow plating.
        station = 12 + 24
        x0, z0 = take(rim[station], 2)
        x1, z1 = take(bow[station], 2)
        xh = s * ((x0 + x1) / 2 + 0.065)
        zh = (z0 + z1) / 2
        yh = deck + bowHeight * 0.5
        angle = math.atan2(1.584 * w, 0.353 * l)
        radius = 0.79 if large else 0.46
        b.ring(p.trim, xh, yh, zh, radius, [0, s * (math.pi / 2 - angle), 0])
        b.ball(p.black, xh, yh, zh, 0.32 * radius, radius, radius, [0, -s * angle, 0])
        b.pipe(p.steel, [xh, yh, zh], [xh, yh - 2.4 * radius, zh], 0.29 * radius)
        for end in sides:
            dx = s * end * math.sin(angle) * radius
            dz = -end * math.cos(angle) * radius
            b.pipe(p.steel, [xh, yh - 2.4 * radius, zh], [xh + dx, yh - 1.95 * radius, zh + dz], 0.32 * radius)
        for i in range(2):
            z = l * (0.76 + i * 0.077)
            x = s * w * 0.32
            b.post(p.steel, x, sill + 0.37, z, 0.54, 0.74)
            b.post(p.black, x, sill + 0.75, z, 0.62, 0.09)
            b.post(p.steel, x, sill + 0.84, z, 0.29, 0.14)
        # Recessed side lights along the parallel body, with a brass sheer stripe.
        b.box(p.brass, s * w * 0.9996, deck - 0.36, -0.1 * l, 0.06, 0.16, 1.42 * l)
        tier = 0
        while tier < (2 if large else 1):
            y = 3.85 + 3.24 * tier if large else 2.86
            z = -0.71 * l
            while z < l * 0.55:
                if tier and abs(z) < l * 0.43:
                    b.box(p.sky, s * (w - 0.012), y, z, 0.15, 1.46, 2.21)
                    b.box(p.shade, s * w, y - 0.76, z, 0.13, 0.075, 2.32)
                else:
                    b.post(p.trim, s * (w - 0.035), y, z, 0.41, 0.15, transverse)
                    b.post(p.black, s * (w + 0.045), y, z, 0.325, 0.048, transverse)
                z += 3.05 if large else 2.35
            tier += 1
    mastZ = l * 0.919
    b.post(p.white, 0, sill + 2.7, mastZ, 0.115, 5.4)
    b.box(p.white, 0, sill + 4, mastZ, 2.7, 0.1, 0.12)
    for s in sides:
        b.pipe(p.trim, [s * 0.76, sill, mastZ - 1.4], [0, sill + 4, mastZ], 0.04)
    return deck

# Counter-rotating screws. The tug's steering axes carry its shrouded drives,
# while on the passenger ships each rudder turns about its forward stock.
def steeringGear(K, root, b, spec, tug, large):
    screws = []
    rudders = []
    r = 1.5 if tug else spec.draft * 0.304
    z = -js_length(spec) * (0.295 if tug else 0.434)
    y = -4.45 if tug else -spec.draft * 0.583
    for s in sides:
        x = s * spec.beam * 0.228
        side = "port" if s < 0 else "starboard"
        rudder = markDynamic(K.anchor(root, side + "Rudder", x, y, z if tug else z - r * 1.08))
        screw = markDynamic(K.anchor(rudder, side + "Propeller") if tug else K.anchor(root, side + "Propeller", x, y,
            z))
        rudders.append(rudder)
        screws.append(screw)
        helm = shipyard(K, rudder)
        wheel = shipyard(K, screw)
        if tug:
            helm.post(p.steel, 0, 1.75, 0, 0.48, 3.5)
            helm.post(p.steel, 0, 0, 0.44, 0.45, 1.4, horizontal)
            for i in range(32):
                a = i * math.pi / 16
                helm.box(0x934234, math.cos(a) * 1.62, math.sin(a) * 1.62, 0, 0.155, 0.33, 1.3, [0, 0, a])
        else:
            b.post(p.steel, x, y, z + js_length(spec) * 0.085, r * 0.145, js_length(spec) * 0.17, horizontal)
            b.pipe(0x934234, [x, y, z + r], [x, 0.4, z + 2 * r], r * 0.18)
            b.post(0x934234, x, y / 2, rudder.position.z, 0.19 * r, -y + 0.7)
            helm.loft(0x934234, [[-r, plan(0.09 * r, -r, 0.22 * r, 0.06 * r)], [r * 1.24, plan(0.12 * r, -0.8 * r,
                0.34 * r, 0.08 * r)]])
        wheel.post(p.brass, 0, 0, 0, 0.24 * r, 0.6 * r, horizontal)
        wheel.ball(p.brass, 0, 0, -0.3 * r, 0.235 * r, 0.21 * r, 0.21 * r)
        for i in range(5):
            a = i * 2 * math.pi / 5
            wheel.ball(p.brass, 0.55 * r * math.cos(a), 0.55 * r * math.sin(a), 0, 0.45 * r, 0.225 * r, 0.048 * r,
                [s * 0.48, 0, a + s * 0.29, "ZXY"])
        helm.finish()
        wheel.finish()
    return Obj(screws=screws, rudders=rudders)

# Wraparound windows flare out at the brow. Subdivide the straight runs
# independently of the corner arcs to maintain a consistent mullion pitch.
def lounge(b, y, h, w, aft, fore, r, flare=0.24, roof=undefined, sill=undefined):
    if roof is undefined:
        roof = p.white
    if sill is undefined:
        sill = p.white
    base = plan(w, aft, fore, r)
    lip = plan(w + flare, aft - flare, fore + flare, r + flare)
    visor = plan(w + flare + 0.32, aft - flare - 0.32, fore + flare + 0.32, r + flare + 0.32)
    b.slab(sill, y, h * 0.24, base)
    b.loft(p.glass, [[y + h * 0.24, base], [y + h * 0.86, lip]])
    b.slab(roof, y + h * 0.86, h * 0.14, visor)
    for i in range(len(base)):
        j = rem(i + 1, len(base))
        n = math.ceil(math.hypot(base[i][0] - base[j][0], base[i][1] - base[j][1]) / 2.1)
        for k in range(n):
            def point(curve, level=undefined, *_):
                x, z = take([a + div((curve[j][axis] - a) * k, n) for axis, a in enumerate(curve[i])], 2)
                return [x, level, z]
            b.pipe(p.shade, point(base, y + h * 0.24), point(lip, y + h * 0.86), 0.075)

def tenders(b, large, deck):
    scale = 1 if large else 0.645
    w = 15.47 if large else 7.38
    stations = [-98, -83, -68, -53, -38, -17, 16, 31, 46, 61, 76] if large else [-27, -16]
    for s in sides:
        for z in stations:
            x = s * w
            y = deck + (1.19 if large else 0.77)
            def shape(width, length=undefined, radius=undefined, *_):
                return plan(width * scale, z - length * scale, z + length * scale, radius * scale,
                    radius * scale * 1.55, x)
            b.loft(p.orange, [[y, shape(1.18, 5, 0.86)], [y + 1.36 * scale, shape(2.15, 6.55, 1.84)]])
            b.slab(p.black, y + 1.36 * scale, 0.15 * scale, shape(2.21, 6.63, 1.9))
            b.loft(0xff8530, [[y + 1.51 * scale, shape(2.1, 6.5, 1.82)], [y + 2.89 * scale, shape(1.65, 5.27, 1.4)]],
                p.white)
            for i in range(-4, 4 + 1):
                b.box(p.navy, x + s * 1.89 * scale, y + 2.16 * scale, z + 1.06 * i * scale, 0.095 * scale, 0.66 * scale,
                    0.83 * scale, [0, 0, s * 0.315])
            for end in sides:
                a = z + end * 4.06 * scale
                top = y + 3.59 * scale
                b.pipe(p.white, [x - s * 2.4 * scale, deck, a], [x - s * 2.35 * scale, top, a], 0.15 * scale)
                b.pipe(p.white, [x - s * 2.35 * scale, top, a], [x, top, a], 0.15 * scale)
                b.pipe(p.steel, [x, top, a], [x, y + 2.89 * scale, a], 0.045 * scale)

def cabins(b, large, deck):
    count = 7 if large else 3
    floor = 3.07 if large else 2.98
    w = 16.95 if large else 8.35
    aft = -139 if large else -52
    fore = 101 if large else 36
    y0 = deck + (6.11 if large else 3.98)
    lounge(b, deck, y0 - deck, 12.48 if large else 5.48, aft + 1, fore - 0.5, 6 if large else 3, 0.22, p.white, p.shade)
    tenders(b, large, deck)
    radius = 6.5 if large else 3.6
    back = front = width = undefined
    for level in range(count + 1):
        y = y0 + level * floor
        back = aft + level * (3.68 if large else 4.3)
        front = fore - level * (1.36 if large else 2.4)
        width = w - 0.18 * level
        shape = plan(width, back, front, radius, radius * 1.74)
        b.slab(p.white, y - 0.31, 0.31, shape, p.teak)
        if level == count:
            b.rails(shape, y, 1.12, True, p.teak)
            break
        inset = 1.95 if large else 1.56
        windows = plan(width - inset, back + 4.6, front - 2.55, radius - 1, radius * 1.58)
        b.slab(p.glass, y, floor - 0.31, windows)
        # Leave an open teak terrace and side returns at each end of the gallery.
        b.rails([*shape[21:], *shape[0:7]], y, 1.08, False, p.teak)
        b.rails(shape[7:21], y, 1.08, False, p.teak)
        start = back + radius
        end = front - radius * 1.74
        bays = math.floor((end - start) / (3.56 if large else 4.15))
        pitch = div(end - start, bays)
        for s in sides:
            b.box(p.teak, s * (width - 0.12), y + 1.08, (end + start) / 2, 0.134, 0.098, end - start)
            for i in range(bays):
                z = start + (i + 0.5) * pitch
                tint = [p.sky, 0x34677a, p.sky, 0x34677a, 0x34677a][(i * 3 + level) % 5]
                b.box(tint, s * (width - 0.13), y + 0.5, z, 0.075, 1, pitch - 0.075)
                divider = p.white if i % 6 == 0 else p.shade
                b.box(divider, s * (width - inset / 2 - 0.06), y + 1.05, z - pitch / 2, inset - 0.04, 2.1, 0.094)
                b.box(p.white, s * (width - inset + 0.04), y + 1.37, z - pitch / 2, 0.21, 2.74, 0.29)
                b.box(p.trim, s * (width - inset + 0.06), y + 1.34, z + pitch * 0.17, 0.07, 2.68, 0.075)
                if (level * 13 + i * 7) % 11 < 3:
                    b.box(0xc4beb0, s * (width - inset + 0.021), y + 1.29, z - pitch * 0.18, 0.036, 2.57, pitch * 0.48)
            # The outer deck edges step in above the ends of the promenade.
            if not level:
                z = start
                while z < end:
                    b.pipe(p.white, [s * (w - 0.7), deck, z], [s * (w - 1.6), y - 0.3, z], 0.175)
                    z += 15
        x = -width + radius + 0.5
        while x < width - radius:
            b.box(p.white, x, y + (floor - 0.31) / 2, back + 4.57, 0.175, floor - 0.31, 0.17)
            x += 2.65
    return Obj(y=y0 + count * floor, back=back, front=front, width=width)

def swimmingPool(b, y, z, w, length):
    def basin(inset, *_):
        return plan(w - inset, z - length / 2 + inset, z + length / 2 - inset, w * 0.68 - inset)
    b.slab(p.white, y, 0.28, basin(0))
    b.slab(p.sea, y + 0.28, 0.035, basin(0.37))
    b.slab(0x42bcc4, y + 0.315, 0.025, basin(0.55))
    for s in sides:
        for end in sides:
            a = z + end * (length / 2 - w * 0.72)
            for dz in [-0.27, 0.27]:
                b.pipe(p.trim, [s * w, y, a + dz], [s * w, y + 1.02, a + dz], 0.045)
                b.pipe(p.trim, [s * w, y + 1.02, a + dz], [s * (w - 0.77), y + 1.02, a + dz], 0.045)
                b.pipe(p.trim, [s * (w - 0.77), y + 1.02, a + dz], [s * (w - 0.77), y + 0.34, a + dz], 0.045)

def loungers(b, y, x, z, count, side):
    for i in irange(count):
        a = z + 1.22 * i
        fabric = p.white if i % 4 == 0 else p.sea
        b.box(p.teak, x, y + 0.32, a, 1.91, 0.14, 0.69)
        b.box(fabric, x - side * 0.27, y + 0.44, a, 1.34, 0.11, 0.63)
        b.box(fabric, x + side * 0.67, y + 0.66, a, 0.76, 0.12, 0.63, [0, 0, side * 0.61])
        for s in sides:
            b.box(p.steel, x + s * 0.72, y + 0.13, a, 0.08, 0.28, 0.59)

def radome(b, x, y, z, r):
    b.post(p.shade, x, y + 0.44 * r, z, 0.47 * r, 0.88 * r)
    b.post(p.white, x, y + 0.81 * r, z, 0.75 * r, 0.16 * r)
    b.ball(p.white, x, y + r * 1.61, z, r, r, r)

def funnel(b, y=undefined, z=undefined, scale=undefined, color=undefined):
    def shape(shift, w=undefined, length=undefined, *_):
        return plan(w * scale, z + (shift - length) * scale, z + (shift + length) * scale, w * scale * 0.83)
    foot = shape(0, 5.9, 9.6)
    shoulder = shape(-3, 4.2, 6.9)
    lip = shape(-4.1, 4.5, 7.2)
    b.loft(color, [[y, foot], [y + 10 * scale, shoulder]])
    b.loft(p.brass, [[y + 10 * scale, shoulder], [y + 10.65 * scale, shape(-3.28, 4.28, 7)]])
    b.loft(p.navy, [[y + 10.65 * scale, shape(-3.28, 4.28, 7)], [y + 13 * scale, lip]], p.black)
    for s in sides:
        for dz in [-3.85, 0, 3.85]:
            x = s * 1.77 * scale
            a = z + (dz - 4.1) * scale
            b.post(p.steel, x, y + 13.53 * scale, a, 1.34 * scale, 1.06 * scale)
            b.post(p.black, x, y + 14.07 * scale, a, 1.105 * scale, 0.04 * scale)
    for s in sides:
        for i in range(6):
            b.box(p.navy, s * (5.51 - 0.19 * i) * scale, y + (2.3 + i * 1.11) * scale, z - scale * (1 + 0.34 * i),
                0.17 * scale, 0.27 * scale, 6 * scale)

def passenger(b, deck, large):
    src = cabins(b, large, deck)
    y, back, front, width = src.y, src.back, src.front, src.width
    bridgeHeight = 4.32 if large else 3.37
    z = front - (8 if large else 5)
    bridgeWidth = 16.94 if large else 8
    # Lookouts at either wing with signal lights outboard of the bridge glass.
    lounge(b, y, bridgeHeight, bridgeWidth, z - (12 if large else 6), front, 6 if large else 3.7, 0.56)
    roof = y + bridgeHeight
    for s in sides:
        x = s * (bridgeWidth + 0.52)
        b.box(0x21a55c if s == 1 else p.red, x, roof - 0.35, z, 0.38, 0.27, 1.02)
        b.pipe(p.white, [s * (width - 2), y - 2.1, z], [x, y + 0.36, z], 0.21)
        b.post(p.white, s * bridgeWidth * 0.51, roof + 1.8, z + 2, 0.053, 3.6)
    fly = plan(bridgeWidth * 0.71, z - 4.2, z + 2.7, 2)
    b.slab(p.white, roof, 0.36, fly, p.teak)
    b.rails(fly, roof + 0.36)
    for s in sides:
        b.box(p.shade, s * 2.36, roof + 0.88, z + 1.66, 2.8, 1.04, 0.84)
        b.box(p.black, s * 2.36, roof + 1.43, z + 1.66, 2.35, 0.09, 0.65, [-0.18, 0, 0])

    if large:
        # Open lido between two raised promenade galleries, with a lap pool,
        # whirlpools, and an aft plunge pool on the sunset terrace.
        swimmingPool(b, y, 18, 4.95, 25)
        swimmingPool(b, y, back + 10, 4.26, 11)
        for s in sides:
            for a in [-1, 37]:
                b.post(p.white, s * 5, y + 0.41, a, 2.51, 0.82)
                b.post(0x42bcc4, s * 5, y + 0.84, a, 2.11, 0.045)
            loungers(b, y, s * 7.25, 5, 22, s)
            loungers(b, y, s * 10.1, 5, 22, s)
            loungers(b, y, s * 7.1, back + 4.2, 11, s)
            for a in range(-10, 51 + 1, 4):
                b.pipe(p.white, [s * 14, y, a], [s * 12.75, y + 3.15, a], 0.15)
                b.pipe(p.white, [s * 14, y, a], [s * 15, y + 3.15, a], 0.12)
            gallery = plan(1.73, -12, 52, 1.2, 1.2, s * 13.75)
            b.slab(p.white, y + 3.15, 0.34, gallery, p.teak)
            b.rails(gallery, y + 3.49)
            loungers(b, y + 3.49, s * 13.75, 1, 29, s)
            radome(b, s * 8.8, y + 3.78, 58, 2.58)
            radome(b, s * 8, y + 4, -76, 2.23)
        lounge(b, y, 3.78, 13.75, 46, 71.5, 5)
        lounge(b, y, 4, 13.62, -91, -9, 6.1)
        lounge(b, y + 4, 3.24, 10.9, -67, -25, 5.6)
        funnel(b, y + 7.24, -48, 1, 0x197079)
        radome(b, 0, y + 4, -17, 3.22)
        for s in sides:
            # Ribbed skylights flanking the machinery casing.
            for i in range(9):
                b.box(p.sky, s * 8.49, y + 7.53, -57 + 3 * i, 3.67, 0.21, 2.79, [0, 0, -s * 0.095])
            for i in range(7):
                b.box(p.shade, s * 6.2, y + 4.56, -85 + i * 0.92, 7.8, 1.14, 0.58)
    else:
        # Lower, long-range expedition profile with a dark stack, rescue RIBs,
        # a slewing recovery crane and a small pool overlooking the stern.
        swimmingPool(b, y, back + 6.1, 2.64, 7.8)
        for s in sides:
            loungers(b, y, s * 4.83, back + 2.3, 7, s)
            radome(b, s * 3.9, y + 2.9, 10.9, 1.47)
            for a in [-20, -12, -4]:
                x = s * 4.38
                b.slab(p.black, y + 0.12, 0.47, plan(1.28, a - 2.9, a + 2.9, 1.13, 1.6, x))
                b.slab(p.trim, y + 0.59, 0.035, plan(0.9, a - 2.49, a + 2.41, 0.74, 1.25, x))
                for dz in [-1, 0.12, 1.24]:
                    b.box(p.black, x, y + 0.7, a + dz, 2.05, 0.18, 0.29)
                b.box(p.steel, x, y + 0.69, a - 2.84, 0.64, 0.91, 0.57)
        b.post(p.white, 0, y + 1.52, -23, 0.58, 3.04)
        b.pipe(p.gold, [0, y + 2.85, -23], [0, y + 4.51, -17], 0.27)
        b.pipe(p.steel, [0, y + 1.45, -23], [0, y + 3.77, -19.4], 0.143)
        b.pipe(p.black, [0, y + 4.51, -17], [0, y + 2.12, -17], 0.026)
        b.ring(p.gold, 0, y + 1.96, -17, 0.16)
        lounge(b, y, 2.9, 6.84, 0.35, 17.6, 3.15, 0.16, p.white, p.navy)
        funnel(b, y + 2.9, 5.75, 0.475, p.red)
    return Obj(bridge=[0, roof + 0.36, z], deck=[0, y, back + (2.2 if large else 1.1)], mast=[0, roof + 0.36, z - 2.5])

def winch(b, y, z, scale):
    h = y + 0.87 * scale
    b.box(p.steel, 0, y + 0.11, z, 3.82 * scale, 0.22, 1.86 * scale)
    b.post(p.black, 0, h, z, 0.54 * scale, 3.44 * scale, transverse)
    for i in range(-11, 11 + 1):
        b.post(0xab9166 if rem(i, 2) else 0xd1bd91, i * 0.117 * scale, h, z, 0.625 * scale, 0.11 * scale, transverse)
    for s in sides:
        b.post(p.gold, s * 1.41 * scale, h, z, 0.82 * scale, 0.129 * scale, transverse)
        b.box(p.shade, s * 1.64 * scale, h - 0.18, z, 0.29 * scale, 1.37 * scale, 1.14 * scale)
        b.post(p.steel, s * 1.85 * scale, h, z, 0.32 * scale, 0.38 * scale, transverse)

def workboat(b, y):
    perimeter = waterline(5.91, -13.25, 13.13, 6.65, 4.6, True)
    # D-section rubbing strake and a second course of roped bow fenders.
    b.slab(p.navy, y, 0.72, perimeter)
    b.slab(0x537574, y + 0.72, 0.055, waterline(5.65, -12.96, 12.87, 6.5, 4.6, True))
    for i in range(len(perimeter)):
        x, z = take(perimeter[i], 2)
        u, v = take(perimeter[rem(i + 1, len(perimeter))], 2)
        b.pipe(p.black, [x, y + 0.22, z], [u, y + 0.22, v], 0.54)
        if z >= 6.65 and v >= 6.65:
            b.pipe(p.black, [x, y + 0.95, z], [u, y + 0.95, v], 0.55)
            if i % 3 == 0:
                angle = math.atan2(v - z, u - x)
                b.pipe(p.gold, [x, y + 1.5, z], [x + 0.55 * math.sin(angle), y + 0.86, z - 0.55 * math.cos(angle)],
                    0.065)
    floor = y + 0.775
    for s in sides:
        b.rails([[s * 5.36, -9.4], [s * 5.36, 6.48]], floor)
        z = -8
        while z <= 5:
            b.ring(p.black, s * 6.09, y - 0.71, z, 0.59, sideOn)
            for end in sides:
                b.pipe(p.trim, [s * 5.78, y + 0.58, z + end * 0.36], [s * 6.12, y - 0.28, z + end * 0.32], 0.039)
            z += 2.6
        for z in [-10.32, 8.88]:
            for a in [-0.38, 0.38]:
                b.post(p.black, s * 3.59, floor + 0.48, z + a, 0.19, 0.96)
                b.post(p.gold, s * 3.59, floor + 0.97, z + a, 0.25, 0.08)
    winch(b, floor, 7.31, 1.12)
    winch(b, floor, -6.78, 1)
    for z in [-11.28, 10.92]:
        for s in sides:
            b.post(p.shade, s * 0.99, floor + 0.76, z, 0.26, 1.52)
        b.post(p.steel, 0, floor + 1.41, z, 0.19, 2.47, transverse)
    roof = floor + 2.66
    b.slab(p.white, floor, 2.46, plan(3.43, -3.66, 4.76, 1.06))
    b.slab(p.gold, roof - 0.2, 0.2, plan(3.81, -4, 5.1, 1.23), p.trim)
    b.rails(plan(3.74, -3.93, 5, 1.18), roof, 0.94)
    lounge(b, roof, 3.11, 2.52, -0.99, 3.47, 1.05, 0.65, p.red)
    for s in sides:
        for i in range(4):
            b.box(p.navy, s * 3.43, floor + 1.63, 0.3 + i * 0.95, 0.072, 0.77, 0.65)
            b.box(p.sky, s * 3.48, floor + 1.63, 0.3 + i * 0.95, 0.062, 0.62, 0.49)
        b.box(p.shade, s * 3.44, floor + 1.09, -1.14, 0.12, 2.16, 1.1)
        b.post(p.glass, s * 3.52, floor + 1.59, -1.14, 0.25, 0.064, transverse)
        b.ring(p.orange, s * 3.8, roof + 0.52, 2.64, 0.39, sideOn)
        b.post(p.gold, s * 2.47, roof + 1.81, -2.58, 0.41, 3.62)
        b.post(p.black, s * 2.47, roof + 3.81, -2.58, 0.42, 0.46)
        b.post(p.steel, s * 2.47, roof + 4.11, -2.58, 0.33, 0.27)
        b.box(0x268453 if s < 0 else p.red, s * 3.19, roof + 2.91, 1.1, 0.66, 0.29, 0.54)
        b.pipe(p.white, [s * 0.41, floor, -3.79], [s * 0.41, roof + 0.85, -3.79], 0.049)
    for i in range(10 + 1):
        b.box(p.steel, 0, floor + 0.28 + 0.29 * i, -3.79, 0.84, 0.063, 0.09)
    return Obj(bridge=[0, roof + 3.11, 2.5], deck=[0, floor, -9.21], mast=[0, roof + 3.11, 0.68])

def electronics(K, root, b, item, scale):
    x, y, z = take(item, 3)
    h = 10 * scale
    foot = plan(1.4 * scale, z - scale, z + scale, 0.49 * scale)
    tip = plan(0.22 * scale, z - 1.3 * scale, z - 0.78 * scale, 0.16 * scale)
    b.loft(p.white, [[y, foot], [y + h, tip]])
    for s in sides:
        b.pipe(p.trim, [x + s * 2.75 * scale, y, z], [x, y + h * 0.73, z - 0.74 * scale], 0.052)
        b.post(p.white, s * 2.79 * scale, y + h * 0.87, z - 0.78 * scale, 0.048, 0.28 * h)
        b.post(p.red, s * 2.79 * scale, y + h * 1.014, z - 0.78 * scale, 0.09, 0.2)
    b.box(p.white, x, y + 0.73 * h, z - 0.78 * scale, 6.25 * scale, 0.17, 0.31)
    b.post(p.steel, 0, y + 1.03 * h, z - scale, 0.19 * scale, 0.06 * h)
    radar = markDynamic(K.anchor(root, "radar", x, y + h * 1.06, z - scale))
    bar = shipyard(K, radar)
    bar.box(p.white, 0, 0.25 * scale, 0, 5.42 * scale, 0.5 * scale, 0.43 * scale)
    bar.box(p.trim, 0, 0.25 * scale, 0.22 * scale, 5.1 * scale, 0.27 * scale, 0.055 * scale)
    bar.finish()
    return radar

def radians(value):
    if not is_finite(value):
        raise RangeError("Ship angles must be finite radians")
    return value

def createShip(K, parent, options=undefined):
    if options is undefined:
        options = Obj()
    variant = options.variant
    if variant is undefined:
        variant = "ocean_cruise"
    if not has_own(SHIPS, variant):
        raise RangeError("Unknown ship variant: " + text(variant))
    spec = SHIPS[variant]
    large = variant == "ocean_cruise"
    tug = variant == "harbour_tug"
    root = markDynamic(seat(K.anchor(parent, uid("Ship", options.name)), options))
    b = shipyard(K, root)
    deck = hull(b, spec, tug, large)
    src = steeringGear(K, root, b, spec, tug, large)
    screws, rudders = src.screws, src.rudders
    levels = workboat(b, deck) if tug else passenger(b, deck, large)
    radar = electronics(K, root, b, levels.mast, 0.58 if tug else 1.12 if large else 0.83)
    b.finish()

    rail = spec.beam / 2 - (1.6 if tug else 0.86)
    main = deck + 0.775 if tug else deck
    anchors = Obj(bow=K.anchor(root, "bow", 0, main + (0 if tug else 4.95 if large else 2.78), js_length(spec) * 0.44),
        stern=K.anchor(root, "stern", 0, main, -js_length(spec) * (0.45 if tug else 0.475)), port=K.anchor(root, "port",
        -rail, main, 0), starboard=K.anchor(root, "starboard", rail, main, 0), deck=K.anchor(root, "deck",
        *levels.deck), bridge=K.anchor(root, "bridge", *levels.bridge), radar=radar, propellerPort=screws[0],
        propellerStarboard=screws[1], rudderPort=rudders[0], rudderStarboard=rudders[1])
    def setPropellerSpin(angle, *_):
        screws[0].rotation.z = radians(angle)
        screws[1].rotation.z = -angle
    def setRudder(angle, *_):
        rudders[0].rotation.y = rudders[1].rotation.y = radians(angle)
    def setRadar(angle, *_):
        radar.rotation.y = radians(angle)
    return expose(root, Obj(setPropellerSpin=setPropellerSpin, setRudder=setRudder, setRadar=setRadar), anchors,
        merge(Obj(variant=variant), spec))

