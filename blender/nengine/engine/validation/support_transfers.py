# SPDX-License-Identifier: MIT
# Translated from src/validation/support_transfers.js. Do not edit.
import math
from ..js import (Float64Array, JsTypeError, Obj, RangeError, at, div, freeze_data, get, is_finite, length, max_,
    max_pair, merge, min_pair, nil, take, text, truthy, u32, undefined)
from ..core import three as T
from ..characters.support_transfer import rigidTransform, SUPPORT_TRANSFER_LIMITS as L
from ..library.anchors import anchorPose, anchorsOf
from ..characters.hand_grasp import graspCylinder, graspGap
from ..library.physical import GRAVITY
from .audit_input import isStageShown, readAuditInput
from .proof import withChecked
from .spatial_tags import localComOf
from .geometry import OBB_STRIDE, packOBB, satOBBScalar

SUPPORT_TRANSFER_LIMITS = L

def auditTrolleyGrip(opts):
    """Inspect the evaluated hands. Each thumb curls round the near side of the rail,
    the other four fingers round the far side. Check the actual phalanges against
    the cylinder in hand coordinates, independently of the requested IK target.
    """
    figure, trolley = opts.figure, opts.trolley
    grips = get(anchorsOf(trolley), "grips")
    if (undefined if nil(grips) else len(grips)) != 2 or not (not nil(got := get(figure, "arms")) and all(get(arm.rig,
            "articulated") for arm in got)):
        raise JsTypeError("A two-handed trolley grip requires articulated hands and two rail anchors")
    violations = []
    checked = Obj(hands=0, digits=0)
    relative = T.Matrix4()
    v = T.Vector3()
    trolley.updateWorldMatrix(True, False)
    if not rigidTransform(trolley.matrixWorld):
        raise RangeError("Expected a rigid trolley")
    for i in range(2):
        rig = figure.arms[i].rig
        grip = grips[i]
        rig.root.updateWorldMatrix(True, False)
        relative.copy(rig.root.matrixWorld).invert().multiply(trolley.matrixWorld)
        scale = relative.getMaxScaleOnAxis()
        center = v.fromArray(grip.origin).applyMatrix4(relative).toArray()
        axis = v.fromArray(grip.y).transformDirection(relative).toArray()
        # Both hands use the same right-handed digit geometry, mirrored at the skin.
        center[0] *= -rig.side
        axis[0] *= -rig.side
        rail = graspCylinder(Obj(center=center, axis=axis, radius=grip.radius * scale, half=length(grip) * scale / 2))
        relative.invert()
        checked.hands += 1
        for d in range(5):
            gap = div(graspGap(rig.frame, d, rail), scale)
            id = text(figure.name) + "." + text(grip.name) + "." + text(["thumb", "index", "middle", "ring",
                "little"][d])
            if not is_finite(gap) or gap < -0.001 or gap > 0.002:
                violations.append(Obj(code="TROLLEY_CONTACT", id=id, measured=gap, required=[-0.001, 0.002],
                    message=id + " misses or passes through the bar"))
            # Compare middle joints. The tips can meet underneath without swapping sides.
            v.fromArray(rig.frame.points, d * 12 + 3)
            v.x *= -rig.side
            side = (v.applyMatrix4(relative).x - grip.origin[0]) * (-1 if d == 0 else 1)
            if not side >= grip.radius:
                violations.append(Obj(code="TROLLEY_OPPOSITION", id=id, measured=side, required=grip.radius,
                    message=id + " is on the wrong side of the bar"))
            checked.digits += 1
    return withChecked(Obj(violations=violations), checked, Obj(name="auditTrolleyGrip"))

