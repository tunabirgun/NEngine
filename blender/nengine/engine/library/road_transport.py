# SPDX-License-Identifier: MIT
# Translated from src/library/road_transport.js. Do not edit.
"""Metres, +Z forward and +X driver's left. The root sits under the body centre."""
import math
from ..js import (Float64Array, JsTypeError, Obj, RangeError, Regex, at, default, div, entries, every, fields,
    freeze_data, get, has_own, is_finite, merge, nil, push, undefined, values as js_values)
from ..core.math import clamp, cosEase, lerp
from ..kinematics.vehicle_physics import ackermannAngles, planRoadVehicleMotion, VEHICLE_PHYSICS_DEFAULTS
from .common import expose
from .road_coachwork import buildCoachwork, roadFinishes, buildRoadWheel

# Original bodies using Egea sedan, Transit L3 H2 and Clio V dimensional envelopes.
# Width excludes mirrors. Height excludes roof equipment. Each design uses one track for both axles.
def design(variant, kind, paint, length, width, height, wheelbase, frontOverhang, trackWidth, wheelRadius, tyreWidth,
        *_):
    frontZ = length / 2 - frontOverhang
    return freeze_data(Obj(variant=variant, kind=kind, paint=paint, length=length, width=width, height=height,
        wheelbase=wheelbase, frontOverhang=frontOverhang, trackWidth=trackWidth, wheelRadius=wheelRadius,
        tyreWidth=tyreWidth, frontZ=frontZ, rearZ=frontZ - wheelbase))

ROAD_TRANSPORT = freeze_data(Obj(istanbul_taxi=design("istanbul_taxi", "parked_car", "#F4B52C", 4.532, 1.792, 1.497,
    2.636, 0.893, 1.5425, 0.316, 0.205), dolmus=design("dolmus", "delivery_van", "#62AEB8", 5.981, 2.059, 2.50, 3.750,
    1.023, 1.74, 0.356, 0.235), city_hatch=design("city_hatch", "parked_car", "#A33C30", 4.053, 1.798, 1.440, 2.583,
    0.833, 1.51, 0.310, 0.195)))

def finite(*values):
    values = list(values)
    if not every(values, is_finite):
        raise RangeError("Road transport requires finite numbers")

def createRoadTransport(K, parent, opts=undefined):
    variant, x, y, z, yaw, paint, name = fields(opts, variant="istanbul_taxi", x=0, y=0, z=0, yaw=0, paint=undefined,
        name=undefined)
    if name is undefined:
        name = variant
    if not has_own(ROAD_TRANSPORT, variant):
        raise RangeError("Unknown road transport variant")
    spec = ROAD_TRANSPORT[variant]
    finite(x, y, z, yaw)
    if not isinstance(name, str) or not Regex("^#[\\da-f]{6}$", "i").test(spec.paint if nil(paint) else paint):
        raise JsTypeError("Expected a name and #RRGGBB paint")
    root = K.dynamic(None, name, x, y, z)
    root.rotation.y = yaw
    materials = roadFinishes(K, spec.paint if nil(paint) else paint)
    suspension = K.dynamic(root, "suspension", 0, spec.wheelRadius, 0)
    body = K.anchor(suspension, "coachwork", 0, -spec.wheelRadius, 0)
    src = buildCoachwork(K, body, spec, materials)
    door, steering, setDoor = src.door, src.steering, src.setDoor
    wheels = Obj()
    for front in [True, False]:
        for side in [1, -1]:
            key = ("front" if front else "rear") + ("Left" if side > 0 else "Right")
            wheels[key] = buildRoadWheel(K, root, spec, materials, key, front, side)
    def setDoorOpen(value, *_):
        finite(value)
        setDoor(value)
    def setSuspension(pitch, roll, heave=undefined, *_):
        if heave is undefined:
            heave = 0
        finite(pitch, roll, heave)
        suspension.rotation.set(pitch, 0, roll)
        suspension.position.y = spec.wheelRadius + heave
    def setSteer(angle, *_):
        finite(angle)
        a = ackermannAngles(angle, spec.wheelbase, spec.trackWidth)
        wheels.frontLeft.pivot.rotation.y = a.left
        wheels.frontRight.pivot.rotation.y = a.right
        steering.rotation.z = -angle * 15
    def setRoll(angle, individual=undefined, *_):
        if individual is undefined:
            individual = Obj()
        finite(angle, *js_values(individual))
        for key, wheel in entries(wheels):
            wheel.hub.rotation.x = default(at(individual, key), angle)
    def setBrake(amount, *_):
        finite(amount)
        materials.brake.emissiveIntensity = 0.12 + 1.8 * clamp(amount)
    api = Obj(setDoorOpen=setDoorOpen, setSuspension=setSuspension, setSteer=setSteer, setRoll=setRoll,
        setBrake=setBrake)
    expose(root, api, Obj(suspension=suspension, body=body, door=door, steering=steering, wheels=wheels), merge(spec,
        paint=spec.paint if nil(paint) else paint))
    undefined if nil(parent) else parent.add(root)
    return root

