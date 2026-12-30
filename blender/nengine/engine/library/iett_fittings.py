# SPDX-License-Identifier: MIT
# Translated from src/library/iett_fittings.js. Do not edit.
import math
from ..js import (Obj, Regex, Uint8Array, div, fill, irange, iround, merge, nil, rem, replace, set_item, slice_of,
    text as js_text, undefined)
from ..core import three as T
from ..core.math import clamp, lerp, pi
from .seating.forms import curve, filleted, shell, sweep
from .streetscape.raster import Sheet, move, rgb
from .streetscape.lettering import fitText, upper

sides = [-1, 1]

def rounded(K, p, mat, x, y, z, w, h, d, radius=0.02):
    return K.roundedBox(p, mat, x, y, z, w, h, d, Obj(radius=radius, segments=2))

# Sample outline coverage once per LED. A small diffuse halo keeps the line
# legible when the pixel pitch falls below one screen pixel.
def display(w, h, route=undefined, destination=undefined, *_):
    rows = 21
    pitch = h / rows
    cols = iround(div(w, pitch))
    mask = Sheet(cols, rows, 1)

    def set_(text=undefined, x=undefined, width=undefined, cap=undefined, *_):
        line = fitText("condensed", text, width - 4, Obj(cap=cap, tracking=0.048))
        fill(mask, move(line.contours, x + (width - line.width) / 2, (rows + line.cap) / 2 + 0.7), "#FFFFFF")

    split = iround(cols * 0.253) if destination else cols
    set_(route, 0, split, 15.5)
    if destination:
        set_(destination, split, cols - split, 13.5)
    def fn(x=undefined, y=undefined, *_):
        r = math.hypot(rem(x, 1) - 0.5, rem(y, 1) - 0.5)
        value = mask.data[(math.floor(y) * cols + math.floor(x)) * 4 + 3] / 255
        lit = min(1, value * 1.54) * (0.22 + 0.78 * clamp((0.55 - r) * 6))
        return [12 + 243 * lit, 16 + 160 * lit, 17 + 25 * lit]
    return Sheet(cols, rows, 6).each(fn)

