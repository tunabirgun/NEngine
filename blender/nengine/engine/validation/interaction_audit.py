# SPDX-License-Identifier: MIT
# Translated from src/validation/interaction_audit.js. Do not edit.
"""NEngine Interaction Audit — hands, handles, leaves and feet on one timeline (Pure CPU)

Plays a plan of `planInteraction` frame by frame on the real figure and object and reports what
a viewer would call wrong:

  CONTACT_LOST         a hand drifts off the thing it holds
  LEAF_BEFORE_LATCH    the leaf moves before nine tenths of the latch release angle
  LEAF_UNATTENDED      a hand-driven part moves while no hand touches it
  BODY_IN_SWEEP        a part of the body is in the leaf, or where the leaf is about to be
  ARM_THROUGH_LEAF     an arm bone crosses the leaf
  BODY_IN_FRAME        a part of the body is in a jamb, the wall beside it, a carcass or a drawer
  FOOT_SLIP            a planted shoe moves over the floor
  WRIST_BENT           a hand holds on past what a wrist can bend
  REACH_SHORT          the arm cannot reach its target
  PRESS_OVERTRAVEL     a control is pushed past the end of its travel
  PRESS_SHORT          it never reaches its switching point
  STATE_BEFORE_DEPTH   it changes state away from that point
  WRONG_SIDE           a passage does not end beyond the door
  GRIP_SNAP            a finger or thumb joint turns faster than everyday limits allow between frames

The body is the 15-capsule figure of `collision_gates.js`; a leaf is the box of its hinge frame.
"""
import math
from ..js import (Float64Array, Map, Obj, Regex, at as js_at, default, div, fixed as js_fixed, fold, freeze_data, get,
    includes, index_of, irange, iround, is_number, max_pair, merge, min_pair, nil, number, put, rem, same, sign,
    slice_of, take, text, truthy, undefined)
from ..core.three import THREE
from ..characters.hand_model import HAND_JOINT_COUNT, HAND_RATE_LIMITS
from ..library.anchors import anchorsOf
from ..library.openings import operationOf
from .collision_gates import FIG_CAP_COUNT, FIG_CAP_NAMES, FIG_CAP_STRIDE, snapshotCollisionState
from .geometry import OBB_STRIDE, distSegmentOBBSq, packOBB
from .proof import withChecked

DEG = math.pi / 180

INTERACTION_CODES = freeze_data(["CONTACT_LOST", "LEAF_BEFORE_LATCH", "LEAF_UNATTENDED", "BODY_IN_SWEEP",
    "ARM_THROUGH_LEAF", "BODY_IN_FRAME", "FOOT_SLIP", "WRIST_BENT", "REACH_SHORT", "PRESS_OVERTRAVEL", "PRESS_SHORT",
    "STATE_BEFORE_DEPTH", "PRESS_TIMING", "REVOLVING_SPEED", "REVOLVING_WING", "WRONG_SIDE", "GRIP_SNAP"])

INTERACTION_LIMITS = freeze_data(Obj(contact=0.002,  # m between the hand's contact point and its target
footSlip=0.0015,  # m per frame of a planted shoe
reach=0.004,  # m the arm may fall short
wrist=75 * DEG,  # rad between hand and forearm; active flexion ends near 72 degrees, deviation near 38
lookAhead=0.12,  # s of leaf travel kept free in front of it
body=0.004,  # m of capsule overlap put down to its rounding
sleeve=0.012,  # m for the arm that works the leaf: the capsule is wider than the wrist
arm=0.004,  # m a bone may graze the leaf
frame=0.006,  # m of capsule overlap with a jamb or carcass put down to its rounding
latchShare=0.9, runOn=0.5,  # s a leaf may swing between two hands
rest=2e-4,  # rad or m a latched leaf may show
wingClearance=0.03,  # m minimum body-centre to revolving wing clearance inside drum
# share of HAND_RATE_LIMITS.everyday between neighbouring frames (all 131 plans peak at 0.99; leaves sampling room)
gripSnap=1.2,
))

