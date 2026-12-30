# SPDX-License-Identifier: MIT
# Translated from src/kinematics/sea_field.js. Do not edit.
import math
from ..js import (Obj, RangeError, at as js_at, default, div, fields, fold, freeze_data, get, has_own, is_finite,
    map_with, merge, nil, put, sign, text, undefined)
from ..core.math import clamp, ease, lerp
from .water_waves import breakingHeight, groupSpeed, seaComponents, wavenumberFor

SEA_PRESETS = freeze_data(Obj(harbour=freeze_data(Obj(wind=3.4, toward=38, fetch=8500, depth=4, choppiness=0.85,
    swell=freeze_data(Obj(height=0.085, wavelength=5.8, toward=12)))), ocean=freeze_data(Obj(wind=8.5, toward=32,
    fetch=32000, depth=16, choppiness=1.28, swell=freeze_data(Obj(height=0.68, wavelength=15, toward=-12))))))

def range_(v=undefined, key=undefined, lo=undefined, hi=undefined):
    if lo is undefined:
        lo = -math.inf
    if hi is undefined:
        hi = math.inf
    if not is_finite(v) or v < lo or v > hi:
        raise RangeError(f"createSeaField: invalid {text(key)}")
    return v

# Parallel depth contours. Keep frequency and alongshore wavenumber fixed,
# integrate the cross-shore phase and limit orbital compression before folding.
def profile(waves, depth=undefined, near=undefined, start=undefined, end=undefined, choppiness=undefined):
    n = 256 if near < depth else 1
    dz = (end - start) / n
    rows = []
    offshore = [Obj(kx=w.k * math.sin(w.heading), kz=w.k * math.cos(w.heading), cg=groupSpeed(w.k,
        depth)) for w in waves]
    bound = 0
    for i in range(n + 1):
        h = lerp(depth, near, div(i, n))
        previous = js_at(rows, i - 1)
        def fn(w, j):
            src = offshore[j]
            kx, kz, cg = src.kx, src.kz, src.cg
            k = wavenumberFor(w.omega, h) if i and near < depth else w.k
            across = sign(kz or 1) * math.sqrt(max(0, k * k - kx * kx)) if i and near < depth else kz
            phase = previous[j].phase + 0.5 * (previous[j].kz + across) * dz if i else w.phase + start * kz
            grown = w.amplitude * math.sqrt(div(cg, groupSpeed(k, h)))
            a = min(grown, 0.5 * breakingHeight(k, h))
            return Obj(kx=kx, kz=across, k=k, a=a, phase=phase)
        row = map_with(waves, fn)
        total = fold(row, lambda sum, w: sum + w.a, 0)
        gain = min(1, 0.39 * h / total) if total > 0 else 1
        strain = 0
        for j, w in enumerate(row):
            w.a *= gain
            w.dx = div(w.a * w.kx, w.k)
            w.dz = div(w.a * w.kz, w.k)
            if i:
                p = previous[j]
                strain += max(w.k, p.k) * max(w.a, p.a) + div(math.hypot(w.dx - p.dx, w.dz - p.dz), dz)
        bound = max(bound, strain)
        rows.append(row)
    chop = min(choppiness, 0.75 / max(1e-8, bound))
    active = [Obj() for _ in waves]
    # The mesh visits a whole row at once. No previous time enters the solution.
    lastZ = undefined
    def at_2(z, *_):
        nonlocal lastZ
        if z == lastZ:
            return active
        lastZ = z
        u = clamp(div(z - start, dz), 0, n)
        i = min(n - 1, math.floor(u))
        f = u - i
        inv = div(1, dz) if z >= start and z <= end else 0
        extra = z - clamp(z, start, end)
        for j in range(len(waves)):
            w = active[j]
            p = rows[i][j]
            q = rows[i + 1][j]
            w.kx = p.kx
            w.kz = lerp(p.kz, q.kz, f)
            w.k = math.hypot(w.kx, w.kz)
            w.phase = p.phase + 0.5 * (p.kz + w.kz) * f * dz + extra * w.kz
            w.a = lerp(p.a, q.a, f)
            w.dx = chop * lerp(p.dx, q.dx, f)
            w.dz = chop * lerp(p.dz, q.dz, f)
            w.az = (q.a - p.a) * inv
            w.dxz = chop * (q.dx - p.dx) * inv
            w.dzz = chop * (q.dz - p.dz) * inv
        return active
    return at_2

