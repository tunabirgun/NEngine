# SPDX-License-Identifier: MIT
# Translated from src/library/flags.js. Do not edit.
import math
from ..js import (Float32Array, Map, Obj, RangeError, Uint16Array, Uint8Array, assign, at, div, every,
    fields as js_fields, fill, has_own, irange, is_finite, nil, number, rem, text, truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, ease, hash01, hashSeed, lerp, pi, tau)
from .ferry_emblem import crossedAnchors
from ..kinematics.wind_field import createWindField
from .common import expose, uid
from .streetscape.raster import ellipse, rectPath, rgb, Sheet
from .surface_craft import createTextileCraftTexture

fields = Obj(turkish="#C6162D", municipal="#15598A", ferry="#EBA12D", plain="#F0ECDD")
ivory = "#F7F4E9"
stock = Map()
columns = 45
rows = 14
stride = columns + 1

def artwork(variant, ground, aspect):
    # Keep the national emblem circular on custom cuts. On a cut narrower
    # than the hoist, fit the motif to the available width.
    sx = 1.5 / max(1, aspect)
    sy = min(1, aspect)
    sleeve = sx / 30
    sheet = Sheet(1.5, 1, 336).each(lambda *_: ground)
    if variant == "turkish":
        # Turkish Flag Law 2893, dimensions A-F in units of hoist height.
        # A starts at the inside of the sleeve. E runs between the two left tangents.
        outer = div(1, 30) + div(1, 2)
        inner = outer + div(1, 16)
        star = inner - div(1, 5) + div(1, 3) + div(1, 8)
        def fn(_, i):
            a = i * pi / 5
            r = ((3 - math.sqrt(5)) / 2 if truthy(rem(i, 2)) else 1) / 8
            return [sx * (star - r * math.cos(a)), 0.5 + sy * r * math.sin(a)]
        fill(fill(fill(sheet, ellipse(sx * outer, 0.5, sx / 4, sy / 4, 144), ivory), ellipse(sx * inner, 0.5, sx / 5,
            sy / 5, 144), ground), [[fn(undefined, i) for i in range(10)]], ivory)
    elif variant == "municipal":
        # A three-span bridge above two currents.
        for x in [0.49, 0.75, 1.01]:
            sheet.line(ellipse(x, 0.54, 0.13, 0.29 if x == 0.75 else 0.19, 32, pi, tau)[0], 0.052, ivory)
        for y in [0.635, 0.725]:
            sheet.line([[0.315 + 0.87 * i / 48, y + 0.021 * math.sin(tau * i / 16)] for i in range(49)], 0.041,
                "#8FDACD")
    elif variant == "ferry":
        fill(sheet, rectPath(0, 0.125, 1.5, 0.75), ivory)
        crossedAnchors(sheet, 0.75, 0.5, 0.683, ivory)
    fill(fill(fill(sheet, rectPath(0, 0, sleeve, 1), "#E7E1CE"), rectPath(sleeve - 0.005, 0, 0.005, 1), "#A99F88"),
        rectPath(sleeve - 0.011, 0, 0.003, 1), ivory, Obj(keep=lambda _, y, *_rest: number(rem(y * 75, 1) < 0.68)))
    sheet.line([[sleeve, 0.013], [1.487, 0.013], [1.487, 0.987], [sleeve, 0.987]], 0.004, "#251E19", Obj(alpha=0.16))
    return sheet

def bunting(K, variant, color, aspect):
    # Bound the shared material set to the standard cuts in each atelier.
    standard = color == at(fields, variant) and abs(aspect - 1.5) < 1e-9
    if standard and (not nil(got := stock.get(K)) and got.has(variant)):
        return stock.get(K).get(variant)
    ground = rgb("#" + text(T.Color(color).getHexString()))
    src = artwork(variant, ground, aspect)
    W, H, data = src.W, src.H, src.data
    # Three by two repeats of the same linen across the dyes, hems and tape.
    cloth = createTextileCraftTexture("linen", Obj(width=W / 3, height=H / 2, tile=[1 / 3, 1 / 2]))
    weave = cloth.bumpMap.image
    y = 0
    i = 0
    while y < H:
        x = 0
        while x < W:
            thread = weave.data[round(4 * (rem(y, weave.height) * weave.width + rem(x, weave.width)))]
            light = 1 + (thread - 128) / 1250
            for k in range(3):
                data[i + k] *= light
            x += 1
            i += 4
        y += 1
    map = T.DataTexture(Uint8Array(data.buffer), W, H)
    assign(map, Obj(colorSpace=T.SRGBColorSpace, magFilter=T.LinearFilter, minFilter=T.LinearMipmapLinearFilter,
        generateMipmaps=True, anisotropy=4, needsUpdate=True))
    material = K.mapped(map, 1, 0, Obj(name="flag." + text(variant), bumpMap=cloth.bumpMap, bumpScale=0.00065,
        roughnessMap=cloth.roughnessMap))
    if standard:
        if not stock.has(K):
            stock.set(K, Map())
        stock.get(K).set(variant, material)
    return material

def checkWind(wind):
    if not is_finite(wind) or wind < 0:
        raise RangeError("createFlag: expected nonnegative wind in m/s")

