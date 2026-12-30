# SPDX-License-Identifier: MIT
# Translated from src/library/road_coachwork.js. Do not edit.
import math
from ..js import (Obj, Uint8Array, at, div, fill, from_end, irange, iround, length, power, push, replace,
    sign as js_sign, take, text as js_text, undefined, whole)
from ..core import three as T
from ..core.math import (clamp, cosEase, lerp, pi, tau)
from .seating.forms import shell
from .streetscape.raster import Sheet, move, rgb
from .streetscape.lettering import fitText

sides = [-1, 1]

def rounded(K, p, mat, x, y, z, w, h, d, radius=0.02):
    return K.roundedBox(p, mat, x, y, z, w, h, d, Obj(radius=radius, segments=2))

# A distant sky and street reflection for stages without an environment map.
# Work in world space so the glint travels over the curved panels on a turn.
def enamel(material, glazing=undefined, *_):
    if glazing is undefined:
        glazing = False
    def onBeforeCompile(shader=undefined, *_):
        shader.fragmentShader = replace(shader.fragmentShader, "#include <opaque_fragment>",
            f"\n      #ifndef USE_ENVMAP\n        vec3 ray = (vec4(reflect(-geometryViewDir, normal), 0.) * viewMatrix).xyz;\n        float y = ray.y + .032 * sin(8. * ray.x + 2. * ray.z);\n        vec3 shade = mix(vec3(.048,.057,.061), vec3(.58,.69,.73), smoothstep(.11,.245,y));\n        shade = mix(shade, vec3(.18,.32,.44), smoothstep(.245,.97,y));\n        float rim = pow(1. - saturate(dot(normal, geometryViewDir)), 3.);\n        outgoingLight += shade * ({".255 + .38 * rim" if glazing else ".065 + .235 * rim"});\n      #endif\n      #include <opaque_fragment>")
    material.onBeforeCompile = onBeforeCompile
    material.customProgramCacheKey = lambda *_: "coachGlass" if glazing else "coachPaint"
    return material

def roadFinishes(K, paint):
    return Obj(paint=enamel(T.MeshPhysicalMaterial(Obj(color=paint, roughness=0.32, metalness=0.21, clearcoat=0.58,
        clearcoatRoughness=0.24))), cream=K.mat("#f4e6be", 0.32, 0.16), dark=K.mat("#20262c", 0.38, 0.16),
        rubber=K.mat("#232325", 0.87), well=K.mat("#101319", 0.79), seat=K.mat("#45474c", 0.86), chrome=K.mat("#c6ced2",
        0.22, 0.57), alloy=K.mat("#8e989f", 0.28, 0.46), glass=enamel(T.MeshPhysicalMaterial(Obj(color="#192B35",
        roughness=0.21, metalness=0.24, transparent=True, opacity=0.89, depthWrite=True)), True), white=K.mat("#deebed",
        0.18, 0.16, Obj(emissive="#fff4d8", emissiveIntensity=0.28)), amber=K.mat("#f18118", 0.24, 0.10),
        red=K.mat("#901626", 0.19, 0.14), brake=K.mat("#d41b25", 0.23, 0.12, Obj(unique=True, emissive="#f0180b",
        emissiveIntensity=0.12)))

# Closed lathed tyre with rounded shoulders, tread channels and a separate steered knuckle.
def buildRoadWheel(K, root, spec, m, key, front, side):
    r, tyreWidth, trackWidth, frontZ, rearZ, variant = spec.wheelRadius, spec.tyreWidth, spec.trackWidth, spec.frontZ, spec.rearZ, spec.variant
    pivot = K.dynamic(root, js_text(key) + "Knuckle", side * trackWidth / 2, r, frontZ if front else rearZ)
    hub = K.dynamic(pivot, js_text(key) + "Wheel")
    w = tyreWidth / 2
    rim = r * (0.575 if variant == "dolmus" else 0.645)
    profile = [[rim - 0.006, -w * 0.8], [rim + 0.012, -w], [r - 0.035, -w], [r - 0.008, -w * 0.9], [r, -w * 0.74]]
    for a in [-0.45, 0, 0.45]:
        profile.extend([[r, w * a - 0.004], [r - 0.006, w * a], [r, w * a + 0.004]])
    profile.extend([[r, w * 0.74], [r - 0.008, w * 0.9], [r - 0.035, w], [rim + 0.012, w], [rim - 0.006, w * 0.8],
        profile[0]])
    tyre = K.lathe(hub, m.rubber, profile, 0, 0, 0, 64)
    tyre.name = js_text(key) + "Tyre"
    tyre.rotation.z = pi / 2
    def disc(p, material=undefined, offset=undefined, radius=undefined, depth=undefined, segments=32):
        part = K.cyl(p, material, side * offset, 0, 0, radius, depth, segments)
        part.rotation.z = pi / 2
        return part
    disc(hub, m.well, -0.016, rim, tyreWidth * 0.68)
    disc(hub, m.alloy, w * 0.62, rim * 0.76, 0.012)
    rounded(K, pivot, m.dark, side * w * 0.74, 0, -rim * 0.63, 0.019, 0.105, 0.052)
    for radius, tube, mat in [[rim, 0.012, m.chrome], [rim + 0.028, 0.003, m.dark]]:
        K.ring(hub, mat, side * w * 0.94, 0, 0, radius, tube, 44, 8).rotation.set(0, pi / 2, 0)
    count = 8 if variant == "dolmus" else 10 if variant == "city_hatch" else 15
    for i in range(count):
        spoke = K.group(hub, side * w * 0.99)
        spoke.rotation.x = i * tau / count
        arm = rounded(K, spoke, m.dark if i % 2 and count == 10 else m.chrome, 0, rim * 0.58, 0, 0.022, rim * 0.84,
            0.051 if count == 10 else 0.031, 0.008)
        arm.rotation.x = 0.12 if count == 15 else -0.135 if i % 2 else 0.135
    disc(hub, m.alloy, w, 0.068, 0.036)
    disc(hub, m.dark, w + 0.02, 0.031, 0.008)
    for i in range(5):
        nut = disc(hub, m.chrome, w + 0.02, 0.0095, 0.012, 6)
        nut.position.y = 0.049 * math.sin(i * tau / 5)
        nut.position.z = 0.049 * math.cos(i * tau / 5)
    return Obj(pivot=pivot, hub=hub, tyre=tyre)

