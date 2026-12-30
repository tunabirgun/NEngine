# SPDX-License-Identifier: MIT
# Translated from src/library/iett.js. Do not edit.
"""City buses in metres, +Z forward, +X driver's left. The origin is at ground level."""
import math
from ..js import (Float64Array, JsTypeError, Obj, RangeError, Regex, assign, at, default, div, entries, every, fields,
    get, has_own, is_finite, merge, nil, push, rem, text, truthy, undefined, values as js_values)
from ..core.three import BufferGeometry, DynamicDrawUsage, Float32BufferAttribute
from ..core.math import (clamp, cosEase, lerp, pi, tau)
from ..kinematics.vehicle_physics import ackermannAngles, planRoadVehicleMotion, VEHICLE_PHYSICS_DEFAULTS
from .common import expose
from .iett_coachwork import IETT_BUSES, buildBusBody

halfGap = 0.48
boardingTime = 3.2

def finite(*values):
    values = list(values)
    if not every(values, is_finite):
        raise RangeError("Bus controls require finite numbers")

# A pressed steel wheel, recessed on twin-tyre axles. Only the front knuckles steer.
def wheel(K, parent, spec, key, z, side, front=undefined):
    r, tyreWidth, trackWidth = spec.wheelRadius, spec.tyreWidth, spec.trackWidth
    pivot = K.dynamic(parent, text(key) + "Knuckle", side * trackWidth / 2, r, z)
    hub = K.dynamic(pivot, text(key) + "Wheel")
    rubber = K.mat("#232426", 0.86)
    recess = K.mat("#101216", 0.72)
    steel = K.mat("#b6bdc1", 0.38, 0.46)
    cap = K.mat("#747c82", 0.33, 0.48)
    w = tyreWidth / 2
    rim = r * 0.60
    profile = [[rim - 0.006, -w * 0.79], [rim + 0.018, -w * 0.97], [r * 0.82, -w], [r * 0.94, -w * 0.97], [r - 0.006,
        -w * 0.90], [r, -w * 0.79]]
    for a in [-0.5, 0, 0.5]:
        profile.extend([[r, w * a - 0.005], [r - 0.01, w * a], [r, w * a + 0.005]])
    for i in range(5, -1, -1):
        profile.append([profile[i][0], -profile[i][1]])
    profile.append(profile[0])
    tyre = K.lathe(hub, rubber, profile, 0, 0, 0, 80)
    tyre.rotation.z = pi / 2
    tyre.name = text(key) + "Tyre"
    metal = K.group(hub)

    def disc(mat, offset=undefined, radius=undefined, depth=undefined, segments=40, *_):
        part = K.cyl(metal, mat, side * offset, 0, 0, radius, depth, segments)
        part.rotation.z = pi / 2
        return part

    if not front:
        twin = tyre.clone()
        twin.name = text(key) + "InnerTyre"
        twin.position.x = -side * (tyreWidth + 0.018)
        hub.add(twin)
        disc(recess, -tyreWidth - 0.018, rim, tyreWidth * 0.88)
    face = w * (0.87 if front else 0.09)
    dish = [[rim, -w * 0.82], [rim, w * 0.89], [rim + 0.011, w * 0.93], [rim, w * 0.99], [rim * 0.94, w * 0.94],
        [rim * 0.88, face - 0.016], [rim * 0.78, face], [rim * 0.36, face], [rim * 0.36, -w * 0.82], [rim, -w * 0.82]]
    K.lathe(metal, steel, dish, 0, 0, 0, 48).rotation.z = -side * pi / 2
    disc(cap, face * 0.5, rim * 0.39, w * 1.85)
    disc(steel, face * 0.5 + w * 0.94, rim * 0.31, 0.016)
    count = 8 if spec.variant == "midibus" else 10
    for i in range(count):
        a = tau * i / count
        vent = disc(recess, face, rim * 0.093, 0.005, 16)
        vent.position.y = rim * 0.69 * math.sin(a)
        vent.position.z = rim * 0.69 * math.cos(a)
        nut = disc(cap, face + 0.012, 0.017, 0.032, 6)
        nut.position.y = rim * 0.49 * math.sin(a + pi / count)
        nut.position.z = rim * 0.49 * math.cos(a + pi / count)
    K.bakeStaticGroup(metal)
    return Obj(pivot=pivot, hub=hub, tyre=tyre)

