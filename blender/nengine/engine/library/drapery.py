# SPDX-License-Identifier: MIT
# Translated from src/library/drapery.js. Do not edit.
"""NEngine Drapery — hanging cloth that gathers, flares and moves in air

A panel keeps its cloth: the narrower its heading is drawn, the deeper its folds, because the
width of fabric between two rings does not change. Folds are pinched and nearly even at the
heading, wander to unequal widths as they fall, and open into a slight flare at the hem.

Air bends the panel as it would a sheet of its own weight: at each height the cloth leans until
gravity balances the pressure there, and the lean adds up on the way down. The pressure is
averaged over the last half second of air, which gives the lag of real cloth and still makes
the shape a pure function of the time asked for.
"""
import math
from ..js import (Float32Array, Float64Array, Obj, at as js_at, div, fields, fill, fold as js_fold, irange, iround,
    power, push, text, undefined)
from ..core import three as T
from ..core.math import hash01
from ..kinematics.wind_field import airVelocity
from .physical import AIR_DENSITY, GRAVITY

PI = math.pi
TAU = PI * 2
sin = math.sin
cos = math.cos
sqrt = math.sqrt
abs_ = abs
exp = math.exp

PER_FOLD = 10
ROWS = 22
TAPS = 5  # past moments of air behind each shape
TAP_STEP = 0.12  # s
LEVELS = 5  # heights at which air is sampled
DRAG = 1.2