def auditTrolleyRoute(opts, obstacles):
    """For fixed obstacles, the sweep of a box moving along its own +X is one longer box."""
    trolley, distance = opts.trolley, opts.distance
    if not is_finite(distance) or distance <= 0 or not isinstance(obstacles, list):
        raise RangeError("Expected a forward push and a list of tagged obstacles")
    stage = trolley.parent
    stage.updateWorldMatrix(True, False)
    start = trolley.userData.api.positionAt(0, T.Vector3())
    route = T.Matrix4().compose(start, trolley.quaternion, trolley.scale).premultiply(stage.matrixWorld)
    if not rigidTransform(route):
        raise RangeError("Expected a rigid trolley stage")
    a = Float64Array(OBB_STRIDE)
    b = Float64Array(OBB_STRIDE)
    violations = []
    pairs = 0
    for obstacle in obstacles:
        solids = get(get(get(get(obstacle, "userData"), "nx"), "furniture"), "solids")
        if not (not nil(solids) and len(solids)) or obstacle == trolley:
            raise JsTypeError("Expected a separate obstacle with solid boxes")
        obstacle.updateWorldMatrix(True, False)
        if not rigidTransform(obstacle.matrixWorld):
            raise RangeError("Expected a rigid obstacle")
        for part in trolley.userData.nx.furniture.solids:
            packOBB(*part.min, part.max[0] + distance, part.max[1], part.max[2], route.elements, a)
            for solid in solids:
                packOBB(*solid.min, *solid.max, obstacle.matrixWorld.elements, b)
                depth = satOBBScalar(a, 0, b, 0)
                pairs += 1
                if depth > 1e-6:
                    violations.append(Obj(code="TROLLEY_BLOCKED", id=obstacle.name, measured=depth,
                        message=f"{text(part.name)} crosses {text(obstacle.name)}.{text(solid.name)} on the push route"))
    return withChecked(Obj(violations=violations), Obj(obstacles=len(obstacles), pairs=pairs),
        Obj(name="auditTrolleyRoute"))

def V(*_):
    return T.Vector3()

def Q():
    return T.Quaternion()

def shiftXZ(a, b):
    return math.hypot(a.x - b.x, a.z - b.z)

def within(object_, ancestor, *_):
    p = object_
    while p:
        if p == ancestor:
            return True
        p = p.parent
    return False

