# SPDX-License-Identifier: MIT
# Translated from src/library/double_ended_ferry.js. Do not edit.
"""ŞH-Küçüksu type. Metres from the waterline amidships, +Z bow, +X starboard."""
import math
from ..js import (JsTypeError, Obj, RangeError, Regex, Uint8Array, assign, at, div, fields, fill, for_each, freeze_data,
    irange, iround, is_finite, is_object, length as js_length, rem, replace, reverse, same, text as js_text, truthy,
    undefined, whole)
from ..core.math import clamp, ease, lerp, pi
from .common import seat, uid
from ..core import three as Three
from .arch.geometry import emit, loft, shell
from .ferry_surfaces import dressShuttle
from .streetscape.raster import Sheet
from .streetscape.brush_lettering import strokeCaps, strokeContours
from .ship_geometry import paint as p, plan, shipyard, sides

# The operator lists freeboard. Use the class drawing for design draught,
# the azimuth drives and the arrangement of the three passenger decks.
KUCUKSU = freeze_data(Obj(variant="kucuksu", label="ŞH-Küçüksu", year=2015, length=41.2, beam=10, draft=1.85,
    deckHeight=1.407, cruiseSpeed=13 * 1852 / 3600, source="https://sehirhatlari.istanbul/tr/gemiler/sh-kucuksu-113",
    arrangement="https://www.arti.tc/pdf/6.pdf"))

half = whole(js_length(KUCUKSU) / 2)
deck = KUCUKSU.deckHeight
upper = deck + 2.72
sun = upper + 2.73
roof = sun + 3.08
hinge = half - 0.14
rampLength = 2.95
oak = 0x997555
slat = 0x743f29
yellow = 0xf7ac1c
green = 0x175343
across = [0, 0, pi / 2]
along = [pi / 2, 0, 0]

def sample(n, a=undefined, b=undefined, fn=undefined, *_):
    return [fn(lerp(a, b, div(i, n))) for i in irange(n + 1)]

# Long parallel waist with rounded shoulders and a flat landing at each end.
def breadth(z):
    t = clamp(div(abs(z) - 9, hinge - 9))
    return KUCUKSU.beam / 2 - 0.08 - 1.35 * t ** 2 - 0.63 * t ** 14

def outline(end, scale=undefined):
    if scale is undefined:
        scale = 1
    side = sample(80, -end, end, lambda z: [scale * breadth(z), z])
    return [*side, *[[-x, z] for x, z, *_ in reverse(side[:])]]

def hull(b, *_):
    # The bottom rises clear of the two steerable pods.
    b.loft(0x743b33, [[-KUCUKSU.draft, outline(7.9, 0.59)], [-1.66, outline(10.1, 0.8)], [-1.24, outline(12, 0.92)],
        [-0.55, outline(14.2, 0.975)], [-0.28, outline(18.6, 0.99)]])
    b.loft(green, [[-0.28, outline(18.6, 0.99)], [0.08, outline(19.95)], [0.84, outline(hinge)]])
    b.slab(p.white, 0.84, deck - 0.84, outline(hinge), p.trim)
    # The two saloons occupy the voids between these decks.
    b.slab(p.white, upper - 0.26, 0.26, outline(20.36), oak)
    for s in sides:
        b.box(p.black, s * 4.944, 0.87, 0, 0.112, 0.2, 21.5)
        for e in sides:
            for i in range(5):
                z = 10.75 + i * 1.15
                b.pipe(p.black, [s * (breadth(z) + 0.025), 0.87, e * z], [s * (breadth(z + 1.15) + 0.025), 0.87,
                    e * (z + 1.15)], 0.084)

