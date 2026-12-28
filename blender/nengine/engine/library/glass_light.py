# SPDX-License-Identifier: MIT
# Translated from src/library/glass_light.js. Do not edit.
"""NEngine Glass Light — coloured light that stained windows throw into a room

Stained panes stop the renderer's white sun, so what passes them has to be put back in colour.
The window's own panes and leads are drawn once into a small transmission map; the parallel
rays of the sun or moon carry that map onto the floor and walls, sheared and stretched as real
rays would, and clipped where a surface ends. The panes themselves glow with the sky behind
them. Furniture does not cut the thrown light.

Works with the physical lighting system: pass the same `sky` and `exposure`, and hand `tone`
and `tint` on to `createWindowLight` so the shaft and the soft skylight take the colour too.
"""
import math
from ..js import (Float32Array, Float64Array, Obj, RangeError, Uint16Array, assign, default, div, fields, freeze_data,
    get, irange, iround, length, map_with, rem, take, text, truthy, undefined)
from ..core import three as T
from ..core.light_color import linearLuminance

TEXEL = 0.008  # m
SUN_WIDTH = 0.0093  # rad, full angular width of the sun and the moon

def glazingOf(window):
    """Panes and leads of a stained window in its own XY metres, or `null` for clear glass."""
    return default(get(get(get(window, "userData"), "info"), "glazing"), None)

def transmissionMap(glazing, throwLength=3):
    """Light passed by a glazing as `{ width, height, x0, y0, data, tint }`: linear RGB per texel, row
    0 at the foot, softened by the sun's own width after `throwLength` metres. `tint` is the mean.
    """
    x0, x1, y0, y1 = math.inf, -math.inf, math.inf, -math.inf
    for pane in glazing.panes:
        for x, y, *_ in pane.points:
            x0 = min(x0, x)
            x1 = max(x1, x)
            y0 = min(y0, y)
            y1 = max(y1, y)
    texel = max(TEXEL, max(x1 - x0, y1 - y0) / 480)
    width = math.ceil((x1 - x0) / texel) + 6
    height = math.ceil((y1 - y0) / texel) + 6
    x0 -= 3 * texel
    y0 -= 3 * texel
    data = Float32Array(width * height * 3)
    # Even-odd scan fill, so holes cost nothing extra.
    def fill(loops=undefined, color=undefined, *_):
        for j in range(height):
            y = y0 + (j + 0.5) * texel
            cuts = []
            for loop in loops:
                for i in range(len(loop)):
                    ax, ay = take(loop[i], 2)
                    bx, by = take(loop[rem(i + 1, len(loop))], 2)
                    if (ay > y) != (by > y):
                        cuts.append(ax + div(y - ay, by - ay) * (bx - ax))
            cuts.sort()
            c = 0
            while c + 1 < len(cuts):
                i = max(0, math.ceil((cuts[c] - x0) / texel - 0.5))
                while i < width and x0 + (i + 0.5) * texel < cuts[c + 1]:
                    k = (j * width + i) * 3
                    data[k] = color[0]
                    data[k + 1] = color[1]
                    data[k + 2] = color[2]
                    i += 1
                c += 2
    for pane in glazing.panes:
        fill([pane.points, *(pane.holes if truthy(pane.holes) else [])], pane.color)
    for lead in glazing.leads:
        n = length(lead.points)
        i = 0
        while i < (n if lead.closed else n - 1):
            ax, ay = take(lead.points[i], 2)
            bx, by = take(lead.points[rem(i + 1, n)], 2)
            len_ = got if truthy(got := math.hypot(bx - ax, by - ay)) else 1
            ox, oy = -(by - ay) / len_ * (lead.width / 2), (bx - ax) / len_ * (lead.width / 2)
            fill([[[ax + ox, ay + oy], [bx + ox, by + oy], [bx - ox, by - oy], [ax - ox, ay - oy]]], [0, 0, 0])
            i += 1
    tint = [0, 0, 0]
    lit = 0
    for k in range(0, len(data), 3):
        on = data[k] + data[k + 1] + data[k + 2] > 0
        if on:
            lit += 1
            for c in range(3):
                tint[c] += data[k + c]
    for c in range(3):
        tint[c] /= max(1, lit)
    # Two box passes approximate the disc of the sun.
    reach = max(1, iround(SUN_WIDTH * throwLength / 2 / texel))
    for step, line, across in [[3, width * 3, height], [width * 3, 3, width]]:
        for pass_ in range(2):
            next_ = Float32Array(len(data))
            along = width if step == 3 else height
            for a in irange(across):
                for i in range(along):
                    for c in range(3):
                        sum = 0
                        for d in range(-reach, reach + 1):
                            q = i + d
                            if q >= 0 and q < along:
                                sum += data[a * line + q * step + c]
                        next_[a * line + i * step + c] = sum / (2 * reach + 1)
            data = next_
    return Obj(width=width, height=height, x0=x0, y0=y0, x1=x0 + width * texel, y1=y0 + height * texel, data=data,
        tint=tint)