# Read the evaluated scene independently. Never invoke the plan or trust a hand ownership flag.
def observe(plan, index=undefined, root=undefined, fps=undefined, checked=undefined, violations=undefined):
    prop, support, anchor, settle, depart, arrive, lift, footprint, x, z, yaw, mu = plan.prop, plan.support, plan.anchor, plan.settle, plan.depart, plan.arrive, plan.lift, plan.footprint, plan.x, plan.z, plan.yaw, plan.mu
    width, depth, bottom, comHeight = footprint.width, footprint.depth, footprint.bottom, footprint.comHeight
    id = prop.name if truthy(prop.name) else f"transfer[{text(index)}]"
    deck = V()
    deckQ = Q()
    inverse = Q()
    parked = V()
    parkedQ = Q()
    world = V()
    worldQ = Q()
    lastWorld = V()
    lastWorldQ = Q()
    scale = V()
    local = V()
    localQ = Q()
    last = V()
    lastQ = Q()
    midpoint = V()
    halfway = Q()
    reference = V()
    referenceQ = Q()
    corner = V()
    expected = V().set(x, -bottom, z)
    expectedQ = Q().setFromAxisAngle(V().set(0, 1, 0), yaw)
    com = V()
    previous = V()
    older = V()
    force = V()
    previousQ = Q()
    tag = get(prop.userData.nx, "prop")
    comX, _, comZ = take(localComOf(tag) if tag else [0, 0, 0], 3)
    contactFrames = 0
    firstPark = 0
    lastPark = 0
    travel = 0
    edges = 0
    haveLast = False
    haveContact = False
    moved = False

    def fail(code, frame=undefined, measured=undefined, required=undefined, message=undefined, *_):
        violations.append(Obj(code=code, id=id, frame=frame, measured=measured, required=required, message=message))

    def footprintAt(frame, pos, rot, seated):
        low = math.inf
        high = -math.inf
        excess = -math.inf
        for i in range(4):
            corner.set((1 if u32(i) & 1 else -1) * width / 2, bottom, (1 if u32(i) & 2 else -1) * depth
                / 2).applyQuaternion(rot).add(pos)
            low = min_pair(low, corner.y)
            high = max_pair(high, corner.y)
            excess = max_(excess, abs(corner.x) - anchor.width / 2, abs(corner.z) - anchor.depth / 2)
        if low < -L.penetration:
            fail("SUPPORT_PENETRATION", frame, -low, L.penetration, "Base crosses the support plane")
        if not seated:
            return
        if excess > 1e-8:
            fail("SUPPORT_EDGE", frame, excess, 0, "Base extends beyond the support")
        if high > L.gap:
            fail("SUPPORT_GAP", frame, high, L.gap, "Base lost contact with the support")
        if low > L.gap and div(frame, fps) < lift:
            fail("SUPPORT_EARLY_RELEASE", frame, low, L.gap, "Entire load lifted before pickup")

    # Force per unit mass needed at the preceding sample, in the load's axes. The reaction
    # must lie inside the friction cone and its line of action must meet the base.
    def stability(frame):
        com.set(comX, bottom + comHeight, comZ).applyQuaternion(worldQ).add(world)
        if contactFrames >= 3:
            force.copy(com).addScaledVector(previous, -2).add(older).multiplyScalar(fps * fps)
            force.y += GRAVITY
            force.applyQuaternion(inverse.copy(previousQ).invert())
            checked.accelerations += 1
            lateral = math.hypot(force.x, force.z)
            if force.y <= 0:
                fail("SUPPORT_UNLOADED", frame - 1, force.y, 0, "Support cannot pull the load down")
            else:
                if lateral > mu * force.y + 1e-8:
                    fail("SUPPORT_SLIP", frame - 1, lateral, mu * force.y,
                        "Required acceleration exceeds static friction")
                px = comX - div(comHeight * force.x, force.y)
                pz = comZ - div(comHeight * force.z, force.y)
                ratio = 2 * max_pair(div(abs(px), width), div(abs(pz), depth))
                if ratio > 1 + 1e-8:
                    fail("SUPPORT_TIP", frame - 1, ratio, 1, "Required centre of pressure lies outside the base")
        older.copy(previous)
        previous.copy(com)
        previousQ.copy(worldQ)

    def frame(f, *_):
        nonlocal haveLast, haveContact, edges, contactFrames, firstPark, lastPark, travel, moved
        t = div(f, fps)
        if div(f + 1, fps) < settle or div(f - 1, fps) > lift:
            return
        if not within(prop, root) or not within(support, root) or not within(anchor.node,
                support) or not isStageShown(prop) or not isStageShown(anchor.node):
            raise RangeError(f"{text(id)} or its support is missing or hidden at frame {text(f)}")
        if not rigidTransform(prop.matrixWorld) or not rigidTransform(anchor.node.matrixWorld):
            raise RangeError(f"{text(id)} needs finite rigid transforms at frame {text(f)}")
        anchorPose(anchor, deck, deckQ)
        prop.matrixWorld.decompose(world, worldQ, scale)
        inverse.copy(deckQ).invert()
        local.copy(world).sub(deck).applyQuaternion(inverse)
        localQ.multiplyQuaternions(inverse, worldQ)
        seated = t >= settle and t <= lift
        if haveLast:
            speed = world.distanceTo(lastWorld) * fps
            spin = worldQ.angleTo(lastWorldQ) * fps
            if speed > L.speed:
                fail("SUPPORT_JUMP", f, speed, L.speed, "Load position changes too quickly")
            if spin > L.spin:
                fail("SUPPORT_SPIN", f, spin, L.spin, "Load orientation changes too quickly")
            # Sample the interpolated relative pose as well as the endpoints of each step.
            midpoint.lerpVectors(last, local, 0.5)
            halfway.slerpQuaternions(lastQ, localQ, 0.5)
            footprintAt(f - 0.5, midpoint, halfway, seated and haveContact)
            checked.midpoints += 1
            if seated != haveContact:
                edges += 1
        footprintAt(f, local, localQ, seated)
        if seated:
            checked.contacts += 1
            contactFrames += 1
            if contactFrames == 1:
                reference.copy(local)
                referenceQ.copy(localQ)
                error = shiftXZ(local, expected)
                turn_2 = localQ.angleTo(expectedQ)
                if error > L.drift:
                    fail("SUPPORT_PLACEMENT", f, error, L.drift, "Load missed its intended rest position")
                if turn_2 > L.angle:
                    fail("SUPPORT_ORIENTATION", f, turn_2, L.angle, "Load missed its intended rest orientation")
            drift = shiftXZ(local, reference)
            turn = localQ.angleTo(referenceQ)
            if drift > L.drift:
                fail("SUPPORT_DRIFT", f, drift, L.drift, "Load moved from the settled position")
            if turn > L.angle:
                fail("SUPPORT_ROTATION", f, turn, L.angle, "Load rotated from the settled orientation")
            if t <= depart or t >= arrive:
                start = (firstPark := firstPark + 1) - 1 == 0 if t <= depart else (lastPark := lastPark + 1) - 1 == 0
                if start:
                    parked.copy(deck)
                    parkedQ.copy(deckQ)
                shift = deck.distanceTo(parked)
                rotation = deckQ.angleTo(parkedQ)
                if shift > L.parked:
                    fail("SUPPORT_MOVING", f, shift, L.parked, "Support moved during transfer")
                if rotation > L.parkedAngle:
                    fail("SUPPORT_TURNING", f, rotation, L.parkedAngle, "Support turned during transfer")
                checked.parked += 1
            else:
                travel += 1
                if deck.distanceTo(parked) > L.parked or deckQ.angleTo(parkedQ) > L.parkedAngle:
                    moved = True
            stability(f)
        lastWorld.copy(world)
        lastWorldQ.copy(worldQ)
        last.copy(local)
        lastQ.copy(localQ)
        haveLast = True
        haveContact = seated

    def finish(*_):
        if firstPark < 2 or lastPark < 2 or travel < 1 or edges != 2:
            fail("INCOMPLETE_RUN", None, edges, 2, "Sample both transfers, two frames per park and the travel interval")
        elif not moved:
            fail("SUPPORT_STATIONARY", None, 0, 1, "Support never left its parked pose during travel")

    return Obj(frame=frame, finish=finish)

