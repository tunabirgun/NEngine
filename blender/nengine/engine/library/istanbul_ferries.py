# SPDX-License-Identifier: MIT
# Translated from src/library/istanbul_ferries.js. Do not edit.
"""Istanbul passenger craft. The origin is amidships on the design waterline.
+Z forward, +X starboard, +Y up. Distances in metres, bearings in radians.
"""
import math
from ..js import (JsTypeError, Obj, RangeError, Regex, Uint8Array, assign, at, div, fields, fill, freeze_data, has_own,
    irange, iround, is_object, length as js_length, merge, pairs, power, rem, replace, reverse, splice, take, text,
    truthy, undefined)
from ..core.math import clamp, lerp, pi
from ..core import three as Three
from .common import expose, seat, uid
from .arch.geometry import (emit, loft, plate, profileX, ringAt, shell)
from .ferry_surfaces import deckFinish, dressSurface
from .ferry_emblem import crossedAnchors
from .streetscape.raster import Sheet
from .streetscape.brush_lettering import strokeCaps, strokeContours
from .istanbul_fittings import (bench, controls, courses, ensign, finite, finishes, landing, lifeRing, lightPair,
    propulsion, railing, sample, sides)

knot = div(1852, 3600)
# Şehir Hatları lists depth and freeboard. Estimate draft from their difference
# (summer load line for Paşabahçe). The taxi's 16 kn is a scene cruising setting.
ISTANBUL_FERRIES = freeze_data(Obj(pasabahce=freeze_data(Obj(label="Paşabahçe", year=1952, length=73.84, beam=13.17,
    draft=3.27 - 1.042, cruiseSpeed=18 * knot, deckHeight=1.042,
    source="https://sehirhatlari.istanbul/tr/gemiler/pasabahce-2110")), barisManco=freeze_data(Obj(label="Barış Manço",
    year=1973, length=64.4, beam=12.2, draft=3.27 - 1.327, cruiseSpeed=14 * knot, deckHeight=1.327,
    source="https://sehirhatlari.istanbul/tr/gemiler/ms-baris-manco-eski-adi-inciburnu-131")),
    denizTaksi=freeze_data(Obj(label="Deniz Taksi", length=11, beam=3.75, draft=0.75, cruiseSpeed=16 * knot,
    deckHeight=0.515, source="https://mercanyachting.com.tr/en/products-detail/sea-taxi-35/"))))

# Full shoulders, a rounded counter and long, fine entrance. Normalised
# stations run from -1 at the stern to +1 at the stem.
def plan(t=undefined, *_):
    if t < -0.52:
        return math.sqrt(max(0.0004, 1 - power((-t - 0.52) / 0.48, 3.5)))
    return max(0.012, 1 - power(clamp((t - 0.35) / 0.65), 2.35))

stations = sample(64, lambda u, *_: -math.cos(pi * u))

def rise(t, *_):
    # Level under everything that stands on it; only the forecastle sheers up.
    return 0.64 * clamp((t - 0.8) / 0.2) ** 2

# Paint the vessel's name in the local signwriter's capitals. One small
# deterministic sheet serves both curved quarters and the landing lintels.
def lettering(opts=undefined, *_):
    K, g, spec, taxi, H, U, width, m, anchors = opts.K, opts.g, opts.spec, opts.taxi, opts.H, opts.U, opts.width, opts.m, opts.anchors
    line = strokeCaps(replace(spec.label, Regex("i", "g"), "İ").upper(), Obj(cap=0.447, hand="wide", dance=0, s=0.156))
    sheet = Sheet(line.width + 0.18, 0.684, 148)
    fill(sheet.each(lambda *_: [247, 244, 233]), strokeContours(line, 0.09, 0.53), "#1B2529")
    map = Three.DataTexture(Uint8Array(sheet.data.buffer), sheet.W, sheet.H)
    assign(map, Obj(colorSpace=Three.SRGBColorSpace, magFilter=Three.LinearFilter,
        minFilter=Three.LinearMipmapLinearFilter, generateMipmaps=True, anisotropy=4, needsUpdate=True))
    paint = K.mat("#FFFFFF", m.ivory.roughness, m.ivory.metalness, Obj(name="ferry.lettering", map=map, unique=True))
    centre = -1.62 if taxi else H * 0.857
    length = 1.815 if taxi else sheet.w * 1.02
    height = 0.318 if taxi else 0.695
    def base(z, *_):
        return 0.764 if taxi else U + 0.19 + rise(div(z, 0.996 * H))
    for sign in sides:
        def face(offset, *_, sign=sign):
            def fn(u=undefined, v=undefined, *_):
                z = centre + (u - 0.5) * length
                y = base(z) + v * height
                x = lerp(1.389, 1.435, (y - 0.49) / 0.702) * (1 - 0.415 * ((z + 3.85)
                    / 7.98) ** 4) if taxi else width(div(z, (0.994 + 0.004 * v) * H))
                return [sign * (x + offset), y, z]
            return fn
        panel = emit(K, g, paint, shell(14, 1, face(-0.029), face(0.016)), Obj(name="vesselName"))
        src = panel.geometry.attributes
        position, uv = src.position, src.uv
        for i in irange(position.count):
            z = position.getZ(i)
            uv.setXY(i, 0.5 - div(sign * (z - centre), length), 1 - (position.getY(i) - base(z)) / height)
        if not taxi:
            step = anchors.starboardLanding if sign > 0 else anchors.portLanding
            board = K.box(g, paint, sign * (spec.beam / 2 - 0.213), U - 0.281, step.position.z, 0.075, 0.314, 2.261)
            board.name = "landingName"
            src_2 = board.geometry.attributes
            uv_2, position_2 = src_2.uv, src_2.position
            for i in irange(position_2.count):
                uv_2.setXY(i, 0.5 - sign * position_2.getZ(i) / 2.261, 0.5 - position_2.getY(i) / 0.314)