# Sweep vertical sections along the actual side curvature. The lower pane
# and the sheer stripe climb together while the upper pane has a level sill.
def galleries(K, root=undefined, b=undefined):
    enamel = K.mat("#f7f6ee", 0.43, 0.1)
    gold = K.mat("#f9a31c", 0.38, 0.15)
    glass = K.mat("#0d1518", 0.12, 0.0, Obj(name="ferry.saloonGlass", transparent=True, opacity=0.8,
        depthWrite=False))
    seal = K.mat("#243538", 0.52, 0.24)
    def sheer(z):
        return 1.83 + 1.93 * math.sqrt(max(0, 1 - (z / 14.5) ** 2))
    def crown(z, *_):
        return sun + 0.28 - 2.79 * (z / 16.3) ** 2
    def stripe(z):
        return sheer(z) if abs(z) <= 13.5 else 1.94 + (sheer(13.5) - 1.94) * ((16.3 - abs(z)) / 2.8) ** 2
    for s in sides:
        def sweep(name=undefined, material=undefined, a=undefined, end=undefined, inner=undefined, outer=undefined,
                low=undefined, high=undefined):
            def fn(angle):
                z = lerp(a, end, 0.5 - 0.5 * math.cos(angle))
                x = s * (breadth(z) + inner)
                u = s * (breadth(z) + outer)
                y = low(z)
                v = high(z)
                return [[x, y, z], [u, y, z], [u, v, z], [x, v, z]]
            rings = sample(math.ceil((end - a) * 4), 0, pi, fn)
            emit(K, root, material, loft(rings), Obj(name=name))

        # Build each curved opening into the side plating. There is no opaque
        # cabin or shoulder behind the windows, even at the ends of the arch.
        for floor, end, sill, top, panes, outer in [[deck, 13.75, deck + 0.125, lambda z=undefined, *_: sheer(z) - 0.24,
                20, lambda *_: upper - 0.26], [upper, 11.2, upper + 0.16, lambda z=undefined, *_: crown(z) - 0.95, 16,
                crown]]:
            def rounding(z):
                return 0.127 * (1 - math.sqrt(1 - clamp((abs(z) - end + 0.32) / 0.32) ** 2))
            def lower(z, *_, sill=sill, rounding=rounding):
                return sill + rounding(z)
            def higher(z, *_, top=top, rounding=rounding):
                return top(z) - rounding(z)
            sweep("windowSill", enamel, -end, end, -0.18, 0.012, lambda *_, floor=floor: floor, lower)
            sweep("sweptLintel", enamel, -end, end, -0.18, 0.012, higher, outer)
            for e in sides:
                a = -16.3 if e < 0 else end
                last = -end if e < 0 else 16.3
                sweep("sweptBulwark", enamel, a, last, -0.18, 0.012, lambda *_, floor=floor: floor, outer)
            sweep("panoramicGlass", glass, -end, end, -0.043, 0.006, lambda z, *_, lower=lower: lower(z) + 0.02, lambda z, *_, higher=higher: higher(z) - 0.02)
            sweep("glazingBead", seal, -end, end, -0.067, 0.026, lower, lambda z=undefined, *_,
                lower=lower: lower(z) + 0.041)
            sweep("glazingBead", seal, -end, end, -0.067, 0.026, lambda z=undefined, *_,
                higher=higher: higher(z) - 0.047, higher)
            for i in irange(1, panes):
                z = lerp(-end, end, div(i, panes))
                b.box(0x17272e, s * (breadth(z) - 0.035), (sill + top(z)) / 2, z, 0.145, top(z) - sill, 0.048)
                b.box(0x829193, s * (breadth(z) - 0.112), (sill + top(z)) / 2, z, 0.038, top(z) - sill, 0.036)
        sweep("shoulder", enamel, -10.25, 10.25, -0.84, -0.14, lambda z=undefined, *_: min(sun - 0.295,
            crown(z) - 0.455), lambda z=undefined, *_: max(sun - 0.235, crown(z) - 0.04))
        def band(z, *_):
            return 0.065 + 0.093 * ease(11, 16, abs(z))
        sweep("sheerStripe", gold, -16.3, 16.3, -0.028, 0.035, lambda z=undefined, *_, band=band: stripe(z) - band(z),
            lambda z=undefined, *_, band=band: stripe(z) + band(z))
        for e in sides:
            # End bulkheads leave the ramp axis and both upper-deck side doors clear.
            wing = breadth(16.3) - 1.72
            b.box(p.white, s * (1.72 + wing / 2), deck + 1.23, e * 16.21, wing, 2.46, 0.16)
            b.box(p.white, s * 1.136, upper + 1.24, e * 10.15, 2.272, 2.48, 0.188)
            b.box(p.white, s * 3.904, upper + 1.24, e * 10.15, 0.47, 2.48, 0.188)
            b.box(p.white, s * 2.97, upper + 2.36, e * 10.15, 1.405, 0.26, 0.188)
            K.box(root, glass, s * 0.86, deck + 1.29, e * 16.355, 1.525, 1.705, 0.035).name = "slidingDoorGlass"
            from_ = 16.3 if e > 0 else -hinge
            to = hinge if e > 0 else -16.3
            sweep("mooringSill", enamel, from_, to, -0.22, 0, lambda *_: deck, lambda *_: 2.11)
            sweep("endStripe", gold, from_, to, -0.03, 0.035, lambda *_: 1.782, lambda *_: 2.098)
            sweep("mooringLintel", enamel, from_, to, -0.22, 0, lambda *_: 3.27, lambda *_: upper - 0.22)
            sweep("cornerPost", enamel, 19.35 if e > 0 else -hinge, hinge if e > 0 else -19.35, -0.25, 0,
                lambda *_: 2.11, lambda *_: 3.27)

