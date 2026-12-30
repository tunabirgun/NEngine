# SPDX-License-Identifier: MIT
# Translated from src/kinematics/voyage.js. Do not edit.
"""Displacement craft, Y up, bow +Z. Time in seconds, metres and radians."""
import math
from ..js import (JsTypeError, Obj, RangeError, call, default, div, every, get, is_finite, length as js_length, merge,
    nil, take, text, truthy, undefined)
from ..core.math import clamp, ease, tau
from .vehicle_physics import buildMotionTable, G_ACCEL

def positive(x, name, *_):
    if not is_finite(x) or x <= 0:
        raise RangeError("Expected positive " + text(name))
    return x

# Fit a plane under the waterplane area. Sample at symmetric stations,
# tapering towards the ends. Short crests cancel under a long hull.
def waterplane(length, beam):
    points = []
    area = 0
    xx = 0
    zz = 0
    for i in range(-4, 4 + 1):
        z = length * i / 10
        weight = 1 - 0.55 * (i / 4) ** 2
        for side in [-1, 0, 1]:
            x = beam * 0.36 * math.sqrt(weight) * side
            points.append(Obj(x=x, z=z, weight=weight))
            area += weight
            xx += x * x * weight
            zz += z * z * weight
    def fit_2(height, pose, time, *_):
        sn = math.sin(pose.yaw)
        cs = math.cos(pose.yaw)
        h = 0
        slopeX = 0
        slopeZ = 0
        for item in points:
            x, z, weight = item.x, item.z, item.weight
            lift = weight * height(pose.x + cs * x + sn * z, pose.z + cs * z - sn * x, time)
            h += lift
            slopeX += x * lift
            slopeZ += z * lift
        return [div(h, area), div(slopeX, xx), div(slopeZ, zz)]
    return fit_2