# A closed sleeve through the joint. Corresponding points of the two end frames
# define a line for each pleat to follow, so the inside folds compress in a bend.
def buildBellows(K, body, spec):
    rings = []
    index = []
    uv = []
    folds = 14
    corners = 4
    arcSteps = 4
    count = corners * (arcSteps + 1)

    def ring(t=undefined, inset=undefined, *_):
        radius = 0.135 - inset
        points = []
        for corner in range(corners):
            cx = (-1 if corner == 1 or corner == 2 else 1) * (spec.width / 2 - 0.135)
            cy = 2.90 - 0.135 if corner < 2 else 0.225 + 0.135
            for j in range(arcSteps + 1):
                a = (corner + j / arcSteps) * pi / 2
                points.append([cx + radius * math.cos(a), cy + radius * math.sin(a)])
                uv.extend([t, div(len(points) - 1, count)])
        rings.append(Obj(t=t, points=points))

    for i in range(2 * folds + 1):
        ring(div(i, 2 * folds), 0.074 if i % 2 else 0.018)
    ring(1, 0.11)
    ring(0, 0.11)
    for j in range(len(rings)):
        u = j * count
        v = rem(j + 1, len(rings)) * count
        for i in range(count):
            k = (i + 1) % count
            index.extend([u + i, v + i, u + k, u + k, v + i, v + k])
    geometry = BufferGeometry()
    pos = Float32BufferAttribute(len(rings) * count * 3, 3).setUsage(DynamicDrawUsage)
    geometry.setAttribute("position", pos)
    geometry.setAttribute("uv", Float32BufferAttribute(uv, 2))
    geometry.setIndex(index)
    mesh = K.solid(K.mesh(body, geometry, K.mat("#494a4b", 0.81, 0.02, Obj(flatShading=True)), 0, 0, spec.hingeZ))
    mesh.name = "bellows"
    assign(mesh.userData, Obj(nxDynamicVertices=True, nxNoBake=True))
    lastAngle = undefined

    def bend(angle=undefined, *_):
        nonlocal lastAngle
        if angle == lastAngle:
            return
        # Bury the cuffs 6 mm into the coach ends to keep the seams covered.
        c = math.cos(angle)
        s = math.sin(angle)
        end = halfGap + 0.006
        i = 0
        for item in rings:
            t, points = item.t, item.points
            for x, y, *_ in points:
                pos.setXYZ((i := i + 1) - 1, lerp(x, x * c - end * s, t), y, lerp(end, -x * s - end * c, t))
        pos.needsUpdate = True
        geometry.computeVertexNormals()
        geometry.computeBoundingBox()
        geometry.computeBoundingSphere()
        lastAngle = angle

    bend(0)
    return Obj(mesh=mesh, bend=bend)

# Full-width, square-ended bodies meet on the inside of a sufficiently tight turn.
def checkBend(spec, angle):
    finite(angle)
    max_ = 0 if nil(spec.hingeZ) else 2 * math.atan(div(halfGap, spec.width / 2)) - 0.02
    if abs(angle) > max_:
        raise RangeError("Turn exceeds bus articulation limit")