def busLabels(c, opts):
    K, spec, end, belt, width, compact, setback = c.K, c.spec, c.end, c.belt, c.width, c.compact, c.setback
    route = upper(js_text(spec.route if nil(opts.route) else opts.route), "tr")
    dest = upper(js_text(spec.destination if nil(opts.destination) else opts.destination), "tr")
    fleet = js_text(spec.fleet if nil(opts.fleet) else opts.fleet)

    def ink(sheet, name=undefined, led=False):
        map = T.DataTexture(Uint8Array(sheet.data.buffer), sheet.W, sheet.H)
        map.flipY = True
        map.colorSpace = T.SRGBColorSpace
        map.generateMipmaps = True
        map.minFilter = T.LinearMipmapLinearFilter
        map.magFilter = T.LinearFilter
        map.anisotropy = 4
        map.needsUpdate = True
        return K.mat("#FFFFFF", 0.43, 0.04, merge(Obj(name=name, map=map, alphaTest=0.23),
            led and Obj(emissive="#FFFFFF", emissiveMap=map, emissiveIntensity=0.78)))

    def print_(text, w, h=undefined, paper=undefined, face="grotesque"):
        sheet = Sheet(w, h, div(448, w))
        if paper:
            colour = rgb(paper)
            sheet.each(lambda *_: colour)
        line = fitText(face, text, w * 0.96, Obj(cap=h * 0.658, tracking=0.036))
        fill(sheet, move(line.contours, (w - line.width) / 2, (h + line.cap) / 2 + 0.044 * h), "#182331")
        return ink(sheet, text)

    company = print_("İETT", 0.42, 0.158)
    number = print_(fleet, 0.36, 0.102, None, "condensed")
    panel = ink(display(1.93, 0.295, route, dest), route + " " + dest, True)
    rear = ink(display(0.51, 0.24, route), route, True)
    plate = print_("34 " + ("AB" if compact else "JB") + " " + js_text(slice_of(replace(fleet, Regex("\\D", "g"), ""),
        -4)), 0.52, 0.116, "#F4F4E8", "plate")
    checker = ink(Sheet(2, 2, 8).each(lambda x=undefined, y=undefined, *_: [255, 252,
        219] if math.floor(x) == math.floor(y) else [0, 0, 0, 0]), "chequer")
    checker.map.wrapS = T.RepeatWrapping

    # Panels follow the compound curvature of the cowling and display housing.
    def decal(p, mat, n, point, repeat=1):
        mesh = shell(K, p, mat, point, Obj(nu=n, nv=1, thickness=0.002))
        uv = mesh.geometry.attributes.uv
        for i in irange(uv.count):
            j = rem(i, (n + 1) * 2)
            uv.setXY(i, div(rem(j, n + 1), n) * repeat, math.floor(div(j, n + 1)))
        mesh.name = mat.name

    def endPanel(p, s, *_):
        def on(mat, x=undefined, y=undefined, w=undefined, h=undefined, d=undefined, *_):
            def fn(u, v):
                a = x + s * (u - 0.5) * w
                b = y + h * (v - 0.5)
                return [a, b, s * (end - setback(s, a, b) + d)]
            return decal(p, mat, math.ceil(w * 10), fn)
        if s > 0:
            on(panel, 0, 2.453, 1.75 if compact else 1.93, 0.295, 0.024)
            on(company, 0, 0.793 if compact else 0.789, 0.386, 0.153, 0.021)
            on(number, 0.498, 0.656, 0.29, 0.093, 0.021)
        else:
            on(rear, 0, 2.459, 0.51, 0.24, 0.023)
            on(company, -0.36, 1.015, 0.34, 0.128, 0.021)
            on(number, 0.38, 1.015, 0.325, 0.096, 0.021)
        on(plate, 0, 0.364, 0.517, 0.119, 0.042)

    def side(p, s=undefined, a=undefined, b=undefined, *_):
        def on(mat, z=undefined, y=undefined, w=undefined, h=undefined, d=undefined, repeat=1):
            def fn(u, v):
                level = y + h * (v - 0.5)
                return [s * (width(level) + d), level, z - s * (u - 0.5) * w]
            return decal(p, mat, 1, fn, repeat)
        span = b - a
        if span > 0.14:
            on(checker, (a + b) / 2, belt - 0.066, span - 0.01, 0.077, 0.017, span / 0.077)
        z = spec.frontZ - 1.615
        if z > a and z < b:
            on(company, z + 0.244, 0.775, 0.524, 0.194, 0.017)
            on(number, z - 0.317, 0.766, 0.391, 0.123, 0.017)
            if s < 0:
                K.box(p, c.m.seal, s * (width(2.398) + 0.009), 2.398, spec.frontZ - 0.47, 0.038, 0.264, 1.439)
                on(panel, spec.frontZ - 0.47, 2.398, 1.404, 0.219, 0.038)

    return Obj(endPanel=endPanel, side=side)

def roofEquipment(c, p, from_, to, nose, tail):
    K, m, compact, spec = c.K, c.m, c.compact, c.spec
    z = lerp(from_, to, 0.435 if nose else 0.61)
    top = spec.height
    w = 1.398 if compact else 1.656
    d = 2.178 if compact else 2.904
    rounded(K, p, m.dark, 0, 2.885, z, w - 0.065, 0.09, d - 0.094, 0.042)
    rounded(K, p, m.roof, 0, (2.895 + top - 0.012) / 2, z, w, top - 2.907, d, 0.094)
    for s in sides:
        x = s * w * 0.236
        K.cyl(p, m.seal, x, top - 0.012, z - 0.441, 0.303, 0.013, 30)
        K.ring(p, m.alloy, x, top - 0.009, z - 0.441, 0.287, 0.009, 32, 8)
        for i in range(-5, 5 + 1):
            K.box(p, m.dark, x, top - 0.005, z - 0.441 + i * 0.05, 2 * math.sqrt(0.284 ** 2 - (i * 0.05) ** 2), 0.008,
                0.019)
        for i in range(7):
            K.box(p, m.alloy, x, top - 0.012, z + 0.133 + i * 0.079, w * 0.343, 0.009, 0.031)
    if nose:
        rounded(K, p, m.dark, 0, 2.904, to - 1.19, 0.792, 0.066, 0.703, 0.028)
        rounded(K, p, m.roof, 0, 2.944, to - 1.19, 0.744, 0.044, 0.657, 0.019)
    if tail:
        rounded(K, p, m.roof, 0, 2.923, from_ + 0.741, 1.694, 0.142, 0.889, 0.064)
        for i in range(-4, 4 + 1):
            K.box(p, m.alloy, 0, 2.995, from_ + 0.741 + i * 0.074, 1.274, 0.009, 0.026)