def createSeaField(opts=undefined):
    """Local metres, seconds and headings in degrees from +Z toward +X. The shore
    shoals toward +Z, ending at shore.depth metres of still water. shore.slope
    is the rise per metre, up to the offshore depth. Set swell to null for
    wind alone. Wind fields supply a fixed mean spectrum. An optional
    bathymetry(x,z) supplies local still-water depth for queries and shading.
    Dispersion uses the offshore reference depth or the linear shore profile.

    particleAt follows a parcel from its rest coordinates. sampleAt inverts
    that displacement at a boat's actual XZ. velocity is the parcel's m/s,
    heightRate the vertical rate at fixed XZ. slope is [dh/dx, dh/dz].
    """
    if opts is undefined:
        opts = Obj()
    preset = default(opts.preset, "harbour")
    if not has_own(SEA_PRESETS, preset):
        raise RangeError("createSeaField: unknown preset")
    src = merge(SEA_PRESETS[preset], opts)
    width, length, depth, wind, fetch, toward, swell, seed, choppiness, foam, shore = fields(src, width=24, length=18,
        depth=undefined, wind=undefined, fetch=undefined, toward=undefined, swell=undefined, seed=1,
        choppiness=undefined, foam=1, shore=None)
    range_(width, "width", 0.1, 1e5)
    range_(length, "length", 0.1, 1e5)
    range_(depth, "depth", 0.02, 1e4)
    range_(choppiness, "choppiness", 0, 3)
    range_(foam, "foam", 0, 2)
    range_(seed, "seed", -2147483648, 2147483647)
    speed = range_(wind.speed if get(wind, "isWindField") else wind, "wind", 0, 40)
    heading = range_(wind.toward if get(wind, "isWindField") else toward, "toward")
    if fetch != math.inf:
        range_(fetch, "fetch", 1)
    if swell is not None:
        range_(swell.height, "swell.height", 0, 100)
        range_(swell.wavelength, "swell.wavelength", 0.05, 1e4)
        range_(default(swell.toward, heading), "swell.toward")
    end = length / 2
    near = depth if shore is None else range_(shore.depth, "shore.depth", 0.02, depth)
    slope = min(0.18, div(depth - near, length)) if get(shore, "slope") is undefined else range_(shore.slope,
        "shore.slope", 0.001, 0.6)
    start = max(-end, end - div(depth - near, slope)) if near < depth else -end
    offshore = min(depth, near + slope * length)
    bathymetry = opts.bathymetry
    if bathymetry is not undefined and (not callable(bathymetry) or shore is not None):
        raise RangeError("createSeaField: supply either a bathymetry function or a shore profile")
    depthAt = (lambda x=undefined, z=undefined, *_: range_(bathymetry(x, z), "bathymetry", 0.02,
        1e4)) if bathymetry else (lambda _x=undefined, z=undefined, *_: clamp(near + slope * (end - z), near, offshore))
    waves = map_with([w for w in seaComponents(Obj(speed=speed, toward=heading, fetch=fetch, depth=offshore, seed=seed,
        swell=swell, count=9)) if w.amplitude > 0], (lambda value, *_: freeze_data(value)))
    at = profile(waves, offshore, near, start, end, choppiness)
    info = freeze_data(Obj(kind="sea_surface", preset=preset, width=width, length=length, depth=offshore, near=near,
        slope=slope, speed=speed, toward=heading, waves=freeze_data(waves), amplitude=fold(waves, lambda sum,
        w: sum + w.amplitude, 0)))

    def evaluate(x, z=undefined, t=undefined, out=undefined, invert=undefined):
        if not is_finite(x) or not is_finite(z) or not is_finite(t):
            raise RangeError("Sea coordinates and time must be finite")
        u = x
        v = z
        for step in range(24):
            row = at(v)
            X = u
            Y = 0
            Z = v
            vx = 0
            vy = 0
            vz = 0
            Xu = 1
            Xv = 0
            Yu = 0
            Yv = 0
            Zu = 0
            Zv = 1
            crest = 0
            for j in range(len(row)):
                w = row[j]
                omega = waves[j].omega
                phase = w.kx * u + w.phase - omega * t
                s = math.sin(phase)
                c = math.cos(phase)
                X += w.dx * c
                Y += w.a * s
                Z += w.dz * c
                vx += w.dx * omega * s
                vy -= w.a * omega * c
                vz += w.dz * omega * s
                Xu -= w.dx * w.kx * s
                Xv += w.dxz * c - w.dx * w.kz * s
                Yu += w.a * w.kx * c
                Yv += w.az * s + w.a * w.kz * c
                Zu -= w.dz * w.kx * s
                Zv += w.dzz * c - w.dz * w.kz * s
                crest += w.a * s * w.k
            jac = Xu * Zv - Xv * Zu
            if invert and max(abs(X - x), abs(Z - z)) > 1e-10:
                u -= div((X - x) * Zv - (Z - z) * Xv, jac)
                v -= div((Z - z) * Xu - (X - x) * Zu, jac)
                continue
            sx = div(Yu * Zv - Yv * Zu, jac)
            sz = div(Yv * Xu - Yu * Xv, jac)
            scale = 1 / math.sqrt(1 + sx * sx + sz * sz)
            h = depthAt(X, Z)
            cap = ease(0.19, 0.36, max(crest, 1 - jac)) * ease(0, 0.07, Y)
            spill = ease(0.19, 0.36, div(Y, h))
            if nil(out):
                out = Obj()
            if nil(out.position):
                out.position = []
            if nil(out.normal):
                out.normal = []
            if nil(out.slope):
                out.slope = []
            if nil(out.velocity):
                out.velocity = []
            put(out.position, 0, X)
            put(out.position, 1, Y)
            put(out.position, 2, Z)
            put(out.normal, 0, -sx * scale)
            put(out.normal, 1, scale)
            put(out.normal, 2, -sz * scale)
            put(out.slope, 0, sx)
            put(out.slope, 1, sz)
            put(out.velocity, 0, vx)
            put(out.velocity, 1, vy)
            put(out.velocity, 2, vz)
            out.height = Y
            out.heightRate = vy - sx * vx - sz * vz
            out.depth = h
            out.foam = clamp(foam * max(cap, spill))
            out.jacobian = jac
            return out
        raise RangeError("Sea displacement did not converge")

    def particleAt(x, z, t, out=undefined, *_):
        return evaluate(x, z, t, out, False)
    def sampleAt(x, z, t, out, *_):
        return evaluate(x, z, t, out, True)
    scratch = Obj()
    def heightAt(x, z=undefined, t=undefined, *_):
        return sampleAt(x, z, t, scratch).height
    return Obj(info=info, depthAt=depthAt, particleAt=particleAt, sampleAt=sampleAt, heightAt=heightAt)