def displacementHull(c):
    K, g, m, H, R, D, U, spec, classic, width = c.K, c.g, c.m, c.H, c.R, c.D, c.U, c.spec, c.classic, c.width
    d = spec.draft
    def bilge(k, taper):
        return lambda t=undefined, *_: width(t) * (k - taper * abs(t) ** 3)
    courses(c, [[None, None, -d, -0.62 * H, 0.75 * H, bilge(0.32, 0.29)], ["keel", m.oxide, -0.963 * d, -0.66 * H,
        0.84 * H, bilge(0.63, 0.58)], ["garboard", m.oxide, -0.82 * d, -0.706 * H, 0.888 * H, bilge(0.84, 0.68)],
        ["bilge", m.oxide, -0.52 * d, -0.76 * H, 0.916 * H, bilge(0.952, 0.62)], ["run", m.oxide, -0.18 * d, -0.846 * H,
        0.932 * H, bilge(0.985, 0.44)], ["bottom", m.oxide, -0.06, -0.912 * H, 0.94 * H, bilge(0.991, 0.26)],
        ["bootTop", m.green, 0.19, -0.951 * H, 0.944 * H, bilge(0.996, 0.14)], ["topsides", m.black, D - 0.08, -H,
        0.955 * H, width], ["mainDeck", m.deck, D, -H, 0.955 * H, width]], stations)

    # The lower gallery blends into the forecastle in a curved cutaway.
    def apron(start, end=undefined, y=undefined):
        def fn(u, *_):
            t = lerp(start, 1, u)
            return [width(t), y + rise(t), t * H * end]
        half = sample(24, fn)
        return [*half, *[[-x, h, z] for x, h, z, *_ in reverse(half[:])]]
    emit(K, g, m.ivory, loft([apron(0.603, 0.955, D - 0.67), apron(0.664, 0.957, D + 0.05), apron(0.719, 0.967,
        D + 0.68), apron(0.733, 0.978, U - 0.72), apron(0.722, 0.984, U - 0.41), apron(0.684, 0.987, U - 0.21)]),
        Obj(name="forecastle"))
    courses(c, [[None, None, lambda t=undefined, *_: U - 0.22 + rise(t), -H * 0.992, H * 0.987, width],
        ["promenadeFascia", m.ivory, lambda t=undefined, *_: U - 0.094 + rise(t), -H * 0.992, H * 0.988, width],
        ["sheerStripe", m.ochre, lambda t=undefined, *_: U - 0.012 + rise(t), -H * 0.992, H * 0.989, width],
        ["promenade", m.deck, lambda t=undefined, *_: U + rise(t), -H * 0.992, H * 0.989, lambda t=undefined,
        *_: width(t) * 0.986]], stations)
    emit(K, g, m.ivory, loft([apron(0.733, 0.989, U - 0.015), apron(0.757, 0.994, U + 0.19), apron(0.777, 0.998,
        U + 0.81), apron(0.792, 1, U + 1.03)]), Obj(name="bowBulwark"))
    K.cylOn(g, m.rail, 0, U + 1.398, H * 0.959, 0.098, 0.728, 10)
    K.cyl(g, m.steel, 0, U + 2.134, H * 0.959, 0.289, 0.34, 16).rotation.x = pi / 2
    K.cyl(g, m.light, 0, U + 2.134, H * 0.959 + 0.167, 0.24, 0.037, 16).rotation.x = pi / 2

    for sign in sides:
        # Sacrificial belting, with moulded rubber ribs standing proud of the hull.
        def rib(height, thickness):
            def fn(u, *_):
                t = lerp(-0.994, 0.788, u)
                return [sign * (width(t) + 0.092), D + height + 0.13 * max(t, 0) ** 3, H * t * (0.955 if t > 0 else 1)]
            run = sample(48, fn)
            K.pipe(g, m.rubber, run, thickness, 8, False, 68).name = "rubStrake"
        rib(-0.241, 0.128)
        for y in [-0.421, -0.072]:
            rib(y, 0.073)

        # Portholes, hawse and stockless anchor on the local tangent of the bow.
        for t in [0.759, 0.802, 0.845, 0.888, 0.925]:
            hawse = t > 0.91
            yaw = math.atan2(sign, div(width(t - 0.001) - width(t + 0.001), 0.00194 * H))
            mount = K.anchor(g, "hawse" if hawse else "porthole", sign * width(t),
                U - (1.56 if hawse else 0.74) + rise(t), H * t * (0.973 if hawse else 0.981))
            mount.rotation.y = yaw
            r = 0.39 if hawse else 0.174
            K.cyl(mount, m.black, 0, 0, 0.004, r, 0.127, 16).rotation.x = pi / 2
            K.ring(mount, m.black if hawse else m.bronze, 0, 0, 0.065, r, 0.029, 16, 6).rotation.x = 0
            if hawse:
                K.rod(mount, m.black, [0, 0, 0.01], [0, -0.78, 0.3], 0.112)
                for k in sides:
                    K.rod(mount, m.black, [0, -0.78, 0.3], [k * 0.45, -0.52, 0.29], 0.135)
                    K.cyl(mount, m.black, k * 0.45, -0.4, 0.29, 0.21, 0.47, 4, 0.025).name = "fluke"
        # Paired line-handling bitts on the bow and counter.
        for x, y, z in [[1.42, U, 0.703 * H], [2.4, D, -0.921 * H]]:
            K.box(g, m.black, sign * x, y + 0.045, z, 0.53, 0.1, 1.13)
            for end in sides:
                K.cylOn(g, m.black, sign * x, y + 0.084, z + end * 0.314, 0.151, 0.42, 12)
                K.cyl(g, m.black, sign * x, y + 0.51, z + end * 0.314, 0.212, 0.075, 12)
    roofEnd = 0.812 if classic else 0.669
    def topWidth(t, *_):
        return (R - 0.319) * (plan(t) if t < 0 else plan(t * roofEnd))
    courses(c, [[None, None, c.T - 0.196, -0.99 * H, roofEnd * H, topWidth], ["galleryCanopy", m.ivory, c.T - 0.041,
        -0.99 * H, roofEnd * H, topWidth], ["sunDeck", m.deck, c.T, -0.988 * H, (roofEnd - 0.004) * H,
        lambda t=undefined, *_: topWidth(t) * 0.992]], stations)

# The first swatch stays plain for the ports and companionway. The long
# saloon windows share a continuous sky reflection over the drawn curtains.
def saloonGlass(K, glass, bays):
    sheet = Sheet(bays + 1, 1, 64)
    def fn(u=undefined, v=undefined, *_):
        if u < 1:
            return [39, 66, 83]
        i = math.floor(u)
        f = u - i
        light = 9 * math.sin(i * 2.14) + 5 * math.sin(0.69 * u)
        reflection = 13 * v + (18 if v > 0.48 + 0.12 * math.sin(2.2 * u) else 0)
        brightness = light + reflection
        draw = at([0, 0.18, 0, 0.11, 0.29, 0, 0.13], rem(i, 7))
        edge = min(f, 1 - f)
        if draw and edge < 0.08 + draw * (1 - 0.55 * math.sin(v * math.pi)) and v < 0.76:
            linen = 109 + 16 * math.cos(84 * edge) + brightness
            return [linen, linen + 4, linen - 2]
        return [27 + brightness, 52 + brightness, 67 + brightness, 0.175 + 0.139 * v]
    sheet.each(fn)
    map = Three.DataTexture(Uint8Array(sheet.data.buffer), sheet.W, sheet.H)
    assign(map, Obj(colorSpace=Three.SRGBColorSpace, generateMipmaps=True, anisotropy=8,
        minFilter=Three.LinearMipmapLinearFilter, magFilter=Three.LinearFilter, needsUpdate=True))
    map.repeat.x = div(1, sheet.w)
    return K.mat("#FFFFFF", glass.roughness, glass.metalness, Obj(name=glass.name, map=map, unique=True,
        transparent=True, depthWrite=False))