def createIETTBus(K, parent, opts=undefined):
    if opts is undefined:
        opts = Obj()
    variant, x, y, z, yaw, name, paint = fields(opts, variant="solo", x=0, y=0, z=0, yaw=0, name=undefined,
        paint=undefined)
    if name is undefined:
        name = variant
    if not has_own(IETT_BUSES, variant):
        raise RangeError("Unknown bus variant")
    spec = IETT_BUSES[variant]
    finite(x, y, z, yaw)
    if not isinstance(name, str) or not nil(paint) and not Regex("^#[\\da-f]{6}$", "i").test(paint):
        raise JsTypeError("Expected a name and #RRGGBB paint")
    root = K.dynamic(None, name, x, y, z)
    root.rotation.y = yaw
    frontZ, rearZ, hingeZ, trailerAxleZ, trackWidth, wheelRadius, wheelbase = spec.frontZ, spec.rearZ, spec.hingeZ, spec.trailerAxleZ, spec.trackWidth, spec.wheelRadius, spec.wheelbase
    suspension = K.dynamic(root, "suspension", 0, wheelRadius, 0)
    body = K.anchor(suspension, "coachwork", 0, -wheelRadius, 0)
    front = K.anchor(body, "front")
    # The body and running gear turn at the same pin. Only the body pitches and rolls.
    hinge = None if nil(hingeZ) else K.dynamic(body, "hinge", 0, 0, hingeZ)
    rear = K.anchor(hinge, "rear", 0, 0, -hingeZ) if hinge else front
    bogie = K.dynamic(root, "trailerPivot", 0, 0, hingeZ) if hinge else None
    flex = buildBellows(K, body, spec) if hinge else None
    src = buildBusBody(K, front, rear, spec, opts)
    doors, setDoors, setBrake, steering = src.doors, src.setDoors, src.setBrake, src.steering
    wheels = Obj()
    axles = Obj()

    def axle(parent, key, z):
        beam = K.cyl(parent, K.mat("#24272b", 0.69, 0.14), 0, 0.242, z, 0.058, trackWidth, 16)
        beam.name = text(key) + "Axle"
        beam.rotation.z = pi / 2
        axles[key] = beam
        for side in [-1, 1]:
            id = text(key) + ("Left" if side == 1 else "Right")
            wheels[id] = wheel(K, parent, spec, id, z, side, key == "front")

    axle(root, "front", frontZ)
    axle(root, "rear", rearZ)
    if bogie:
        axle(K.group(bogie, 0, 0, -hingeZ), "trailer", trailerAxleZ)
    def setDoors_2(value, *_):
        finite(value)
        setDoors(clamp(value))
    def setBrake_2(value, *_):
        finite(value)
        setBrake(clamp(value))
    def setSuspension(pitch, roll, heave=undefined, *_):
        if heave is undefined:
            heave = 0
        finite(pitch, roll, heave)
        suspension.rotation.set(pitch, 0, roll)
        suspension.position.y = wheelRadius + heave
    def setSteer(angle, *_):
        finite(angle)
        a = ackermannAngles(angle, wheelbase, trackWidth)
        wheels.frontLeft.pivot.rotation.y = a.left
        wheels.frontRight.pivot.rotation.y = a.right
        steering.rotation.z = -angle * 18
    def setRoll(angle, individual=undefined, *_):
        if individual is undefined:
            individual = Obj()
        finite(angle, *js_values(individual))
        for key, part in entries(wheels):
            part.hub.rotation.x = default(at(individual, key), angle)
    def setArticulation(angle, *_):
        checkBend(spec, angle)
        if not hinge:
            return
        hinge.rotation.y = bogie.rotation.y = angle
        flex.bend(angle)
    api = Obj(setDoors=setDoors_2, setBrake=setBrake_2, setSuspension=setSuspension, setSteer=setSteer, setRoll=setRoll,
        setArticulation=setArticulation)
    expose(root, api, Obj(suspension=suspension, body=body, front=front, rear=rear, hinge=hinge, bellows=get(flex,
        "mesh"), wheels=wheels, axles=axles, steering=steering, doors=doors), merge(spec, kind="city_bus",
        paint=spec.paint if nil(paint) else paint, route=spec.route if nil(opts.route) else opts.route,
        destination=spec.destination if nil(opts.destination) else opts.destination,
        fleet=spec.fleet if nil(opts.fleet) else opts.fleet))
    undefined if nil(parent) else parent.add(root)
    return root

