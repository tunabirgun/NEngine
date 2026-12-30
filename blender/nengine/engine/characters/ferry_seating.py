# SPDX-License-Identifier: MIT
# Translated from src/characters/ferry_seating.js. Do not edit.
import math
from ..js import (Float32Array, JsTypeError, Map, Obj, RangeError, at as js_at, div, every, fields, freeze_data, get,
    index_of, is_finite, is_integer, merge, nil, pairs, same, set_missing, slice_of, undefined)
from ..core import three as T
from ..core.math import clamp, glide, held
from .cloth_swing import blendGarmentLag
from .figures import blendPose
from .motions import poseIdle, poseSitStand, poseStandToSit
from .sitting_legs import seatHipYRig
from .support_transfer import rigidTransform

# Both builders bake the fixed fittings into direct children. Leave moving
# machinery and any passengers already aboard out of the support probes.
def measureBench(ferry, anchor):
    anchor.updateWorldMatrix(True, False)
    if not rigidTransform(anchor.matrixWorld) or not rigidTransform(anchor.matrix) or abs(anchor.matrix.elements[5]
            - 1) > 1e-6:
        raise RangeError("Expected a level bench in a rigid ferry frame")
    meshes = [o for o in ferry.children if get(o, "isMesh")]
    for mesh in meshes:
        mesh.updateWorldMatrix(False, False)
    toFerry = ferry.matrixWorld.clone().invert()
    ray = T.Raycaster()

    def probe(origin, direction, far=undefined, *_):
        ray.set(origin.applyMatrix4(ferry.matrixWorld), direction.transformDirection(ferry.matrixWorld))
        ray.far = far
        hit = js_at(ray.intersectObjects(meshes, False), 0)
        if not hit:
            raise RangeError("Missing ferry bench or supporting deck")
        matrix = T.Matrix4()
        if not nil(hit.instanceId):
            hit.object.getMatrixAt(hit.instanceId, matrix)
        matrix.premultiply(hit.object.matrixWorld).premultiply(toFerry)
        return Obj(hit=hit, matrix=matrix, point=hit.point.applyMatrix4(toFerry))

    def at(y=undefined, z=undefined, *_):
        return T.Vector3(0, y, z).applyMatrix4(anchor.matrix)
    def down():
        return T.Vector3(0, -1, 0)
    forward = T.Vector3(0, 0, 1).transformDirection(anchor.matrix)
    # The centre line is a gap between slats. Read the front slat and check
    # that the lowest back board is behind the passenger.
    src = probe(at(0.06, 0.17), down(), 0.08)
    hit, matrix, point = src.hit, src.matrix, src.point
    back = probe(at(0.11, 0), forward.clone().negate(), 0.32)
    matrix.premultiply(anchor.matrix.clone().invert())
    vertices = hit.object.geometry.attributes.position
    corners = [T.Vector3().fromBufferAttribute(vertices, i).applyMatrix4(matrix) for i in [hit.face.a, hit.face.b,
        hit.face.c]]
    front = max([v.z for v in corners], default=-math.inf)
    halfW = min([abs(v.x) for v in corners], default=math.inf)
    if any(abs(v.y) > 0.002 for v in corners) or halfW < 0.3 or front < 0.2 or front > 0.26 or back.hit.distance < 0.15:
        raise RangeError("Seat anchor does not match the ferry bench")

    def deck(x, z=undefined, *_):
        support = probe(T.Vector3(x, point.y, z), down(), 0.55)
        normal = support.hit.face.normal.clone().transformDirection(support.matrix)
        if support.hit.distance < 0.35 or normal.y < 0.98:
            raise RangeError("Expected clear deck in front of the ferry bench")
        return Obj(point=support.point, normal=normal)

    # A flat height map bridges the gaps so the clothing solver can press the
    # trousers against the boards. Extend the sample past the cloth turn at the lip.
    edge = front + 0.02
    rest = Obj({"from": T.Matrix4().makeTranslation(0, point.y - anchor.position.y, 0), "halfW": halfW, "rear": -front,
        "front": front, "y": 0, "topMax": 0.005, "box": [-halfW, -0.16, -front, halfW, 0, front],
        "topGrid": Float32Array(4), "nx": 2, "topNZ": 2, "cell": 2 * edge, "x0": -edge, "topZ0": -edge})
    return Obj(top=point.y, forward=forward, deck=deck, rest=rest)

