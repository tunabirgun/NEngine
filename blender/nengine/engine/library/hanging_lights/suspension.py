# SPDX-License-Identifier: MIT
# Translated from src/library/hanging_lights/suspension.js. Do not edit.
"""Swing of a hung fixture as a compound pendulum under declared disturbances and moving air.

Two horizontal axes share one equation of motion: gravity on the measured body, air drag that
grows with the square of the speed relative to the local wind, optional hook friction, and the
change of length while the fixture is raised or lowered. The motion is integrated once, when
the plan is made, on a fixed grid that starts at rest; sampling interpolates that grid, so
every frame is a pure function of time in any order, and allocates nothing.

Leans are angles from the vertical: `x` carries the fixture toward +X and `z` toward +Z.
"""
import math
from ...js import (Float64Array, Obj, RangeError, at, default, div, fields, fixed, freeze_data, is_finite, map_with,
    nil, put, set_item, text, undefined)
from ..physical import AIR_DENSITY, GRAVITY, airDampingRatio, swingAmplitude

# Amplitude at which `suspension.zeta` states the equivalent damping of quadratic air drag.
REFERENCE_SWING = 5 * math.pi / 180

SUBSTEPS = 2

def direction(d, index=undefined, *_):
    toward = d.toward
    if toward is undefined:
        toward = [1, 0]
    v = toward if isinstance(toward, list) else [math.sin(toward), math.cos(toward)]
    n = math.hypot(v[0], v[1])
    if not n > 0:
        raise RangeError(f"planSwing: disturbance {text(index)} needs a non-zero horizontal direction")
    return [div(v[0], n), div(v[1], n)]