# The planner integrates the rear axle midpoint. For the front wheels accumulate
# hypotenuse lengths in the local frame, including lateral travel from yaw.
def wheelTravel(path, spec):
    wheelRadius, trackWidth, wheelbase = spec.wheelRadius, spec.trackWidth, spec.wheelbase
    n = math.ceil(path.duration * 240)
    left = Float64Array(n + 1)
    right = Float64Array(n + 1)
    from_ = path.at(0)
    heading = from_.yaw
    for i in range(1, n + 1):
        to = path.at(div(path.duration * i, n))
        dy = to.yaw - from_.yaw
        ds = to.s - from_.s
        half = dy * trackWidth / 2
        left[i] = at(left, i - 1) + math.hypot(ds - half, dy * wheelbase)
        right[i] = at(right, i - 1) + math.hypot(ds + half, dy * wheelbase)
        from_ = to
    def fn(opts, *_):
        t, s, yaw = opts.t, opts.s, opts.yaw
        index = div(t * n, path.duration)
        i = min(n - 1, math.floor(index))
        half = (yaw - heading) * trackWidth / 2
        return Obj(frontLeft=div(lerp(left[i], left[i + 1], index - i), wheelRadius), frontRight=div(lerp(right[i],
            right[i + 1], index - i), wheelRadius), rearLeft=div(s - half, wheelRadius), rearRight=div(s + half,
            wheelRadius))
    return fn

def itinerary(spec, opts):
    def_ = VEHICLE_PHYSICS_DEFAULTS[spec.kind]
    cruiseSpeed, cruiseDuration = fields(opts, cruiseSpeed=undefined, cruiseDuration=2.5)
    if cruiseSpeed is undefined:
        cruiseSpeed = def_.cruiseSpeed
    finite(cruiseSpeed, cruiseDuration)
    if cruiseSpeed < 0 or cruiseDuration < 0:
        raise RangeError("Negative speed or duration")
    def ramp(limit):
        return max(1, div(math.pi * cruiseSpeed, 1.6 * limit))
    segments = [Obj(duration=0.6, fromSpeed=0, toSpeed=0), Obj(duration=ramp(def_.maxAccel), fromSpeed=0,
        toSpeed=cruiseSpeed), *([Obj(duration=cruiseDuration, fromSpeed=cruiseSpeed,
        toSpeed=cruiseSpeed)] if cruiseDuration else []), Obj(duration=ramp(def_.maxBrake), fromSpeed=cruiseSpeed,
        toSpeed=0), Obj(duration=1.5, fromSpeed=0, toSpeed=0)] if nil(opts.segments) else opts.segments
    if not isinstance(segments, list) or not len(segments):
        raise RangeError("Expected road trip segments")
    speed = default(segments[0].fromSpeed, 0)
    def fn(opts):
        nonlocal speed
        duration, fromSpeed, toSpeed = fields(opts, duration=undefined, fromSpeed=speed, toSpeed=undefined)
        if toSpeed is undefined:
            toSpeed = fromSpeed
        finite(duration, fromSpeed, toSpeed)
        if duration < 0.0001 or fromSpeed != speed or min(fromSpeed, toSpeed) < 0:
            raise RangeError("Invalid road trip segment")
        speed = toSpeed
        return Obj(duration=duration, fromSpeed=fromSpeed, toSpeed=toSpeed)
    route = [fn(v) for v in segments]
    if opts.boarding:
        if speed != 0:
            raise RangeError("Boarding requires a full stop")
        push(route, Obj(duration=3.2, fromSpeed=0, toSpeed=0))
    return route