# The class arrangement shows back-to-back banks with two longitudinal
# aisles. Keep the centre free near the lower landing at either end.
def saloons(K, root, b, anchors):
    cloth = [0x386475, 0x3b687a, 0x406c79, 0x30576c]
    light = K.mat("#FFF0CE", 0.35, 0, Obj(name="ferry.saloonStrip", emissive="#FFDB9A", emissiveIntensity=1.32))

    def bank(x, y, z, count, pitch, facing, row=undefined):
        span = count * pitch
        b.box(p.steel, x, y + 0.318, z, span - 0.1, 0.084, 0.263)
        for s in sides:
            leg = x + s * (span / 2 - 0.296)
            b.box(p.trim, leg, y + 0.15, z, 0.09, 0.3, 0.245)
            b.box(p.steel, leg, y + 0.027, z, 0.177, 0.054, 0.39)
        for i in irange(count):
            u = x + (i - (count - 1) / 2) * pitch
            tint = cloth[rem(row + i, len(cloth))]
            b.box(tint, u, y + 0.403, z, pitch - 0.026, 0.094, 0.468)
            b.box(tint, u, y + 0.716, z - facing * 0.244, pitch - 0.026, 0.62, 0.102, [-facing * 0.107, 0, 0])
            b.box(0xb5c7c6, u, y + 1.023, z - facing * 0.276, pitch - 0.075, 0.064, 0.118)
            seat = K.anchor(root, "saloon." + js_text(js_length(anchors.saloonSeats)), u, y, z)
            seat.rotation.y = pi if facing < 0 else 0
            seat.userData.seatY = 0.45
            anchors.saloonSeats.append(seat)
        for s in sides:
            edge = x + s * (span / 2 - 0.027)
            b.box(p.steel, edge, y + 0.51, z + facing * 0.12, 0.045, 0.302, 0.06)
            b.box(slat, edge, y + 0.666, z - facing * 0.041, 0.063, 0.049, 0.423)

    for floor, ceiling, rows in [[deck, upper - 0.26, 5], [upper, sun - 0.25, 4]]:
        length = 31.9 if floor == deck else 20.08
        for s in sides:
            x = s * 1.806
            b.box(0x807667, x, floor + 0.006, 0, 0.822, 0.012, length)
            for t in sides:
                b.box(0xc5b9a1, x + t * 0.426, floor + 0.006, 0, 0.027, 0.012, length)
            b.box(0x869295, x, ceiling - 0.042, 0, 0.326, 0.086, length)
            j = -rows
            while j <= rows:
                K.box(root, light, x, ceiling - 0.092, 2.04 * j, 0.209, 0.03, 1.764).name = "aisleLight"
                j += 1
            for i in range(-2, 2 + 1):
                z = i * 4.08
                h = ceiling - floor
                b.post(0xb0b9b7, s * 2.209, floor + h / 2, z, 0.061, h)
                b.post(0xceb985, s * 2.209, floor + 1, z, 0.067, 0.368)
        j = -rows
        while j <= rows:
            for facing in sides:
                z = j * 2.04 + facing * 0.337
                for s in sides:
                    bank(s * 3.39, floor, z, 4, 0.58, facing, j + rows)
                if floor == upper or abs(j) <= 3:
                    bank(0, floor, z, 5, 0.56, facing, j + rows)
            j += 1

# Two lines of paint over the mooring ports, following each curved quarter.
def homePort(K, root):
    name = replace(KUCUKSU.label, Regex("i", "g"), "İ").upper()
    sheet = Sheet(3.1, 0.625, 260)
    sheet.each(lambda *_: [247, 246, 238])
    for text, cap, y in [[name, 0.295, 0.382], ["İSTANBUL", 0.135, 0.585]]:
        line = strokeCaps(text, Obj(cap=cap, hand="square", dance=0, s=0.16))
        fill(sheet, strokeContours(line, (sheet.w - line.width) / 2, y), "#19212b")
    map = Three.DataTexture(Uint8Array(sheet.data.buffer), sheet.W, sheet.H)
    assign(map, Obj(colorSpace=Three.SRGBColorSpace, magFilter=Three.LinearFilter,
        minFilter=Three.LinearMipmapLinearFilter, generateMipmaps=True, anisotropy=4, needsUpdate=True))
    material = K.mat("#FFFFFF", 0.43, 0.1, Obj(name="ferry.lettering", map=map, unique=True))
    for side in sides:
        for end in sides:
            def face(d, *_, end=end, side=side):
                def fn(u=undefined, v=undefined, *_):
                    z = end * 17.933 - side * (u - 0.5) * sheet.w
                    return [side * (breadth(z) + d), 3.28 + v * sheet.h, z]
                return fn
            panel = emit(K, root, material, shell(28, 1, face(-0.018), face(0.009)), Obj(name="vesselName"))
            src = panel.geometry.attributes
            position, uv = src.position, src.uv
            for i in irange(position.count):
                uv.setXY(i, 0.5 - div(side * (position.getZ(i) - end * 17.933), sheet.w),
                    1 - div(position.getY(i) - 3.28, sheet.h))