def createFlag(K, parent, opts=undefined):
    """Bottom of the hoist at the origin, fly along +X. Seek in seconds, yaw in
    radians about +Y. Overrides apply to one sample and never accumulate.
    """
    if opts is undefined:
        opts = Obj()
    variant, width, height, wind, seed, x, y, z, yaw, name = js_fields(opts, variant="turkish", width=1.8, height=1.2,
        wind=5, seed=1, x=0, y=0, z=0, yaw=0, name=undefined)
    if not isinstance(variant, str) or not has_own(fields, variant):
        raise RangeError("createFlag: unknown variant")
    if not every([width, height, x, y, z, yaw], is_finite) or width <= 0 or height <= 0 or width > (2**53
            - 1) or height > (2**53 - 1):
        raise RangeError("createFlag: expected finite placement and positive dimensions")
    if not isinstance(seed, str) and not is_finite(seed):
        raise RangeError("createFlag: invalid seed")
    checkWind(wind)

    # Keep the two faces and their narrow returns closed. All copies of a point
    # follow the same material coordinates, including the reverse of the emblem.
    geometry = T.BoxGeometry(columns, rows, 2, columns, rows, 1)
    src = geometry.attributes
    position, normal, uv = src.position, src.normal, src.uv
    point = Uint16Array(position.count)
    offset = Float32Array(position.count)
    surface = Float32Array(3 * stride * (rows + 1))
    for k in irange(position.count):
        i = (-1 if normal.getZ(k) < 0 else 1) * position.getX(k) + div(columns, 2)
        j = position.getY(k) + div(rows, 2)
        uv.setXY(k, i / columns, 1 - j / rows)
        point[k] = 3 * (j * stride + i)
        offset[k] = position.getZ(k) * height * (0.0016 if i <= 1 else 0.0006)
    # Mirror the back's winding with its grid. Matching diagonals keep opposite
    # faces of a twisted cell apart even when the cloth is thinner than the fold.
    index = geometry.index.array
    for k in range(0, len(index), 3):
        if normal.getZ(index[k]) < 0:
            index[k], index[k + 1] = index[k + 1], index[k]
    position.setUsage(T.DynamicDrawUsage)
    normal.setUsage(T.DynamicDrawUsage)
    material = bunting(K, variant, at(fields, variant) if nil(opts.color) else opts.color, div(width, height))
    g = K.dynamic(parent, uid("Flag", name), x, y, z)
    mesh = K.solid(K.mesh(g, geometry, material))
    mesh.name = "flagCloth"
    mesh.castShadow = mesh.receiveShadow = True
    assign(mesh.userData, Obj(nxNoBake=True, nxDynamicVertices=True))
    geometry.userData.nxShells = [Obj(name=mesh.name, start=0, count=geometry.index.count, solid=True, open=None)]

    air = createWindField(Obj(speed=5, toward=90, roughness="open_sea", seed=hashSeed(seed)))
    phase = tau * hash01(seed, 1)
    ripple = tau * hash01(seed, 2)
    step = width / columns
    rate = clamp(math.sqrt(div(1.8, width)), 0.6, 1.5)
    twist = min(1, div(1.5 * height, width))

    def update(t=undefined, opts=undefined, *_):
        speed, heading = js_fields(opts, wind=wind, yaw=yaw)
        if not is_finite(t) or abs(t) > (2**53 - 1) or not is_finite(heading):
            raise RangeError("createFlag: expected a safe time in seconds and finite yaw")
        checkWind(speed)
        # Interpolate the damped gust from luff to fly. Crossfade travelling modes
        # as the breeze rises so changing the wind never resets the wave phase.
        head = div(air.respond(0, 10, 0, t, 0.82, 0.76), air.speed)
        tail = div(air.respond(width, 10, 0, t, 0.82, 0.76), air.speed)
        clock = tau * rate * t
        for j in range(rows + 1):
            v = div(j, rows)
            across = (v - 0.5) * twist
            px = 0
            py = height * v
            pz = 0
            k = j * stride * 3
            surface[(k := k + 1) - 1] = px
            surface[(k := k + 1) - 1] = py
            surface[(k := k + 1) - 1] = pz
            for i in range(1, columns + 1):
                u = (i - 0.5) / columns
                gust = lerp(head, tail, u)
                local = speed * (1 + gust)
                slack = 1 / (1 + (local / 2.05) ** 2)
                fast = ease(3, 10, local)
                load = (1 - slack) * (0.21 + 0.79 * u)
                a = tau * 1.09 * u - 0.97 * clock + phase + 0.85 * across - gust
                b = tau * 1.64 * u - 1.89 * clock + ripple - 1.16 * across - 1.5 * gust
                curl = math.sin(tau * 2.8 * u - 2.83 * clock + phase + 2.5 * across)
                fold = math.sin(tau * (2.6 * u - 0.57 * across) + ripple)
                turn = 0.86 * slack * fold + load * ((0.92 - 0.61 * fast) * math.sin(a) + (0.27 + 0.48 * fast)
                    * math.sin(b) + 0.22 * u * curl)
                pitch = -slack * (1.13 + 0.27 * u) + load * (0.083 * math.cos(a) + 0.052 * curl)
                # Integrate unit tangents along each strip to keep the cut length,
                # even when gravity gathers the whole fly down alongside the pole.
                run = step * math.cos(pitch)
                px += run * math.cos(turn)
                py += step * math.sin(pitch)
                pz += run * math.sin(turn)
                surface[(k := k + 1) - 1] = px
                surface[(k := k + 1) - 1] = py
                surface[(k := k + 1) - 1] = pz
        for k in irange(position.count):
            p = point[k]
            position.setXYZ(k, surface[p], surface[p + 1], surface[p + 2] + offset[k])
        position.needsUpdate = True
        geometry.computeVertexNormals()
        geometry.computeBoundingBox()
        geometry.computeBoundingSphere()
        g.rotation.y = heading
        return g

    update(0)
    return expose(g, Obj(update=update), Obj(), Obj(variant=variant, width=width, height=height, seed=seed, wind=wind))