def createGlassLight(K, parent, window, opts=undefined):
    """Lights a stained `window` standing in the frame of `parent` (a room or its shell).

      surfaces   planes that can catch the light: `{ origin, u, v, width, height, albedo }`, with
                 unit axes `u` and `v` whose cross product faces the room, in metres of `parent`.
                 `floorOf(shell)` gives a shell's floor
      depth      metres the panes sit behind the plane of the window's own origin

    Returns `{ update(sky, exposure, tone), tint, tone(tone), meshes }`. `update` is pure in the
    sky it is given and allocates nothing; the sun or the moon, whichever is brighter, throws the
    pattern. `tone(base)` colours a tone function by the glass, for `createWindowLight`.
    """
    surfaces, throwLength, transmission, glow, name = fields(opts, surfaces=undefined, throwLength=3, transmission=1,
        glow=1, name=undefined)
    if name is undefined:
        name = f"{text(window.name)}.light"
    fn = "createGlassLight"
    glazing = glazingOf(window)
    if not glazing:
        raise RangeError(f"{fn}: {text(get(window, "name") or "object")} has no stained glazing")
    if not isinstance(surfaces, list) or not len(surfaces):
        raise RangeError(f"{fn}: at least one surface is needed to catch the light")
    map = transmissionMap(glazing, throwLength)
    rgba = Uint16Array(map.width * map.height * 4)
    for i in irange(map.width * map.height):
        for c in range(3):
            rgba[i * 4 + c] = T.DataUtils.toHalfFloat(map.data[i * 3 + c])
        rgba[i * 4 + 3] = T.DataUtils.toHalfFloat(1)
    texture = T.DataTexture(rgba, map.width, map.height, T.RGBAFormat, T.HalfFloatType)
    texture.magFilter = T.LinearFilter
    texture.minFilter = T.LinearFilter
    texture.needsUpdate = True

    # Window plane in the parent's metres: origin at the map's foot corner, axes along its sides.
    window.updateWorldMatrix(True, False)
    parent.updateWorldMatrix(True, False)
    local = T.Matrix4().copy(parent.matrixWorld).invert().multiply(window.matrixWorld)
    def at(x=undefined, y=undefined, *_):
        return T.Vector3(x, y, default(glazing.z, 0)).applyMatrix4(local)
    corner = at(map.x0, map.y0)
    right = at(map.x1, map.y0).sub(corner)
    up = at(map.x0, map.y1).sub(corner)
    normal = T.Vector3().crossVectors(right, up)
    size = [right.length(), up.length()]

    def fn_2(s, i):
        geometry = T.BufferGeometry()
        geometry.setAttribute("position", T.BufferAttribute(Float32Array(8 * 3), 3))
        geometry.setAttribute("uv", T.BufferAttribute(Float32Array(8 * 2), 2))
        geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7])
        material = T.MeshBasicMaterial(Obj(map=texture, transparent=True, depthWrite=False, blending=T.AdditiveBlending,
            side=T.DoubleSide, toneMapped=False, fog=False))
        material.name = "glassLight"
        mesh = T.Mesh(geometry, material)
        mesh.name = f"{name}.{text(i)}"
        mesh.frustumCulled = False
        mesh.visible = False
        assign(mesh.userData, Obj(nxShadowSet=True, nxNoCollide=True, nxNoBake=True, nxAtmospheric=True, nxOpen="sheet",
            nxNoFrame=True, nxNoOcclude=True))
        parent.add(mesh)
        u = T.Vector3(*s.u)
        v = T.Vector3(*s.v)
        return Obj(mesh=mesh, material=material, geometry=geometry, s=s, u=u, v=v, n=T.Vector3().crossVectors(u,
            v).normalize(), o=T.Vector3(*s.origin))
    patches = map_with(surfaces, fn_2)

    ray = T.Vector3()
    p = T.Vector3()
    from_ = Float64Array(32)
    to = Float64Array(32)
    white = [1, 1, 1]

    # Shadow of the window rectangle on a surface, clipped to it: `a, b, mapU, mapV` per corner.
    def project(patch, *_):
        nonlocal from_, to
        s, u, v, n, o = patch.s, patch.u, patch.v, patch.n, patch.o
        facing = -ray.dot(n)
        if facing < 0.02:
            return 0
        count = 4
        for c in range(4):
            mu = 1 if c == 1 or c == 2 else 0
            mv = 1 if c > 1 else 0
            p.copy(corner).addScaledVector(right, mu).addScaledVector(up, mv).sub(o)
            t = div(p.dot(n), facing)
            if t < 0:
                return 0
            p.addScaledVector(ray, t)
            from_[c * 4] = p.dot(u)
            from_[c * 4 + 1] = p.dot(v)
            from_[c * 4 + 2] = mu
            from_[c * 4 + 3] = mv
        for side in range(4):
            k = side >> 1
            limit = (s.height if k else s.width) if side % 2 else 0
            sign = -1 if side % 2 else 1
            m = 0
            for i in range(count):
                q = i * 4
                r = rem(i + 1, count) * 4
                da = (from_[q + k] - limit) * sign
                db = (from_[r + k] - limit) * sign
                if da >= 0:
                    for e in range(4):
                        to[m * 4 + e] = from_[q + e]
                    m += 1
                if da * db < 0:
                    w = div(da, da - db)
                    for e in range(4):
                        to[m * 4 + e] = from_[q + e] + (from_[r + e] - from_[q + e]) * w
                    m += 1
            swap = from_
            from_ = to
            to = swap
            count = m
            if count < 3:
                return 0
        return count

    def update(sky=undefined, exposure=undefined, tone=undefined, *_):
        if tone is undefined:
            tone = None
        sun = sky.sunLux >= sky.moonLux
        lux = (sky.sunLux if sun else sky.moonLux) * transmission
        toward = sky.sunDir if sun else sky.moonDir
        color = tone(sky.sunColor if sun else sky.moonColor, "key") if tone else sky.sunColor if sun else sky.moonColor
        ray.set(-toward[0], -toward[1], -toward[2])
        # Light has to come from behind the glass.
        through = ray.dot(normal) > 0
        y = max(1e-6, linearLuminance(color))
        for i in range(len(patches)):
            patch = patches[i]
            count = project(patch) if through and lux * exposure.scale > 1e-6 else 0
            patch.mesh.visible = count > 0
            if not count:
                continue
            src = patch.geometry.attributes
            position, uv = src.position, src.uv
            for c in range(8):
                q = min(c, count - 1) * 4
                p.copy(patch.o).addScaledVector(patch.u, from_[q]).addScaledVector(patch.v,
                    from_[q + 1]).addScaledVector(patch.n, 0.0025)
                position.setXYZ(c, p.x, p.y, p.z)
                uv.setXY(c, from_[q + 2], from_[q + 3])
            position.needsUpdate = True
            uv.needsUpdate = True
            # Reflected radiance of a matt surface under the light the glass lets by.
            radiance = lux * exposure.scale * -ray.dot(patch.n) * default(patch.s.albedo, 0.3) / math.pi / y
            patch.material.color.setRGB(color[0] * radiance, color[1] * radiance, color[2] * radiance)
        # Each pane shows the sky behind it, or a little of the sun when that stands in line.
        nits = sky.skyLux / math.pi + (0.012 * lux if through else 0)
        window.userData.api.setDaylight(min(1.3, nits * exposure.scale * glow))

    peak = max([*map.tint, 1e-6])
    tint = freeze_data([c / peak for c in map.tint])
    def tone(base=undefined, *_):
        if base is undefined:
            base = None
        return lambda c=undefined, role=undefined, *_: [v * tint[i] for i, v in enumerate((base(c,
            role) if base else c or white))]
    return Obj(update=update, tint=tint, 
# Mean transmitted share of white light.
transmittance=linearLuminance(map.tint), tone=tone, meshes=freeze_data([q.mesh for q in patches]), size=size)

def floorOf(shell, opts=undefined):
    """Floor of a room shell as a light-catching surface."""
    opts = default(opts, Obj())
    albedo = opts.albedo
    if albedo is undefined:
        albedo = 0.25
    src = shell.userData.info or Obj()
    width, depth = src.width, src.depth
    if not width > 0 or not depth > 0:
        raise RangeError("floorOf: expected a shell with a width and a depth")
    return Obj(origin=[-width / 2, 0, depth / 2], u=[1, 0, 0], v=[0, 0, -1], width=width, height=depth, albedo=albedo)