# The same local outline faces and metre-based rasteriser used by street signs.
def plaque(K, p, text, x, y, z, w, h, yaw=undefined, colour=undefined, ink=undefined, face="condensed"):
    sheet = Sheet(w, h, div(512, w))
    line = fitText(face, text, w * 0.91, Obj(cap=h * 0.62, tracking=0.05))
    paper = rgb(colour) if colour else [0, 0, 0, 0]
    fill(sheet.each(lambda *_: paper), move(line.contours, (w - line.width) / 2, (h + line.cap) / 2), ink)
    tex = T.DataTexture(Uint8Array(sheet.data.buffer), sheet.W, sheet.H)
    tex.flipY = True
    tex.colorSpace = T.SRGBColorSpace
    tex.generateMipmaps = True
    tex.minFilter = T.LinearMipmapLinearFilter
    tex.magFilter = T.LinearFilter
    tex.needsUpdate = True
    sign = K.solid(K.mesh(p, T.BoxGeometry(w, h, 0.004), K.mat("#ffffff", 0.38, 0.05, Obj(map=tex,
        alphaTest=0 if colour else 0.28)), x, y, z))
    sign.rotation.y = yaw
    sign.name = text
    return sign

def cabin(K, body, m, bus, hatch, belt, *_):
    frontSeat = 1.27 if bus else 0.17 if hatch else 0.23
    base = 0.94 if bus else 0.49
    def seat(x=undefined, z=undefined):
        floor = 0.56 if bus else 0.245
        K.box(body, m.well, x, (base + floor) / 2, z, 0.31, base - floor, 0.314)
        rounded(K, body, m.dark, x, base - 0.085, z, 0.44, 0.15, 0.47, 0.06)
        rounded(K, body, m.seat, x, base + 0.208, z - 0.20, 0.448, 0.55, 0.112, 0.054).rotation.x = -0.16
        rounded(K, body, m.dark, x, base + 0.22, z - 0.148, 0.298, 0.413, 0.039, 0.018).rotation.x = -0.16
        for s in sides:
            K.cyl(body, m.alloy, x + s * 0.072, base + 0.51, z - 0.245, 0.008, 0.09, 8)
        rounded(K, body, m.dark, x, base + 0.617, z - 0.245, 0.26, 0.155, 0.12, 0.045)
    for side in sides:
        seat(side * (0.52 if bus else 0.38), frontSeat)
    if bus:
        for z_2 in [0.4, -0.31, -1.02, -1.73, -2.44]:
            for x_2 in [0.24, 0.70]:
                seat(x_2, z_2)
            if z_2 < -0.5:
                seat(-0.67, z_2)
        for s in sides:
            K.rod(body, m.cream, [s * 0.54, 2.09, -2.76], [s * 0.54, 2.09, 0.75], 0.017)
            for z_2 in [-2.55, -0.98, 0.62]:
                K.cyl(body, m.alloy, s * 0.54, 2.26, z_2, 0.014, 0.354)
        for z_2 in [-0.55, 0.68]:
            K.cyl(body, m.cream, -0.825, 1.438, z_2, 0.018, 1.77)
        rounded(K, body, m.dark, -0.71, 0.464, 0.06, 0.096, 0.18, 1.22)
        rounded(K, body, m.dark, -0.846, 0.375, 0.06, 0.346, 0.068, 1.22)
        rounded(K, body, m.alloy, -0.97, 0.413, 0.06, 0.065, 0.012, 1.18)
    else:
        for x_2 in [-0.435, 0, 0.435]:
            seat(x_2, -0.668)
        rounded(K, body, m.dark, 0, 0.418, -0.078, 0.198, 0.326, 0.79)
        K.rod(body, m.alloy, [0, 0.54, 0.286], [0, 0.686, 0.248], 0.012)
        K.egg(body, m.dark, 0, 0.688, 0.248, 0.035)
    x = 0.52 if bus else 0.38
    z = frontSeat + 0.398
    rounded(K, body, m.dark, 0, belt - 0.118, z + 0.216, 1.88 if bus else 1.59, 0.217, 0.337, 0.057)
    rounded(K, body, m.well, 0, belt - 0.03, z + 0.047, 0.226, 0.148, 0.039)
    K.box(body, m.glass, 0, belt - 0.03, z + 0.025, 0.202, 0.119, 0.005)
    column = K.group(body, x, belt - 0.073, z)
    column.rotation.x = 0.50
    K.rod(column, m.dark, [0, 0, 0], [0, 0, 0.19], 0.045)
    steering = K.dynamic(column, "steeringWheel")
    K.ring(steering, m.dark, 0, 0, 0, 0.17, 0.016, 36).rotation.x = 0
    for end in [[0.166, 0.018, 0], [-0.166, 0.018, 0], [0, -0.166, 0]]:
        K.rod(steering, m.alloy, [0, 0, 0], end, 0.018)
    rounded(K, steering, m.dark, 0, 0, 0, 0.16, 0.105, 0.064)
    return steering

