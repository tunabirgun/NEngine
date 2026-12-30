# SPDX-License-Identifier: MIT
# Translated from src/library/snow_cover.js. Do not edit.
"""Regular-grid adaptation of the sky exposure and local stability tests in
Paul Fearing, Computer Modelling Of Fallen Snow (SIGGRAPH 2000).
https://cgl.ethz.ch/Downloads/Seminar_Arbeiten/2002_03/fearingSiggraph2000.pdf
"""
import math
from ..js import (Float32Array, Float64Array, Map, Obj, RangeError, Uint32Array, assign, at, default, div, every,
    fields, fill, irange, iround, is_finite, is_integer, is_number, is_view, length, nil, set_item, sign, sort, take,
    text, undefined)
from ..core import three as T
from ..kinematics.fallout import REPOSE_ANGLE
from .common import expose, uid
from .terrain.kit import createField

# A central ray and a small disk of oblique rays looking back into the wind.
def skyExposure(opts, item, spread, steps):
    nx, nz, dx, dz, h = opts.nx, opts.nz, opts.dx, opts.dz, opts.h
    wx, wz = take(item, 2)
    exposure = Float64Array(length(h))
    rays = 9
    goldenAngle = math.pi * (3 - math.sqrt(5))
    for r in range(rays):
        radius = spread * math.sqrt(div(r, rays - 1))
        u = div(radius * math.cos(r * goldenAngle) - wx, dx)
        v = div(radius * math.sin(r * goldenAngle) - wz, dz)
        rate = max(abs(u), abs(v))
        for j in irange(0, nz, last=True):
            for i in irange(0, nx, last=True):
                a = j * (nx + 1) + i
                clear = True
                k = 1
                while rate and k <= steps:
                    rise = div(k, rate)
                    x = i + iround(u * rise)
                    z = j + iround(v * rise)
                    if x < 0 or z < 0 or x > nx or z > nz:
                        break
                    if h[z * (nx + 1) + x] > h[a] + rise:
                        clear = False
                        break
                    k += 1
                if clear:
                    exposure[a] += 1
    return [n / rays for n in exposure]

# Simultaneous transfers across each edge once. Each of four neighbours can
# take at most a quarter of the donor's layer, never any of the ground.
def settle(opts=undefined, depth=undefined, change=undefined, repose=undefined, iterations=undefined):
    nx, nz, dx, dz, h = opts.nx, opts.nz, opts.dx, opts.dz, opts.h
    slope = math.tan(repose * math.pi / 180)

    def transfer(a, b, limit):
        drop = h[a] + depth[a] - (h[b] + depth[b])
        excess = abs(drop) - limit
        if excess <= 0:
            return
        flow = sign(drop) * min((depth[a] if drop > 0 else depth[b]) / 4, 0.24 * excess)
        change[a] -= flow
        change[b] += flow

    for pass_ in irange(iterations):
        fill(change, 0)
        for j in irange(0, nz, last=True):
            for i in irange(0, nx, last=True):
                a = j * (nx + 1) + i
                if i < nx:
                    transfer(a, a + 1, dx * slope)
                if j < nz:
                    transfer(a, a + nx + 1, dz * slope)
        most = 0
        for i in range(len(depth)):
            depth[i] += change[i]
            most = max(most, abs(change[i]))
        if most < 1e-7:
            break