def planSwing(opts, *_):
    """Plans the swing of one fixture.

      mass, length, equivalentLength   from the measured body: kilograms, pivot to centre of mass,
                                       and the length of the matching simple pendulum
      dragArea       drag coefficient times frontal area, m^2
      hookZeta       extra linear damping ratio of a stiff hook or cord (default 0)
      disturbances   schedule of `{ at, kind, toward, duration, ... }`; `toward` is `[x, z]` or an
                     azimuth in radians (0 is +Z)
                       `push`  `impulse` in N s applied `reach` metres below the pivot, or the
                               `swing` in radians it should cause
                       `gust`  `speed` in m/s, rising and dying over `duration`, as from a slammed door
      wind           `(t, out) => out`, local air velocity `[x, y, z]` in m/s; must be pure
      paidOut        `(t) => metres`, chain paid out beyond `length` while lowering; must be pure
      duration       seconds covered by the grid; later times decay freely from its last state
      maxAngle       largest lean allowed; the plan throws when the motion exceeds it
    """
    mass, length, equivalentLength, dragArea, hookZeta, disturbances, wind, paidOut, duration, maxAngle, step = fields(opts,
        mass=undefined, length=undefined, equivalentLength=undefined, dragArea=0, hookZeta=0, disturbances=[],
        wind=None, paidOut=None, duration=30, maxAngle=0.6, step=undefined)
    if equivalentLength is undefined:
        equivalentLength = length
    if step is undefined:
        step = 1 / 60
    for v, k in [[mass, "mass"], [length, "length"], [equivalentLength, "equivalentLength"], [duration, "duration"],
            [step, "step"]]:
        if not v > 0 or not is_finite(v):
            raise RangeError(f"planSwing: {text(k)} must be positive (got {text(v)})")
    if equivalentLength < length * (1 - 1e-6):
        raise RangeError("planSwing: a body cannot swing faster than a point mass at its centre")
    own = mass * length * max(0, equivalentLength - length)  # about the centre of mass
    omega = math.sqrt(div(GRAVITY, equivalentLength))
    inertia0 = mass * length * equivalentLength
    def fn(d, i):
        dir = direction(d, i)
        if not d.at >= 0:
            raise RangeError(f"planSwing: disturbance {text(i)} needs a time `at` of 0 s or later")
        if d.kind == "push":
            reach = default(d.reach, length)
            time = default(d.duration, 0.2)
            impulse = div(d.swing * omega * inertia0, reach) if nil(d.impulse) else d.impulse
            if not impulse > 0:
                raise RangeError(f"planSwing: push {text(i)} needs a positive impulse or swing")
            return Obj(push=True, at=d.at, end=d.at + time, time=time, dir=dir, reach=reach, impulse=impulse,
                kick=div(impulse * reach, inertia0))
        if d.kind == "gust":
            if not d.speed > 0:
                raise RangeError(f"planSwing: gust {text(i)} needs a positive speed")
            time = default(d.duration, 0.6)
            return Obj(push=False, at=d.at, end=d.at + time, time=time, dir=dir, speed=d.speed, kick=0)
        raise RangeError(f"planSwing: unknown disturbance \"{text(d.kind)}\" (expected push, gust)")
    events = map_with(disturbances, fn)

    count = math.ceil(div(duration, step)) + 1
    table = Float64Array(count * 4)
    air = [0, 0, 0]
    f = [0, 0, 0, 0]
    h = step / SUBSTEPS
    drag = 0.5 * AIR_DENSITY * dragArea

    # Derivative of [x, x', z, z'] at time t.
    def slope(t, x=undefined, vx=undefined, z=undefined, vz=undefined, out=undefined):
        extra = paidOut(t) if paidOut else 0
        L = length + extra
        inertia = own + mass * L * L
        rate = div(2 * mass * L * (paidOut(t + 1e-3) - paidOut(max(0, t - 1e-3))),
            t + 1e-3 if t < 1e-3 else 2e-3) if paidOut else 0
        put(air, 0, set_item(air, 1, set_item(air, 2, 0)))
        if wind:
            wind(t, air)
        ax = air[0]
        az = air[2]
        px = 0
        pz = 0
        for i in range(len(events)):
            e = events[i]
            if t <= e.at or t >= e.end:
                continue
            phase = div(math.pi * (t - e.at), e.time)
            if e.push:
                force = div(e.impulse * math.pi, 2 * e.time) * math.sin(phase) * (e.reach + extra)
                px += force * e.dir[0]
                pz += force * e.dir[1]
            else:
                v = e.speed * math.sin(phase) ** 2
                ax += v * e.dir[0]
                az += v * e.dir[1]
        ux = ax - L * vx
        uz = az - L * vz
        push = drag * math.sqrt(ux * ux + uz * uz) * L
        lose = 2 * hookZeta * omega * inertia + rate
        out[0] = vx
        out[1] = div(px + push * ux - mass * GRAVITY * L * math.sin(x) - lose * vx, inertia)
        out[2] = vz
        out[3] = div(pz + push * uz - mass * GRAVITY * L * math.sin(z) - lose * vz, inertia)

    k1 = [0, 0, 0, 0]
    k2 = [0, 0, 0, 0]
    k3 = [0, 0, 0, 0]
    k4 = [0, 0, 0, 0]
    peak = 0
    for i in range(1, count):
        for j in range(SUBSTEPS):
            t = (i - 1) * step + j * h
            slope(t, f[0], f[1], f[2], f[3], k1)
            slope(t + h / 2, f[0] + h / 2 * k1[0], f[1] + h / 2 * k1[1], f[2] + h / 2 * k1[2], f[3] + h / 2 * k1[3], k2)
            slope(t + h / 2, f[0] + h / 2 * k2[0], f[1] + h / 2 * k2[1], f[2] + h / 2 * k2[2], f[3] + h / 2 * k2[3], k3)
            slope(t + h, f[0] + h * k3[0], f[1] + h * k3[1], f[2] + h * k3[2], f[3] + h * k3[3], k4)
            for q in range(4):
                f[q] += h / 6 * (k1[q] + 2 * k2[q] + 2 * k3[q] + k4[q])
        table.set(f, i * 4)
        peak = max(peak, math.hypot(f[0], f[2]))
    if peak > maxAngle:
        raise RangeError(f"planSwing: swings {fixed(peak, 3)} rad, beyond the {text(maxAngle)} rad this fixture has room for; weaken the disturbance")

    # Tail after the grid: the registry's own decay law, with the same linear and quadratic loss.
    airK = div(4 / (3 * math.pi) * AIR_DENSITY * dragArea * length * length * omega, 2 * mass * equivalentLength)
    end = (count - 1) * step
    def fn_2(q):
        a = at(table, (count - 1) * 4 + q)
        v = at(table, (count - 1) * 4 + q + 1)
        return Obj(law=Obj(amplitude=math.hypot(a, div(v, omega)), omega=omega, zeta=hookZeta, airK=airK),
            phase=math.atan2(div(-v, omega), a))
    tail = [fn_2(v) for v in [0, 2]]

    def sample(t, out=undefined, *_):
        """Lean `[x, z]` in radians at time `t`, written to `out`."""
        if not t > 0:
            out[0] = 0
            out[1] = 0
            return out
        if t >= end:
            for q in range(2):
                out[q] = swingAmplitude(t - end, tail[q].law) * math.cos(omega * (t - end) + tail[q].phase)
            return out
        i = min(count - 2, math.floor(div(t, step)))
        u = div(t, step) - i
        u2 = u * u
        u3 = u2 * u
        a = 2 * u3 - 3 * u2 + 1
        b = (u3 - 2 * u2 + u) * step
        c = 3 * u2 - 2 * u3
        d = (u3 - u2) * step
        for q in range(2):
            p = i * 4 + q * 2
            out[q] = a * table[p] + b * table[p + 1] + c * table[p + 4] + d * table[p + 5]
        return out

    def sampleDrops(t, depth, drop, out, limit=undefined, *_):
        """Lean of light pendants relative to the fixture they hang on, `depth` metres below the pivot
        and `drop` metres long. They follow the fixture's own apparent gravity, so near the centre of
        swing they barely part from it; a push sets them ringing for a second or two.
        """
        if limit is undefined:
            limit = 0.09
        sample(t, out)
        lag = -(1 - div(depth, equivalentLength))
        rx = out[0] * lag
        rz = out[1] * lag
        own2 = math.sqrt(div(GRAVITY, drop))
        for i in range(len(events)):
            e = events[i]
            since = t - e.at
            if not e.push or since <= 0 or since > 6:
                continue
            ring = -div(e.kick * depth, math.sqrt(GRAVITY * drop)) * math.exp(-0.07 * own2 * since) * math.sin(own2
                * since)
            rx += ring * e.dir[0]
            rz += ring * e.dir[1]
        out[0] = limit * math.tanh(div(rx, limit))
        out[1] = limit * math.tanh(div(rz, limit))
        return out

    return freeze_data(Obj(sample=sample, sampleDrops=sampleDrops, peak=peak, period=div(2 * math.pi, omega),
        omega=omega, duration=end, airK=airK, zeta=hookZeta + airDampingRatio(Obj(mass=mass, length=length,
        dragArea=dragArea, amplitude=REFERENCE_SWING))))

def applyLean(node, lean):
    """Rocks a pivot node to a lean `[x, z]`; the node's own +Y points at the support."""
    node.rotation.set(-lean[1], 0, lean[0], "XZY")