def busInterior(c, p, from_, to, axles, stops, nose, tail):
    K, m, half, end, radius, compact, spec = c.K, c.m, c.half, c.end, c.radius, c.compact, c.spec
    lo = from_ - (0.12 if tail else 0)
    hi = to + (0.108 if nose else 0)
    K.box(p, m.dark, 0, 0.266, (lo + hi) / 2, 1.16, 0.109, hi - lo)
    start = lo
    for z in [*axles, hi + radius]:
        stop = z - radius
        for s in sides:
            K.box(p, m.dark, s * ((half + 0.504) / 2), 0.275, (start + stop) / 2, half - 0.575, 0.09, stop - start)
        start = z + radius
    for s in sides:
        K.rod(p, m.rail, [s * 0.55, 2.25, from_], [s * 0.55, 2.25, to], 0.016)
        z_2 = from_ + 0.43
        while z_2 < to - (1.39 if nose else 0.32):
            if s < 0 and any(abs(z_2 + 0.142 - a) < d / 2 + 0.377 for a, d, *_ in stops):
                z_2 += 0.786
                continue
            if tail and s > 0 and z_2 < from_ + 0.66:
                z_2 += 0.786
                continue
            overArch = any(abs(z_2 + 0.142 - a) < radius + 0.28 for a in axles)
            y = spec.wheelRadius + radius + 0.097 if overArch else 0.784
            x = s * (half - 0.343)
            rounded(K, p, m.fabric, x, y + 0.316, z_2, 0.441, 0.644, 0.102, 0.041).rotation.x = -0.115
            rounded(K, p, m.seat, x, y, z_2 + 0.192, 0.451, 0.098, 0.441, 0.04)
            if overArch:
                K.box(p, m.dark, s * (half - 0.296), y - 0.067, z_2 + 0.12, 0.489, 0.06, 0.159)
            else:
                K.box(p, m.dark, x, (0.32 + y) / 2, z_2 + 0.12, 0.109, y - 0.32, 0.15)
            z_2 += 0.786
    for z, d, *_ in stops:
        for sign in sides:
            a = z + sign * (d / 2 + 0.072)
            sweep(K, p, m.rail, filleted([[-0.764, 0.322, a], [-0.764, 1.641, a], [-0.55, 1.896, a], [-0.55, 2.25, a]],
                0.091), Obj(r=0.019, segments=8))
    if tail:
        rounded(K, p, m.dark, 0.72, 1.274, from_ + 0.251, 0.731, 2.04, 0.68, 0.055)
        rounded(K, p, m.dark, 0, 0.701, from_ + 0.131, 2.163, 0.876, 0.541, 0.077)
    if nose:
        z = end - 0.702
        rounded(K, p, m.dark, 0.158, 0.969, end - 0.366, 1.68, 0.164, 0.244, 0.064)
        rounded(K, p, m.seat, 0.638, 1.089, z + 0.167, 0.735, 0.146, 0.245, 0.061)
        rounded(K, p, m.fabric, 0.635, 1.334, z - 0.606, 0.54, 0.909, 0.143, 0.065).rotation.x = -0.119
        rounded(K, p, m.fabric, 0.635, 0.872, z - 0.417, 0.539, 0.134, 0.546, 0.061)
        K.rod(p, m.dark, [0.635, 0.32, z - 0.469], [0.635, 0.866, z - 0.469], 0.106)
        K.rod(p, m.dark, [0.635, 0.777, z + 0.169], [0.635, 1.197, z], 0.041)
        column = K.group(p, 0.635, 1.197, z)
        column.rotation.x = 1.229
        wheel = set_item(c, "steering", K.dynamic(column, "steeringWheel"))
        K.ring(wheel, m.dark, 0, 0, 0, 0.21, 0.017, 24, 8).rotation.x = 0
        K.box(wheel, m.dark, 0, 0, 0, 0.405, 0.051, 0.026)
        K.cyl(wheel, m.seal, 0, 0, 0, 0.064, 0.064, 16).rotation.x = pi / 2
        rail = -0.698 if compact else -0.567
        sweep(K, p, m.rail, filleted([[rail, 0.32, z], [rail, 1.301, z], [-0.22, 1.301, z], [-0.22, 0.32, z]], 0.151),
            Obj(r=0.021, segments=10))

