# SPDX-License-Identifier: MIT
# Translated from src/characters/ferry_passage.js. Do not edit.
import math
from ..js import (JsTypeError, Obj, RangeError, assign, at, div, every, fields, freeze_data, get, includes, is_finite,
    length as js_length, nil, pairs, rem, reverse, set_length, sign, take, undefined)
from ..core import three as T
from ..core.math import (clamp, glide, lerp, pi, wrapAngle)
from ..kinematics.gait_cycle import ankleOffset
from .figures import RIG
from .motions import poseIdle
from .support_transfer import rigidTransform
from .terrain_walk import planTerrainWalk

def V(x=undefined, y=undefined, z=undefined):
    return T.Vector3(x, y, z)
up = V(0, 1, 0)
right = V(1, 0, 0)
shoe = Obj(heel=RIG.heel, ball=RIG.ball, ankle=RIG.ankleY, toeTip=0.073)

def yawOf(m):
    return math.atan2(m.elements[8], m.elements[10])

def turn(angle, *_):
    return T.Quaternion().setFromAxisAngle(up, angle)

def frame(node, *_):
    node.updateWorldMatrix(True, False)
    if not rigidTransform(node.matrixWorld):
        raise RangeError("Passage anchors must use unscaled metre coordinates")
    return node.matrixWorld.clone()

# Keep heels and toes on one surface at each end of the crossing. Choose
# the closest comfortable stride that clears both joints, in travel order.
def stepCount(length, joints, scale):
    best = math.inf
    count = undefined
    for n in range(math.ceil(div(length, 0.65 * scale)), math.ceil(div(length, 0.37 * scale)) + 1):
        stride = div(length, n)
        cost = abs(stride - 0.55 * scale)
        for joint in joints:
            lead = rem(joint, stride)
            cost += 8 * (max(0, 0.24 * scale - lead) + max(0, 0.12 * scale - (stride - lead)))
        if cost < best:
            best = cost
            count = n + 1
    return count

# Read the walkable top once at planning time. The taxi's curved plating
# rises above its sill. The telescoping gangway and end ramps have raised ribs.
def probe(node, basis, *_):
    node.updateWorldMatrix(True, True)
    # Exclude moving gates, fittings and passengers already on the vessel.
    meshes = [o for o in node.children if get(o, "isMesh")] if get(node.userData.anchors, "deck") else [node]
    ray = T.Raycaster(V(), V(0, -1, 0).transformDirection(basis), 0, 0.16)
    def fn(x, z, *_):
        ray.ray.origin.set(x, 0.08, z).applyMatrix4(basis)
        hit = at(ray.intersectObjects(meshes, True), 0)
        if not hit:
            raise RangeError("No walking surface under a planned ferry footstep")
        return 0.08 - hit.distance
    return fn

def footholds(walk, ferry, deck, bridge, span, scale):
    deckTop = probe(ferry, deck)
    tread = bridge and probe(bridge.node, bridge.basis)
    def fn(list_):
        def fn(h):
            aboard = h.z >= span
            crossing = not aboard and h.z > 0
            origin = V(h.x, h.y, h.z)
            height = deckTop(h.x, h.z - span) if aboard else 0
            # At heel strike and toe-off the weight-bearing part changes. Sample
            # across the length of the shoe in the walking direction.
            pads = []
            if crossing:
                # The sculpted heel and curved toe end a few millimetres inside
                # the rig's rocker pivots (buildShoe in figures.js).
                for i in range(-24, 93 + 1):
                    d = 0.002 * i * scale
                    # A strip may just catch the inside edge of a turned-out shoe.
                    surface = -math.inf
                    for across in [-0.03 * scale, 0, 0.03 * scale]:
                        along = math.cos(h.yaw) * d - math.sin(h.yaw) * across
                        u = clamp(div(h.z, span) + div(along, js_length(bridge)), 0.0001, 0.9999)
                        surface = max(surface, tread(h.x + across, u * bridge.size))
                    toe = clamp((div(d, scale) - RIG.ball - 0.048) / 0.02)
                    arch = 0.006 if d > 0 and d < 0.067 * scale else 0
                    pads.append(Obj(d=d, y=surface - scale * (arch + 0.005 * toe * toe)))
            rotation = turn(h.yaw).multiply(T.Quaternion().setFromAxisAngle(right, -h.tilt)).multiply(turn(-h.yaw))
            return Obj(h=h, origin=origin, rotation=rotation, aboard=aboard, crossing=crossing, height=height,
                pads=pads)
        return [fn(v) for v in list_]
    return [fn(v) for v in walk.gait.holds]