# Transverse banks on timber plinths, separated by a central passage.
# Leave both vestibules and the cross-aisle in the middle of the room clear.
# The companion floor frames let each passenger follow the roll of the hull.
def furnishSaloon(opts, y, height, half, aft, fore, corner, count):
    K, g, m, anchors, classic = opts.K, opts.g, opts.m, opts.anchors, opts.classic
    pitch = div(fore - aft - 2 * corner, count)
    mid = (aft + fore) / 2
    columns = 4 if half > 4.9 else 3
    span = columns * 0.583
    run = fore - aft - 2 * corner
    cover = m.green if classic else m.oxide
    for side in sides:
        x = side * (half - 0.219 - span / 2)
        # Continuous joinery and battens, with narrow frosted ceiling lights.
        K.box(g, m.wood, side * (half - 0.126), y + 0.764, mid, 0.119, 0.112, run + 0.051).name = "innerSill"
        K.box(g, m.rail, x, y + height - 0.061, mid, 0.24, 0.136, run + 0.045).name = "lightingTrunk"
        for j in irange(1, count, 3):
            K.cylOn(g, m.steel, x, y + height - 0.013, aft + corner + j * pitch, 0.033, 0.076, 8).name = "trunkHanger"
        for end in sides:
            K.box(g, m.rail, side * (half - 0.219 - span * 0.25), y + height - 0.062, mid + end * (run / 2 - 0.127),
                span / 2 + 0.377, 0.104, 0.079).name = "lightingBracket"
        for j in irange(count):
            z = aft + corner + (j + 0.5) * pitch
            if j % 2 == 0:
                K.box(g, m.light, x, y + height - 0.142, z, 0.129, 0.043, pitch * 0.86).name = "saloonLight"
            if j == math.floor(count / 2) or pitch < 0.9 and j % 4 == 3:
                continue
            sign = 1 if j < count / 2 else -1
            # Upholstery sits on the frame, which is supported at both ends.
            for e in sides:
                K.box(g, m.steel, x + e * (span / 2 - 0.16), y + 0.18, z, 0.075, 0.369, 0.337).name = "benchPedestal"
            K.box(g, m.wood, x, y + 0.362, z, span, 0.09, 0.455).name = "benchFrame"
            K.box(g, cover, x, y + 0.422, z, span - 0.02, 0.056, 0.442).name = "benchCushion"
            back = z - 0.238 * sign
            K.box(g, m.wood, x, y + 0.684, back, span, 0.656, 0.072).name = "seatBack"
            K.box(g, cover, x, y + 0.725, back + 0.055 * sign, span - 0.047, 0.47, 0.056).name = "backPad"
            K.box(g, m.wood, x, y + 1.012, back, span + 0.012, 0.05, 0.099).name = "handRail"
            for col in range(columns):
                px = side * (half - 0.219 - (col + 0.5) * 0.583)
                frame = K.anchor(g, "saloonSeat." + text(js_length(anchors.saloonSeats)), px, y, z)
                frame.rotation.y = 0 if sign > 0 else pi
                frame.userData.window = col == 0
                frame.userData.seatY = 0.45
                anchors.saloonSeats.append(frame)
        for j in irange(2, count - 1, 5):
            K.cylOn(g, m.steel, side * (half - span - 0.42), y, aft + corner + j * pitch, 0.038, height + 0.012,
                8).name = "grabPost"
    # A low central locker on the wide deck, with space to walk either side.
    if half > 4.9:
        K.box(g, m.wood, 0, y + 0.52, mid, 1.47, 1.042, run * 0.38).name = "buffet"
        K.box(g, m.rail, 0, y + 1.067, mid, 1.593, 0.071, run * 0.38 + 0.08).name = "counter"
        for sign in sides:
            K.box(g, m.wood, 0, y + height * 0.5, mid + sign * run * 0.18, 0.134, height + 0.011,
                0.134).name = "casingPost"