def planRoadTrip(vehicle, opts=undefined):
    """Curvature is signed inverse metres or (distance, seconds) => inverse metres.
    Optional boarding appends a 3.2 s door cycle after the final stop.
    Custom segments are contiguous {duration, fromSpeed?, toSpeed?} in SI units.
    """
    if opts is undefined:
        opts = Obj()
    spec = get(get(vehicle, "userData"), "info")
    api = get(get(vehicle, "userData"), "api")
    if not has_own(ROAD_TRANSPORT, get(spec, "variant")) or not get(api, "setBrake"):
        raise JsTypeError("Expected a road transport vehicle")
    startX, startZ, startYaw, curvature, boarding = fields(opts, startX=undefined, startZ=undefined, startYaw=undefined,
        curvature=0, boarding=False)
    if startX is undefined:
        startX = vehicle.position.x
    if startZ is undefined:
        startZ = vehicle.position.z
    if startYaw is undefined:
        startYaw = vehicle.rotation.y
    y = vehicle.position.y
    finite(startX, y, startZ, startYaw)
    def checked(value, *_):
        finite(value)
        if abs(value) * spec.wheelbase > 0.65:
            raise RangeError("Turn exceeds steering lock")
        return value
    steering = (lambda s=undefined, t=undefined, *_: checked(curvature(s,
        t))) if callable(curvature) else checked(curvature)
    segments = itinerary(spec, opts)
    rearZ, wheelbase, trackWidth, wheelRadius, kind = spec.rearZ, spec.wheelbase, spec.trackWidth, spec.wheelRadius, spec.kind
    path = planRoadVehicleMotion(Obj(kind=kind, wheelbase=wheelbase, trackWidth=trackWidth, wheelRadius=wheelRadius,
        segments=segments, curvature=steering, startX=startX + rearZ * math.sin(startYaw),
        startZ=startZ + rearZ * math.cos(startYaw), startYaw=startYaw))
    duration = path.duration
    rolls = wheelTravel(path, spec)
    def sample(t, *_):
        finite(t)
        state = path.at(t)
        remaining = duration - state.t
        doorOpen = cosEase(clamp(min(remaining, 3.2 - remaining) / 0.85, 0, 1)) if boarding else 0
        return merge(state, variant=spec.variant, y=y, x=state.x - rearZ * math.sin(state.yaw),
            z=state.z - rearZ * math.cos(state.yaw), wheelRolls=rolls(state), doorOpen=doorOpen,
            brake=clamp(-state.accel / 0.45, 0, 1))
    def apply(t, *_):
        state = sample(t)
        vehicle.position.set(state.x, y, state.z)
        vehicle.rotation.set(0, state.yaw, 0)
        api.setSuspension(state.pitch, state.roll)
        api.setSteer(state.steer)
        api.setRoll(state.wheelRoll, state.wheelRolls)
        api.setBrake(state.brake)
        api.setDoorOpen(state.doorOpen)
        return state
    return Obj(duration=duration, sample=sample, apply=apply, at=sample, kind=kind, category="road", spec=spec)