# Weather on the exposed underside is heaviest beside the five stiffeners.
# https://commons.wikimedia.org/wiki/File:Bosphorus,_Istanbul_(P1100295).jpg
def rampSkin(K):
    face = Sheet(4.04, rampLength, 78)
    def fn(x=undefined, y=undefined, *_):
        grain = math.sin(x * 317 + y * 87) * math.sin(y * 412 - x * 91)
        run = abs(x - 0.16 - 0.93 * iround((x - 0.16) / 0.93))
        seam = min(run, y, rampLength - y)
        rust = clamp((0.119 - seam + 0.035 * grain) * 6.1) * (0.64 + 0.23 * math.sin(3 * x + 4 * y))
        dirt = 6 * grain + 4 * math.sin(83 * x + 2 * y) - 28 * (1 - y / rampLength) ** 5
        return [235 + dirt - 106 * rust, 232 + dirt - 156 * rust, 219 + dirt - 174 * rust]
    face.each(fn)
    map = Three.DataTexture(Uint8Array(face.data.buffer), face.W, face.H)
    assign(map, Obj(colorSpace=Three.SRGBColorSpace, generateMipmaps=True, anisotropy=4,
        minFilter=Three.LinearMipmapLinearFilter, magFilter=Three.LinearFilter, needsUpdate=True))
    return K.mat("#ffffff", 0.76, 0.09, Obj(name="ferry.rampEnamel", map=map, unique=True))

def landing(K, root, b, anchors, e, end, enamel=undefined):
    # Clear passage between the raised door and the two sliding saloon doors.
    for s in sides:
        b.box(p.white, s * 2.51, deck + 1.23, e * (hinge - 0.185), 0.89, 2.46, 0.36)
        b.box(yellow, s * 2.51, 1.94, e * (hinge + 0.008), 0.89, 0.316, 0.016)
        b.box(p.black, s * 2.57, deck + 0.06, e * (half - 0.13), 0.38, 1.24, 0.26)
        b.box(p.steel, s * 2.11, deck + 1.22, e * (hinge - 0.04), 0.08, 2.44, 0.12)
        b.box(p.steel, s * 0.86, deck + 0.22, e * 16.34, 1.716, 0.44, 0.08)
        b.box(p.steel, s * 0.86, deck + 2.235, e * 16.34, 1.716, 0.19, 0.08)
        b.box(p.white, s * 0.86, deck + 2.395, e * 16.29, 1.72, 0.13, 0.17)
        for t in sides:
            b.box(p.steel, s * (0.86 + t * 0.81), deck + 1.29, e * 16.34, 0.101, 1.7, 0.08)
        b.box(p.steel, s * 0.103, deck + 1.08, e * 16.408, 0.143, 0.288, 0.134)
        b.post(p.white, s * 0.18, deck + 1.08, e * 16.45, 0.032, 0.55)
        for z in [17.1, 17.62]:
            b.post(p.black, s * 2.93, deck + 0.45, e * z, 0.126, 0.9)
            b.post(p.steel, s * 2.93, deck + 0.92, e * z, 0.172, 0.06)
        b.post(p.trim, s * 1.89, deck, e * hinge, 0.106, 0.32, across)
    pivot = K.dynamic(root, js_text(root.name) + "." + js_text(end) + "Ramp", 0, deck, e * hinge)
    anchors[js_text(end) + "Ramp"] = pivot
    anchors[js_text(end) + "RampTip"] = K.anchor(pivot, js_text(end) + "RampTip", 0, 0, e * rampLength)
    r = shipyard(K, pivot)
    plate = K.box(pivot, enamel, 0, -0.052, e * rampLength / 2, 4.04, 0.104, rampLength)
    src = plate.geometry.attributes
    position, uv = src.position, src.uv
    for i in irange(position.count):
        uv.setXY(i, 0.5 + position.getX(i) / 4.04, 0.5 + e * position.getZ(i) / rampLength)
    for i in range(-2, 2 + 1):
        r.box(0xb8aa95, i * 0.93, -0.12, e * 1.21, 0.068, 0.032, 2.32)
        for h in [0.21, 2.15]:
            r.box(0x87634c, i * 0.93, -0.138, e * h, 0.086, 0.004, 0.092)
    r.box(p.trim, 0, 0.006, e * rampLength / 2, 3.79, 0.012, rampLength)
    for i in range(1, 15):
        r.box(p.shade, 0, 0.017, e * i * rampLength / 15, 3.74, 0.012, 0.043)
    for s in sides:
        r.box(yellow, s * 1.945, 0.012, e * rampLength / 2, 0.118, 0.024, rampLength)
        b.box(p.steel, s * 1.48, upper + 0.106, e * 20.31, 0.302, 0.255, 0.095, [0.31 * e, 0, 0])
        b.box(0xe1d7be, s * 1.48, upper + 0.113, e * 20.368, 0.241, 0.158, 0.026, [0.31 * e, 0, 0])
    r.box(p.steel, 0, -0.113, e * (rampLength - 0.067), 4, 0.026, 0.12)
    r.finish()