# Change frames around the fixed foothold, preserving the gait's heel,
# ball and toe pivots. Blend the two frames only while this foot is free.
def placeFoot(foot, list_, t, frames, span, scale):
    i = 0
    while i + 1 < len(list_) and list_[i + 1].h.strike <= t:
        i += 1
    a = list_[i]
    b = at(list_, i + 1)
    w = glide(a.h.off, b.h.strike, t) if t > a.h.off else 0

    def target(opts, *_):
        h, origin, rotation, aboard, crossing, height, pads = opts.h, opts.origin, opts.rotation, opts.aboard, opts.crossing, opts.height, opts.pads
        m = frames.deck if aboard else frames.bridge if crossing else frames.shore
        z = h.z - span if aboard else div(h.z, span) * js_length(frames) if crossing else h.z
        if crossing:
            pitch = foot.pitch - h.tilt
            ball = RIG.ball * scale
            heel = -RIG.heel * scale
            tip = RIG.toe * scale
            back = math.sin(pitch)
            fore = math.sin(pitch - foot.toeBend)
            low = max(heel * back, ball * back + (tip - ball) * max(0, fore))
            for item in pads:
                d, y = item.d, item.y
                height = max(height, y + min(d, ball) * back + max(0, d - ball) * fore - low)
        q = T.Quaternion().setFromRotationMatrix(m).multiply(rotation)
        point = V(h.x, height, z).applyMatrix4(m)
        level = point.y
        ankle = V(*foot.anklePos).sub(origin).applyQuaternion(q).add(point)
        if not foot.planted:
            # Keep the sole reference continuous through toe-off and heel strike.
            forward, vertical = take(ankleOffset(foot.pitch - h.tilt, foot.toeBend, shoe, []), 2)
            offset = V(0, vertical, forward).multiplyScalar(scale).applyAxisAngle(right, h.tilt).applyAxisAngle(up,
                h.yaw).applyQuaternion(q)
            point.copy(ankle).sub(offset)
        # The rounded sole turns up just short of the gait's 73 mm toe pivot.
        toePitch = max(0, foot.pitch - h.tilt - foot.toeBend)
        toeLift = min(0.003, 0.008 * scale * math.sin(toePitch))
        ankle.addScaledVector(V(0, 1, 0).transformDirection(m), -toeLift)
        return Obj(point=point, ankle=ankle, q=q, level=level)

    p = target(a)
    if w > 0:
        next_ = target(b)
        p.point.lerp(next_.point, w)
        p.ankle.lerp(next_.ankle, w)
        p.q.slerp(next_.q, w)
        # Lead with a higher swing over a moving lip. The correction dies
        # away with zero velocity at both contact times.
        if a.crossing != b.crossing or a.aboard != b.aboard:
            step = next_.level - p.level - (b.origin.y - a.origin.y)
            lift = 4 * w * (1 - w) * (abs(step) + 0.014)
            p.ankle.y += lift
            p.point.y += lift
    p.point.toArray(foot.pos)
    p.ankle.toArray(foot.anklePos)
    p.q.multiply(turn(foot.yaw)).multiply(T.Quaternion().setFromAxisAngle(right, foot.pitch))
    foot.quat = p.q.toArray()
    angles = T.Euler().setFromQuaternion(p.q, "YXZ")
    foot.yaw = angles.y
    foot.pitch = angles.x
    foot.roll = angles.z

# When one foot is on the pier and the other rises with the boat, soften
# the knees enough to keep the lower ankle within the two-bone IK reach.
def settle(pose=undefined, scale=undefined, *_):
    root, hips, feet = pose.root, pose.hips, pose.feet
    reach = (RIG.thigh + RIG.shin) * scale * 0.996
    for i, f in pairs(feet):
        hip = V((1 if i else -1) * RIG.hipX * scale, 0, 0).applyEuler(T.Euler(hips.pitch, hips.yaw,
            hips.roll)).add(V(hips.dx, hips.dy, hips.dz)).applyAxisAngle(up, root.yaw)
        x, y, z = take(f.anklePos, 3)
        horizontal = (root.x + hip.x - x) ** 2 + (root.z + hip.z - z) ** 2
        root.y = min(root.y, y + math.sqrt(max(0, reach * reach - horizontal)) - hip.y)