# Accumulate wheel distances at the road planner's integration rate. The path
# describes the axle behind the driver, including on the three-axle bus.
def runningGear(path, spec=undefined):
    trackWidth, wheelRadius, wheelbase, hingeZ, rearZ, trailerAxleZ = spec.trackWidth, spec.wheelRadius, spec.wheelbase, spec.hingeZ, spec.rearZ, spec.trailerAxleZ
    n = max(2, math.ceil(path.duration * 240))
    left = Float64Array(n + 1)
    right = Float64Array(n + 1)
    bend = None if nil(hingeZ) else Float64Array(n + 1)
    trailer = Float64Array(n + 1) if truthy(bend) else bend
    offset = rearZ - hingeZ if truthy(bend) else bend
    drawbar = hingeZ - trailerAxleZ if truthy(bend) else bend
    from_ = path.at(0)
    startYaw = from_.yaw
    for i in range(1, n + 1):
        to = path.at(i * path.duration / n)
        ds = to.s - from_.s
        dyaw = to.yaw - from_.yaw
        half = dyaw * trackWidth / 2
        left[i] = at(left, i - 1) + math.hypot(ds - half, dyaw * wheelbase)
        right[i] = at(right, i - 1) + math.hypot(ds + half, dyaw * wheelbase)
        if truthy(bend):
            # Altafini's off-axle hitch model, with angle = trailer yaw - tractor yaw.
            # Resolve the pin displacement along and across the trailer at mid-step.
            side = -offset * dyaw
            def turn(a, *_):
                return div(side * math.cos(a) - ds * math.sin(a), drawbar) - dyaw
            a = at(bend, i - 1)
            mid = a + turn(a) / 2
            bend[i] = a + turn(mid)
            checkBend(spec, bend[i])
            trailer[i] = at(trailer, i - 1) + ds * math.cos(mid) + side * math.sin(mid)
        from_ = to
    def fn(opts, *_):
        t, s, yaw = opts.t, opts.s, opts.yaw
        f = div(n * t, path.duration)
        i = min(n - 1, math.floor(f))
        def read(data=undefined, *_):
            return lerp(data[i], data[i + 1], f - i)
        half = (yaw - startYaw) * trackWidth / 2
        wheelRolls = Obj(frontLeft=div(read(left), wheelRadius), frontRight=div(read(right), wheelRadius),
            rearLeft=div(s - half, wheelRadius), rearRight=div(s + half, wheelRadius))
        articulation = read(bend) if truthy(bend) else 0
        if truthy(bend):
            travel = read(trailer)
            delta = (yaw - startYaw + articulation) * trackWidth / 2
            wheelRolls.trailerLeft = div(travel - delta, wheelRadius)
            wheelRolls.trailerRight = div(travel + delta, wheelRadius)
        return Obj(wheelRolls=wheelRolls, articulation=articulation, trailerYaw=yaw + articulation)
    return fn