def createDrape(K, parent, material, opts):
    """Builds one panel under `parent`, heading at y = 0, running from x = 0 toward `s`. `w` is the
    width it covers when closed, `drop` its length. `fullness` is cloth width over `w`, `areal`
    the cloth's own mass (kg/m^2), `back` how far it may swing toward the wall behind it.

    Returns `{ mesh, shape(gather), air(t, airAt), edge(y, out), ring(i, count) }`. `gather` is the
    width of the heading in metres. `airAt(x, y, z, t, out)` writes the world air velocity (m/s)
    at a world point into `out` and returns it; a wind field does as well, and `null` is still air.
    Nothing is allocated.
    """
    w, drop, s, folds, fullness, areal, thickness, back, seed = fields(opts, w=undefined, drop=undefined, s=1, folds=7,
        fullness=1.9, areal=0.3, thickness=0.003, back=0.05, seed=0)
    cols = folds * PER_FOLD
    wide = cols + 1
    count = wide * (ROWS + 1)
    pos = Float32Array(count * 6)
    nrm = Float32Array(count * 6)
    uv = Float32Array(count * 4)

    # Share of the heading and of the hem taken by each fold, and how deep each one runs.
    def spread(name, amount=undefined):
        raw = [1 + amount * (2 * hash01(f"{text(name)}.{text(seed)}", k) - 1) for k in irange(folds)]
        sum = js_fold(raw, lambda a, b: a + b, 0)
        return [div(v, sum) for v in raw]
    head = spread("head", 0.12)
    hem = spread("hem", 0.46)
    deep = [0.72 + 0.56 * hash01(f"deep.{text(seed)}", k) for k in irange(folds)]
    phase = Float64Array(wide)
    headX = Float64Array(wide)
    hemX = Float64Array(wide)
    headShare = Float64Array(wide)
    hemShare = Float64Array(wide)
    depthOf = Float64Array(wide)
    a = 0
    b = 0
    for k in irange(folds):
        q = 0
        while q < PER_FOLD + (1 if k == folds - 1 else 0):
            i = k * PER_FOLD + q
            f = div(q, PER_FOLD)
            phase[i] = TAU * f
            headX[i] = a + head[k] * f
            hemX[i] = b + hem[k] * f
            # Neighbouring folds share their depth and width at the valley between them.
            next_ = min(folds - 1, k + 1)
            prev = max(0, k - 1)
            mix = 0.5 + f if f < 0.5 else 1.5 - f
            other = prev if f < 0.5 else next_
            depthOf[i] = deep[k] * mix + deep[other] * (1 - mix)
            headShare[i] = head[k] * mix + head[other] * (1 - mix)
            hemShare[i] = hem[k] * mix + hem[other] * (1 - mix)
            q += 1
        a += head[k]
        b += hem[k]

    idx = []
    back0 = count
    def face(p, q=undefined, r=undefined, t=undefined):
        return push(idx, p, q, r, p, r, t)
    for r in range(ROWS):
        for c in irange(cols):
            p, q = r * wide + c, (r + 1) * wide + c
            face(p, q, q + 1, p + 1)
            face(back0 + p, back0 + p + 1, back0 + q + 1, back0 + q)
    for c in irange(cols):
        e = ROWS * wide + c
        face(c, c + 1, back0 + c + 1, back0 + c)
        face(e, back0 + e, back0 + e + 1, e + 1)
    for r in range(ROWS):
        p, q = r * wide, (r + 1) * wide
        face(p, back0 + p, back0 + q, q)
        face(p + cols, q + cols, back0 + q + cols, back0 + p + cols)
    if s < 0:
        for i in range(0, len(idx), 3):
            idx[i + 1], idx[i + 2] = idx[i + 2], idx[i + 1]
    for r in range(ROWS + 1):
        for c in irange(0, cols, last=True):
            for side in [0, count]:
                i = side + r * wide + c
                uv[i * 2] = div(c, cols) * w * fullness
                uv[i * 2 + 1] = r / ROWS * drop

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.BufferAttribute(pos, 3))
    geo.setAttribute("normal", T.BufferAttribute(nrm, 3))
    geo.setAttribute("uv", T.BufferAttribute(uv, 2))
    geo.setIndex(idx)
    geo.boundingBox = T.Box3()
    mesh = K.solid(K.mesh(parent, geo, material))
    # Its vertices are written per frame, so it can neither be merged nor culled by a stale bound.
    mesh.userData.nxNoBake = True
    mesh.frustumCulled = False

    lean = Float64Array(LEVELS)  # tangent of the lean at each level, away from the wall
    drift = Float64Array(LEVELS)  # the same along the rail
    velocity = [0, 0, 0]
    grid = Float64Array(count * 3)
    gather = w
    gust = 0
    clock = 0
    source = None  # wind last given, and how it is read
    velocityAt = None

    # Displacement at height share `v`: the lean summed from the heading down.
    def sway(v, list_, *_):
        at = v * (LEVELS - 1)
        sum = 0
        for l in range(LEVELS - 1):
            part = min(1, max(0, at - l))
            if part <= 0:
                break
            sum += part * (list_[l] + (list_[l + 1] - list_[l]) * part / 2)
        return div(sum * drop, LEVELS - 1)

    def outward(d, *_):
        return -back * (1 - exp(div(d, back))) if d < 0 else d

    def rebuild():
        full = div(w * fullness, gather)
        packed = 1 - div(gather, w)
        for r in range(ROWS + 1):
            v = div(r, ROWS)
            fall = v * v * (3 - 2 * v)
            # The heading holds the folds shallow; weight lets them fall open below it.
            open = 0.58 + 0.42 * min(1, v * 3.2)
            flare = 1 + (0.05 + 0.34 * packed) * power(v, 2.6)
            out = outward(sway(v, lean))
            along = sway(v, drift)
            tilt = sqrt(1 + (js_at(lean, iround(v * (LEVELS - 1))) * 0.7) ** 2)
            for c in irange(0, cols, last=True):
                u = div(c, cols)
                share = headShare[c] + (hemShare[c] - headShare[c]) * fall
                width = gather * flare
                length = max(1.02, div(full, flare))
                amp = width * share * sqrt(length * length - 1) / 4
                p = phase[c] + 0.5 * fall * sin(3.1 * u * PI + seed) * sin(PI * u)
                ends = min(1, u * cols * 0.4, (1 - u) * cols * 0.4)
                fold = amp * open * depthOf[c] * (sin(p) + 0.2 * (1 - fall) * sin(2 * p + 0.6)) * ends
                place = headX[c] + (hemX[c] - headX[c]) * fall * 0.85
                free = 0.5 + 0.5 * u
                ripple = 0.011 * gust * v * sin(TAU * (1.1 * clock - 1.3 * v) + 5 * u + seed)
                k = (r * wide + c) * 3
                grid[k] = s * (gather * place + (width - gather) * (u - 0.32)) + along * free
                grid[k + 1] = div(-v * drop, tilt)
                grid[k + 2] = fold + out * free + ripple + 0.01 * v * sin(2.4 * u * PI + seed * 1.7)
        minX = math.inf
        minY = math.inf
        minZ = math.inf
        maxX = -math.inf
        maxY = -math.inf
        maxZ = -math.inf
        for r in range(ROWS + 1):
            for c in irange(0, cols, last=True):
                i = r * wide + c
                l = (i - 1 if c > 0 else i) * 3
                m = (i + 1 if c < cols else i) * 3
                n = (i - wide if r > 0 else i) * 3
                o = (i + wide if r < ROWS else i) * 3
                ux = grid[m] - grid[l]
                uy = grid[m + 1] - grid[l + 1]
                uz = grid[m + 2] - grid[l + 2]
                vx = grid[o] - grid[n]
                vy = grid[o + 1] - grid[n + 1]
                vz = grid[o + 2] - grid[n + 2]
                nx = vy * uz - vz * uy
                ny = vz * ux - vx * uz
                nz = vx * uy - vy * ux
                len_ = s * (sqrt(nx * nx + ny * ny + nz * nz) or 1)
                nx = div(nx, len_)
                ny = div(ny, len_)
                nz = div(nz, len_)
                h = thickness / 2
                f = i * 3
                g = (count + i) * 3
                q = i * 3
                fx = grid[q] + nx * h
                fy = grid[q + 1] + ny * h
                fz = grid[q + 2] + nz * h
                gx = grid[q] - nx * h
                gy = grid[q + 1] - ny * h
                gz = grid[q + 2] - nz * h
                pos[f] = fx
                pos[f + 1] = fy
                pos[f + 2] = fz
                pos[g] = gx
                pos[g + 1] = gy
                pos[g + 2] = gz
                if fx < minX:
                    minX = fx
                if fx > maxX:
                    maxX = fx
                if gx < minX:
                    minX = gx
                if gx > maxX:
                    maxX = gx
                if fy < minY:
                    minY = fy
                if fy > maxY:
                    maxY = fy
                if gy < minY:
                    minY = gy
                if gy > maxY:
                    maxY = gy
                if fz < minZ:
                    minZ = fz
                if fz > maxZ:
                    maxZ = fz
                if gz < minZ:
                    minZ = gz
                if gz > maxZ:
                    maxZ = gz
                nrm[f] = nx
                nrm[f + 1] = ny
                nrm[f + 2] = nz
                # The narrow edges are shaded with the front, or sun on the back would light them as threads.
                rim = 1 if r == 0 or r == ROWS or c == 0 or c == cols else -1
                nrm[g] = rim * nx
                nrm[g + 1] = rim * ny
                nrm[g + 2] = rim * nz
        geo.boundingBox.min.set(minX, minY, minZ)
        geo.boundingBox.max.set(maxX, maxY, maxZ)
        geo.boundingSphere = None
        geo.attributes.position.needsUpdate = True
        geo.attributes.normal.needsUpdate = True

    def shape(width, *_):
        """Draws the heading to `width` metres."""
        nonlocal gather
        gather = min(w, max(w * 0.12, width))
        rebuild()

    def air(t, wind=undefined, *_):
        """Bends the panel under the air of the last half second before `t`."""
        nonlocal clock, gust, velocityAt, source
        if wind is undefined:
            wind = None
        clock = t
        gust = 0
        if wind != source:
            velocityAt = airVelocity(wind)
            source = wind
        airAt = velocityAt
        if not airAt:
            fill(lean, 0)
            fill(drift, 0)
            rebuild()
            return
        mesh.updateWorldMatrix(True, False)
        e = mesh.matrixWorld.elements
        scale = sqrt(e[8] * e[8] + e[9] * e[9] + e[10] * e[10]) or 1
        weight = areal * fullness * GRAVITY
        for l in range(LEVELS):
            x = s * gather / 2
            y = -drop * (l + 0.5) / LEVELS
            wx = e[0] * x + e[4] * y + e[12]
            wy = e[1] * x + e[5] * y + e[13]
            wz = e[2] * x + e[6] * y + e[14]
            through = 0
            sideways = 0
            for k in range(TAPS):
                v = airAt(wx, wy, wz, t - k * TAP_STEP - 0.05 * l, velocity)
                n = (v[0] * e[8] + v[1] * e[9] + v[2] * e[10]) / scale
                g = (v[0] * e[0] + v[1] * e[1] + v[2] * e[2]) / scale
                share = div(2 * (TAPS - k), TAPS * (TAPS + 1))
                through += share * n * abs_(n)
                sideways += share * g * abs_(g)
                if k == 0:
                    gust += min(1, sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) / 1.5) / LEVELS
            press = div(0.5 * AIR_DENSITY * DRAG, weight)
            # never past about 40 degrees
            def soft(q, *_):
                return div(q, 1 + abs_(q) / 0.9)
            lean[l] = soft(press * through)
            drift[l] = soft(press * sideways * 0.35)
        rebuild()

    def edge(y, out=undefined, *_):
        """Free edge at height `y` below the heading, in the panel's own metres."""
        v = min(1, max(0, div(-y, drop)))
        out[0] = s * gather + sway(v, drift)
        out[1] = y
        out[2] = outward(sway(v, lean))
        return out

    def ring(i=undefined, *_):
        """Position along the rail where the heading crosses it for the `i`-th time, from 0 to `folds`, clear of the two edges."""
        return s * min(gather - 0.006, max(0.006, gather * headX[min(cols, max(0, i) * PER_FOLD)]))

    rebuild()
    return Obj(mesh=mesh, folds=folds, shape=shape, air=air, edge=edge, ring=ring)