def planFerryPassage(figure, ferry, opts=undefined):
    """Walk between shore and the selected ferry landing. Times are seconds.
    Berth the vessel before planning. For a side gangway, align the landing
    with the pier's +Z axis. Without a pier, supply a level quay meeting the
    sill or lowered ramp tip at its planning position. Update the vessel first
    each frame and open the relevant gates or lower the ramp for the crossing.
    Both pose(t) and apply(t) fit the gangway. Only apply(t) poses the figure.
    """
    direction, pier, depart, arrive, fps, approach, side, inset = fields(opts, direction="board", pier=None, depart=0,
        arrive=undefined, fps=60, approach=2.2, side=undefined, inset=undefined)
    if side is undefined:
        side = "bow" if get(get(get(ferry, "userData"), "anchors"), "ramps") else "starboard"
    if inset is undefined:
        inset = 1.1 if get(get(get(ferry, "userData"), "info"), "variant") == "denizTaksi" else 2.2
    anchors = get(get(ferry, "userData"), "anchors")
    parent = get(get(figure, "root"), "parent")
    stage = ferry.parent if parent and parent == ferry else parent
    end = bool(get(anchors, "ramps"))
    ramp = undefined if nil(anchors) else anchors[side + "Ramp"]
    tip = undefined if nil(anchors) else anchors[side + "RampTip"]
    landing = undefined if nil(anchors) else anchors[side if end else side + "Landing"]
    quay = get(get(pier, "userData"), "anchors")
    if not stage or not figure.applyPose or not get(anchors, "deck") or not end and not anchors.starboardLanding:
        raise JsTypeError("Expected a figure on a stage and a passenger ferry")
    if pier is not None and (end or not get(quay, "gangwayHinge") or not get(pier.userData.api, "setGangway")):
        raise JsTypeError("A ferry pier gangway requires a side landing")
    if not includes(["bow", "stern"] if end else ["port", "starboard"], side) or not direction in ("board",
            "disembark",):
        raise RangeError("Invalid ferry passage side or direction")
    board = direction == "board"
    scale = figure.dims.scale
    duration = arrive - depart
    maxInset = abs(landing.position.z) - abs(anchors.deck.position.z) if end else abs(landing.position.x
        - anchors.deck.position.x)
    if not every([depart, arrive, fps, approach, inset, duration * fps],
            is_finite) or duration * fps < 12 or fps <= 0 or approach < 0.45 or pier and approach > pier.userData.info.depth - 0.25 or inset < 0.45 or inset > maxInset:
        raise RangeError("Expected valid shore and deck distances and at least 12 frames of walking")

    # In the gait frame, shore ends at z = 0 and the deck starts at z = span.
    inward = Obj(port=pi / 2, starboard=-pi / 2, bow=pi, stern=0)[side]
    facing = T.Matrix4().makeRotationY(inward)
    deck = frame(landing).multiply(facing)
    shore = frame(quay.deck) if pier else deck.clone()
    bearing = shore.clone().invert().multiply(deck)
    if pier and (abs(bearing.elements[12]) > 0.002 or abs(yawOf(bearing)) > 0.02):
        raise RangeError("Align the selected landing with the pier gangway")
    span = abs(tip.position.z) if end else bearing.elements[14] if pier else 0
    rise = bearing.elements[13] if pier else 0
    if pier and (span < 0.45 or span > 4 or abs(rise) > min(1, 0.4 * span)):
        raise RangeError("Gangway is out of reach or too steep to walk")
    if end:
        shore.multiply(T.Matrix4().makeTranslation(0, 0, -span))
    fixedShore = frame(stage).invert().multiply(shore)
    distance = approach + span + inset
    if div(distance, duration) > 1.5:
        raise RangeError("Allow enough time to cross at walking speed")
    bridge = Obj(node=ramp, basis=frame(tip).multiply(facing), size=span,
        length=span) if end else Obj(node=quay.gangwayHinge, basis=frame(quay.gangwayHinge),
        size=quay.gangwayTip.position.z, length=math.hypot(span, rise)) if pier else None
    waypoints = [[0, -approach], [0, span + inset]]
    if not board:
        reverse(waypoints)
    first = approach if board else inset
    walk = planTerrainWalk(figure, Obj(waypoints=waypoints, fps=fps, endFrame=duration * fps, lift=1.25,
        ground=lambda _, z, *_rest: rise * clamp(div(z, span)) if span else 0, steps=stepCount(distance, [first,
        first + span] if span else [first], scale)))
    holds = footholds(walk, ferry, deck, bridge, span, scale)
    gates = undefined if nil(anchors.gates) else [g for g in anchors.gates
        if sign(g.position.x) == sign(landing.position.x)]
    rails = undefined if nil(pier) else pier.getObjectByName("gangwayRails")

    def supports(t):
        local = frame(stage).invert()
        deck = local.clone().multiply(frame(landing)).multiply(facing)
        shore = local.clone().multiply(frame(quay.deck)) if pier else fixedShore
        frames = Obj(shore=shore, deck=deck)
        walking = t >= depart and t <= arrive
        if end:
            if walking and abs(ramp.rotation.x) > 1e-5:
                raise RangeError("Lower the selected ferry ramp")
            frames.bridge = local.multiply(frame(tip)).multiply(facing)
            set_length(frames, span)
        else:
            if walking and (any(abs(g.rotation.y) < pi / 2 - 1e-5 for g in gates) or not nil(quay)
                    and any(abs(g.position.x) < 0.5 for g in quay.gates)):
                raise RangeError("Open the boarding gates")
            if pier:
                offset = V().setFromMatrixPosition(deck).applyMatrix4(shore.clone().invert())
                reach = math.hypot(offset.x, offset.z)
                yaw = math.atan2(offset.x, offset.z)
                fits = reach >= 0.45 and reach <= 4 and abs(offset.y) <= min(1, 0.4 * reach) and abs(yaw) < 0.2
                if not fits and walking:
                    raise RangeError("The ferry has moved outside the gangway berth")
                if fits:
                    pier.userData.api.setGangway(reach, pier.userData.info.deckY + offset.y)
                    # Small changes of bearing at the berth turn the bed and both rails together.
                    quay.gangwayHinge.rotation.set(-math.atan2(offset.y, reach), yaw, 0, "YXZ")
                    rails.rotation.y = yaw
                    frames.bridge = local.multiply(frame(quay.gangwayHinge))
                    set_length(frames, quay.gangwayTip.position.z)
        return frames

    def pose(t=undefined, *_):
        if not is_finite(t):
            raise RangeError("Expected finite time in seconds")
        frames = supports(t)
        age = clamp(t - depart, 0, duration)
        moving = glide(0, 0.55, age) * glide(0, 0.65, duration - age)
        p = poseIdle(figure, walk.pose(age * fps), "standing_waiting", t, Obj(amp=0.7 - 0.6 * moving))
        r = p.root
        x, y, z = r.x, r.y, r.z
        # A ship's ramp rides with the deck. On a pier only the outer end
        # moves, and the displacement grows with distance from the hinge.
        step = clamp((frames.deck.elements[13] - frames.shore.elements[13]) * 4, -0.24, 0.24)
        w = clamp(div(z, span)) if pier else glide(max(-approach, step - 0.45), min(inset, step + 0.45), z)
        point = V(x, 0, z).applyMatrix4(frames.shore).lerp(V(x, 0, z - span).applyMatrix4(frames.deck), w)
        yaw = yawOf(frames.shore) + w * wrapAngle(yawOf(frames.deck) - yawOf(frames.shore))
        assign(r, Obj(x=point.x, y=point.y + y - rise * w, z=point.z, yaw=r.yaw + yaw))
        for i, f in pairs(p.feet):
            placeFoot(f, holds[i], age, frames, span, scale)
        settle(p, scale)
        for hand in p.hands:
            V(*hand.pos).sub(V(x, y, z)).applyAxisAngle(up, yaw).add(V(r.x, r.y, r.z)).toArray(hand.pos)
        p.head.pitch += 0.15 * moving * glide(-1.3, -0.2, z) * (1 - glide(span, span + 0.9, z))
        return p

    def apply(t, *_):
        p = pose(t)
        if figure.root.parent != stage:
            stage.add(figure.root)
        return figure.applyPose(p)

    return freeze_data(Obj(figure=figure, ferry=ferry, pier=pier, direction=direction, side=side, depart=depart,
        arrive=arrive, fps=fps, distance=distance, pose=pose, apply=apply))