def createSnowCover(K, parent, opts=undefined):
    """Snow over a createField grid. Drift is [x,z] travel per metre fallen.
    setDepth takes the absolute open-sky depth in metres, or a row-major array
    of already deposited depths. setFootfalls accepts sole centres in metres
    {time, x, z, yaw, scale, surface}, yaw from +Z towards +X. Call setTime
    in seconds before updating snowfall. Only the snow surface takes prints.
    """
    if opts is undefined:
        opts = Obj()
    field, drift, spread, steps, iterations, repose, color, initial = fields(opts, field=undefined, drift=[0, 0],
        spread=0.32, steps=24, iterations=24, repose=undefined, color="#E6EBEF", depth=0)
    if repose is undefined:
        repose = REPOSE_ANGLE.snow
    src = default(field, Obj())
    x0, x1, z0, z1, nx, nz, dx, dz, h, back = src.x0, src.x1, src.z0, src.z1, src.nx, src.nz, src.dx, src.dz, src.h, src.back
    if not every([x0, x1, z0, z1, dx, dz], is_finite) or not (dx > 0 and dz > 0) or not all(is_integer(n) and n > 0
            for n in [nx, nz]) or dx != div(x1 - x0, nx) or dz != div(z1 - z0, nz) or (undefined if nil(back)
            else length(back)) != nx * nz or not isinstance(h, Float64Array) or len(h) != (nx + 1) * (nz
            + 1) or not every(h, is_finite):
        raise RangeError("createSnowCover: expected a finite terrain field from createField")
    if not isinstance(drift,
            list) or len(drift) != 2 or not is_finite(drift[0]) or not is_finite(drift[1]) or not is_finite(spread) or spread < 0 or not is_integer(steps) or steps < 1 or not is_finite(repose) or repose < 0 or repose >= 90 or not is_integer(iterations) or iterations < 0:
        raise RangeError("createSnowCover: invalid drift, spread, steps, repose angle or iterations")

    def checkDepth(amount):
        if is_finite(amount) and amount >= 0:
            return
        if not isinstance(amount, list) and not is_view(amount) or len(amount) != len(h):
            raise RangeError("createSnowCover: expected nonnegative depth or one depth per grid point")
        for v in amount:
            if not is_finite(v) or v < 0:
                raise RangeError("createSnowCover: invalid deposit depth")

    checkDepth(initial)
    exposure = skyExposure(field, drift, spread, steps)
    depth = Float64Array(len(h))
    change = Float64Array(len(h))
    top = createField(Obj(x0=x0, x1=x1, z0=z0, z1=z1, step=[dx, dz]), lambda *_: 0)
    top.back.set(back)
    geometry = T.BufferGeometry()
    pos = T.Float32BufferAttribute(Float32Array(3 * len(h)), 3)
    geometry.setAttribute("position", pos)
    geometry.setIndex(T.BufferAttribute(Uint32Array(6 * nx * nz), 1))
    for j in irange(0, nz, last=True):
        for i in irange(0, nx, last=True):
            pos.setXYZ(j * (nx + 1) + i, top.X(i), 0, top.Z(j))
    g = K.dynamic(parent, uid("SnowCover", opts.name))
    mesh = K.mesh(g, geometry, K.mat(color, 0.9, 0, Obj(unique=True)))
    mesh.name = f"{text(g.name)}.snow"
    mesh.castShadow = mesh.receiveShadow = True
    assign(mesh.userData, Obj(nxOpen="sheet", nxNoBake=True, nxNoCollide=True, nxDynamicGeometry=True))

    # Same tread, roll and compression as Blender solver/footprints.py.
    # Store only touched vertices. Re-evaluate on seeks from the settled field.
    hits = []
    seconds = 0
    cells = Map()
    def clamp(x, *_):
        return min(1, max(0, x))

    def indexTracks():
        for i in cells.keys():
            pos.setY(i, set_item(top.h, i, h[i] + depth[i]))
        cells.clear()
        for item in hits:
            time, x, z, yaw, scale, surface = item.time, item.x, item.z, item.yaw, item.scale, item.surface
            if surface != "snow":
                continue
            r = 0.27 * scale
            c = math.cos(yaw)
            s = math.sin(yaw)
            left = max(0, math.ceil(div(x - r - x0, dx)))
            right = min(nx, math.floor(div(x + r - x0, dx)))
            start = max(0, math.ceil(div(z - r - z0, dz)))
            end = min(nz, math.floor(div(z + r - z0, dz)))
            for j in irange(start, end, last=True):
                for i in irange(left, right, last=True):
                    k = j * (nx + 1) + i
                    d = at(depth, k)
                    if not d:
                        continue
                    px = div(top.X(i) - x, scale)
                    pz = div(top.Z(j) - z, scale)
                    u = px * c - pz * s
                    v = px * s + pz * c
                    sole = min(math.hypot(u / 0.070, (v + 0.073) / 0.065), math.hypot(u / 0.077, (v - 0.052) / 0.101))
                    if sole >= 1.94:
                        continue
                    tread = clamp((1.2 - sole) / 0.3)
                    rim = min(0.007, d * 0.25) * math.exp(-((sole - 1.43) / 0.27) ** 2)
                    relief = -min(0.027, d) * tread + rim * (1 - tread)
                    strike = time + 0.041 * clamp((v + 0.11) / 0.26)
                    old = cells.get(k)
                    if not old or relief < 0 and old.relief >= 0 or (relief < 0) == (old.relief < 0) and strike < old.strike:
                        cells.set(k, Obj(strike=strike, relief=relief))
        return setTime(seconds, True)

    def setFootfalls(events=undefined, *_):
        nonlocal hits
        def fn(opts):
            time, x, z, yaw, scale, surface = fields(opts, time=undefined, x=undefined, z=undefined, yaw=0, scale=1,
                surface="snow")
            if not every([time, x, z, yaw, scale], is_finite) or scale <= 0 or not surface:
                raise RangeError("Expected finite footfalls with positive scale and a surface")
            return Obj(time=time, x=x, z=z, yaw=yaw, scale=scale, surface=surface)
        hits = sort([fn(v) for v in events], lambda a, b: a.time - b.time)
        return indexTracks()

    def setTime(t, dirty=undefined, *_):
        nonlocal seconds
        if dirty is undefined:
            dirty = False
        if not is_finite(t):
            raise RangeError("Expected finite seconds")
        seconds = t
        for item in cells:
            i, part = take(item, 2)
            strike, relief = part.strike, part.relief
            y = h[i] + depth[i] + relief * clamp((t - strike) / 0.042)
            if at(top.h, i) != y:
                dirty = True
                pos.setY(i, set_item(top.h, i, y))
        if dirty:
            pos.needsUpdate = True
            geometry.computeVertexNormals()
            geometry.computeBoundingBox()
            geometry.computeBoundingSphere()
        return g

    def setDepth(amount, *_):
        checkDepth(amount)
        if is_number(amount):
            for i in range(len(depth)):
                depth[i] = amount * exposure[i]
        else:
            depth.set(amount)
        settle(field, depth, change, repose, iterations)
        for i in range(len(depth)):
            pos.setY(i, set_item(top.h, i, h[i] + depth[i]))
        # Match the terrain diagonals and omit bare triangles to avoid z-fighting.
        count = 0

        def face(a, b=undefined, c=undefined, *_):
            nonlocal count
            if not (at(depth, a) or at(depth, b) or at(depth, c)):
                return
            geometry.index.array[(count := count + 1) - 1] = a
            geometry.index.array[(count := count + 1) - 1] = b
            geometry.index.array[(count := count + 1) - 1] = c

        for j in irange(nz):
            for i in irange(nx):
                a = j * (nx + 1) + i
                b = a + 1
                d = a + nx + 1
                c = d + 1
                if at(back, j * nx + i):
                    face(a, d, b)
                    face(b, d, c)
                else:
                    face(a, d, c)
                    face(a, c, b)
        fill(geometry.index.array, 0, count)
        geometry.setDrawRange(0, count)
        geometry.index.needsUpdate = True
        mesh.visible = count > 0
        return indexTracks()

    setDepth(initial)
    return expose(g, Obj(setDepth=setDepth, setFootfalls=setFootfalls, setTime=setTime, heightAt=top.heightAt), Obj(),
        Obj(kind="snow_cover", depth=depth, exposure=exposure, mesh=mesh))