# The same station functions define the panel edges, windscreen and roof rails.
# A real opening between body sections lets the entire door leave the doorway.
def buildCoachwork(K, body, spec, m):
    variant, r, frontZ, rearZ, height = spec.variant, spec.wheelRadius, spec.frontZ, spec.rearZ, spec.height
    bus = variant == "dolmus"
    hatch = variant == "city_hatch"
    taxi = variant == "istanbul_taxi"
    half = spec.width / 2
    end = whole(length(spec) / 2) - 0.045
    belt = 1.255 if bus else 0.903 if hatch else 0.917
    bottom = 0.207 if bus else 0.157
    roofY = height - (0.132 if bus else 0.094)
    w = half - 0.012
    roofW = w - (0.134 if bus else 0.233)
    arch = r + (0.068 if bus else 0.052)
    front = frontZ - arch - 0.025
    rear = rearZ + arch + 0.025
    wind = 2.265 if bus else front
    tail = -2.78 if bus else -1.758 if hatch else -1.61
    brow = 1.517 if bus else 0.124 if hatch else 0.161
    back = -2.66 if bus else -1.322 if hatch else -0.986
    pillar = 0.70 if bus else -0.188 if hatch else -0.157
    sideEnd = -0.575 if bus else pillar
    sideFront = pillar if bus else front
    door = K.dynamic(body, "slidingDoor" if bus else "passengerDoor", -w, 0, sideFront)
    panel = K.group(door, w, 0, -sideFront)
    mid = (sideFront + sideEnd) / 2
    rounded(K, panel, m.dark, -w + 0.082, (belt + bottom) / 2, mid, 0.052, belt - bottom - 0.089,
        sideFront - sideEnd - 0.054)
    rounded(K, panel, m.seat, -w + 0.128, belt - 0.253, mid, 0.082, 0.083, 0.50)
    rounded(K, panel, m.alloy, -w + 0.116, belt - 0.129, mid + 0.187, 0.028, 0.034, 0.148)
    if bus:
        # Upper guide and sliding roller arm, carried with the door.
        K.rod(body, m.dark, [-roofW + 0.033, roofY, -1.987], [-roofW + 0.033, roofY, 0.692], 0.018)
        K.rod(panel, m.alloy, [-roofW, roofY, sideEnd + 0.05], [-roofW + 0.179, roofY, sideEnd + 0.05], 0.016)
    else:
        for y in [0.347, 0.769]:
            K.cyl(body, m.alloy, -w, y, sideFront, 0.018, 0.078)
    def setDoor(value, *_):
        u = clamp(value)
        if bus:
            door.position.x = -w - 0.145 * cosEase(u / 0.25)
            door.position.z = sideFront - 1.31 * cosEase((u - 0.14) / 0.86)
        else:
            door.rotation.y = 1.116 * u
    def sill(z):
        return belt + (0 if bus else 0.114 if hatch else 0.076) * power(clamp(div(wind - z, wind - tail)), 1.54)
    def shoulder(z):
        u = div(z - wind, end - wind) if z > wind else div(tail - z, end + tail) if z < tail else 0
        return sill(z) - ((0.276 if bus else 0.227) if z > wind else 0.036 if bus else 0.111) * (0.59 * power(u,
            1.28) + 0.41 * u ** 5)
    inset = 0.046 if bus else 0.064
    def width(z):
        corner = min(0.41 if bus else 0.58, end + tail if z < 0 else end - wind)
        t = clamp(1 - div(end - abs(z), corner))
        return w - (0.004 if bus else 0.014) - (0.124 if bus else 0.182) * (0.34 * t * t + 0.66 * t ** 5)
    def retreat(z, x):
        reach = min(0.5, end + tail if z < 0 else end - wind)
        t = clamp(1 - div(end - abs(z), reach))
        return z - js_sign(z) * (0.088 if bus else 0.145) * power(t, 1.3) * div(x, width(z)) ** 2
    def skin(s, z=undefined, y=undefined):
        v = clamp(div(y - bottom, shoulder(z) - bottom))
        axle = min(abs(z - rearZ), abs(z - frontZ))
        haunch = math.exp(-(axle / 0.586) ** 2)
        flute = math.exp(-((v - (0.31 if hatch else 0.72)) / 0.098) ** 2)
        x = width(z) - 0.067 * (1 - v) ** 5 - inset * v ** 7 + ((0.005 if bus else 0.014) * haunch - (0.004 if bus
            else 0.017) * (1 - haunch) - (0.033 if hatch else 0.016) * flute * (1 - haunch)) * math.sin(pi
            * v) + 0.005 * math.sin(v * pi * 0.8)
        return [s * x, y, retreat(z, x)]
    def strip(part, mat, fn, nu=undefined, nv=undefined, thickness=undefined, name=undefined, *_):
        partMesh = shell(K, part, mat, fn, Obj(nu=nu, nv=nv, thickness=thickness))
        partMesh.name = name
        return partMesh
    def line(fn, n=undefined, *_):
        if n is undefined:
            n = 16
        return [fn(div(i, n)) for i in irange(n + 1)]
    roof = m.paint
    def crown(z, *_):
        return roofY - (0.066 if bus else 0.088 if hatch else 0.079) * (div((z - back) * 2, brow - back) - 1) ** 2
    def top(x, v=undefined):
        z = lerp(back, brow, v)
        return [x * roofW, crown(z) + (1 - 0.52 * x ** 2 - 0.48 * x ** 6) * (height - roofY - 0.014),
            z + (2 * v - 1) * (1 - x * x) * 0.092]
    def archZ(a, b, v):
        return lerp(a, b, v) + (a - b) * (0.044 if bus else 0.105) * math.sin(pi * v)
    def across(s, z=undefined, v=undefined):
        x = lerp(width(0) - inset + 0.003, roofW, v) + (0.037 if bus else 0.033) * math.sin(pi * v)
        h = crown(clamp(z, back, brow))
        return [s * x, lerp(sill(z), h, v) + (0.077 if bus else 0.046) * math.sin(pi * v), z]
    strip(body, roof, lambda u, v: top(2 * u - 1, v), 28, 22, 0.028, "crownedRoof")
    rounded(K, body, m.well, 0, bottom + 0.038, 0, (spec.trackWidth / 2 - 0.264) * 2, 0.088, end * 2 - 0.16)
    rounded(K, body, m.dark, 0, 0.549 if bus else 0.25, (front + rear) / 2, 2 * w - 0.159, 0.082, front - rear)
    rounded(K, body, m.dark, 0, 0.549 if bus else 0.25, (front - end) / 2, spec.trackWidth - 0.5, 0.083,
        front + end - 0.10)
    engine = rounded(K, body, m.well, 0, shoulder(end) - 0.128, (wind + end) / 2 - 0.105, spec.trackWidth - 0.5, 0.134,
        end - wind - 0.21)
    engine.name = "engineBay"
    if not bus:
        rounded(K, body, m.dark, 0, belt - 0.067, (tail - 1.02) / 2, 1.51, 0.081, -tail - 1.02)
    for z in [frontZ, rearZ]:
        K.rod(body, m.well, [-w + 0.14, r, z], [w - 0.14, r, z], 0.047)
    steering = cabin(K, body, m, bus, hatch, belt)

    for s in sides:
        entry = panel if s < 0 else body
        def wall(part, z0=undefined, z1=undefined, axle=undefined, *_):
            stations = [[z0, bottom]]
            if axle is not undefined:
                # Keep the stations monotonic in Z even below the axle. The upper
                # corners then stay smooth where the arch blends into the sill.
                for i in range(1, 12):
                    stations.append([lerp(z0, axle - arch - 0.01, div(i, 12)), bottom])
                edge = []
                for i in range(32 + 1):
                    t = (i - 16) * pi / 30
                    foot = i == 0 or i == 32
                    z = axle + (js_sign(t) * (arch + 0.01) if foot else arch * math.sin(t))
                    y = bottom if foot else r + arch * math.cos(t)
                    stations.append([z, y])
                    pt = skin(s, z, y)
                    edge.append([pt[0] + s * 0.003, y, pt[2]])
                K.pipe(body, m.dark if hatch else m.paint, edge, 0.014, 8, False, 36)
                def fn(u, v):
                    x, y, z = take(edge[iround(u * 32)], 3)
                    return [x - s * (0.014 + 0.335 * v), y, z]
                strip(body, m.well, fn, 32, 1, 0.015, "wheelLiner")
            i = 1
            start = from_end(stations, -1)[0]
            while i <= 12:
                stations.append([lerp(start, z1, div(i, 12)), bottom])
                i += 1
            def fn_2(u, v):
                z, low = take(at(stations, iround(u * (len(stations) - 1))), 2)
                return skin(s, z, lerp(low, shoulder(z), v))
            strip(part, m.paint, fn_2, len(stations) - 1, 18, 0.024, "bodyPanel")
            if bus:
                def fn_3(u, v):
                    x, y, z = take(skin(s, lerp(z0, z1, u), 0.884 + 0.084 * v), 3)
                    return [x + s * 0.014, y, z]
                strip(part, m.cream, fn_3, 32, 2, 0.006, "waistStripe")
        wall(body, -end, rear, rearZ)
        wall(body, front, end, frontZ)
        wall(body, rear, sideEnd)
        wall(entry, sideEnd, sideFront)
        if bus:
            wall(body, sideFront, front)
        def sidePane(part, a, b, c, d, material=undefined, *, s=s):
            if material is undefined:
                material = m.glass
            def point(u, v=undefined, *_):
                return across(s, lerp(archZ(a, c, v), archZ(b, d, v), u), v)
            strip(part, material, point, 14, 18, 0.007 if material == m.glass else 0.041, "sideLight")
            if material != m.glass:
                return
            border = m.dark
            for k in [0, 1]:
                K.pipe(part, border if k else m.dark, line(lambda t: point(t, k)), 0.032 if k else 0.019)
                K.pipe(part, border, line(lambda t: point(k, t)), 0.037 if bus else 0.032)
                # Quarter-round reveals in the corners, set into the painted pillars.
                for h in [0, 1]:
                    def rim(t, v=undefined, *_):
                        p = point(k + (1 - 2 * k) * 0.13 * (1 - math.cos(t)) * v,
                            h + (1 - 2 * h) * 0.19 * (1 - math.sin(t)) * v)
                        p[0] += s * 0.009
                        return p
                    strip(part, border, lambda u, v: rim(u * pi / 2, 0.15 + 0.85 * v), 8, 2, 0.011, "cornerFillet")
            if bus:
                strip(part, roof, lambda u, v: point(u, 0.78 + v * 0.22), 18, 7, 0.061, "roofBand")
        if bus:
            sidePane(body, tail, -1.735, back, -1.735)
            sidePane(body, -1.735, sideEnd, -1.735, sideEnd)
            sidePane(entry, sideEnd, pillar, sideEnd, pillar)
            sidePane(body, pillar, wind, pillar, brow)
            K.rod(body, m.dark, [s * (w + 0.007), 0.816, -2.08], [s * (w + 0.007), 0.816, sideEnd], 0.016)
            # The route list travels with the sliding door, behind the forward cab.
            list_ = K.group(entry, s * (w - 0.013), 1.713, 0.38)
            list_.rotation.y = s * pi / 2
            rounded(K, list_, m.dark, 0, 0, 0, 0.42, 0.718, 0.027)
            for i, stop in enumerate(["KADIKÖY", "GÖZTEPE", "ERENKÖY", "SUADİYE", "BOSTANCI"]):
                plaque(K, list_, stop, 0, 0.254 - i * 0.128, 0.015, 0.408, 0.123, 0, "#863928" if i == 0 else "#20262C",
                    "#FFF8E0" if i == 0 else "#F0C167")
            for p, a, b in [[body, rear, sideEnd], [entry, sideEnd, sideFront], [body, sideFront, front]]:
                rounded(K, p, m.dark, s * (w - 0.003), 0.455, (a + b) / 2, 0.044, 0.107, b - a - 0.01, 0.014)
            K.pipe(body, roof, line(lambda t: top(s, t)), 0.057)
            for z_2 in [-2.29, -1.166]:
                K.rod(body, m.dark, across(s, z_2 - 0.54, 0.74), across(s, z_2 + 0.54, 0.74), 0.014)
                K.pipe(body, m.dark, line(lambda t: across(s, z_2, 0.74 + t * 0.26)), 0.013)
        else:
            quarter = -1.364 if hatch else -1.224
            sidePane(body, tail, quarter, back, back + 0.157, m.paint)
            sidePane(body, quarter, pillar, back + 0.157, pillar - 0.058)
            sidePane(entry, pillar, wind, pillar - 0.058, brow)
            K.pipe(body, m.dark, line(lambda t: across(s, archZ(pillar, pillar - 0.058, t), t)), 0.047)
            K.pipe(body, m.paint, line(lambda t: across(s, archZ(tail, back, t), t)), 0.051)
            K.pipe(body, roof, line(lambda t: top(s, t)), 0.036)
            for part, a_2, b_2 in [[body, quarter, pillar], [entry, pillar, wind]]:
                def fn(t):
                    x, y, z = take(across(s, lerp(a_2, b_2, t), 0), 3)
                    return [x + 0.021 * s, y, z]
                K.pipe(part, m.dark if hatch else m.chrome, line(fn), 0.007)
            def fn_2(t):
                z = lerp(quarter, rearZ, t)
                y = lerp(sill(quarter), r + arch, t)
                return [skin(s, z, y)[0] + s * 0.012, y, z]
            K.pipe(body, m.dark, line(fn_2), 0.004)
        for z_3 in [sideEnd, sideFront]:
            def fn_3(_, j):
                x, y = take(skin(s, z_3, lerp(bottom, sill(z_3), j / 7)), 2)
                return [x + s * 0.012, y, z_3]
            line_2 = [fn_3(undefined, i) for i in range(8)]
            K.pipe(entry, m.dark, line_2, 0.005)
        for p, z in [[entry, sideFront - 0.136 if bus else pillar + 0.185], [body, 0.897 if bus else -0.89]]:
            if hatch and z < 0:
                continue
            x = skin(s, z, sill(z) - 0.126)[0]
            K.egg(p, m.dark, x + s * 0.011, sill(z) - 0.126, z, 0.018, 0.027, 0.099, 18)
            rounded(K, p, m.dark if bus else m.paint if hatch else m.chrome, x + s * 0.033, sill(z) - 0.12, z, 0.029,
                0.028, 0.17)
        rounded(K, body, m.dark, s * (w - 0.047), bottom, (rear + front) / 2, 0.096, 0.05, front - rear)
        mirror = body if bus else entry
        mz = wind - (0.481 if bus else 0.175)
        my = belt + (0.185 if bus else 0.071)
        K.rod(mirror, m.dark, [s * (w - 0.06), belt, mz + 0.036], [s * (w + 0.096), my, mz], 0.027)
        mx = s * (w + (0.143 if bus else 0.071))
        rounded(K, mirror, m.dark if bus else m.paint, mx, my, mz, 0.17, 0.313 if bus else 0.104, 0.124, 0.049)
        rounded(K, mirror, m.alloy, mx, my, mz - 0.059, 0.145, 0.278 if bus else 0.08, 0.013)
        rounded(K, mirror, m.white, mx, my - 0.016, mz + 0.06, 0.112, 0.012, 0.009)
        if taxi:
            transfer = plaque(K, entry, "34 TKS 28", 0, 0, 0, 0.769, 0.154, s * pi / 2, None, "#19283a", "plate")
            # Conform both faces to the curved lower skin, with painted edges.
            geom = T.BoxGeometry(0.769, 0.154, 0.001, 20, 8, 1)
            p = geom.attributes.position
            for i in irange(p.count):
                z = 0.368 - s * p.getX(i)
                y = 0.425 + p.getY(i)
                p.setXYZ(i, -s * z, y, abs(skin(s, z, y)[0]) + 0.0138 + p.getZ(i))
            geom.computeVertexNormals()
            transfer.geometry = geom
            transfer.castShadow = False
            transfer.userData.nxNoShadow = True
        if bus:
            plaque(K, body, "M 0218", s * (w + 0.014), 1.066, 1.338, 0.69, 0.17, s * pi / 2, None, "#183857", "plate")
        if hatch:
            for part, a_3, b_3 in [[entry, pillar, front], [body, rear, pillar]]:
                def fn_4(t):
                    z = lerp(a_3 + 0.014, b_3 - 0.014, t)
                    h = 0.246 + 0.083 * div(front - z, front - rear) ** 2
                    return [skin(s, z, h)[0] + s * 0.014, h, z]
                K.pipe(part, m.alloy, line(fn_4), 0.009)

    for sign in sides:
        z0 = wind if sign > 0 else tail
        z1 = brow if sign > 0 else back
        def pane(u, v, *_, z0=z0, z1=z1, sign=sign):
            x = u * 2 - 1
            z = archZ(z0, z1, v)
            side, edgeY = take(across(1, z, v), 2)
            roofPoint = top(x, 1 if sign > 0 else 0)
            return [x * side, edgeY + lerp(0.041 * (1 - x * x), roofPoint[1] - crown(z1), v),
                z + sign * (1 - x * x) * (0.092 + 0.044 * math.sin(pi * v))]
        strip(body, m.glass, pane, 28, 20, 0.008, "windscreen")
        for k in [0, 1]:
            K.pipe(body, m.paint, line(lambda t: pane(k, t)), 0.069 if bus else 0.047, 12)
            K.pipe(body, roof if k else m.dark, line(lambda t: pane(t, k)), 0.03 if k else 0.018)
        if bus:
            strip(body, roof, lambda u, v: pane(u, 0.904 + v * 0.096), 20, 4, 0.044, "brow")
        if sign > 0:
            for u in [0.27, 0.71]:
                K.rod(body, m.dark, pane(u - 0.112, 0), pane(u, 0.085), 0.008)
                K.rod(body, m.dark, pane(u - 0.144, 0.071), pane(u + 0.152, 0.101), 0.011)
        def deck(u, v=undefined, *_, z0=z0, sign=sign):
            x = 2 * u - 1
            z = lerp(z0, sign * end, v)
            edge = skin(1, z, shoulder(z))[0]
            px = x * edge
            bow = (1 - x * x) * (0.041 * (1 - v) + 0.042 * math.sin(pi * v)) + 0.029 * math.sin(pi
                * v) * math.exp(-(abs(x) - 0.78) ** 2 * 68)
            return [px, shoulder(z) + bow, retreat(z, px) + sign * (1 - v) * 0.092 * (1 - x * x)]
        strip(body, m.paint, deck, 36, 26, 0.022, "bonnet" if sign > 0 else "boot")
        tip = sign * end
        def fn_5(u, v):
            x, y = take(skin(1, tip, lerp(bottom, shoulder(tip), v)), 2)
            px = x * (2 * u - 1)
            return [px, y, retreat(tip, px) - sign * (0.056 * (1 - v) ** 4 + 0.026 * v ** 6)]
        strip(body, m.paint, fn_5, 32, 18, 0.026, "valance")
        # Roll the leading edge under the bonnet into the painted nose.
        def fn_6(u, v):
            x, y, z = take(deck(u, 1), 3)
            return [x, y - 0.046 * (1 - math.cos(v * pi / 2)), z + sign * (0.014 * math.sin(v * pi) - 0.017 * v)]
        strip(body, m.paint, fn_6, 32, 8, 0.016, "rolledEdge")
        fascia(K, body, m, sign, end, bottom, shoulder(tip), width(tip), variant)

    if taxi:
        rounded(K, body, m.dark, 0, height - 0.006, -0.23, 0.458, 0.038, 0.187)
        rounded(K, body, m.paint, 0, height + 0.065, -0.23, 0.43, 0.133, 0.155, 0.042)
        for s_2 in sides:
            plaque(K, body, "TAKSİ", 0, height + 0.063, -0.23 + s_2 * 0.079, 0.349, 0.101, 0 if s_2 > 0 else pi,
                "#ffcf39", "#131d22", "grotesque")
    if bus:
        z = archZ(wind, brow, 0.795)
        route = K.group(body, 0, lerp(belt, height, 0.772), z + 0.147)
        route.rotation.x = math.atan2(wind - brow, height - belt)
        rounded(K, route, m.dark, 0, 0, 0, 1.43, 0.226, 0.065)
        plaque(K, route, "KADIKÖY - BOSTANCI", 0, 0, 0.034, 1.36, 0.193, 0, "#20232c", "#ffeac2")
        rounded(K, body, m.cream, 0, height - 0.022, -0.665, 1.231, 0.13, 1.117, 0.063)
        for i in range(9):
            K.box(body, m.dark, 0, height + 0.044, -0.961 + i * 0.079, 0.841, 0.005, 0.03)
    if hatch:
        rounded(K, body, m.dark, 0, crown(back) + 0.035, back - 0.049, roofW * 2.04, 0.064, 0.163)
        rounded(K, body, m.brake, 0, crown(back) + 0.035, back - 0.133, 0.42, 0.024, 0.012)
    return Obj(door=door, steering=steering, setDoor=setDoor)