def watch(opts, *_):
    root, fps, frames, evalFrame, supportTransfers = opts.root, opts.fps, opts.frames, opts.evalFrame, opts.supportTransfers
    if not isinstance(supportTransfers, list) or not len(supportTransfers):
        raise RangeError("Expected a non-empty supportTransfers list")
    if not evalFrame or not is_finite(fps) or any(i and f != at(frames, i - 1) + 1 for i, f in enumerate(frames)):
        raise RangeError("Support transfers need evalFrame, finite fps and consecutive frames")
    violations = []
    checked = Obj(transfers=len(supportTransfers), contacts=0, parked=0, midpoints=0, accelerations=0)
    readers = [observe(plan, i, root, fps, checked, violations) for i, plan in enumerate(supportTransfers)]
    def frame(f, *_):
        for i in range(len(readers)):
            readers[i].frame(f)
    def report(*_):
        for reader in readers:
            reader.finish()
        return withChecked(Obj(violations=violations), checked, Obj(name="auditSupportTransfers"))
    return Obj(frame=frame, report=report)

supportTransferGate = freeze_data(Obj(name="supportTransfers", reads="cloth", applies=lambda input,
    *_: not nil(input.supportTransfers) or "no support transfers declared", watch=watch))

def auditSupportTransfers(input):
    parsed = readAuditInput(input, Obj(name="auditSupportTransfers", needs=["root", "evalFrame", "frames"]))
    reader = watch(merge(parsed, supportTransfers=input.supportTransfers))
    for f in parsed.frames:
        parsed.pose(f)
        reader.frame(f)
    return reader.report()