_snap = Obj(props=Map(), figures=Map(), _propPool=[], _figPool=[])
_a = THREE.Vector3()
_b = THREE.Vector3()
_m = THREE.Matrix4()
_q = THREE.Quaternion()
_box = Float64Array(OBB_STRIDE)

def leafBoxes(object_):
    """Leaves of an object as boxes in the space of the node that carries them."""
    op = operationOf(object_)
    anchors = anchorsOf(object_)
    out = []
    for part in get(op, "parts") or []:
        if part.frame != "hinge":
            continue
        hinge = anchors.hinge[part.index]
        src = part.edge
        node, at = src.node, src.at
        t = default(object_.userData.info.thickness, 0.03)
        toward = got if truthy(got := sign(hinge.z[2])) else 1
        z0, z1 = take([-t, 0] if toward > 0 else [0, t], 2)
        if abs(hinge.y[1]) < 0.5:
            # Hung along its foot or its head: it runs up or down from the hinge line, centred on it.
            src_2 = part.joint
            width, height = src_2.width, src_2.height
            up = hinge.x[1] > 0
            out.append(Obj(part=part, node=node, lo=[-height / 2, 0 if up else -width, z0], hi=[height / 2,
                width if up else 0, z1]))
            continue
        out.append(Obj(part=part, node=node, lo=[min_pair(0, at[0]), 0, z0], hi=[max_pair(0, at[0]), 2 * at[1], z1]))
    return out

WALL_RUN = 0.8  # m of wall assumed beside a door

def frameBoxes(object_):
    """What stands still around an opening, as boxes in the space of the node that carries them: jambs
    with the wall they stand in, a carcass, and slabs that slide. `limbs` is false where a hand is
    expected to go in. A drum has curved walls that boxes cannot stand for, so it has none here.
    """
    op = operationOf(object_)
    if not op or op.type == "revolving" or op.type == "control" or op.type == "curtain":
        return []
    out = []
    door = op.type in ("hinged", "double", "sliding",)
    for solid in get(get(object_.userData.nx, "furniture"), "solids") or []:
        lo = slice_of(solid.min)
        hi = slice_of(solid.max)
        jamb = Regex("^jamb").test(solid.name)
        if jamb and door and lo[1] < 0.05:
            if lo[0] < 0:
                lo[0] -= WALL_RUN
            else:
                hi[0] += WALL_RUN
        if jamb or solid.name == "carcass":
            out.append(Obj(name=solid.name, node=object_, lo=lo, hi=hi, limbs=jamb))
    for part in op.parts:
        if part.frame != "slider" or part.joint.kind != "slide":
            continue
        slide = anchorsOf(object_).slider[part.index]
        # The box is given with the part at rest, which is where its frame says it is.
        out.append(Obj(name=part.id, node=object_, lo=slice_of(part.joint.box.min), hi=slice_of(part.joint.box.max),
            limbs=False, part=part, along=part.joint.along, slide=slide))
    return out

def gapTo(caps, ci, box):
    o = ci * FIG_CAP_STRIDE
    d = distSegmentOBBSq(caps[o], caps[o + 1], caps[o + 2], caps[o + 3], caps[o + 4], caps[o + 5], box, 0)
    return math.sqrt(max_pair(0, d))

NO_SHIFT = freeze_data([0, 0, 0])