def fascia(K, body, m, sign, end, bottom, high, width, variant):
    bus = variant == "dolmus"
    hatch = variant == "city_hatch"
    face = K.group(body, 0, 0, sign * end)
    face.rotation.y = pi if sign < 0 else 0
    brow = high - (0.187 if bus else 0.132)
    bumper = bottom + (0.139 if bus else 0.081)
    def setback(x, *_):
        return -(0.088 if bus else 0.145) * div(x, width) ** 2

    # Wrap the inserts around the nose instead of placing them on a flat board.
    def band(material, y=undefined, w=undefined, h=undefined, bulge=undefined, thickness=undefined, taper=0, *_):
        def fn(u, v):
            x = (2 * u - 1) * w * (1 - taper * (1 - v))
            return [x, y + h * (v - 0.5) + 0.018 * div(x, width) ** 2, setback(x) + bulge - 0.014 * (v * 2 - 1) ** 2]
        return shell(K, face, material, fn, Obj(nu=32, nv=8, thickness=thickness))

    band(m.paint, bumper, width * 0.975, 0.21 if bus else 0.154, 0.011, 0.068, 0.05)
    band(m.dark, bumper - 0.035, width * 0.944, 0.062, 0.029, 0.026)
    if sign > 0:
        gw = 0.456 if bus else 0.363 if hatch else 0.412
        grilleH = 0.291 if bus else 0.139 if hatch else 0.169
        band(m.well, brow - 0.023, gw, grilleH, 0.019, 0.023, 0.21)
        count = 5 if bus else 1 if hatch else 3
        for i in range(count):
            t = (i + 0.5) / count
            if variant == "istanbul_taxi":
                for k in range(-4, 4 + 1):
                    x = k * 0.076 + (0.018 if i % 2 else -0.018)
                    rounded(K, face, m.alloy, x, brow - 0.023 + grilleH * (t - 0.5), setback(x) + 0.037, 0.041, 0.011,
                        0.01)
            else:
                band(m.chrome if i == count - 1 else m.alloy, brow - 0.023 + grilleH * (t - 0.5), gw * lerp(0.783,
                    0.985, t), 0.023 if bus else 0.013, 0.036, 0.014)
        band(m.well, bumper + 0.106, width * 0.69, 0.141, 0.022, 0.026, -0.108)
        for s in sides:
            fog = K.group(face, s * (width - 0.126), bumper + 0.124, setback(width - 0.126) + 0.016)
            fog.rotation.y = s * (0.165 if bus else 0.31)
            K.egg(fog, m.dark, 0, 0, 0, 0.096, 0.05, 0.023, 24)
            K.egg(fog, m.white, 0, 0, 0.019, 0.057, 0.013, 0.009, 22)
            a = gw - 0.005
            b = width + (0.011 if bus else 0.041)
            lamp = K.group(face, 0, 0, 0)
            # Swept teardrop housing, continuing around the corner into the wing.
            def p(t, y=undefined, dz=undefined):
                if dz is undefined:
                    dz = 0
                x = lerp(a, b, t)
                return [s * x, brow + y + (0.103 if bus else 0.111 if hatch else 0.095) * t * t,
                    setback(x) - (0.024 if bus else 0.046) * t ** 6 + dz]
            def lens(mat, h, d, *_):
                return shell(K, lamp, mat, lambda u, v: p(0.006 + 0.988 * u, (2 * v - 1) * h * (0.09 + 0.91
                    * power(math.sin(pi * u), 0.47)), d + 0.012 * math.sin(pi * v)), Obj(nu=28, nv=8, thickness=0.014))
            lens(m.dark, 0.149 if bus else 0.059 if hatch else 0.078, 0.015)
            lens(m.alloy, 0.116 if bus else 0.042 if hatch else 0.059, 0.027)
            for u in [0.272, 0.591]:
                center = p(u, 0, 0.047)
                reflector = K.group(lamp, *center)
                reflector.rotation.y = s * (0.172 if bus else 0.34)
                K.egg(reflector, m.white, 0, 0, 0, 0.064 if bus else 0.038, 0.016 if hatch else 0.032, 0.013, 20)
                if not hatch:
                    K.ring(reflector, m.chrome, 0, 0, 0, 0.037, 0.004, 24, 6).rotation.x = 0
            strip = [p(t, (0.099 if bus else 0.045) * power(math.sin(pi * t), 0.5), 0.044) for t in [0.04, 0.27, 0.5,
                0.7, 0.865]]
            if hatch:
                push(strip, p(0.93, -0.025, 0.044), p(0.86, -0.116, 0.044), p(0.63, -0.138, 0.044))
            K.pipe(lamp, m.white, strip, 0.009)
            K.pipe(lamp, m.amber, [p(t, 0, 0.044) for t in [0.78, 0.84, 0.89]], 0.016)
    else:
        band(m.chrome, brow - 0.006, width * 0.6, 0.023, 0.016, 0.013)
        for s_2 in sides:
            x = s_2 * (width - (0.109 if bus else 0.187))
            lampBody = K.group(face, x, brow, setback(x) + 0.015)
            lampBody.rotation.y = s_2 * (0.164 if bus else 0.31)
            rounded(K, lampBody, m.red, 0, 0, 0, 0.147 if bus else 0.364, 0.343 if bus else 0.146, 0.052, 0.024)
            for d in [-1, 1]:
                lamp_2 = rounded(K, lampBody, m.white if d < 0 else m.brake, 0, d * (0.07 if bus else 0.029), 0.025,
                    0.089 if bus else 0.272, 0.087 if bus else 0.029, 0.012)
                lamp_2.name = "reverseLamp" if d < 0 else "brakeLamp"
    plate = "34 M 0218" if bus else "34 K 1874" if hatch else "34 TKS 28"
    y = bumper + 0.123 if sign > 0 else (brow + bumper) / 2
    rounded(K, face, m.dark, 0, y, 0.025, 0.546, 0.131, 0.032, 0.012)
    plaque(K, face, plate, 0.014, y, 0.043, 0.487, 0.106, 0, "#efefe8", "#1b202a", "plate")
    K.box(face, K.mat("#204b93"), -0.244, y, 0.043, 0.031, 0.106, 0.004)

