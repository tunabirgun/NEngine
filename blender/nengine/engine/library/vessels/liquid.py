# SPDX-License-Identifier: MIT
# Translated from src/library/vessels/liquid.js. Do not edit.
"""Liquid standing in a vessel of revolution, at any tilt.

The free surface is the horizontal plane that leaves the same volume below it: the height is
found by bisection on the volume under a tilted plane, integrated over horizontal slices as
circular segments. Past the angle where the plane reaches the lip, only the part the vessel
can still hold stays in, and the rest is reported as spilled.
"""
import math
from ...js import (Float32Array, Float64Array, Obj, RangeError, assign, at as js_at, div, fields, fill as js_fill,
    irange, is_finite, length, rem, take, truthy, undefined)
from ...core import three as T
from ...kinematics.fluid_dynamics import evalFluidSlosh
from ..common import markDynamic
from .beverages import beerHead, FLUID_APPEARANCE

TAU = math.pi * 2
SLICES = 72
COLUMNS = 40
ROWS = 16
WALL_GAP = 0.0006
# Area of the regular polygon that stands in for each circular section.
POLYGON = math.sin(TAU / COLUMNS) / (TAU / COLUMNS)
MAX_TILT = 1.45

def sliceVessel(profile, wallGap=undefined):
    """Slice table of a rising inner profile `[radius, y]`."""
    if wallGap is undefined:
        wallGap = WALL_GAP
    y0 = profile[0][1]
    y1 = profile[len(profile) - 1][1]
    dy = (y1 - y0) / SLICES
    radius = Float64Array(SLICES)
    k = 1
    capacity = 0
    for i in range(SLICES):
        y = y0 + (i + 0.5) * dy
        while k < len(profile) - 1 and y > profile[k][1]:
            k += 1
        ra, ya = take(js_at(profile, k - 1), 2)
        rb, yb = take(profile[k], 2)
        radius[i] = max(1e-4, ra + (rb - ra) * (y - ya) / max(1e-9, yb - ya) - wallGap)
        capacity += math.pi * radius[i] * radius[i] * dy
    return Obj(y0=y0, y1=y1, dy=dy, radius=radius, lip=max(1e-4, profile[len(profile) - 1][0] - wallGap),
        capacity=capacity)

def volumeUnder(slices, h, tilt):
    """Volume below the plane that crosses the axis at height `h`, tilted by `tilt` radians."""
    y0, dy, radius = slices.y0, slices.dy, slices.radius
    slope = math.tan(tilt)
    volume = 0
    for i in range(SLICES):
        r = radius[i]
        y = y0 + (i + 0.5) * dy
        if slope < 1e-7:
            share = min(1, max(0, div(h - y0 - i * dy, dy)))
            volume += math.pi * r * r * dy * share
            continue
        # Wet where x * slope >= y - h: a circular segment beyond the chord at x = c.
        c = div(y - h, slope)
        if c >= r:
            continue
        if c <= -r:
            volume += math.pi * r * r * dy
            continue
        volume += (r * r * math.acos(div(c, r)) - c * math.sqrt(r * r - c * c)) * dy
    return volume

def levelLiquid(slices, fill, tilt, out, maxTilt=undefined):
    """Level state for `fill` of capacity at `tilt`: writes `height` (plane on the axis), `volume`
    held, `spilled` volume and `brim`, the tilt at which this amount would reach the lip.
    """
    if maxTilt is undefined:
        maxTilt = MAX_TILT
    t = min(maxTilt, abs(tilt))
    want = min(1, max(0, fill)) * slices.capacity
    top = slices.y1 - slices.lip * math.tan(t)
    most = volumeUnder(slices, top, t)
    held = min(want, most)
    lo = min(top, slices.y0 - slices.lip * math.tan(t)) - 0.5
    hi = top
    for i in range(44):
        mid = 0.5 * (lo + hi)
        if volumeUnder(slices, mid, t) < held:
            lo = mid
        else:
            hi = mid
    out.height = 0.5 * (lo + hi)
    out.volume = held
    out.spilled = max(0, want - held)
    out.spilling = want > most * (1 + 1e-9)
    return out

def pourAngle(slices, fill):
    """Tilt (rad) at which a vessel filled to `fill` starts to pour."""
    want = min(1, max(0, fill)) * slices.capacity
    lo = 0
    hi = MAX_TILT
    for i in range(40):
        mid = 0.5 * (lo + hi)
        if volumeUnder(slices, slices.y1 - slices.lip * math.tan(mid), mid) > want:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)

LOOKS = Obj(water=Obj(color="#7F969C", opacity=0.42, roughness=0.06), wine=Obj(color="#4A1620", opacity=0.94,
    roughness=0.1), oil=Obj(color="#A8893C", opacity=0.72, roughness=0.12))