def busSegments(opts):
    def_ = VEHICLE_PHYSICS_DEFAULTS.city_bus
    cruiseSpeed, cruiseDuration = fields(opts, cruiseSpeed=undefined, cruiseDuration=2.5)
    if cruiseSpeed is undefined:
        cruiseSpeed = def_.cruiseSpeed
    finite(cruiseSpeed, cruiseDuration)
    if cruiseSpeed < 0 or cruiseDuration < 0:
        raise RangeError("Negative speed or duration")
    def ramp(limit):
        return max(1, div(pi * cruiseSpeed, 1.6 * limit))
    segments = [Obj(duration=0.6), Obj(duration=ramp(def_.maxAccel), toSpeed=cruiseSpeed),
        *([Obj(duration=cruiseDuration)] if cruiseDuration else []), Obj(duration=ramp(def_.maxBrake), toSpeed=0),
        Obj(duration=1.5)] if nil(opts.segments) else opts.segments
    if not isinstance(segments, list) or not len(segments):
        raise RangeError("Expected bus trip segments")
    speed = default(segments[0].fromSpeed, 0)
    def fn(opts):
        nonlocal speed
        duration, fromSpeed, toSpeed = fields(opts, duration=undefined, fromSpeed=speed, toSpeed=undefined)
        if toSpeed is undefined:
            toSpeed = fromSpeed
        finite(duration, fromSpeed, toSpeed)
        if duration < 0.0001 or fromSpeed != speed or min(fromSpeed, toSpeed) < 0:
            raise RangeError("Invalid bus trip segment")
        speed = toSpeed
        return Obj(duration=duration, fromSpeed=fromSpeed, toSpeed=toSpeed)
    route = [fn(v) for v in segments]
    if opts.boarding:
        if speed != 0:
            raise RangeError("Boarding requires a full stop")
        push(route, Obj(duration=boardingTime, fromSpeed=0, toSpeed=0))
    return route

def planBusTrip(bus, opts=undefined):
    """Curvature in inverse metres or (distance, seconds) => curvature.
    Optional boarding appends a door cycle at the final stop.
    """
    if opts is undefined:
        opts = Obj()
    spec = get(get(bus, "userData"), "info")
    api = get(get(bus, "userData"), "api")
    if not has_own(IETT_BUSES, get(spec, "variant")) or not get(api, "setDoors"):
        raise JsTypeError("Expected an İETT bus")
    startX, startZ, startYaw, curvature, boarding = fields(opts, startX=undefined, startZ=undefined, startYaw=undefined,
        curvature=0, boarding=False)
    if startX is undefined:
        startX = bus.position.x
    if startZ is undefined:
        startZ = bus.position.z
    if startYaw is undefined:
        startYaw = bus.rotation.y
    y = bus.position.y
    finite(startX, y, startZ, startYaw)
    kind, wheelbase, wheelRadius, trackWidth, rearZ = spec.kind, spec.wheelbase, spec.wheelRadius, spec.trackWidth, spec.rearZ
    def checked(value, *_):
        finite(value)
        if abs(value) * wheelbase > 0.65:
            raise RangeError("Turn exceeds steering lock")
        return value
    path = planRoadVehicleMotion(Obj(kind=kind, wheelbase=wheelbase, wheelRadius=wheelRadius, trackWidth=trackWidth,
        segments=busSegments(opts), startX=startX + rearZ * math.sin(startYaw), startZ=startZ + rearZ
        * math.cos(startYaw), startYaw=startYaw, curvature=(lambda s=undefined, t=undefined, *_: checked(curvature(s,
        t))) if callable(curvature) else checked(curvature)))
    duration = path.duration
    gear = runningGear(path, spec)

    def sample(t, *_):
        finite(t)
        state = path.at(t)
        remaining = duration - state.t
        doorOpen = cosEase(min(remaining, boardingTime - remaining) / 0.85) if boarding and state.speed == 0 else 0
        return merge(state, gear(state), variant=spec.variant, y=y, x=state.x - rearZ * math.sin(state.yaw),
            z=state.z - rearZ * math.cos(state.yaw), doorOpen=doorOpen, brake=clamp(-state.accel / 0.45))

    def apply(t, *_):
        state = sample(t)
        bus.position.set(state.x, y, state.z)
        bus.rotation.set(0, state.yaw, 0)
        api.setSuspension(state.pitch, state.roll)
        api.setSteer(state.steer)
        api.setRoll(state.wheelRoll, state.wheelRolls)
        api.setArticulation(state.articulation)
        api.setBrake(state.brake)
        api.setDoors(state.doorOpen)
        return state

    return Obj(duration=duration, sample=sample, at=sample, apply=apply, kind=kind, category="road", spec=spec)