def cabDetails(c, p):
    K, half, m, end, compact, setback = c.K, c.half, c.m, c.end, c.compact, c.setback
    for s in sides:
        x = s * (half + (0.269 if s < 0 else 0.211))
        z = end - (0.167 if s < 0 else 0.302)
        bracket = [[s * (half - 0.101), 2.482, end - 0.392], [s * (half + 0.061), 2.556, end - 0.368], [x, 2.542, z],
            [x, 2.163, z]]
        sweep(K, p, m.seal, filleted(bracket, 0.082), Obj(r=0.033, segments=10))
        mirror = K.group(p, x, 1.982, z)
        mirror.rotation.y = s * (0.657 if s < 0 else 0.319)
        rounded(K, mirror, m.seal, 0, 0, 0, 0.231, 0.472, 0.135, 0.062)
        rounded(K, mirror, m.alloy, 0, 0.057, -0.069, 0.194, 0.307, 0.012)
        rounded(K, mirror, m.chrome, 0, -0.161, -0.068, 0.189, 0.092, 0.015)
        K.egg(mirror, m.amber, 0, 0.008, 0.065, 0.083, 0.015, 0.009, 10)
        a = s * 0.707
        b = s * 0.46
        base = 1.02 if compact else 1.067
        def at(x=undefined, y=undefined, d=undefined, *_):
            return [x, y, end - setback(1, x, y) + d]
        K.egg(p, m.seal, *at(a, base, 0.017), 0.038, 0.038, 0.028)
        sweep(K, p, m.dark, curve([at(a, base, 0.024), at(s * 0.587, base + 0.079, 0.027), at(b, base + 0.122, 0.025)],
            8), Obj(r=0.013, segments=8))
        sweep(K, p, m.seal, curve([at(b - 0.394, base + 0.135, 0.018), at(b, base + 0.121, 0.018), at(b + 0.394,
            base + 0.106, 0.018)], 10), Obj(w=0.014, t=0.024, segments=8))

def optics(c, p, s):
    K, m, end, compact, bend, setback = c.K, c.m, c.end, c.compact, c.bend, c.setback
    front = s > 0
    # The smoked lamp surrounds and polished inner reflectors share a sloped
    # outer edge. Each pair of projectors faces slightly outwards.
    for side in sides:
        def at(x=undefined, y=undefined, d=undefined, *_):
            return [side * x, y, s * (end - setback(s, x, y) + d)]
        def pod(mat, inset, offset):
            def fn(u, v):
                h = lerp(inset, 1 - inset, v)
                t = lerp(inset, 1 - inset, u)
                x = lerp((0.645 if compact else 0.727) + (0.047 if compact else 0.083) * h, 0.967 if compact else 1.063,
                    t)
                y = (0.442 if compact else 0.49) + (0.034 if compact else -0.008) * t + (0.147 + 0.146 * t if compact
                    else 0.16 + 0.032 * t) * h + (0.012 if bend else 0)
                return at(x, y, offset + 0.007 * math.sin(pi * t))
            shell(K, p, mat, fn, Obj(nu=8, nv=3, thickness=0.013))
        def lens(x, y, r, mat=undefined):
            unit = K.group(p, *at(x, y, 0.037))
            unit.rotation.y = (0 if front else pi) + side * s * 0.191
            K.cyl(unit, m.seal, 0, 0, 0, r + 0.011, 0.027, 20).rotation.x = pi / 2
            K.ring(unit, m.chrome, 0, 0, 0.015, r + 0.002, 0.0055, 20, 6).rotation.x = 0
            K.egg(unit, mat, 0, 0, 0.016, r, r, r * 0.31, 14)
        if front:
            pod(m.seal, 0, 0.016)
            pod(m.alloy, 0.048, 0.026)
            if compact:
                lens(0.743, 0.544, 0.057, m.white)
                lens(0.889, 0.551, 0.049, m.white)
                lens(0.889, 0.671, 0.043, m.amber)
            else:
                y = 0.583 if bend else 0.571
                lens(0.845, y, 0.054, m.white)
                lens(0.971, y, 0.052, m.chrome)
                lens(1.048, y + 0.038, 0.022, m.amber)
            lens(0.826 if compact else 0.943, 0.345, 0.043, m.white)
        else:
            x = 0.932 if compact else 1.016
            light = K.group(p, *at(x, 0.795, 0.008))
            light.rotation.y = -side * 0.139
            rounded(K, light, m.seal, 0, 0, 0, 0.172, 0.692, 0.078, 0.035)
            for y, mat in [[0.233, m.red], [0.072, m.amber], [-0.093, m.brake], [-0.243, m.white]]:
                rounded(K, light, mat, 0, y, -0.046, 0.132, 0.133, 0.034, 0.014)
                K.egg(light, mat, 0, y, -0.064, 0.052, 0.051, 0.011, 12)
        K.egg(p, m.amber if front else m.red, *at(0.923, 2.695, 0.017), 0.071, 0.024, 0.021, 12)