def planVoyage(vessel, opts=undefined):
    """Plan in the common parent of a ship and sea. Set sea to a sea surface or
    field. For a multi-ship scene call sea.userData.api.update(t) once per
    frame, then call each voyage's apply(t). endX/endZ translate a route to
    hit a chosen berth. No frame history is retained by the player.
    """
    if opts is undefined:
        opts = Obj()
    info = get(get(vessel, "userData"), "info")
    api = get(get(vessel, "userData"), "api")
    length = positive(undefined if nil(info) else js_length(info), "ship length")
    beam = positive(info.beam, "ship beam")
    cruise = positive(info.cruiseSpeed if nil(opts.cruiseSpeed) else opts.cruiseSpeed, "cruiseSpeed")
    sea = opts.sea
    field = default(get(get(sea, "userData"), "api"), sea)
    if field and not callable(get(field, "heightAt")):
        raise JsTypeError("Expected a sea field or sea surface")
    if get(sea, "isObject3D") and (sea.parent != vessel.parent or truthy(sea.rotation.x) or truthy(sea.rotation.z)
            or sea.scale.x != 1 or sea.scale.y != 1 or sea.scale.z != 1):
        raise RangeError("Ship and level, unscaled sea surface must share a parent")
    datum = vessel.position.y if nil(got := get(get(sea, "position"), "y") if nil(opts.waterY)
        else opts.waterY) else got
    startX = vessel.position.x if nil(opts.startX) else opts.startX
    startZ = vessel.position.z if nil(opts.startZ) else opts.startZ
    startYaw = vessel.rotation.y if nil(opts.startYaw) else opts.startYaw
    curvature = default(opts.curvature, 0)
    if not every([startX, startZ, startYaw, datum, default(opts.endX, 0), default(opts.endZ, 0)],
            is_finite) or not callable(curvature) and not is_finite(curvature):
        raise RangeError("Invalid voyage coordinates")

    accel = positive(clamp(div(1.05, math.sqrt(length)), 0.05, 0.46) if nil(opts.acceleration) else opts.acceleration,
        "acceleration")
    ramp = div(math.pi * cruise, 2 * accel)
    segments = [Obj(duration=2, fromSpeed=0), Obj(duration=ramp, fromSpeed=0, toSpeed=cruise),
        Obj(duration=default(opts.cruiseDuration, 20), fromSpeed=cruise), Obj(duration=ramp * 1.14, fromSpeed=cruise,
        toSpeed=0), Obj(duration=5, fromSpeed=0)] if nil(opts.segments) else opts.segments
    prev = undefined
    total = 0
    if not isinstance(segments, list) or not len(segments):
        raise RangeError("Expected voyage segments")
    for segment in segments:
        total += positive(segment.duration, "segment duration")
        from_ = default(segment.fromSpeed, 0)
        to = default(segment.toSpeed, from_)
        if not every([from_, to], is_finite) or min(from_, to) < 0 or not nil(prev) and abs(from_ - prev) > 1e-8:
            raise RangeError("Expected continuous nonnegative speeds")
        prev = to
    # The bare-hull turning radius grows with length and the yaw gain
    # drops at speed. Use the actual curvature for rudder, heel and wake.
    maxCurve = div(1, max(1.5 * length, cruise ** 2 / 0.52))

    def bounded(v):
        if not is_finite(v):
            raise RangeError("Invalid voyage curvature")
        return clamp(v, -maxCurve, maxCurve)

    curve = (lambda s=undefined, t=undefined, *_: bounded(curvature(s,
        t))) if callable(curvature) else bounded(curvature)
    route = buildMotionTable(Obj(startX=startX, startZ=startZ, startYaw=startYaw, segments=segments, curvature=curve,
        steerEaseSec=max(2, div(0.5 * length, cruise)), hz=min(60, div(240000, total))))
    end = route.sample(total)
    dx = (end.x if nil(opts.endX) else opts.endX) - end.x
    dz = (end.z if nil(opts.endZ) else opts.endZ) - end.z
    def track(t, *_):
        if not is_finite(t):
            raise RangeError("Expected finite voyage time")
        m = route.sample(t)
        m.x += dx
        m.z += dz
        return m
    cs = math.cos(default(get(get(sea, "rotation"), "y"), 0))
    sn = math.sin(default(get(get(sea, "rotation"), "y"), 0))
    def height(x, z, t=undefined, *_):
        if not field:
            return datum
        x -= default(get(sea.position, "x"), 0)
        z -= default(get(sea.position, "z"), 0)
        return datum + field.heightAt(x * cs - z * sn, x * sn + z * cs, t)
    fit = waterplane(length, beam)
    advance = positive(clamp(0.097 * beam, 0.5, 4.8) if nil(opts.advance) else opts.advance, "advance per revolution")

    def sample(t, *_):
        m = track(t)
        y = datum
        xSlope = 0
        zSlope = 0
        if field:
            # A short causal average provides inertia without mutable integrator
            # state. The clock keeps running at anchor and in reverse seeks.
            y = 0
            lag = 0.13 * math.sqrt(div(beam, G_ACCEL))
            for i in range(5):
                at = t - i * lag
                weight = div(5 - i, 15)
                h, a, b = take(fit(height, track(at) if i else m, at), 3)
                y += weight * h
                xSlope += weight * a
                zSlope += weight * b
        froude = div(m.speed, math.sqrt(G_ACCEL * length))
        trim = 0.036 * clamp(froude ** 2) + div(0.44 * m.accel, G_ACCEL)
        heel = math.atan(div(m.speed ** 2 * m.curvature, G_ACCEL))
        pitch = clamp(-math.atan(zSlope) - trim, -0.16, 0.16)
        roll = clamp(math.atan(xSlope) + heel, -0.23, 0.23)
        rudder = -math.atan(m.curvature * length * 0.77) * ease(0, 0.6, m.speed)
        return merge(m, y=y, roll=roll, pitch=pitch, froude=froude, propellerSpin=div(tau * m.s, advance),
            rudder=rudder)

    def apply(t, *_):
        m = sample(t)
        vessel.position.set(m.x, m.y, m.z)
        vessel.rotation.set(m.pitch, m.yaw, m.roll, "YXZ")
        call(get(api, "setPropellerSpin"), m.propellerSpin)
        call(get(api, "setRudder"), m.rudder)
        undefined if nil(got := get(api, "setRadar")) else api.setRadar(t * tau * 0.34)
        return m
    vessel.userData.nxDynamic = True
    return Obj(sample=sample, apply=apply, track=track, height=height, length=length, beam=beam, cruiseSpeed=cruise,
        duration=total, distance=end.s, segments=route.segments)