def createLiquidBody(K, parent, profile, opts=undefined):
    """Closed liquid body for an inner profile `[radius, y]`, floor to lip. `setState(fill, tiltX,
    tiltZ)` takes the vessel's own tilt, so the surface comes out level in the world; the setter
    allocates nothing. The surface plane is exact and the wall follows the inner profile.
    """
    name, fluid, material, fill, lift = fields(opts, name=undefined, fluid="water", material=None, fill=0.6, lift=1)
    slices = sliceVessel(profile)
    slices.fluid = fluid
    look = js_at(LOOKS, fluid) or js_at(FLUID_APPEARANCE, fluid) or LOOKS.water
    mat = material or K.mat(look.color, look.roughness, 0, Obj(transparent=look.opacity < 1, opacity=look.opacity,
        depthWrite=look.opacity == 1, name=f"liquid.{fluid}"))
    stride = ROWS + 1
    count = 2 + COLUMNS * stride
    positions = Float32Array(count * 3)
    indices = []
    def at(i=undefined, j=undefined, *_):
        return 2 + rem(i, COLUMNS) * stride + j
    for i in range(COLUMNS):
        indices.extend([0, at(i + 1, 0), at(i, 0)])
        for j in range(ROWS):
            indices.extend([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1)])
        indices.extend([1, at(i, ROWS), at(i + 1, ROWS)])
    # Wall path, floor corner to lip, with cumulative length for even rows.
    n = length(profile)
    pr = Float64Array([max(1e-4, p[0] - WALL_GAP) for p in profile])
    py = Float64Array([p[1] for p in profile])
    py[0] += WALL_GAP
    ps = Float64Array(n)
    for i in irange(1, n):
        ps[i] = js_at(ps, i - 1) + math.hypot(pr[i] - js_at(pr, i - 1), py[i] - js_at(py, i - 1))
    geo = T.BufferGeometry()
    attribute = T.BufferAttribute(positions, 3)
    attribute.setUsage(T.DynamicDrawUsage)
    geo.setAttribute("position", attribute)
    geo.setAttribute("normal", T.BufferAttribute(Float32Array(count * 3), 3))
    geo.setAttribute("uv", T.BufferAttribute(Float32Array(count * 2), 2))
    geo.setIndex(indices)
    geo.boundingSphere = T.Sphere(T.Vector3(0, (py[0] + js_at(py, n - 1)) / 2, 0), math.hypot(max(pr,
        default=-math.inf), (js_at(py, n - 1) - py[0]) / 2) + 0.01)
    mesh = markDynamic(K.mesh(parent, geo, mat))
    mesh.name = name
    mesh.renderOrder = lift
    assign(mesh.userData, Obj(nxSolid=True, nxNoBake=True, nxNoCollide=True, nxDynamicGeometry=True,
        nxDynamicVertices=True, nxNoShadow=True))
    normals = geo.attributes.normal

    # Area-weighted vertex normals, written in place.
    def shade(*_):
        out = normals.array
        js_fill(out, 0)
        for i in range(0, len(indices), 3):
            a = indices[i] * 3
            b = indices[i + 1] * 3
            c = indices[i + 2] * 3
            ux = positions[b] - positions[a]
            uy = positions[b + 1] - positions[a + 1]
            uz = positions[b + 2] - positions[a + 2]
            vx = positions[c] - positions[a]
            vy = positions[c + 1] - positions[a + 1]
            vz = positions[c + 2] - positions[a + 2]
            nx = uy * vz - uz * vy
            ny = uz * vx - ux * vz
            nz = ux * vy - uy * vx
            out[a] += nx
            out[a + 1] += ny
            out[a + 2] += nz
            out[b] += nx
            out[b + 1] += ny
            out[b + 2] += nz
            out[c] += nx
            out[c + 1] += ny
            out[c + 2] += nz
        for i in range(0, len(out), 3):
            len_ = got if truthy(got := math.sqrt(out[i] * out[i] + out[i + 1] * out[i + 1] + out[i + 2] * out[i
                + 2])) else 1
            out[i] /= len_
            out[i + 1] /= len_
            out[i + 2] /= len_
        normals.needsUpdate = True

    state = Obj(fill=0, height=0, volume=0, spilled=0, spilling=False, tilt=0, azimuth=0, capacity=slices.capacity)
    normal = T.Vector3()
    foam = beerHead(mesh, fluid, py[0], lambda y=undefined, *_: js_at(slices.radius, max(0, min(SLICES - 1,
        math.floor(div(y - slices.y0, slices.dy))))))

    def setState(amount, tiltX=undefined, tiltZ=undefined, time=undefined, *_):
        """`tiltX`, `tiltZ`: the vessel's own rotation, applied as `rotation.set(tiltX, 0, tiltZ)`."""
        if tiltX is undefined:
            tiltX = 0
        if tiltZ is undefined:
            tiltZ = 0
        if time is undefined:
            time = 0
        if not is_finite(tiltX) or not is_finite(tiltZ):
            raise RangeError("setState: tilts must be finite")
        return setUp(amount, math.sin(tiltZ) * math.cos(tiltX), math.cos(tiltX) * math.cos(tiltZ), -math.sin(tiltX),
            time)

    def setUp(amount, ux, uy, uz, time=undefined, *_):
        """Same, for any orientation: `(ux, uy, uz)` is the world's up seen in the vessel's frame."""
        if time is undefined:
            time = 0
        if not is_finite(amount) or not is_finite(ux + uy + uz) or not is_finite(time):
            raise RangeError("setState: fill, up and time must be finite")
        flat = math.hypot(ux, uz)
        tilt = min(MAX_TILT, math.atan2(flat, uy))
        # The liquid stands deepest on the low side, opposite the horizontal part of up.
        dx = -ux / flat if flat > 1e-9 else 1
        dz = -uz / flat if flat > 1e-9 else 0
        shown = min(1, max(0, amount))
        levelLiquid(slices, shown, tilt, state)
        state.fill = shown
        state.tilt = tilt
        state.azimuth = math.atan2(dx, dz)
        state.volumeMl = state.volume * 1e6
        state.capacityMl = slices.capacity * 1e6
        mesh.visible = shown > 0
        slope = math.tan(tilt)
        h = max(state.height, py[0] + 2e-4)
        positions[0] = 0
        positions[1] = py[0]
        positions[2] = 0
        positions[3] = 0
        positions[4] = h
        positions[5] = 0
        for i in range(COLUMNS):
            th = div(i, COLUMNS) * TAU
            cx = math.sin(th)
            cz = math.cos(th)
            m = slope * (cx * dx + cz * dz)
            # First point of the wall path that stands above the plane.
            end = js_at(ps, n - 1)
            floorR = pr[0]
            if py[0] > h + pr[0] * m:
                floorR = max(2e-4, div(h - py[0], -m) if m < -1e-9 else pr[0])
                end = 0
            else:
                for k_2 in irange(1, n):
                    f1 = py[k_2] - h - pr[k_2] * m
                    if f1 < 0:
                        continue
                    f0 = js_at(py, k_2 - 1) - h - js_at(pr, k_2 - 1) * m
                    end = js_at(ps, k_2 - 1) + (ps[k_2] - js_at(ps, k_2 - 1)) * (div(-f0,
                        f1 - f0) if f1 - f0 > 1e-12 else 0)
                    break
            k = 1
            for j in range(ROWS + 1):
                s = end * j / ROWS
                while k < n - 1 and s > ps[k]:
                    k += 1
                u = min(1, (s - js_at(ps, k - 1)) / max(1e-9, ps[k] - js_at(ps, k - 1)))
                r = floorR if end == 0 else js_at(pr, k - 1) + (pr[k] - js_at(pr, k - 1)) * u
                # A sliver of thickness keeps the body closed where the floor runs dry.
                y = py[0] + 2e-4 * j / ROWS if end == 0 else js_at(py, k - 1) + (py[k] - js_at(py, k - 1)) * u
                q = at(i, j) * 3
                positions[q] = r * cx
                positions[q + 1] = y
                positions[q + 2] = r * cz
        attribute.needsUpdate = True
        shade()
        if foam:
            state.headDepth = foam(h, normal.set(ux, uy, uz), time, shown)
        return state

    setState(fill)
    return Obj(mesh=mesh, state=state, setState=setState, setUp=setUp, slices=slices, polygon=POLYGON)