def planFerrySeat(figure, ferry, opts=undefined):
    """Sit, ride and stand at one ferry bench. Times are absolute seconds.
    seat is an index into ferry.userData.anchors.seats or the anchor itself.
    pose(t) is ferry-local. apply(t) also parents the figure to the moving ferry.
    """
    seat, sitAt, sitDuration, riseAt, riseDuration = fields(opts, seat=0, sitAt=0, sitDuration=1.7, riseAt=6,
        riseDuration=1.6)
    if not get(get(figure, "root"), "isObject3D") or not get(figure, "dims") or not callable(get(figure,
            "applyPose")) or not callable(get(figure, "restPose")):
        raise JsTypeError("Expected a figure from createFigure()")
    seats = get(get(get(ferry, "userData"), "anchors"), "seats")
    if not get(ferry, "isObject3D") or not isinstance(seats, list) or not get(ferry.userData.info,
            "variant") in ("pasabahce", "barisManco", "kucuksu",):
        raise JsTypeError("Expected a passenger ferry with benches")
    seatIndex = seat if is_integer(seat) else index_of(seats, seat)
    anchor = js_at(seats, seatIndex)
    if not get(anchor, "isObject3D") or anchor.parent != ferry:
        raise RangeError("Expected a seat belonging to this ferry")
    node = ferry
    while node:
        if same(node, get(figure, "root")):
            raise RangeError("The passenger cannot carry the ferry")
        node = node.parent
    seatedAt = sitAt + sitDuration
    end = riseAt + riseDuration
    if not every([sitAt, sitDuration, seatedAt, riseAt, riseDuration, end], is_finite) or not (sitAt < seatedAt
            and seatedAt <= riseAt and riseAt < end):
        raise RangeError("Expected positive sit and rise durations with no overlap")

    src = measureBench(ferry, anchor)
    top, forward, deck, rest = src.top, src.forward, src.deck, src.rest
    localFrame = anchor.matrix.clone()
    src_2 = get(figure, "dims")
    scale, ankle, seatDrop, legReach, hipRest = src_2.scale, src_2.ankle, src_2.seatDrop, src_2.legReach, src_2.hipRest
    yaw = math.atan2(forward.x, forward.z)
    footForward = max(0.32, 0.36 * scale)
    stand = anchor.position.clone().addScaledVector(forward, footForward)
    floorY = deck(stand.x, stand.z).point.y
    # Convert the measured rigid seat contact to the transfer solver's hip datum.
    hipY = seatHipYRig(figure, Obj(top=top - floorY)) * scale
    if not (hipY < hipRest and math.hypot(footForward, hipY - ankle) < legReach):
        raise RangeError("Passenger cannot reach the deck from this bench")
    spec = Obj(x=anchor.position.x, y=floorY + hipY - seatDrop, z=anchor.position.z, yaw=yaw, floorY=floorY)
    transfer = Obj(seat=spec, footForward=footForward)
    seated = poseSitStand(figure, merge(transfer, u=0))
    seated.garmentLag = None
    upright = poseSitStand(figure, merge(transfer, u=1))
    tuck = footForward - upright.hips.dz
    standing = figure.restPose(Obj(x=stand.x, y=floorY, z=stand.z, yaw=yaw), Obj(posture="standing"))
    # The promenade has camber. Align each ankle and sole to its own deck plane.
    def fn(foot):
        src = deck(foot.pos[0], foot.pos[2])
        point, normal = src.point, src.normal
        up = T.Vector3(0, 1, 0)
        rotation = T.Quaternion().setFromUnitVectors(up, normal).multiply(T.Quaternion().setFromAxisAngle(up, foot.yaw))
        return Obj(pos=point.toArray(), anklePos=point.addScaledVector(normal, ankle).toArray(),
            quat=rotation.toArray())
    feet = [fn(v) for v in seated.feet]

    def pose(t=undefined, *_):
        if not is_finite(t):
            raise RangeError("Expected finite ferry seat time")
        p = undefined
        if t > seatedAt and t < riseAt:
            idle = poseIdle(figure, seated, "seated_window_gaze", t - seatedAt, Obj(seed=seatIndex, amp=0.55,
                wristLock=True))
            p = blendPose(seated, idle, held(seatedAt, riseAt, 0.85, t))
        else:
            rising = t >= riseAt
            u = clamp(div(t - riseAt, end - riseAt) if rising else div(t - sitAt, seatedAt - sitAt))
            p = (poseSitStand if rising else poseStandToSit)(figure, merge(transfer, u=u))
            # Hard wood does not compress. Finish over the original planted stance.
            p.hips.dy = max(p.hips.dy, hipY)
            if rising:
                p.hips.dz += tuck * glide(0.35, 0.85, u)
            # Carry the figure's own hanging reach into and out of the lap pose.
            hang = glide(0.5, 0.95, div(p.hips.dy - hipY, hipRest - hipY))
            for i, hand in pairs(p.hands):
                for j in range(3):
                    hand.pos[j] += hang * (standing.hands[i].pos[j] - upright.hands[i].pos[j])
            p.garmentLag = blendGarmentLag(None, p.garmentLag, held(0, 1, 0.25, u))
        for i, foot in pairs(p.feet):
            foot.pos = slice_of(feet[i].pos)
            foot.anklePos = slice_of(feet[i].anklePos)
            foot.quat = slice_of(feet[i].quat)
        return p

    def apply(t, *_):
        anchor.updateWorldMatrix(True, False)
        if anchor.parent != ferry or js_at(seats,
                seatIndex) != anchor or not anchor.matrix.equals(localFrame) or not rigidTransform(anchor.matrixWorld):
            raise RangeError("Ferry bench has moved relative to its deck")
        p = pose(t)
        if get(figure, "root").parent != ferry:
            ferry.add(get(figure, "root"))
        if get(figure, "garments"):
            set_missing(figure, "seats", lambda: Map()).set(anchor, rest)
        return figure.applyPose(p)

    return freeze_data(Obj(figure=figure, ferry=ferry, seatIndex=seatIndex, anchor=anchor, yaw=yaw, standPoint=[stand.x,
        floorY, stand.z], sitAt=sitAt, seatedAt=seatedAt, riseAt=riseAt, end=end, pose=pose, apply=apply))