def bench(K, root, b, anchors=undefined, x=undefined, y=undefined, z=undefined, e=undefined, width=undefined):
    for s in sides:
        u = x + s * (width / 2 - 0.08)
        for t in sides:
            b.post(p.white, u, y + 0.21, z + t * 0.175, 0.031, 0.42)
        b.box(p.white, u, y + 0.4, z, 0.053, 0.05, 0.51)
        b.pipe(p.white, [u, y + 0.39, z - e * 0.19], [u, y + 0.94, z - e * 0.29], 0.031)
        b.box(p.white, u, y + 0.65, z, 0.057, 0.042, 0.49)
        b.box(0x98563a, u, y + 0.682, z, 0.069, 0.029, 0.475)
        b.box(p.steel, u, y + 0.024, z, 0.089, 0.058, 0.424)
        b.post(p.white, u, y + 0.54, z + e * 0.17, 0.022, 0.22)
    for i in range(4):
        b.box(slat, x, y + 0.448, z + (i - 1.5) * 0.117, width, 0.047, 0.106)
        b.box(slat, x, y + 0.568 + i * 0.113, z - e * (0.205 + i * 0.021), width, 0.1, 0.045, [-e * 0.18, 0, 0])
    seat = K.anchor(root, "bench" + js_text(js_length(anchors.seats)), x, y + 0.472, z)
    seat.rotation.y = pi if e < 0 else 0
    anchors.seats.append(seat)

def terraces(K, root, b, anchors):
    b.slab(p.white, sun - 0.25, 0.25, plan(4.24, -10.32, 10.32, 0.52), oak)
    for e in sides:
        z = e * 13.19
        rail = sample(8, 16, 19.69, lambda t: [breadth(t) - 0.27, e * t])
        b.rails([*rail, *[[-x, v] for x, v, *_ in reverse(rail[:])]], upper, 1, False, p.steel)
        for t in [16.28, 17.39, 18.5]:
            for s in sides:
                bench(K, root, b, anchors, s * 1.59, upper, e * t, e, 2.83)
        # The projecting wings leave a stairwell open down to the end terrace.
        for s in sides:
            x = s * 2.88
            wing = plan(1.36, min(e * 9.69, z), max(e * 9.69, z), 0.73, 0.73, x)
            b.slab(p.white, sun - 0.51, 0.507, wing, oak)
            b.slab(yellow, sun - 0.158, 0.094, [[x + (u - x) * 1.016, v + e * 0.018] for u, v, *_ in wing])
            b.box(p.white, s * 2.97, upper + 1.11, e * 10.32, 1.4, 2.22, 0.14)
            b.box(p.glass, s * 2.97, upper + 1.34, e * 10.405, 1.02, 1.45, 0.045)
            # Louvered ventilation cabinets under the projecting observation deck.
            u = s * 3.98
            b.box(0xd9d6ca, u, upper + 1.16, e * 10.39, 0.619, 1.97, 0.37)
            b.box(0x525f62, u, upper + 1.27, e * 10.58, 0.518, 1.38, 0.036)
            for i in range(-6, 6 + 1):
                b.box(p.shade, u, upper + 1.27 + i * 0.103, e * 10.614, 0.535, 0.035, 0.072, [0.29 * e, 0, 0])
            b.box(p.white, u, upper + 1.27, e * 10.638, 0.037, 1.42, 0.046)
            b.box(p.steel, s * 2.39, upper + 1.067, e * 10.445, 0.064, 0.314, 0.119)
            b.box(0x193139, s * 3.88, upper + 2.006, e * 12.21, 0.194, 0.438, 0.175)
            b.post(p.red if s < 0 else 0x177b65, s * 3.88, upper + 2.017, e * 12.308, 0.071, 0.055, along)
            b.rails([[s * 4.04, e * 9.9], [s * 3.91, e * 12.21], [s * 3.42, e * 12.67], [s * 1.88, e * 12.67],
                [s * 1.56, e * 12.21], [s * 1.56, e * 10.32]], sun, 0.99, False, p.steel)
            for t in [5.55, 6.72, 7.89, 9.06, 10.23, 11.4]:   # 1.17 m from back to back leaves room for knees
                bench(K, root, b, anchors, s * 2.86, sun, e * t, e, 2.04)
            for t in [1, 2.1, 3.2]:
                bench(K, root, b, anchors, s * 3.43, sun, e * t, e, 1)
        steps = 16
        run = 4.24
        tread = run / steps
        rise = (sun - upper) / steps
        b.box(p.white, 0, (sun + upper) / 2 - 0.08, e * (10.32 + run / 2), 3.08, 0.155, math.hypot(run, sun - upper),
            [e * math.atan2(rise, tread), 0, 0])
        for i in range(steps):
            v = e * (10.32 + (i + 0.5) * tread)
            y = sun - i * rise
            b.box(p.white, 0, y - rise / 2, v, 3.04, rise, tread)
            b.box(p.shade, 0, y + 0.009, v, 3, 0.018, tread - 0.01)
            b.box(p.trim, 0, y + 0.021, v + e * 0.099, 2.99, 0.009, 0.04)
        for x_2 in [-1.47, 0, 1.47]:
            for i in [0, 5, 10, 15]:
                b.post(p.white, x_2, sun - i * rise + 0.49, e * (10.32 + i * tread), 0.034, 0.98)
            b.pipe(p.steel, [x_2, sun + 0.98, e * 10.32], [x_2, upper + 0.98, e * 14.56], 0.043)
            b.pipe(p.trim, [x_2, sun + 0.551, e * 10.32], [x_2, upper + 0.551, e * 14.56], 0.021)
            b.post(p.steel, x_2, upper + 0.493, e * 14.56, 0.034, 0.986)
            if x_2:
                b.box(p.white, x_2, (sun + upper) / 2 + 0.184, e * 12.44, 0.102, 0.48, math.hypot(run, sun - upper),
                    [e * math.atan2(rise, tread), 0, 0])
            if x_2:
                b.pipe(p.white, [x_2, sun - 0.1, e * 10.32], [x_2, upper - 0.1, e * 14.56], 0.115)
    for s in sides:
        b.rails([[s * 4.04, -9.9], [s * 4.04, 9.9]], sun, 0.99, False, p.steel)
        b.box(yellow, s * 4.243, sun - 0.113, 0, 0.022, 0.098, 19.7)