_slosh = Obj(tilt=[0, 0])
_opts = Obj(fluid="water", fill=0.5, radius=0.05, height=0.1, fluidDepth=0.05)

def sloshOf(slices, fill, motion, t, out):
    """Extra surface tilt from carrying: the existing slosh solver on this vessel's own radius and
    depth. `motion(t, out)` returns the vessel's position; the result is written to `out` as
    `[tiltX, tiltZ]`, to add to the vessel's own tilt before `setState`.
    """
    _opts.fluid = slices.fluid if js_at(FLUID_APPEARANCE, slices.fluid) else "water"
    level = levelLiquid(slices, fill, 0, _level).height
    i = min(SLICES - 1, max(0, math.floor(div(level - slices.y0, slices.dy) - 1e-9)))
    _opts.fill = min(1, max(0, fill))
    _opts.radius = slices.radius[i]
    _opts.height = slices.y1 - slices.y0
    _opts.fluidDepth = max(1e-4, level - slices.y0)
    evalFluidSlosh(motion, t, _opts, _slosh)
    # The solver counts a rise toward -Z and +X as positive; a vessel's own turn does the opposite.
    out[0] = -_slosh.tiltX
    out[1] = -_slosh.tiltZ
    return out

_level = Obj(height=0, volume=0, spilled=0, spilling=False)