# Glazing sits between continuous coamings and lintels. The wraparound helm
# uses raked forward panes and narrower corners than the passenger saloons.
def cabin(c, y, height, half, aft, fore, count=undefined, helm=False):
    K, g, m, classic, U = c.K, c.g, c.m, c.classic, c.U
    sill = 1.038 if helm else 0.827
    header = height - (0.438 if helm else 0.558)
    corner = min(half * 0.24, (fore - aft) * 0.152, 1.24)
    def outline(h, extra=undefined):
        if extra is undefined:
            extra = 0
        x = half + extra
        back = aft - extra
        front = fore + extra + (0.14 * clamp(h - sill, 0, header - sill) if helm else 0)
        side = [[x - corner, back], [x, back + corner], [x, front - corner], [x - corner * 0.29, front - 0.29 * corner],
            [x - corner, front]]
        return [[w, y + h, z] for w, z, *_ in [*side, *[[-w, z] for w, z, *_ in reverse(side[:])]]]
    saloon = not classic and not helm and y == U
    pitch = div(fore - aft - 2 * corner, count)
    for h0, h1, material, extra, name in [[0, sill, m.ivory, 0, "coaming"], [sill, header, m.glass, -0.024,
            "wheelhouseWindows" if helm else "saloonWindows"], [header, height - 0.14 if helm and not classic
            else height, m.ivory, 0, "lintel"], [sill - 0.054, sill + 0.016, m.wood if helm else m.rail, 0.035,
            "windowSill"]]:
        # A closed wall section has two narrow returns. A capped solid across
        # the whole beam would cut through everyone at sill height.
        inner = extra - (0.016 if material == m.glass else 0.106)
        outer = [outline(h0, extra), outline(h1, extra)]
        skin = loft([*outer, outline(h1, inner), outline(h0, inner)], Obj(loop=True))
        part = emit(K, g, material, skin, Obj(name=name, crease=0.22))
        if material == m.glass:
            src = part.geometry.attributes
            position, normal, uv = src.position, src.normal, src.uv
            for k in irange(position.count):
                side = not helm and abs(normal.getX(k)) > 0.99
                # Inner and outer faces of each pane see the very same curtain.
                dz = position.getZ(k) - aft - corner
                u = div((dz + extra) * (fore - aft - 2 * corner), pitch * (fore - aft - 2 * corner + 2 * extra))
                v = div(position.getY(k) - y - sill, header - sill)
                uv.setXY(k, 1 + (u if position.getX(k) > 0 else count - u) if side else 1.5, v)
    if not helm:
        furnishSaloon(c, y, height, half, aft, fore, corner, count)
    else:
        consoleZ = fore - 0.548
        K.box(g, m.wood, 0, y + 0.475, consoleZ, half * 1.42, 0.95, 0.616).name = "chartConsole"
        K.box(g, m.black, 0, y + 0.962, consoleZ, half * 1.47, 0.08, 0.734)
        for x in [-1.77, -0.53, 1.885]:
            K.box(g, m.black, x, y + 1.18, consoleZ, 0.606, 0.453, 0.107).rotation.x = 0.219
            K.box(g, m.green, x, y + 1.18, consoleZ - 0.058, 0.536, 0.379, 0.017).rotation.x = 0.219
            K.box(g, m.steel, x, y + 1.012, consoleZ - 0.23, 0.379, 0.04, 0.172)
        K.cylOn(g, m.rail, 0, y + 0.976, consoleZ - 0.13, 0.12, 0.315, 14)
        K.ring(g, m.wood, 0, y + 1.266, consoleZ - 0.16, 0.229, 0.034, 18, 6)
        K.rod(g, m.steel, [-0.213, y + 1.266, consoleZ - 0.16], [0.213, y + 1.266, consoleZ - 0.16], 0.021)
        for s in sides:
            K.box(g, m.wood, s * (half - 0.53), y + 0.401, aft + 1.55, 0.62, 0.81, 0.764)
            K.box(g, m.oxide, s * (half - 0.53), y + 0.807, aft + 1.55, 0.619, 0.122, 0.774)
            K.rod(g, m.rail, [s * (half - 0.433), y + 1.07, fore - 1.4], [s * (half - 0.433), y + height - 0.05,
                fore - 1.4], 0.033)
    if saloon:
        span = count * pitch
        z = (aft + fore) / 2
        for s_2 in sides:
            def strip(mat, h, offset, thickness=undefined, depth=undefined, name=undefined, *_):
                K.box(g, mat, s_2 * (half + offset), y + h, z, depth, thickness, span).name = name
            strip(m.ochre, height - 0.103, 0.044, 0.09, 0.101, "saloonBrow")
            strip(m.steel, header + 0.031, 0.036, 0.073, 0.09, "dripRail")
            strip(m.rail, header - 0.268, 0.006, 0.047, 0.083, "transom")
            strip(m.steel, 0.145, 0.017, 0.083, 0.06, "toeRail")
            for k in irange(0, count, last=True):
                u = aft + corner + k * pitch
                K.box(g, m.black, s_2 * (half + 0.009), y + (sill + header) / 2, u, 0.088, header - sill,
                    0.263).name = "windowRebate"
    lower = outline(sill)
    upper = outline(header)
    for i in range(len(lower)):
        j = rem(i + 1, len(lower))
        n = count if i == 1 or i == 7 else math.ceil((half - corner) * 1.65) if i == 4 or i == 9 else 1
        for k_2 in irange(n):
            def point(ring, *_):
                return [lerp(a, ring[j][axis], div(k_2, n)) for axis, a in enumerate(ring[i])]
            a = point(lower)
            b = point(upper)
            w = 0.122 if helm else 0.209
            mullion = K.box(g, m.ivory, a[0], (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, w, math.hypot(b[2] - a[2],
                header - sill) + 0.022, w)
            mullion.rotation.x = math.atan2(b[2] - a[2], header - sill)
            mullion.name = "mullion"
    if helm:
        if not classic:
            emit(K, g, m.ochre, loft([outline(height - 0.14, 0.254), outline(height - 0.06, 0.28)]),
                Obj(name="visorRim"))
        visor = emit(K, g, m.deck, loft([outline(height - (0.14 if classic else 0.06), 0.254 if classic else 0.28),
            outline(height + 0.005, 0.281)]), Obj(name="visor"))
        dressSurface(visor, True, (aft + fore) / 2)
        for k in [-1, 0, 1]:
            w = (half - corner) * 0.61 * k
            K.rod(g, m.black, [w - 0.18, y + sill, fore + 0.026], [w + 0.19, y + header - 0.15, fore + 0.22], 0.023)

def galleries(c, *_):
    K, g, m, H, R, D, U, T, classic, width = c.K, c.g, c.m, c.H, c.R, c.D, c.U, c.T, c.classic, c.width
    gate = (0.057 if classic else -0.304) * H
    gap = 4.6 if classic else 4.1
    coreAft = (-0.072 if classic else -0.756) * H
    coreFore = (0.495 if classic else 0.107) * H
    outer = R - 0.334
    bays = 17 if classic else 23
    m.glass = saloonGlass(K, m.glass, max(bays, math.ceil(1.44 * H / 1.25)))
    cabin(c, U, T - U - 0.19, outer, coreAft, coreFore, bays)
    # Recessed saloons leave a walkable outside promenade and a clear
    # transverse passage at the boarding gates.
    for a, b in [[-0.794 * H, gate - gap / 2 - 0.24], [gate + gap / 2 + 0.24, 0.62 * H]]:
        cabin(c, D, U - D - 0.16, R - 2.259, a, b, iround((b - a) / 1.25))
    if classic:
        cabin(c, U, T - U - 0.19, R - 2.587, -0.834 * H, coreAft + 0.014, 20)
    else:
        cabin(c, U, T - U - 0.19, R - 2.113, coreFore - 0.02, 0.636 * H, 13)
    # The open stern gallery has a sheltered seating strip. Two glazed
    # doors and the hose lockers return onto the aft ends of both saloons.
    if not classic:
        aftGallery(c, coreAft)
    landingX = R - 0.295
    for sign in sides:
        landing(c, sign, landingX, D, gate, gap)
        for end in sides:
            z_2 = gate + end * (gap / 2 + 0.14)
            K.box(g, m.ivory, sign * (landingX - 0.243), (D + U - 0.207) / 2, z_2, 0.36, U - D - 0.207, 0.275)
        # Flared bottom knees and radiused inner corners around the gallery openings.
        for z_3, y, h in [[gate - gap / 2, D, U - D - 0.21], [coreAft + 0.24, U, T - U - 0.177]]:
            edge = [[0, 0], [-2.716, 0], [-0.936, 0.668], [-0.559, 0.907], [-0.384, 1.14], [-0.346, h - 0.508], [-0.405,
                h - 0.321], [-0.544, h - 0.172], [-0.73, h - 0.102], [-1.49, h - 0.065], [-1.73, h], [0, h]]
            emit(K, g, m.ivory, profileX([[z_3 + u, y + v] for u, v in edge], 0.114, sign * (width(div(z_3,
                H)) - 0.146)), Obj(name="galleryKnee"))
        for a_2, b_2, y_2, scale in [[-0.9974 * H, gate - gap / 2, D, 1], [gate + gap / 2, 0.71 * H, D, 1],
                [-0.9974 * H, coreAft, U, 0.992], [coreFore, 0.757 * H, U, 0.989]]:
            count = math.ceil((b_2 - a_2) / 1.61)
            def edge_2(z, *_):
                t = div(z, H)
                return [sign * (width(t) - 0.083), y_2 if y_2 == D else y_2 + rise(t), z * scale]
            line = sample(count, lambda u, *_: edge_2(lerp(a_2, b_2, u)))
            # Shorter intervals around the tight stern radius.
            if a_2 < -0.98 * H:
                splice(line, 1, 0, edge_2(a_2 + 0.11), edge_2(a_2 + 0.42), edge_2(a_2 + 0.86))
                line.insert(0, [0, y_2, scale * (-H + 0.049)])
            railing(c, line)
            for i in range(1, count, 3):
                x, base, z_2 = take(edge_2(lerp(a_2, b_2, div(i, count))), 3)
                top = U - 0.19 + rise(div(z_2, H)) if y_2 == D else T - 0.17
                if y_2 == U and z_2 > H * (0.802 if classic else 0.66):
                    continue
                K.cylOn(g, m.rail, x, base, z_2, 0.055, top - base, 9).name = "galleryStanchion"
                for dir in sides:
                    K.rod(g, m.rail, [x, top - 0.48, z_2], [x, top, z_2 + dir * 0.43], 0.033, 7)
            n = 2 if y_2 == D else iround((b_2 - a_2) / 1.99)
            for i in range(n):
                x, h, z_2 = take(edge_2(lerp(max(a_2, -0.893 * H), b_2, div(i + 0.5, n))), 3)
                slope = (width(div(z_2 - 0.05, H)) - width(div(z_2 + 0.05, H))) / 0.1
                lifeRing(c, x + sign * 0.073, h + 0.638, z_2, math.atan2(sign, slope))
        z_2 = -0.694 * H
        while z_2 < 0.509 * H:
            if abs(z_2 - gate) > gap / 2 + 1.81:
                bench(c, sign * (R - 1.918), D, z_2, sign)
            if z_2 < coreAft - 1.52 or z_2 > coreFore + 1.52:
                bench(c, sign * (R - 1.716), U, z_2, sign)
            z_2 += 3.37
    # The central casing has a different profile on the two boats.
    length = 10.34 if classic else 3.31
    z = gate + gap / 2 + length / 2 + 0.36
    for sign_2 in sides:
        x = sign_2 * (outer - 0.465)
        K.box(g, m.ivory, x, (D + U - 0.21) / 2, z, 0.458, U - D - 0.21, length)
        i = 0
        while i < (5 if classic else 2):
            K.cyl(g, m.glass, x + 0.23 * sign_2, U - 0.745, z - length / 2 + 0.78 + i * 2.1, 0.136, 0.044,
                14).rotation.z = pi / 2
            i += 1

# Aft arrangement from the passenger photo of Barış Manço, 2020.
# https://commons.wikimedia.org/wiki/File:Barış_Manço_vapuru_(2020).jpg
def aftGallery(opts, upperAft):
    K, g, m, H, D, U, T, width = opts.K, opts.g, opts.m, opts.H, opts.D, opts.U, opts.T, opts.width
    for floor, ceiling, z in [[D, U, -0.794 * H], [U, T, upperAft]]:
        for sign in sides:
            x = sign * 0.63
            K.box(g, m.wood, x, floor + 1.014, z - 0.081, 1.185, 2.028, 0.106).name = "saloonDoor"
            K.box(g, m.black, x, floor + 1.359, z - 0.144, 0.926, 0.932, 0.044)
            K.box(g, m.steel, sign * 0.201, floor + 0.97, z - 0.187, 0.054, 0.346, 0.064)
            cx = sign * 2.44
            K.box(g, m.oxide, cx, floor + 1.47, z - 0.095, 0.722, 0.79, 0.286).name = "fireLocker"
            K.box(g, m.vermilion, cx, floor + 1.47, z - 0.249, 0.695, 0.759, 0.04)
            K.box(g, m.rail, cx + 0.086, floor + 1.45, z - 0.279, 0.053, 0.377, 0.023)
            for p in [0, 1]:
                K.box(g, m.rail, cx - 0.001 + p * 0.016, floor + 1.626 - p * 0.156, z - 0.28, 0.207 - 0.04 * p, 0.05,
                    0.02)
            # Timber bench across the aft bulkhead, outside the doors.
            if floor == U:
                seat = K.anchor(g, "counterSeat", sign * 4.014, U, z - 0.437)
                seat.rotation.y = pi
                for j in [-0.731, 0.731]:
                    K.box(seat, m.rail, j, 0.212, 0, 0.071, 0.426, 0.396)
                    K.box(seat, m.rail, j, 0.647, -0.258, 0.063, 0.61, 0.071)
                for j in range(4):
                    K.box(seat, m.wood, 0, 0.424, (j - 1.5) * 0.126, 1.967, 0.057, 0.117)
                    if j < 3:
                        K.box(seat, m.wood, 0, 0.576 + j * 0.146, -0.222, 1.96, 0.142, 0.076)
        for i in range(-2, 2 + 1):
            px = i * 1.49
            K.box(g, m.rail, px, ceiling - 0.206, z - 2.26, 0.214, 0.115, 1.96)
            K.box(g, m.light, px, ceiling - 0.267, z - 2.26, 0.139, 0.023, 1.832).name = "galleryStrip"
        for side in sides:
            px = side * 3.18
            K.cylOn(g, m.rail, px, floor, z - 2.4, 0.051, ceiling - floor - 0.169, 9)
            K.rod(g, m.rail, [px, ceiling - 0.68, z - 2.4], [px, ceiling - 0.164, z - 1.887], 0.045, 7)
    # Drip channel and safety pickets around the stern counter.
    for side in sides:
        for j in range(39):
            t = -0.994 + 0.236 * j / 38
            x = side * (width(t) - 0.083)
            K.cylOn(g, m.rail, x, U, t * H * 0.992, 0.015, 1.012, 6)

def funnel(opts, *_):
    K, g, m, classic, H, T, anchors = opts.K, opts.g, opts.m, opts.classic, opts.H, opts.T, opts.anchors
    z = H * (0.164 if classic else -0.035)
    stack = K.anchor(g, text(g.name) + ".uptake", 0, T, z)
    top = 4.65 if classic else 5.22
    def section(h, lip=undefined, *_):
        if lip is undefined:
            lip = 0
        f = h / top
        a = (1.47 if classic else 1.24) - 0.213 * f + lip
        return [[x, y + p * f * 0.127, p * 1.51 - f * (0.68 if classic else 0.36)] for x, y, p, *_ in ringAt(h, 32, a)]
    bands = [[0.1, m.black], [0.496, m.ochre], [0.91, m.ivory], [0.951, m.ochre], [1, m.black]] if classic else [[0.19,
        m.black], [0.39, m.ochre], [0.819, m.ivory], [0.87, m.ochre], [1, m.black]]
    bottom = 0
    for end, color, *_ in bands:
        material = color
        emblem = color == m.ivory
        if emblem:
            face = Sheet(4, 2.3, 144)
            face.each(lambda *_: [247, 244, 233])
            crossedAnchors(face, 2, 1.15, 1.934)
            map = Three.DataTexture(Uint8Array(face.data.buffer), face.W, face.H)
            assign(map, Obj(colorSpace=Three.SRGBColorSpace, magFilter=Three.LinearFilter,
                minFilter=Three.LinearMipmapLinearFilter, generateMipmaps=True, anisotropy=8, needsUpdate=True))
            material = K.mat("#FFFFFF", color.roughness, color.metalness, Obj(name="ferry.crossedAnchors", map=map,
                unique=True))
        # Paint the mantle itself so the mark follows both the rake and taper
        # of the stack, with no separate coplanar badge to shimmer.
        part = emit(K, stack, material, loft([section(bottom), section(top * end)]), Obj(name="funnel"))
        if emblem:
            src = part.geometry.attributes
            position, uv = src.position, src.uv
            for i in irange(position.count):
                high = position.getY(i) >= (bottom + top * end) * 0.5
                f = end if high else bottom / top
                along = position.getZ(i) + f * (0.68 if classic else 0.36)
                uv.setXY(i, 0.5 + along / 4, 0 if high else 1)
        bottom = top * end
    emit(K, stack, m.black, loft([section(top - 0.116, 0.058), section(top + 0.03, 0.067)]), Obj(name="stackCap"))
    anchors.funnel = K.anchor(stack, text(g.name) + ".exhaust", 0, top + 0.05, -0.68 if classic else -0.36)
    for sign in sides:
        for offset in [3.04, 5.07]:
            x = sign * 1.21
            base = z - offset
            K.cylOn(g, m.ochre, x, T, base, 0.32, 1.74, 14)
            K.cylOn(g, m.ochre, x, T + 1.47, base, 0.34, 0.35, 14, 0.468)
            K.cylOn(g, m.ochre, x, T + 1.82, base, 0.468, 0.375, 14)
            K.cylOn(g, m.black, x, T + 2.191, base, 0.433, 0.147, 14)
            K.cylOn(g, m.ochre, x, T + 2.323, base, 0.508, 0.103, 14, 0.482).name = "ventilator"

def mast(c, base, z, height, main):
    K, g, m, H, R, T, anchors, classic = c.K, c.g, c.m, c.H, c.R, c.T, c.anchors, c.classic
    top = base + height
    r = 0.203 if main else 0.096
    K.cylOn(g, m.ochre, 0, base, z, r, height, 14, 0.048).name = "mainmast" if main else "foremast"
    K.cylOn(g, m.ochre, 0, base, z, r * 2.24, 0.89, 14, r * 0.92)
    spread = 2.44 if main else 1.19
    K.rod(g, m.ochre, [-spread, top - 2.82, z], [spread, top - 2.82, z], 0.047)
    for sign in sides:
        yard = [sign * spread, top - 2.82, z]
        K.rod(g, m.black, [0, top - 0.11, z], yard, 0.019, 6)
        K.rod(g, m.black, yard, [sign * (R - 1), T, z - (4 if main else 1.8)], 0.016, 6)
        K.rod(g, m.black, [0, top - 0.39, z], [sign * (R - 1.46), T, z + (3.51 if main else 1.04)], 0.014, 6)
    K.cylOn(g, m.black, 0, top - 0.13, z, 0.127, 0.135, 10)
    K.egg(g, m.light, 0, top + 0.076, z, 0.084, 0.119, 0.084, 10)
    if main:
        anchors.mast = K.anchor(g, text(g.name) + ".masthead", 0, top, z)
        if classic:
            K.cylOn(g, m.ochre, 0, top - 6.17, z, 0.59, 1.361, 16, 0.793)
        for h in [1.48, 3.63]:
            K.rod(g, m.ochre, [0, base + h - 0.77, z], [0, base + h, z + 1.34], 0.083)
            K.box(g, m.ochre, 0, base + h, z + 0.79, 0.52, 0.13, 1.63)
            K.cylOn(g, m.rail, 0, base + h, z + 1.249, 0.215, 0.39, 12)
            # The upper scanner rotates. The lower fixed array faces forward.
            if h > 2:
                anchors.radar = K.dynamic(g, text(g.name) + ".scanner", 0, base + h + 0.427, z + 1.249)
                K.box(anchors.radar, m.rail, 0, 0, 0, 2.124, 0.114, 0.202).name = "radar"
            else:
                K.box(g, m.rail, 0, base + h + 0.427, z + 1.249, 1.692, 0.125, 0.212)
    else:
        K.rod(g, m.black, [0, top, z], [0, c.U + 1.63, H * 0.959], 0.019, 7)
        K.rod(g, m.black, [0, top, z], [0, anchors.mast.position.y - 3.84, anchors.mast.position.z], 0.016, 6)

def davits(opts, sign):
    K, g, m, H, R, T, U, classic = opts.K, opts.g, opts.m, opts.H, opts.R, opts.T, opts.U, opts.classic
    x = sign * (R - (1.986 if classic else 1.116))
    y = U + 0.87 if classic else T + 0.84
    z = (0.59 if classic else -0.119) * H
    boat = K.anchor(g, "tender", x, y, z)
    for end in sides:
        u = end * 1.469
        K.pipe(boat, m.rail, [[-sign * 0.967, -0.88, u], [-sign * 0.967, 1.035, u], [-sign * 0.69, 1.535, u], [0, 1.708,
            u]], 0.061)
        K.rod(boat, m.black, [0, 1.708, u], [0, 0.32, u], 0.02)
    def row(y=undefined, a=undefined, b=undefined, *_):
        return [[x * a, h + 0.114 * z ** 2, z * b] for x, h, z, *_ in ringAt(y, 18, 1)]
    emit(K, boat, m.ivory, loft([row(-0.42, 0.19, 1.6), row(-0.25, 0.51, 1.99), row(0.138, 0.727, 2.342)]),
        Obj(name="tenderHull"))
    emit(K, boat, m.rail if classic else m.vermilion, loft([row(0.133, 0.734, 2.35), row(0.346, 0.64, 2.24), row(0.44,
        0.288, 1.95)]), Obj(name="tenderCover"))

# Shallow camber for drainage, with the gallery framing set in from the
# eaves. The crown clears the two forward ventilator heads.
def passengerCanopy(opts):
    K, g, m, H, R, T = opts.K, opts.g, opts.m, opts.H, opts.R, opts.T
    centre = -0.38 * H
    length = H * 0.39
    half = R - 0.8705
    posts = [t * H for t in [-0.553, -0.441, -0.331, -0.219]]
    def crown(x, *_):
        return T + 2.28 + 0.235 * (1 - div(x, half) ** 2)
    def section(width, bottom=undefined, top=undefined, *_):
        span = sample(12, lambda u, *_: width * (2 * u - 1))
        return [*[[x, crown(x) + bottom] for x in span], *[[x, crown(x) + top] for x in reverse(span[:])]]
    awning = emit(K, g, m.deck, plate(section(half, 0, 0.146), length, centre), Obj(name="galleryAwning"))
    dressSurface(awning, True, centre)
    for z in posts:
        emit(K, g, m.rail, plate(section(half - 0.11, -0.117, 0.008), 0.125, z), Obj(name="awningBeam"))
        for s in sides:
            x = s * (R - 1.591)
            K.cylOn(g, m.rail, x, T, z, 0.068, crown(x) - T - 0.042, 9)
            K.cylOn(g, m.steel, x, T, z, 0.099, 0.148, 9)
            K.rod(g, m.rail, [x, T + 1.864, z], [x - s * 0.524, crown(x) - 0.044, z], 0.048, 7)
    for s in sides:
        x = s * half
        K.box(g, m.rail, x, T + 2.307, centre, 0.109, 0.213, length + 0.068).name = "awningFascia"
        K.box(g, m.steel, x + s * 0.023, T + 2.409, centre, 0.092, 0.057, length + 0.082).name = "dripEdge"
        K.box(g, m.green, x, T + 2.229, centre, 0.126, 0.061, length + 0.074).name = "awningBinding"
        for z in posts:
            K.box(g, m.steel, x, T + 2.36, z, 0.148, 0.129, 0.081).name = "gutterClip"
            K.rod(g, m.rail, [x, T + 2.255, z], [s * (R - 1.591), T + 2.047, z], 0.036, 8)
        end = centre + s * length / 2
        emit(K, g, m.rail, plate(section(half - 0.024, -0.072, 0.14), 0.094, end), Obj(name="awningEnd"))
    for k in range(-5, 5 + 1):
        x = half * k / 6
        K.box(g, m.rail, x, crown(x) + 0.154, centre, 0.054, 0.035, length - 0.036).name = "plateSeam"
    for i in range(len(posts) - 1):
        z = (posts[i] + posts[i + 1]) / 2
        for s in sides:
            x = s * (R - 1.591)
            K.rod(g, m.rail, [x, T + 1.92, posts[i]], [x, T + 2.259, posts[i] + 0.44], 0.04, 7)
            K.rod(g, m.rail, [x, T + 1.92, posts[i + 1]], [x, T + 2.259, posts[i + 1] - 0.44], 0.04, 7)
            K.box(g, m.rail, x, T + 2.295, z, 0.118, 0.137, posts[i + 1] - posts[i])

def upperWorks(c):
    K, g, m, H, R, T, classic, anchors = c.K, c.g, c.m, c.H, c.R, c.T, c.classic, c.anchors
    fore = H * (0.476 if classic else 0.262)
    aft = fore - (6.74 if classic else 6.16)
    helm = T + 2.67
    half = R - 1.289
    stern = H * (-0.266 if classic else -0.745)
    cabin(c, T, helm - T, half, aft, fore, 4, True)
    anchors.bridge = K.anchor(g, text(g.name) + ".bridge", 0, T, fore - 1.31)
    lightPair(c, R - 0.329 if classic else half + 0.083, T + 1.39, fore - 1.69)
    for sign in sides:
        x = sign * (R - 0.566)
        if classic:
            # The restored vessel has broad white bridge wings sweeping into the
            # upper promenade, with a short pair of side lights above the curved edge.
            wing = [[-5.41, 0], [-4.02, 0.2], [-3.24, 0.54], [-2.63, 1.095], [-2.256, 1.748], [-1.996, 2.59], [-0.124,
                2.59], [0.325, -0.121], [-5.41, -0.121]]
            side = sign * (R - 0.464)
            emit(K, g, m.ivory, profileX([[fore + u, T + v] for u, v in wing], 0.153, side), Obj(name="bridgeWing"))
            for u in [-1.601, -0.814]:
                K.box(g, m.glass, side + sign * 0.077, T + 1.968, fore + u, 0.039, 0.634, 0.613)
            K.box(g, m.ivory, sign * (R - 1.081), T + 2.589, fore - 1.171, 1.496, 0.152, 2.219)
        railing(c, [[x, T, aft], [x, T, fore - 0.61], [sign * (half - 0.52), T, fore + 0.589], [0, T, fore + 0.589]])
        K.cylOn(g, m.rail, 2.031 * sign, helm, fore - 1.345, 0.091, 0.623, 9)
        K.egg(g, m.rail, 2.031 * sign, helm + 0.758, fore - 1.345, 0.344, 0.307, 0.344)
        davits(c, sign)
        end = aft if classic else -0.216 * H
        railing(c, sample(13, lambda t, *_: [x, T, lerp(stern, end, t)]))
        z = stern + 1.2
        while z < end:
            lifeRing(c, x + sign * 0.072, T + 0.586, z)
            z += 2.14
        z = stern + 1.78
        while z < end - 1.26:
            bench(c, sign * (R - 1.186), T, z, -sign)
            z += 3.1
        if not classic:
            K.cylOn(g, m.ochre, x - sign * 1.32, T, -0.694 * H, 0.204, 2.37, 12)
            K.cylOn(g, m.ochre, x - sign * 1.32, T + 2.33, -0.694 * H, 0.326, 0.42, 12)
    railing(c, sample(7, lambda t, *_: [(R - 0.566) * (2 * t - 1), T, stern]))
    # Companionway with paired doors, louvred vents and a drip edge.
    access = stern + 1.712 if classic else -H * 0.473
    K.roundedBox(g, m.ivory, 0, T + 1.049, access, 2.56, 2.1, 2.31, Obj(radius=0.154, segments=2))
    K.box(g, m.rail, 0, T + 2.119, access, 2.663, 0.091, 2.384)
    for sign in sides:
        K.box(g, m.wood, 0.448 * sign, T + 0.996, access - 1.164, 0.871, 1.968, 0.051)
        K.box(g, m.glass, 0.448 * sign, T + 1.408, access - 1.201, 0.623, 0.776, 0.041)
        K.rod(g, m.bronze, [0.101 * sign, T + 0.782, access - 1.204], [0.101 * sign, T + 0.996, access - 1.204], 0.022)
        K.box(g, m.black, 1.28 * sign, T + 1.309, access, 0.04, 0.868, 1.345)
        for i in range(7):
            K.box(g, m.rail, 1.315 * sign, T + 0.938 + i * 0.124, access, 0.097, 0.046, 1.364).rotation.z = sign * 0.31
    # Liferaft canisters in chocks, clear of the side benches.
    raftZ = -H * 0.37 if classic else -H * 0.824
    for sign in sides:
        for i in range(3):
            x_2 = sign * (1.054 + 0.906 * i)
            K.box(g, m.steel, x_2, T + 0.084, raftZ, 0.631, 0.17, 1.417)
            K.roundedBox(g, m.rail, x_2, T + 0.473, raftZ, 0.753, 0.722, 1.566, Obj(radius=0.312,
                segments=2)).name = "raftCase"
            for k in sides:
                K.cyl(g, m.ochre, x_2, T + 0.473, raftZ + k * 0.392, 0.384, 0.065, 16).rotation.x = pi / 2
    if not classic:
        passengerCanopy(c)
    funnel(c)
    mast(c, helm, fore - 3.64, 14.62 if classic else 10.395, True)
    mast(c, T, (0.649 if classic else 0.583) * H, 10.42 if classic else 8.413, False)
    ensign(c, T, -H + 2.761, 1.36)

def waterTaxi(c):
    K, g, m, D, H, R, anchors = c.K, c.g, c.m, c.D, c.H, c.R, c.anchors
    def breadth(t, *_):
        return R * (1 - 0.163 * clamp((-t - 0.35) / 0.65) ** 2 - 0.982 * power(clamp((t - 0.22) / 0.78), 2.25))
    def sheer(t, *_):
        return D + 0.239 * clamp(t / 0.884) ** 2
    def chine(k):
        return lambda t=undefined, *_: k * breadth(t)
    courses(c, [[None, None, -c.spec.draft, -H * 0.615, H * 0.741, chine(0.071)], ["keel", m.black, -0.497, -H * 0.651,
        0.792 * H, chine(0.58)], ["chine", m.black, -0.176, -H * 0.761, 0.871 * H, chine(0.866)], ["waterline",
        m.turquoise, 0.087, -H * 0.907, 0.931 * H, chine(0.946)], ["topsides", m.ivory, lambda t=undefined,
        *_: sheer(t) - 0.07, -H, 0.992 * H, chine(0.996)], ["rubRail", m.black, sheer, -H, H, breadth], ["foredeck",
        m.rail, lambda t=undefined, *_: sheer(t) + 0.035, -H, H * 0.998, chine(0.979)]], stations)

    # Low, swept windscreen and a raised steering blister. The side windows
    # follow the sloping glasshouse all the way to the front quarter lights.
    def cabinRing(y=undefined, radius=undefined, aft=undefined, fore=undefined):
        half = sample(14, lambda t, *_: [radius * (1 - 0.415 * t ** 4), y, lerp(aft, fore, t)])
        return [*half, *[[-x, h, z] for x, h, z, *_ in reverse(half[:])]]
    steps = [[None, D + 0.01, 1.389, -3.891, 4.205], [m.ivory, 1.192, 1.435, -3.813, 4.03], [m.turquoise, 1.297, 1.452,
        -3.798, 3.988], [m.glass, 2.008, 1.281, -3.634, 2.617], [m.ivory, 2.132, 1.292, -3.651, 2.688], [m.turquoise,
        2.2, 1.228, -3.58, 2.492]]
    rings = [cabinRing(*args) for _, *args in steps]
    for j in range(1, len(rings)):
        emit(K, g, steps[j][0], loft([at(rings, j - 1), rings[j]]), Obj(name="panoramicGlass" if j == 3
            else "coachroof"))
    bridge = [[2.18, 0.914, -2.582, 0.491], [2.801, 0.811, -2.249, -0.418], [2.898, 0.831, -2.29, -0.381]]
    helm = [[[x, h, back], [x, h, front], [-x, h, front], [-x, h, back]] for h, x, back, front in bridge]
    emit(K, g, m.glass, loft(helm[0:2]), Obj(name="wheelhouseWindows"))
    emit(K, g, m.ivory, loft(helm[1:]), Obj(name="wheelhouseCap"))
    anchors.bridge = K.anchor(g, text(g.name) + ".bridge", 0, 2.2, -0.83)
    for i, a in pairs(helm[0]):
        K.rod(g, m.ivory, a, helm[1][i], 0.057, 7)
    K.rod(g, m.ivory, [0, 1.279, 3.989], [0, 2.027, 2.612], 0.042)
    K.rod(g, m.ivory, [0, 2.187, 0.493], [0, 2.808, -0.423], 0.043)
    for sign in sides:
        def corner(k, *_):
            return k if sign > 0 else js_length(rings[2]) - k - 1
        for j in range(0, 14 + 1, 2):
            K.rod(g, m.ivory, rings[2][corner(j)], rings[3][corner(j)], 0.095 if j == 0 else 0.038, 8)
        for z in [-2.914, -1.56, -0.186, 1.207]:
            K.rod(g, m.steel, [1.569 * sign, D, z], [1.569 * sign, 1.308, z - 0.296], 0.021)
        def fn(t, *_):
            station = lerp(0.268, 0.978, t)
            return [sign * (breadth(station) - 0.083), sheer(station) + 0.019, station * H]
        edge = sample(6, fn)
        railing(c, edge, 0.769, m.steel, m.steel)
        K.pipe(g, m.steel, [[sign * 1.542, 1.284, -3.909], [sign * 1.569, 1.304, -2.845], [sign * 1.569, 1.31, 0.919],
            [edge[0][0], edge[0][1] + 0.769, edge[0][2]]], 0.025)
        landing(c, sign, 1.504, D + 0.035, -4.594, 1.184)
        K.box(g, m.ivory, sign * 0.82, 1.399, -3.762, 0.723, 1.581, 0.31).rotation.x = 0.12
        K.pipe(g, m.steel, [[sign * 0.487, 0.933, -3.936], [sign * 0.487, 1.028, -4.066], [sign * 0.487, 1.852, -3.968],
            [sign * 0.487, 1.917, -3.797]], 0.021)
        K.rod(g, m.black, [sign * 0.428, 2.162, 0.564], [sign * 0.236, 2.644, -0.149], 0.013)
        K.cyl(g, m.steel, sign * 0.428, 2.159, 0.55, 0.039, 0.082, 10)
        K.rod(g, m.black, [sign * 0.202, 2.751, -0.299], [sign * 0.282, 2.449, 0.141], 0.016)
        K.roundedBox(g, m.ivory, sign * 0.583, 0.725, -5.163, 0.532, 0.425, 0.42, Obj(radius=0.116, segments=2))
        K.box(g, m.turquoise, sign * 0.583, 0.736, -5.163, 0.538, 0.069, 0.428)
    K.box(g, m.rail, 0, 1.313, -3.859, 0.896, 1.624, 0.155).rotation.x = 0.118
    K.box(g, m.glass, 0, 1.581, -3.923, 0.749, 0.681, 0.063).rotation.x = 0.118
    lifeRing(c, 0.872, 1.39, -3.948, pi)
    railing(c, [[-1.511, D + 0.035, -5.329], [0, D + 0.035, -5.329], [1.511, D + 0.035, -5.329]], 1.021, m.steel,
        m.steel)
    lightPair(c, 0.834, 2.909, -1.486)
    K.cylOn(g, m.ivory, 0, 2.887, -1.256, 0.267, 0.243, 16)
    anchors.radar = K.dynamic(g, text(g.name) + ".scanner", 0, 3.167, -1.256)
    K.box(anchors.radar, m.ivory, 0, 0, 0, 0.919, 0.106, 0.119).name = "radar"
    K.cylOn(g, m.steel, 0, 2.884, -1.829, 0.04, 1.01, 10)
    K.egg(g, m.light, 0, 3.909, -1.829, 0.065, 0.093, 0.065)
    K.rod(g, m.steel, [0.819, 2.188, -3.043], [0.819, 3.891, -3.201], 0.015)
    anchors.mast = K.anchor(g, text(g.name) + ".masthead", 0, 3.909, -1.829)
    ensign(c, 2.882, -1.991, 0.409)

def createIstanbulFerry(K, parent, options=undefined):
    """Build a floating passenger vessel. setGate accepts a fraction and an
    optional 'port', 'starboard' or 'both'. All setters take absolute values.
    """
    if options is undefined:
        options = Obj()
    if not truthy(options) or not is_object(options) or isinstance(options, list):
        raise JsTypeError("createIstanbulFerry: expected options")
    variant, name, propellerSpin, rudder, gate, flagYaw, radar = fields(options, variant="pasabahce", name=undefined,
        propellerSpin=0, rudder=0, gate=0, flagYaw=0, radar=0)
    if not isinstance(variant, str) or not has_own(ISTANBUL_FERRIES, variant):
        raise RangeError("createIstanbulFerry: unknown variant")
    if name is not undefined and not isinstance(name, str):
        raise JsTypeError("createIstanbulFerry: name must be a string")
    for field in ["x", "y", "z", "yaw", "propellerSpin", "rudder", "gate", "flagYaw", "radar"]:
        if at(options, field) is not undefined:
            finite(options[field], field)
    spec = ISTANBUL_FERRIES[variant]
    beam, length, deckHeight = spec.beam, spec.length, spec.deckHeight
    taxi = variant == "denizTaksi"
    classic = variant == "pasabahce"
    D = deckHeight - 0.035 if taxi else deckHeight
    H = length / 2
    R = beam / 2
    U = D + 2.842
    T = U + (3.191 if classic else 2.946)
    g = K.dynamic(None, uid("IstanbulFerry", name))
    anchors = Obj(bow=K.anchor(g, text(g.name) + ".bow", 0, D + 0.239 if taxi else U + 1.67, H), stern=K.anchor(g,
        text(g.name) + ".stern", 0, D + 0.035 if taxi else D, -H), keel=K.anchor(g, text(g.name) + ".keel", 0,
        -spec.draft, 0), seats=[], saloonSeats=[], propellers=[], rudders=[])
    c = Obj(K=K, g=g, m=finishes(K), anchors=anchors, spec=spec, taxi=taxi, classic=classic, H=H, R=R, D=D, U=U, T=T,
        gates=[], width=lambda t, *_: (R - 0.22) * plan(t))
    if taxi:
        waterTaxi(c)
    else:
        c.m.deck = deckFinish(K, variant)
        displacementHull(c)
        galleries(c)
        upperWorks(c)
    propulsion(c)
    lettering(c)
    anchors.gates = [it.panel for it in c.gates]
    anchors.step = anchors.starboardLanding
    anchors.deck = K.anchor(g, text(g.name) + ".deck", 0, deckHeight, anchors.step.position.z)
    anchors.port = anchors.portLanding
    anchors.starboard = anchors.starboardLanding
    part, part_2 = take(anchors.propellers, 2)
    anchors.propellerPort = part
    anchors.propellerStarboard = part_2
    part_3, part_4 = take(anchors.rudders, 2)
    anchors.rudderPort = part_3
    anchors.rudderStarboard = part_4
    # Bake in vessel coordinates before applying the caller's transform. The
    # atelier preserves independent rigid groups for the screws, gates and flag.
    K.bakeStaticGroup(g)
    api = controls(c)
    api.setPropellerSpin(propellerSpin)
    api.setRudder(rudder)
    api.setGate(gate)
    api.setFlagYaw(flagYaw)
    api.setRadar(radar)
    seat(g, options)
    if parent:
        parent.add(g)
    return expose(g, api, anchors, merge(spec, variant=variant))