def wheelhouse(K, root, b, anchors):
    foot = plan(1.89, -3.54, 3.54, 0.64)
    brow = plan(2.39, -4.25, 4.25, 0.96)
    b.slab(p.white, sun, 0.77, foot)
    b.loft(p.glass, [[sun + 0.77, foot], [roof - 0.26, brow]])
    b.slab(p.black, roof - 0.26, 0.09, brow)
    b.slab(yellow, roof - 0.17, 0.17, plan(2.47, -4.32, 4.32, 0.97), p.white)
    for s in sides:
        for i in [-2, -1, 0, 1, 2]:
            b.pipe(p.black, [s * 1.9, sun + 0.77, i * 1.39], [s * 2.4, roof - 0.23, i * 1.6], 0.045)
        b.box(p.white, s * 2.15, sun + 1.82, 0, 0.138, 2.18, 0.93, [0, 0, -s * 0.233])
        b.box(p.trim, s * 2.224, sun + 1.8, 0, 0.072, 1.69, 0.79, [0, 0, -s * 0.233])
        b.box(p.glass, s * 2.309, sun + 2, 0, 0.05, 0.94, 0.61, [0, 0, -s * 0.233])
        b.ring(p.orange, s * 1.25, sun + 0.52, s * 3.62, 0.32)
        # Paired searchlights on swivelling yokes, clear of the radar sweep.
        lamp = s * 1.56
        b.post(p.steel, lamp, roof + 0.102, 0.98, 0.171, 0.204)
        for t in sides:
            b.box(p.trim, lamp + t * 0.184, roof + 0.294, 0.98, 0.041, 0.323, 0.082)
            b.pipe(p.steel, [s * 0.096, roof + 1.19, 0], [s * 1.27, roof + 0.01, t * 1.51], 0.013)
        b.post(0xc5b18c, lamp, roof + 0.442, 0.98, 0.174, 0.322, along)
        b.post(p.black, lamp, roof + 0.442, 0.98 + s * 0.169, 0.145, 0.023, along)
        b.post(0x415967, lamp, roof + 0.442, 0.98 + s * 0.184, 0.118, 0.021, along)
        # The horn bracket straddles the foot of the mast.
        b.pipe(p.white, [s * 0.938, roof, -0.14], [s * 0.565, roof + 0.609, -0.14], 0.056)
        b.post(p.white, s * 0.524, roof + 0.707, -0.14, 0.084, 0.271, along)
        b.post(p.trim, s * 0.524, roof + 0.707, 0.011, 0.126, 0.064, along)
        b.post(p.steel, s * 0.524, roof + 0.707, 0.046, 0.088, 0.018, along)
        for t in sides:
            b.pipe(p.white, [s * 1.703, sun + 0.77, t * 3.353], [s * 2.109, roof - 0.24, t * 3.969], 0.094)
            b.pipe(p.black, [s * 0.59, sun + 0.77, t * 3.547], [s * 0.64, roof - 0.24, t * 4.258], 0.049)
            b.box(p.shade, s * 0.919, roof - 0.334, t * 4.252, 1.56, 0.095, 0.098)
            b.pipe(p.black, [s * 0.978, roof - 0.343, t * 4.311], [s * 0.61, sun + 1.31, t * 3.793], 0.021)
            b.pipe(p.steel, [s * 0.61, sun + 1.31, t * 3.793], [s * 0.24, sun + 1.966, t * 4.016], 0.025)
            for i in range(4):
                a = 0.185 + i * 0.175
                b.pipe(p.steel, [s * (1.706 + 0.406 * a), sun + 0.77 + 2.07 * a, t * (3.36 + 0.616 * a)],
                    [s * (1.834 + 0.406 * a), sun + 0.77 + 2.07 * a, t * (3.45 + 0.616 * a)], 0.024)
            b.post(p.white, s * 1.68, roof + 0.14, t * 3.23, 0.143, 0.28)
            b.ball(p.white, s * 1.68, roof + 0.31, t * 3.23, 0.193, 0.173, 0.193)
        b.post(p.black, s * 2.18, roof + 0.062, 0.5, 0.151, 0.124)
        b.post(p.red if s > 0 else 0x149065, s * 2.18, roof + 0.208, 0.5, 0.107, 0.174)
        b.post(p.steel, s * 1.27, roof + 0.86, -2.75, 0.023, 1.72)
        b.post(p.white, s * 1.18, roof + 0.23, 1.86, 0.105, 0.46)
        b.ball(p.white, s * 1.18, roof + 0.55, 1.86, 0.296, 0.304, 0.296)
        # Short exhaust stacks, louvred heat shields and dark outlet lips.
        b.post(p.white, s * 0.88, roof + 0.35, -0.94, 0.275, 0.7)
        for i in range(4):
            b.post(p.trim, s * 0.88, roof + 0.29 + 0.102 * i, -0.94, 0.289, 0.049)
        b.post(p.black, s * 0.88, roof + 0.77, -0.94, 0.22, 0.18)
    b.box(p.white, 0, roof + 0.586, -0.14, 1.293, 0.118, 0.477)
    b.loft(yellow, [[roof + 0.644, plan(0.43, -0.334, 0.15, 0.12)], [roof + 0.93, plan(0.36, -0.29, 0.125, 0.09)]])
    b.loft(yellow, [[roof + 1.78, plan(0.222, -0.208, 0.184, 0.086)], [roof + 3.27, plan(0.119, -0.16, 0.16, 0.06)]])
    b.post(p.black, 0, roof + 3.41, 0, 0.135, 0.31)
    b.post(0xffe7bb, 0, roof + 3.457, 0, 0.141, 0.116)
    for s in sides:
        b.pipe(yellow, [s * 0.306, roof + 0.83, 0], [s * 0.242, roof + 1.997, 0], 0.106)
        b.pipe(yellow, [0, roof + 1.835, 0], [s * 0.87, roof + 2.18, 0], 0.078)
        b.post(p.steel, s * 0.86, roof + 1.8, 0, 0.033, 1.44)
        for h in [1.25, 1.82, 2.39]:
            b.pipe(p.white, [s * 0.28, roof + h - 0.201, 0], [s * 0.86, roof + h - 0.152, 0], 0.033)
            b.post(p.white if h == 1.82 else 0xb6222b, s * 0.86, roof + h, 0, 0.095, 0.315)
            for d in [-0.15, 0, 0.15]:
                b.post(p.black, s * 0.86, roof + h + d, 0, 0.122, 0.045)
    b.post(p.white, 0, roof + 0.372, 2.93, 0.19, 0.744)
    anchors.radar = K.dynamic(root, "radar", 0, roof + 0.74, 2.93)
    radar = shipyard(K, anchors.radar)
    radar.box(p.white, 0, 0.08, 0, 2.44, 0.16, 0.21)
    radar.box(p.trim, 0, 0.08, 0.109, 2.34, 0.079, 0.01)
    radar.finish()
    anchors.mast = K.anchor(root, "mast", 0, roof + 3.565, 0)