def busEnds(c, p, s):
    K, m, compact, bend, belt, eave, face, end, setback, sill = c.K, c.m, c.compact, c.bend, c.belt, c.eave, c.face, c.end, c.setback, c.sill
    front = s > 0
    def lower(t, *_):
        a = abs(t)
        if not front:
            return belt + 0.021 * a ** 2
        drop = 0.252 if compact else 0.296 if bend else 0.261
        return belt - drop * (1 - 0.146 * a ** 2 - 0.854 * clamp((a - 0.73) / 0.27) ** 2)
    def band(mat, y0=undefined, y1=undefined, offset=undefined, thickness=undefined, nv=2, t0=-1, t1=1):
        def fn(u, v):
            t = lerp(t0, t1, u)
            y = lerp(y0(t) if callable(y0) else y0, y1(t) if callable(y1) else y1, v)
            return face(s, t, y, offset(t, v) if callable(offset) else offset)
        return shell(K, p, mat, fn, Obj(nu=max(4, math.ceil(24 * (t1 - t0))), nv=nv, thickness=thickness))
    band(m.paint, sill, lower, 0, 0.027, 10).name = "bodyPanel"
    band(m.paint, sill, 0.465, lambda t=undefined, v=undefined, *_: 0.0057 + (1 - t * t) * (0.0083 + 0.014 * math.sin(pi
        * v)), 0.019, 6)
    band(m.seal, 0.455, 0.468, 0.017, 0.007, 1)
    band(m.dark, sill - 0.005, sill + 0.042, 0.024, 0.018)
    band(m.seal, lambda t=undefined, *_: lower(t) - 0.012, lambda t=undefined, *_: lower(t) + 0.071, 0.002, 0.026, 3)
    band(m.glass, lambda t=undefined, *_: lower(t) + 0.059, 2.333, 0, 0.015,
        12).name = "windscreen" if front else "rearGlass"
    band(m.seal, 2.295, eave, 0.002, 0.028, 5)
    for side in sides:
        def pillar(mat, a, b, offset, *, side=side):
            return band(mat, lambda t=undefined, *_: lower(t) - 0.008, eave, offset, 0.022, 14, a * side, b * side)
        pillar(m.seal, 0.795, 0.921, 0.008)
        if front and not compact:
            pillar(m.roof, 0.815, 0.887, 0.024)
        if not front:
            pillar(m.paint, 0.769, 0.893, 0.024)
        if front:
            path = [[0.628, 0.463], [0.724, 0.575], [0.873, 0.774], [1.005, lower(0.74)]]
            sweep(K, p, m.seam, curve([[side * x, y, end - setback(s, x, y) + 0.014] for x, y in path], 12),
                Obj(r=0.005, segments=8))
    if front:
        cabDetails(c, p)
        # Thin chrome rim around the central intake.
        band(m.dark, 0.489, 0.551, 0.016, 0.012, 2, -0.355, 0.355)
        band(m.chrome, 0.537, 0.552, 0.024, 0.009, 1, -0.353, 0.353)
        K.egg(p, m.alloy, 0, 0.555, end - 0.019, 0.086, 0.086, 0.018)
        K.egg(p, m.seal, 0, 0.555, end - 0.008, 0.068, 0.068, 0.008)
    else:
        band(m.seal, 0.526, 0.88, 0.015, 0.018, 3, -0.55, 0.55)
        for i in range(8):
            h = 0.548 + i * 0.042
            band(m.dark, h, h + 0.013, 0.029, 0.016, 1, -0.546, 0.546)
        band(m.brake, 2.579, 2.614, 0.021, 0.009, 1, -0.189, 0.189)
    optics(c, p, s)
    c.labels.endPanel(p, s)