def auditInteraction(figure, object_, plan, opts):
    """Audits a plan. `apply(frame)` poses object and figure, `contactPoint(plan, index, t, out)` gives
    the target of a contact; both come from the interaction layer, so a hand-written controller can
    be audited too by passing `{ seconds, contacts: [], state: { touch: [-1, -1] }, channels: [] }`
    and its own `apply`. `beyond` is `{ point, direction }`: the figure must end on that side.
    """
    apply = opts.apply
    contactPoint = opts.contactPoint
    if contactPoint is undefined:
        contactPoint = None
    fps = opts.fps
    if fps is undefined:
        fps = 60
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    to = opts.to
    if to is undefined:
        to = None
    limits = opts.limits
    if limits is undefined:
        limits = None
    root = opts.root
    if root is undefined:
        root = None
    beyond = opts.beyond
    if beyond is undefined:
        beyond = None
    swept = opts.swept
    if swept is undefined:
        swept = True
    checkPressTiming = opts.checkPressTiming
    if checkPressTiming is undefined:
        checkPressTiming = None
    codes = opts.codes
    if codes is undefined:
        codes = None
    L = merge(INTERACTION_LIMITS, limits)
    end = math.ceil(plan.seconds * fps - 1e-6) if nil(to) else to
    violations = []
    seen = Map()
    worst = Obj(contact=0, footSlip=0, reach=0, wrist=0, clearance=math.inf, frame=math.inf, sleeve=math.inf,
        peakLeafRate=0, peakTipSpeed=0, gripSnap=0, gripSnapHands=0)
    def note(code, frame=undefined, measured=undefined, limit=undefined, message=undefined, *_):
        if truthy(codes) and not includes(codes, code):
            return
        key = f"{text(code)}/{text(message)}"
        old = seen.get(key)
        if old:
            old.endFrame = frame
            old.frames += 1
            if abs(measured) > abs(old.measured):
                old.measured = measured
                old.frame = frame
            return
        v = Obj(code=code, frame=frame, startFrame=frame, endFrame=frame, frames=1, measured=measured, limit=limit,
            message=message)
        seen.set(key, v)
        violations.append(v)

    scene = root or figure.root.parent or figure.root
    leaves = leafBoxes(object_) if object_ else []
    hung = leaves
    op = operationOf(object_) if object_ else None
    revAnchor = anchorsOf(object_).revolve if object_ else None
    fixed = [merge(b, channel=next((i_ for i_, c in enumerate(plan.channels) if same(c.part, b.part.id)),
        -1) if b.part else -1) for b in frameBoxes(object_)] if object_ and swept else []
    release = (undefined if nil(op) else [default(get(p.latch, "release"), 0) for p in op.parts]) or []
    parts = Map([[p.id, p] for p in get(op, "parts") or []])
    ch = [Obj(c=c, last=None, deepest=-math.inf, first=None) for c in plan.channels]
    lastFoot = [None, None]
    everydayRates = HAND_RATE_LIMITS.everyday
    prevJoints = [Float64Array(HAND_JOINT_COUNT), Float64Array(HAND_JOINT_COUNT)]
    hasPrevJoints = [False, False]
    checkGrip = not truthy(codes) or includes(codes, "GRIP_SNAP")
    checkContact = bool(contactPoint) and (not truthy(codes) or includes(codes, "CONTACT_LOST"))
    checkTouch = checkContact or not truthy(codes) or includes(codes, "WRIST_BENT") or includes(codes, "REACH_SHORT")
    hasArticulated = any(bool(get(get(a, "rig"), "articulated")) for a in figure.arms)
    comparedFinger = [False, False]
    touchedHand = [False, False]
    caps = Float64Array(FIG_CAP_COUNT * FIG_CAP_STRIDE)
    _invObj = _m

    frame = from_
    while frame <= end:
        t = div(frame, fps)
        apply(frame)
        scene.updateMatrixWorld(True)
        touch = plan.state.touch
        values = plan.state.values or []

        # Hands.
        for i in range(2):
            hand = figure.state.hands[i]
            arm = js_at(figure.arms, i)
            rig = get(arm, "rig")
            joints = rig.joints if get(rig, "articulated") else None
            if checkGrip and truthy(joints) and len(joints) >= HAND_JOINT_COUNT:
                if js_at(hasPrevJoints, i):
                    put(comparedFinger, i, True)
                    peakShare = 0
                    for j in range(HAND_JOINT_COUNT):
                        share = div(abs(joints[j] - prevJoints[i][j]) * fps, everydayRates[j])
                        if share > peakShare:
                            peakShare = share
                    worst.gripSnap = max_pair(worst.gripSnap, peakShare)
                    if peakShare > L.gripSnap:
                        note("GRIP_SNAP", frame, peakShare, L.gripSnap,
                            f"the {"left" if i else "right"} hand grip snaps")
                for j in range(HAND_JOINT_COUNT):
                    prevJoints[i][j] = joints[j]
                put(hasPrevJoints, i, True)
            else:
                put(hasPrevJoints, i, False)
            if touch[i] < 0:
                continue
            if checkTouch:
                put(touchedHand, i, True)
            if contactPoint:
                gap = contactPoint(plan, touch[i], t, _a).distanceTo(hand.grasp)
                worst.contact = max_pair(worst.contact, gap)
                if gap > L.contact:
                    note("CONTACT_LOST", frame, gap, L.contact, f"the {"left" if i else "right"} hand leaves its hold")
            bend = _a.set(0, 0, 1).applyQuaternion(arm.end.getWorldQuaternion(_q)).angleTo(_b.subVectors(hand.wrist,
                hand.elbow))
            worst.wrist = max_pair(worst.wrist, bend)
            if bend > L.wrist:
                note("WRIST_BENT", frame, bend, L.wrist, f"the {"left" if i else "right"} wrist is bent too far")
            worst.reach = max_pair(worst.reach, hand.residual)
            if hand.residual > L.reach:
                note("REACH_SHORT", frame, hand.residual, L.reach, f"the {"left" if i else "right"} arm is too short")

        # Object against its latch and its drivers.
        for i, s in enumerate(ch):
            value = values[i].value
            part = parts.get(s.c.part)
            if not part:
                s.last = value
                continue
            moved = 0 if s.last is None else value - s.last
            if s.first is None:
                s.first = value
            drive = fold(s.c.list, lambda a, d: d if t >= d.at - 1e-9 else a, s.c.list[0])
            free = js_at(release, index_of(op.parts, part)) or 0
            if part.frame == "hinge":
                worst.peakLeafRate = max_pair(worst.peakLeafRate, abs(moved) * fps)
            if part.frame == "revolve" and revAnchor:
                tipSpeed = abs(moved) * fps * revAnchor.radius
                worst.peakTipSpeed = max_pair(worst.peakTipSpeed, tipSpeed)
                maxTip = default(revAnchor.maxSpeed, 0.68)
                if tipSpeed > maxTip + 0.04:
                    note("REVOLVING_SPEED", frame, tipSpeed, maxTip,
                        f"revolving wing tip exceeds {js_fixed(maxTip, 2)} m/s")
                # Check body root stays clear of all wings while inside the drum.
                object_.updateWorldMatrix(True, False)
                figure.root.updateWorldMatrix(True, False)
                _invObj.copy(object_.matrixWorld).invert()
                _a.setFromMatrixPosition(figure.root.matrixWorld).applyMatrix4(_invObj)
                rad = math.hypot(_a.x, _a.z)
                if rad > 0.12 and rad < revAnchor.radius - 0.05:
                    wings = revAnchor.wings or 4
                    minWing = math.inf
                    for w in irange(wings):
                        theta = value + w * 2 * math.pi / wings + math.pi / 4
                        ux = math.cos(theta)
                        uz = -math.sin(theta)
                        along = _a.x * ux + _a.z * uz
                        if along <= 0:
                            continue
                        perp = abs(_a.x * uz - _a.z * ux)
                        minWing = min_pair(minWing, perp)
                    if minWing < L.wingClearance:
                        note("REVOLVING_WING", frame, minWing, L.wingClearance, "body crosses a revolving wing")
            if part.frame == "hinge" and free and drive.op.plan.opening and value > L.rest and default(s.last,
                    0) <= part.latch.angle * 0.2 and abs(plan.state.handle) < L.latchShare * free:
                note("LEAF_BEFORE_LATCH", frame, abs(plan.state.handle), L.latchShare * free,
                    f"{text(s.c.part)} moves on its latch")
            swing = drive.op.plan.swing or drive.op.plan
            releasedAt = drive.at + default(drive.op.plan.start,
                0) + swing.releasedAt if not nil(swing.releasedAt) else math.inf
            byHand = drive.op.kind != "press" and drive.op.kind != "custom" and (swing.driver == "hand"
                or swing.driver == "walker") and t <= releasedAt + 1e-6
            # Between two hands a leaf may run on by its momentum: never faster, and not for long.
            if byHand and abs(moved) > L.rest and touch[0] < 0 and touch[1] < 0:
                s.loose = (s.loose or 0) + div(1, fps)
                if abs(moved) > abs(s.moved) * 1.02 or s.loose > L.runOn:
                    note("LEAF_UNATTENDED", frame, moved * fps, 0, f"{text(s.c.part)} moves with no hand on it")
            else:
                s.loose = 0
            s.moved = moved
            if drive.op.kind == "press":
                depth = part.travel - value if truthy(drive.op.back) else abs(value)
                s.deepest = max_pair(s.deepest, depth)
                if depth > part.travel + 5e-4:
                    note("PRESS_OVERTRAVEL", frame, depth, part.travel, f"{text(s.c.part)} is driven past its stop")
                state = object_.userData.api.stateOf
                if state and not truthy(drive.op.back) and part.id != "off":
                    on = same(state(value), part.states[1].name)
                    if on != (abs(value) >= part.actuation - 1e-9) and not part.stays:
                        note("STATE_BEFORE_DEPTH", frame, value, part.actuation,
                            f"{text(s.c.part)} switches away from its actuation point")
                if byHand is False and abs(moved) > 1e-9 and t < drive.at + drive.op.plan.press and touch[0] < 0 and touch[1] < 0:
                    note("LEAF_UNATTENDED", frame, moved, 0, f"{text(s.c.part)} moves with no finger on it")
            s.last = value

        # Feet.
        for i in range(2):
            foot = figure.state.feet[i]
            pitch = foot.pitch
            end2 = figure.legs[i].end
            end2.updateWorldMatrix(True, False)
            kind = sign(iround(pitch * 1e6)) if foot.planted else None
            spot = _b.set(0, -0.096, 0.118 if number(kind) > 0 else -0.055 if number(kind) < 0
                else 0).applyMatrix4(end2.matrixWorld)
            prev = js_at(lastFoot, i)
            if prev and prev.kind is not None and same(prev.kind, kind):
                slip = math.hypot(spot.x - prev.x, spot.z - prev.z)
                worst.footSlip = max_pair(worst.footSlip, slip)
                if slip > L.footSlip:
                    note("FOOT_SLIP", frame, slip, L.footSlip, f"the {"left" if i else "right"} shoe slides")
            put(lastFoot, i, Obj(kind=kind, x=spot.x, z=spot.z))

        if not swept or not len(hung) and not len(fixed):
            frame += 1
            continue
        snapshotCollisionState(figure.root, [figure], _snap)
        caps.set(next(iter(_snap.figures.values()), undefined).caps)
        for b in fixed:
            shift = values[b.channel].value if b.channel >= 0 else 0
            ax, ay, az = take(b.along or NO_SHIFT, 3)
            packOBB(b.lo[0] + ax * shift, b.lo[1] + ay * shift, b.lo[2] + az * shift, b.hi[0] + ax * shift,
                b.hi[1] + ay * shift, b.hi[2] + az * shift, b.node.matrixWorld.elements, _box, 0)
            for c in range(FIG_CAP_COUNT):
                r = caps[c * FIG_CAP_STRIDE + 6]
                if r <= 0 or not truthy(b.limbs) and c >= 3 and c <= 8:
                    continue
                # The arm at a handle beside a jamb gets the allowance it has against the leaf itself; a fist
                # that stands in for fingers on a ring gets the rounding on top.
                side = rem(c - 3, 2) if c >= 5 and c <= 8 else -1
                works = side >= 0 and (touch[side] >= 0 or nearWork(plan, side, t))
                clear = gapTo(caps, c, _box) - r + ((L.sleeve if c > 6 else L.sleeve - L.frame) if works else 0)
                worst.frame = min_pair(worst.frame, clear)
                if clear < -L.frame:
                    note("BODY_IN_FRAME", frame, clear, -L.frame, f"{text(FIG_CAP_NAMES[c])} is in {text(b.name)}")
        if not len(hung):
            frame += 1
            continue
        # The leaf where it is, and where it will be a moment later.
        for phase in [0, 1]:
            if phase:
                if not plan.drive:
                    break
                plan.drive(min_pair(plan.seconds, t + L.lookAhead))
                scene.updateMatrixWorld(True)
            for leaf in hung:
                packOBB(leaf.lo[0], leaf.lo[1], leaf.lo[2], leaf.hi[0], leaf.hi[1], leaf.hi[2],
                    leaf.node.matrixWorld.elements, _box, 0)
                for c in range(FIG_CAP_COUNT):
                    r = caps[c * FIG_CAP_STRIDE + 6]
                    if r <= 0:
                        continue
                    side = rem(c - 3, 2) if c >= 3 and c <= 8 else -1
                    working = side >= 0 and touch[side] >= 0
                    core = gapTo(caps, c, _box)
                    clear = core - r
                    if side >= 0:
                        bone = c < 7
                        if not phase and bone and core < L.arm:
                            note("ARM_THROUGH_LEAF", frame, core, L.arm,
                                f"{text(FIG_CAP_NAMES[c])} crosses {text(leaf.part.id)}")
                        # A hand on the leaf touches it; its sleeve may not.
                        if working or nearWork(plan, side, t):
                            if not phase and bone:
                                worst.sleeve = min_pair(worst.sleeve, clear)
                                if clear < -L.sleeve:
                                    note("BODY_IN_SWEEP", frame, clear, -L.sleeve,
                                        f"{text(FIG_CAP_NAMES[c])} is in {text(leaf.part.id)}")
                            continue
                    worst.clearance = min_pair(worst.clearance, clear)
                    if clear < -L.body:
                        note("BODY_IN_SWEEP", frame, clear, -L.body,
                            f"{text(FIG_CAP_NAMES[c])} is in {"the way of " if phase else ""}{text(leaf.part.id)}")
            if phase:
                plan.drive(t)
                scene.updateMatrixWorld(True)
        frame += 1

    for s in ch:
        part = parts.get(s.c.part)
        if not part:
            continue
        if any(d.op.kind == "press" for d in s.c.list) and s.deepest < part.actuation:
            note("PRESS_SHORT", end, s.deepest, part.actuation, f"{text(s.c.part)} never switches")
    wantPressTiming = bool(get(plan.events, "inPassing")) if nil(checkPressTiming) else checkPressTiming
    if wantPressTiming and truthy(plan.events) and is_number(plan.events.reachStart) and is_number(plan.events.lastStepEnd):
        if plan.events.reachStart >= plan.events.lastStepEnd - 1e-4:
            note("PRESS_TIMING", iround(plan.events.reachStart * fps), plan.events.reachStart, plan.events.lastStepEnd,
                "switch reach starts only after the last step finishes")
    if beyond:
        figure.root.updateWorldMatrix(True, False)
        _a.setFromMatrixPosition(figure.root.matrixWorld).sub(_b.fromArray(beyond.point))
        past = _a.dot(_b.fromArray(beyond.direction))
        if past < 0.25:
            note("WRONG_SIDE", end, past, 0.25, "the figure is not beyond the door")
    frames = max_pair(0, end - from_ + 1)
    fingerHands = (1 if js_at(comparedFinger, 0) else 0) + (1 if js_at(comparedFinger, 1) else 0)
    hands = (1 if js_at(comparedFinger, 0) or js_at(touchedHand, 0) else 0) + (1 if js_at(comparedFinger,
        1) or js_at(touchedHand, 1) else 0)
    worst.gripSnapHands = fingerHands
    needFingerCount = bool(not nil(codes) and includes(codes, "GRIP_SNAP") or checkGrip and hasArticulated)
    checked = Obj(frames=frames, hands=hands, fingerHands=fingerHands) if needFingerCount else Obj(frames=frames,
        hands=hands)
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, stats=worst, frames=frames), checked,
        Obj(name="auditInteraction"))

# Half a second around a contact the hand is still on its way to or from the handle.
def nearWork(plan, side, t):
    for c in plan.contacts:
        if c.side == side and t > c["from"] - 0.3 and t < c.to + 0.3:
            return True
    return False