def thruster(K, root, b, anchors, e, end):
    pod = K.dynamic(root, js_text(end) + "Rudder", 0, -1.18, e * 15.59)
    screw = K.dynamic(pod, js_text(end) + "Propeller", 0, 0, e * 0.54)
    anchors.rudders.append(pod)
    anchors.propellers.append(screw)
    b.post(green, 0, -0.424, e * 15.59, 0.45, 0.4)
    leg = shipyard(K, pod)
    leg.post(p.steel, 0, 0.36, 0, 0.231, 0.76)
    leg.post(p.black, 0, 0, 0, 0.23, 0.834, along)
    leg.finish()
    prop = shipyard(K, screw)
    prop.post(p.brass, 0, 0, 0, 0.142, 0.31, along)
    for i in range(4):
        a = i * pi / 2
        prop.ball(p.brass, -0.346 * math.sin(a), 0.346 * math.cos(a), 0, 0.138, 0.294, 0.043, [0, e * 0.54, a, "ZXY"])
    prop.finish()

def finite(value=undefined, *_):
    if not is_finite(value):
        raise RangeError("Expected a finite ferry coordinate or control value")
    return value

def createDoubleEndedFerry(K, parent, opts=undefined):
    """setRamp(0) stows both ramps vertically. setRamp(1, 'bow' | 'stern')
    lowers just that ramp to deck level. All angles and fractions are absolute.
    """
    if opts is undefined:
        opts = Obj()
    if not truthy(opts) or not is_object(opts) or isinstance(opts, list):
        raise JsTypeError("Expected ferry options")
    name, variant, propellerSpin, rudder, ramp = fields(opts, name=undefined, variant="kucuksu", propellerSpin=0,
        rudder=0, ramp=0)
    if not same(variant, KUCUKSU.variant):
        raise RangeError("Unknown double-ended ferry variant")
    if name is not undefined and not isinstance(name, str):
        raise JsTypeError("Expected a ferry name")
    for k in ["x", "y", "z", "yaw"]:
        if at(opts, k) is not undefined:
            finite(opts[k])
    for_each([propellerSpin, rudder, ramp], finite)
    root = K.dynamic(None, uid("DoubleEndedFerry", name))
    b = shipyard(K, root)
    anchors = Obj(deck=K.anchor(root, "deck", 0, deck, 17.4), bridge=K.anchor(root, "bridge", 0, sun, 2.83),
        port=K.anchor(root, "port", -3.08, upper, 15.43), starboard=K.anchor(root, "starboard", 3.08, upper, 15.43),
        keel=K.anchor(root, "keel", 0, -KUCUKSU.draft, 0), seats=[], saloonSeats=[], propellers=[], rudders=[])
    hull(b)
    galleries(K, root, b)
    saloons(K, root, b, anchors)
    homePort(K, root)
    terraces(K, root, b, anchors)
    wheelhouse(K, root, b, anchors)
    rampEnamel = rampSkin(K)
    for e in [1, -1]:
        end = "bow" if e == 1 else "stern"
        anchors[end] = K.anchor(root, end, 0, deck, e * hinge)
        landing(K, root, b, anchors, e, end, rampEnamel)
        thruster(K, root, b, anchors, e, end)
    anchors.ramps = [anchors.bowRamp, anchors.sternRamp]
    b.finish()
    dressShuttle(K, root.getObjectByName(js_text(root.name) + ".plating"), oak, roof)
    K.bakeStaticGroup(root)
    def setPropellerSpin(rad, *_):
        anchors.propellers[0].rotation.z = finite(rad)
        anchors.propellers[1].rotation.z = -rad
    def setRudder(rad, *_):
        angle = clamp(finite(rad), -0.61, 0.61)
        anchors.rudders[0].rotation.y = -angle
        anchors.rudders[1].rotation.y = angle
    def setRadar(rad, *_):
        anchors.radar.rotation.y = finite(rad)
    def setRamp(fraction, end=undefined, *_):
        if end is undefined:
            end = "both"
        if not end in ("bow", "stern", "both",):
            raise RangeError("Unknown ramp end")
        angle = (1 - clamp(finite(fraction))) * pi / 2
        if end != "stern":
            anchors.bowRamp.rotation.x = -angle
        if end != "bow":
            anchors.sternRamp.rotation.x = angle
    api = Obj(setPropellerSpin=setPropellerSpin, setRudder=setRudder, setRadar=setRadar, setRamp=setRamp)
    api.setPropellerSpin(propellerSpin)
    api.setRudder(rudder)
    api.setRamp(ramp)
    if opts.bowRamp is not undefined:
        api.setRamp(opts.bowRamp, "bow")
    if opts.scanner is False:
        anchors.radar.visible = False
    assign(root.userData, Obj(anchors=anchors, api=api, info=KUCUKSU))
    seat(root, opts)
    if parent:
        parent.add(root)
    return root

