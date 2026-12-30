# SPDX-License-Identifier: MIT
# Translated from src/library/openings.js. Do not edit.
"""NEngine Openings — operating doors, windows and controls, and fitting them into shells

`userData.info.operation` is what a character reads to work an object. It names the contract
frames of `anchors.js` rather than repeating them:

  { type, parts: [{ id, frame, index, set, slot, handing, latch, handles, push, edge, times }],
    sweep: [...], gaze: [[x, y, z], ...] }

  type     hinged | double | sliding | revolving | sash | casement | shutters | drawer |
           curtain | control
  frame    hinge | slider | revolve | handle: the anchor list that `index` points into
  set      name of the setter on `userData.api`; `slot` is its first argument, or null when the
           setter takes only the value. Values are radians, metres, or a press depth in metres
  handing  left | right: where the hinges are, seen by someone the leaf opens toward
  latch    { release, angle } | null: handle rotation that frees the bolt, and the leaf angle
           within which it can catch again
  handles  [{ index, side, lead, trail, sign, stand, toward }]: `side` is pull (the leaf comes
           to you), push or both; `lead` the hand nearest the latch, `trail` the hand nearest
           the hinges, which filmed people use to follow and to close; `sign` turns a positive
           `setHandle` value into the frame's own angle; `stand` a spot on the floor and
           `toward` the direction to face from it. `at`, `palm`, `along` and `pivot` are the
           hand's place, the way out of the object, the line of the grip and the centre a
           turning handle turns about, all with the object at rest and in object metres
  joint    how a value moves the part: `{ kind: 'hinge', at, axis, width, height, thickness }`
           turns by minus the value, with the hinge line on the face the leaf opens toward,
           `{ kind: 'slide', along, box }` shifts, `{ kind: 'turn', at, axis }` turns by the
           value, `{ kind: 'press', along }` shifts a control
  push     { side, inset, height }: where a palm drives the leaf once it is free
  states   [{ name, from, to }]: thresholds of a control on its own travel
  times    recommended seconds, taken from `OPERATION_TIMES`
  sweep    space the parts pass through: sector, box or cylinder, in object metres
  gaze     points worth a look, in order
"""
import math
from ..js import (Error, Obj, RangeError, at as js_at, call, default, div, entries, fields, filter_with, fixed, flat,
    freeze_data, from_entries, get, includes, irange, join, keys, length, map_with, merge, nil, number, omit, pairs,
    push, put as js_put, same, slice_of, take, text, truthy, undefined)
from ..core import three as T
from ..kinematics.leaf_dynamics import (OPERATION_TIMES, evalDoorAction, evalLeaf, evalPress, doorActionState,
    leafState, pressState, hingeFriction, planCloserSwing, planDoorAction, planLeafSwing, planPress, planRevolve,
    planSlide)
from ..validation.spatial_tags import tagDoorSwing, tagExclusionZone, tagFurniture
from .anchors import anchorAxis, anchorPoint, anchorsOf, tagAnchors
from .bodies import bodySpec, measureBody
from .common import expose, gripAnchor, seat, uid
from .physical import CLOSER_SIZES, inertiaAboutAxis

PI = math.pi
UP = freeze_data([0, 1, 0])

def clamp(v, lo=undefined, hi=undefined):
    return lo if v < lo else hi if v > hi else v

# Clearance below a leaf, in metres.
UNDER = 0.008

def recommendedTimes(*names):
    """Seconds from `OPERATION_TIMES` by name, as an operating record lists them."""
    names = list(names)
    return freeze_data(from_entries([[n, OPERATION_TIMES[n].value] for n in names]))

def freeze(value, *_):
    return freeze_data(value, True)

def operationOf(obj):
    """Operating record of an object, or `null`."""
    return default(get(get(get(obj, "userData"), "info"), "operation"), None)

# ── Handles ──────────────────────────────────────────────────────────────────
def leafHandle(built, opts):
    """Contract frame and controller notes for one handle on a hinged leaf. `turn` is the largest
    rotation in the direction that works the latch, `sign` that direction about +Z of the leaf.
    """
    name, motion, turn, sign, both, returnTorque = fields(opts, name=undefined, motion=undefined, turn=0, sign=1,
        both=False, returnTorque=None)
    face = built.frame.z[2]
    own = sign * face
    range_ = Obj(min=None, max=None) if motion != "turn" else Obj(min=-turn, max=turn) if both else Obj(min=0,
        max=turn) if own > 0 else Obj(min=-turn, max=0)
    return Obj(anchor=merge(built.frame, Obj(name=name, motion=motion), range_, returnTorque=returnTorque),
        note=Obj(face=face, sign=own if motion == "turn" else 0), pivot=built.pivot,
        sign=sign if motion == "turn" else 0)

def turnHandles(list_, q):
    """Sets every latch handle of a leaf to the pressed angle `q`; allocates nothing."""
    for i in range(len(list_)):
        if list_[i].pivot and list_[i].sign:
            list_[i].pivot.rotation.z = list_[i].sign * q

_rest = T.Matrix4()
_root = T.Matrix4()
_place = T.Vector3()

def restOf(g, frame):
    """Place and directions of a handle frame in the metres of `g`, which must be at rest."""
    g.updateWorldMatrix(True, True)
    _rest.multiplyMatrices(_root.copy(g.matrixWorld).invert(), frame.node.matrixWorld)
    def dir(v=undefined, *_):
        return _place.fromArray(v).transformDirection(_rest).toArray()
    at = _place.fromArray(frame.origin).applyMatrix4(_rest).toArray()
    along = dir(frame.y)
    return Obj(at=at, palm=dir(frame.z), along=along, pivot=[v - along[i] * frame.arm for i, v in enumerate(at)])

# Which hand meets a handle: face it, and see on which side of the hinge line it lies.
def handsFor(face, s):
    lead = "right" if face * s > 0 else "left"
    return Obj(lead=lead, trail="left" if lead == "right" else "right")

# ── Assembly ─────────────────────────────────────────────────────────────────
def begin(K=undefined, parent=undefined, opts=undefined, prefix=undefined, row=undefined):
    """Named, seated group of a new object, with the shorthand its builder works in."""
    name = uid(prefix, opts.name)
    g = seat(K.anchor(parent, name), opts)
    def n(mesh, part=undefined, *_):
        mesh.name = f"{text(name)}.{text(part)}"
        return mesh
    return Obj(K=K, m=K.m, g=g, name=name, row=row, opts=opts, n=n)

def hang(ctx=undefined, id=undefined, opts=undefined):
    """One leaf on its pivot. The hinge line lies on the face the leaf opens toward, as a butt hinge
    does, so the leaf clears its own frame. Content is drawn in `b`, centred across the leaf, foot
    at y = 0 and faces at z = -t/2 and +t/2; `s` points from the hinges to the free edge. With
    `axis` 'sill' or 'head' the leaf tilts about its foot or its head, which lies at `y`.
    """
    s, x, y, z, w, h, t, max_, toward, y0, axis = fields(opts, s=1, x=undefined, y=0, z=undefined, w=undefined,
        h=undefined, t=undefined, max=undefined, toward=1, y0=UNDER, axis="jamb")
    K, g, name = ctx.K, ctx.g, ctx.name
    upright = axis == "jamb"
    node = K.dynamic(g, f"{text(name)}.{text(id)}", x, y0 if upright else y, z)
    b = K.group(node, s * w / 2 if upright else 0, -h if axis == "head" else 0, -toward * t / 2)
    b.name = f"{text(name)}.{text(id)}Body"
    return Obj(id=id, node=node, b=b, s=s, x=x, y=y, z=z, w=w, h=h, t=t, max=max_, toward=toward, y0=y0, axis=axis,
        handles=[], latch=None, closer=None)

def bothFaces(leaf, make, spec, faces=undefined):
    """The same handle on both faces of a leaf, sharing one spindle."""
    if faces is undefined:
        faces = [1, -1]
    for face in faces:
        built = make(face, face * leaf.t / 2)
        leaf.handles.append(leafHandle(built, merge(spec, name=f"{text(leaf.id)}.{"front" if face > 0 else "back"}",
            sign=leaf.s if nil(spec.sign) else spec.sign)))

def swingSetters(leaves):
    """Setters of hung leaves; angles are clamped to each leaf's range and nothing is allocated."""
    def setLeaf(i, q, *_):
        leaf = js_at(leaves, i)
        if not leaf:
            return
        a = clamp(q, 0, leaf.max)
        if leaf.axis == "jamb":
            leaf.node.rotation.y = -leaf.s * leaf.toward * a
        else:
            leaf.node.rotation.x = (1 if leaf.axis == "sill" else -1) * leaf.toward * a
        if leaf.follow:
            leaf.follow(a)
    def setOpen(q, second=undefined, *_):
        if second is undefined:
            second = q
        setLeaf(0, q)
        if len(leaves) > 1:
            setLeaf(1, second)
    def setHandle(q, *_):
        for i in range(len(leaves)):
            turnHandles(leaves[i].handles, clamp(q, 0, default(get(leaves[i].latch, "release"), 0)))
    def setDoorState(q, handle=undefined, *_):
        if handle is undefined:
            handle = 0
        setOpen(q)
        setHandle(handle)
    setOpen(0)
    return Obj(setOpen=setOpen, setLeaf=setLeaf, setHandle=setHandle, setDoorState=setDoorState)

def finishOpening(ctx, opts_2):
    """Tags a finished door or window: measures it and each moving part, writes the contract frames,
    the operating record and the swept volumes, and exposes the setters.

    `leaves`   [{ id, node, s, x, z, w, h, y0, max, handles, latch, closer, axis }] hinged parts.
               `s` is +1 when the leaf runs from its hinge toward +X. `axis: 'sill'` is a hopper
               hung along its foot, `'head'` a hatch hung along its head
    `slides`   [{ id, node, x, y, z, along, min, max, handles, mu, friction, balanced, w, h, d }]
    `rotor`    { node, wings, radius, height, maxSpeed, handles }
    """
    type_, api, leaves, slides, rotor, solids, times, gaze, info, anchors, kind, grounded = fields(opts_2,
        type=undefined, api=undefined, leaves=[], slides=[], rotor=None, solids=undefined, times=undefined,
        gaze=undefined, info=Obj(), anchors=Obj(), kind="door", grounded=True)
    g, name, row, opts = ctx.g, ctx.name, ctx.row, ctx.opts
    body = bodySpec(g, row)
    tagFurniture(g, merge(body, id=name, kind=kind, com="measured", solids=solids, grounded=grounded,
        corridorExempt=True, allowContactWith=opts.allowContactWith, wallBacked=opts.wallBacked,
        cabinetry=kind == "cabinet"))

    frames = Obj(hinge=[], slider=[], handle=[])
    parts = []
    sweep = []
    def measure(node, *_):
        return measureBody(g, row.body, Obj(under=node))
    def addHandles(list_, side, stand):
        def fn(h, k):
            frames.handle.append(h.anchor)
            return merge(Obj(index=length(frames.handle) - 1, side=side(h, k), sign=h.note.sign), stand(h, k))
        return map_with(list_, fn)

    for i, leaf in pairs(leaves):
        s, x, z, y0, w, h, max_, axis = fields(leaf, s=1, x=undefined, z=0, y0=0, w=undefined, h=undefined,
            max=undefined, axis="jamb")
        own = measure(leaf.node)
        line = [x, y0, z] if axis == "jamb" else [x, leaf.y, z]
        dir = UP if axis == "jamb" else [1, 0, 0]
        width = w if axis == "jamb" else h
        frame = Obj(x=[s, 0, 0], z=[0, 0, default(leaf.toward, 1)]) if axis == "jamb" else Obj(x=[0,
            1 if axis == "sill" else -1, 0], z=[0, 0, default(leaf.toward, 1)])
        frames.hinge.append(merge(Obj(name=leaf.id, at=line), frame, min=0, max=max_, width=width, mass=own.mass,
            inertia=inertiaAboutAxis(own, line, dir), closer=Obj(size=leaf.closer.size,
            latchAngle=leaf.closer.latchAngle) if leaf.closer else None, friction=hingeFriction(Obj(mass=own.mass,
            width=width, height=h if axis == "jamb" else w))))
        toward = default(leaf.toward, 1)
        def fn(hd, *_):
            face = hd.note.face
            # Clear of the leaf's own arc on the pull side, one short step off on the push side.
            off = min(0.7, 0.35 + 0.4 * w) if face * toward > 0 else 0.5
            beside = x + s * (w + (0.12 if face * toward > 0 else -0.12))
            return merge(handsFor(face, s), stand=[beside, 0, z + face * off], toward=[0, 0, -face])
        parts.append(Obj(id=leaf.id, frame="hinge", index=i, set=leaf.set or "setLeaf", slot=None if leaf.set else i,
            handing=("left" if s * toward > 0 else "right") if axis == "jamb" else None, latch=leaf.latch or None,
            handles=addHandles(leaf.handles, lambda hd, *_: "pull" if hd.note.face * toward > 0 else "push", fn),
            push=Obj(side="push", inset=[0.25, 0.35], height=[1, 1.5]) if axis == "jamb" and w > 0.5 else None,
            edge=Obj(node=leaf.node, at=[s * w, h / 2, 0]), joint=Obj(kind="hinge", at=line, axis=None, width=width,
            height=h if axis == "jamb" else w, thickness=default(leaf.t, 0.03)), times=js_at(times, leaf.id) or times))
        if axis == "jamb":
            from_ = 0 if s > 0 else PI
            to = from_ + max_ if s * toward > 0 else from_ - max_
            sweep.append(Obj({"part": leaf.id, "shape": "sector", "hinge": [x, z], "radius": w, "from": from_, "to": to,
                "y0": y0, "y1": y0 + h}))
        else:
            reach = h * math.sin(min(max_, PI / 2))
            sweep.append(Obj(part=leaf.id, shape="box", min=[x - w / 2, leaf.y if axis == "sill" else leaf.y - h, min(z,
                z + toward * reach)], max=[x + w / 2, leaf.y + h if axis == "sill" else leaf.y, max(z,
                z + toward * reach)]))

    for i, slide in pairs(slides):
        own = measure(slide.node)
        # Counterweights weigh as much as the sash they balance and move with it.
        mass = own.mass * (2 if slide.balanced else 1)
        along, x_2, y, z_2, min_, max_, w_2, h, d = fields(slide, along=undefined, x=0, y=0, z=0, min=undefined,
            max=undefined, w=undefined, h=undefined, d=undefined)
        # +Y is up unless the part itself travels upward.
        frame = Obj(x=along, z=[0, 0, 1]) if abs(along[1]) > 0.5 else Obj(x=along, y=UP)
        frames.slider.append(merge(Obj(name=slide.id, at=[x_2, y, z_2]), frame, min=min_, max=max_, mass=mass,
            mu=default(slide.mu, 0)))
        def fn_2(hd, *_):
            face = -1 if hd.anchor.z[2] < 0 else 1
            right = "left" if face * along[0] > 0 else "right"
            vertical = abs(along[0]) < 0.5
            return Obj(lead="right" if vertical else right, trail="left" if vertical else "left" if right == "right"
                else "right", stand=[x_2 + hd.anchor.at[0] * 0.9, 0, z_2 + face * 0.5], toward=[0, 0, -face])
        parts.append(Obj(id=slide.id, frame="slider", index=i, set=slide.set or "setSlide",
            slot=None if slide.set else i, handing=None, latch=None, friction=default(slide.friction, None),
            handles=addHandles(slide.handles, lambda *_: "both", fn_2), push=None, edge=None, times=js_at(times,
            slide.id) or times, joint=Obj(kind="slide", along=along, box=Obj(min=[x_2 - w_2 / 2, y, z_2 - d / 2],
            max=[x_2 + w_2 / 2, y + h, z_2 + d / 2]))))
        if slide.sweep is not False:
            lo = [x_2 - w_2 / 2, y, z_2 - d / 2]
            hi = [x_2 + w_2 / 2, y + h, z_2 + d / 2]
            for k in range(3):
                if along[k] > 0:
                    hi[k] += max_ * along[k]
                else:
                    lo[k] += max_ * along[k]
            sweep.append(Obj(part=slide.id, shape="box", min=lo, max=hi))

    if rotor:
        own = measure(rotor.node)
        frames.revolve = Obj(y=UP, z=[0, 0, 1], wings=rotor.wings, radius=rotor.radius, inertia=inertiaAboutAxis(own,
            [0, 0, 0], UP), maxSpeed=rotor.maxSpeed)
        parts.append(Obj(id="rotor", frame="revolve", index=0, set="setTurn", slot=None, handing=None, latch=None,
            handles=addHandles(rotor.handles, lambda *_: "push", lambda *_: Obj(lead="right", trail="left",
            stand=[rotor.radius * 0.45, 0, rotor.radius + 0.6], toward=[0, 0, -1])), push=Obj(side="push", inset=[0.2,
            0.4], height=[0.9, 1.3]), edge=None, times=times, joint=Obj(kind="turn", at=[0, 0, 0], axis=[0, 1, 0],
            width=rotor.radius, height=rotor.height)))
        sweep.append(Obj(part="rotor", shape="cylinder", center=[0, 0], radius=rotor.radius, y0=0, y1=rotor.height))

    def fn_3(item):
        _, v = take(item, 2)
        return len(v) if isinstance(v, list) else v
    tagAnchors(g, from_entries(filter_with(entries(frames), fn_3)))
    made = anchorsOf(g)
    for part in parts:
        if part.frame == "hinge":
            part.joint.axis = slice_of(made.hinge[part.index].y)
        part.handles = [merge(h, restOf(g, made.handle[h.index])) for h in part.handles]
    operation = freeze(Obj(type=type_, parts=parts, sweep=sweep, gaze=gaze or [])) if len(parts) else None
    if opts.clearance is not False and operation:
        declareSweep(g, name, operation.sweep, kind)
    expose(g, api, anchors, merge(info, variant=row.id, operation=operation))
    for part in parts:
        if part.edge:
            expose(g, Obj(), Obj({text(f"{text(part.id)}Node"): part.edge.node}))
    # The names the plain hinged door uses, so existing door actions can take these handles too.
    if kind == "door" and len(leaves):
        for key, face in [["handleFront", 1], ["handleBack", -1]]:
            held = next((h for h in flat([l.handles for l in leaves]) if h.note.face == face), undefined)
            if held:
                expose(g, Obj(), Obj({text(key): gripAnchor(ctx.K, held.anchor.node, f"{text(name)}.{text(key)}",
                    *held.anchor.at, held.anchor.handPose)}))
    return g

# ── Swept volumes ────────────────────────────────────────────────────────────
def declareSweep(obj, name, sweep, kind="door"):
    """Hands the swept volumes to the validators that already exist: a sector on the floor becomes a
    door swing (`DOOR_SWING_BLOCKED`), and every volume an exclusion zone for furniture and props
    (`EXCLUSION_ZONE_BREACH`). People and walking corridors may pass; they move with the leaf.
    """
    own = Obj(ignore=[name], appliesTo=["furniture", "props"])
    for v in sweep:
        id = f"{text(name)}.{text(v.part)}.clear"
        if v.shape == "sector":
            if kind == "door":
                tagDoorSwing(obj, Obj(id=f"{text(name)}.{text(v.part)}.swing", hinge=v.hinge, radius=v.radius,
                    fromAngle=v["from"], toAngle=v.to, ignore=[name]))
            steps = max(6, math.ceil(abs(v.to - v["from"]) / 0.14))
            polygon = [slice_of(v.hinge)]
            for i in range(steps + 1):
                a = v["from"] + (v.to - v["from"]) * i / steps
                polygon.append([v.hinge[0] + v.radius * math.cos(a), v.hinge[1] + v.radius * math.sin(a)])
            tagExclusionZone(obj, merge(Obj(id=id, shape="polygon", polygon=polygon, yMin=v.y0, yMax=v.y1), own))
        elif v.shape == "box":
            tagExclusionZone(obj, merge(Obj(id=id, shape="box", min=v.min, max=v.max), own))
        else:
            tagExclusionZone(obj, merge(Obj(id=id, shape="cylinder", center=v.center, radius=v.radius, yMin=v.y0,
                yMax=v.y1), own))

# ── Working an object ────────────────────────────────────────────────────────
def planOperation(obj, opts=undefined):
    """Plan for one part of an object, with mass, friction, latch and hand position read from its own
    frames. `action` is `open`, `close`, `closer` (the leaf shuts itself), `turn` for a revolving
    door or `press` for a control. `from` and `to` override the ends of the range, `pace` the hand
    speed. Pass the result to `driveOperation`.
    """
    opts = default(opts, Obj())
    part = opts.part
    if part is undefined:
        part = 0
    action = opts.action
    if action is undefined:
        action = "open"
    from_ = opts["from"]
    if from_ is undefined:
        from_ = None
    to = opts.to
    if to is undefined:
        to = None
    pace = opts.pace
    if pace is undefined:
        pace = 1
    rest = omit(opts, "part", "action", "from", "to", "pace")
    op = operationOf(obj)
    item = get(op, "parts", part)
    if not item:
        raise RangeError(f"planOperation: {text(get(obj, "name") or "object")} has no operable part {text(part)}")
    anchors = anchorsOf(obj)
    frame = anchors.revolve if item.frame == "revolve" else anchors[item.frame][item.index]
    base = Obj(item=item, set=obj.userData.api[item.set], handle=obj.userData.api.setHandle or None, slot=item.slot)
    if item.frame == "hinge":
        open = action == "open"
        a = (frame.min if open else frame.max) if nil(from_) else from_
        b = (frame.max if open else frame.min) if nil(to) else to
        if action == "closer":
            if not frame.closer:
                raise RangeError(f"planOperation: {text(obj.name)} part {text(item.id)} has no closer")
            return merge(base, kind="leaf", plan=planCloserSwing(merge(Obj({"from": a, "inertia": frame.inertia,
                "moment": js_at(CLOSER_SIZES, frame.closer.size - 1).closing[0],
                "latchAngle": frame.closer.latchAngle}), rest)), state=leafState())
        grip = anchors.handle[item.handles[0].index] if length(item.handles) else None
        arm = max(0.15, abs(frame.width - gripInset(frame, grip))) if grip else frame.width * 0.85
        closer = js_at(CLOSER_SIZES, frame.closer.size - 1).closing[1] if open and frame.closer else 0
        swing = planLeafSwing(merge(Obj({"mass": frame.mass, "inertia": frame.inertia, "width": frame.width, "arm": arm,
            "from": a, "to": b, "resist": frame.friction + closer, "pace": pace}), rest))
        knob = get(grip, "kind") == "knob"
        plan_2 = planDoorAction(Obj(swing=swing, release=default(get(item.latch, "release"), 0),
            latchAngle=get(item.latch, "angle"), handleSeconds=div((OPERATION_TIMES.knobTurn if knob
            else OPERATION_TIMES.handleTurn).value, pace)))
        return merge(base, kind="door", plan=plan_2, state=doorActionState())
    if item.frame == "slider":
        open = action != "close"
        plan_2 = planSlide(merge(Obj({"mass": frame.mass, "from": (frame.min if open else frame.max) if nil(from_)
            else from_, "to": (frame.max if open else frame.min) if nil(to) else to, "mu": frame.mu,
            "friction": item.friction, "pace": pace * (0.75 if item.times.sashLift else 1)}), rest))
        return merge(base, kind="leaf", plan=plan_2, state=leafState())
    if item.frame == "revolve":
        return merge(base, kind="leaf", plan=planRevolve(merge(Obj({"inertia": frame.inertia, "radius": frame.radius,
            "maxSpeed": frame.maxSpeed, "from": default(from_, 0)}), rest)), state=leafState())
    # A dial goes to any angle and stays; a switch or button runs its whole travel.
    dial = item.stays and not item.snap
    travel = abs(to) if dial and to is not None else item.travel
    plan = planPress(merge(Obj(travel=travel, actuation=min(item.actuation, travel),
        snapAt=item.actuation if item.snap else None, stays=dial, press=div((OPERATION_TIMES.knobTurn if dial
        else OPERATION_TIMES.press).value, pace)), rest))
    return merge(base, kind="press", plan=plan, back=action == "close", sign=-1 if dial and number(to) < 0 else 1,
        travel=travel, state=pressState())

# Distance from the free edge to the hand, along the leaf, from the handle's place on its node.
_hand = T.Vector3()
_line = T.Vector3()
_axis = T.Vector3()

def gripInset(hinge, handle):
    hinge.node.updateWorldMatrix(True, False)
    handle.node.updateWorldMatrix(True, False)
    anchorPoint(handle, _hand).sub(anchorPoint(hinge, _line))
    up = anchorAxis(hinge, "y", _axis)
    _hand.addScaledVector(up, -_hand.dot(up))
    scale = _line.setFromMatrixColumn(hinge.node.matrixWorld, 0).length()
    return hinge.width - div(_hand.length(), scale)

def driveOperation(plan, t):
    """Poses the object at time `t` of a plan and returns the plan's reused state."""
    state, set_, slot = plan.state, plan.set, plan.slot
    value = undefined
    if plan.kind == "door":
        evalDoorAction(t, plan.plan, state)
        value = state.angle
        if truthy(plan.handle):
            plan.handle(state.handle)
    elif plan.kind == "press":
        evalPress(t, plan.plan, state)
        value = plan.travel - state.depth if truthy(plan.back) else plan.sign * state.depth
    else:
        evalLeaf(t, plan.plan, state)
        value = state.position
    if slot is None:
        set_(value)
    else:
        set_(slot, value)
    return state

def operationSeconds(plan):
    """Whole length of a plan in seconds."""
    return plan.plan.duration

# ── Fitting ──────────────────────────────────────────────────────────────────
def openingsOf(shell):
    """Openings a shell declares on its walls, in shell metres: `at` is the middle of the wall
    thickness at the foot of the opening, `yaw` turns +Z of a fitted object into the room.
    """
    list_ = []
    for wall in get(get(get(shell, "userData"), "nx"), "walls") or []:
        nx, _, nz = take(wall.normal, 3)
        tangent = wall.tangent if truthy(wall.tangent) else [nz, 0, -nx]
        for op in wall.openings:
            if op.kind == "niche" or op.kind == "alcove":
                continue
            back = wall.thickness / 2
            list_.append(Obj(id=op.id, kind=op.kind, wallId=wall.id, w=op.w, h=op.h, sill=op.v,
                arch="round" if truthy(op.arch) else "square", depth=wall.thickness, normal=[nx, 0, nz],
                yaw=math.atan2(nx, nz), at=[wall.point[0] + tangent[0] * op.u - nx * back, wall.point[1] + op.v,
                wall.point[2] + tangent[2] * op.u - nz * back]))
    return list_

_box = T.Box3()
_inverse = T.Matrix4()
_local = T.Matrix4()

# Direct children of the shell that lie wholly within an opening: its built-in glazing or gate.
def fillersOf(shell, op):
    shell.updateWorldMatrix(True, True)
    _inverse.copy(shell.matrixWorld).invert()
    along = [op.normal[2], -op.normal[0]]
    found = []
    for child in shell.children:
        _box.makeEmpty()
        def fn(o, *_):
            if not get(o, "isMesh"):
                return
            if not o.geometry.boundingBox:
                o.geometry.computeBoundingBox()
            _box.union(o.geometry.boundingBox.clone().applyMatrix4(_local.multiplyMatrices(_inverse, o.matrixWorld)))
        child.traverse(fn)
        if _box.isEmpty():
            continue
        min_, max_ = _box.min, _box.max
        inside = min_.y > op.at[1] - 0.06 and max_.y < op.at[1] + op.h + 0.06
        for x in [min_.x, max_.x]:
            for z in [min_.z, max_.z]:
                u = (x - op.at[0]) * along[0] + (z - op.at[2]) * along[1]
                d = (x - op.at[0]) * op.normal[0] + (z - op.at[2]) * op.normal[2]
                if abs(u) > op.w / 2 + 0.12 or abs(d) > op.depth / 2 + 0.16:
                    inside = False
        if inside:
            found.append(child)
    return found

# Setters of the plain hinged door that shells build in, by what they were given.
def setDoorState(f, *_):
    def fn(rad=undefined, handle=undefined, *_):
        if handle is undefined:
            handle = 0
        f.turn(rad)
        if f.api.setHandle:
            f.api.setHandle(abs(handle))
    return fn
LEGACY = freeze_data(Obj(setOpen=lambda f, *_: lambda u=undefined, *_: f.share(u), setDoorAngle=lambda f,
    *_: lambda rad=undefined, *_: f.turn(rad), setHandle=lambda f, *_: lambda rad=undefined, *_: f.call("setHandle",
    abs(rad)), setDoorState=setDoorState))

# Keeps scene code that drove the old piece working. A shell setter that moved it now moves the
# fitted piece by the same share of its travel; one that has nothing left to move throws, and so
# do the setters of the removed piece itself. Which setters those are is found by trying each
# once and putting everything back, so it holds for shells written later.
def handOver(shell, removed, fitted, *_):
    api = fitted.userData.api or Obj()
    part = get(operationOf(fitted), "parts", 0)
    frames = anchorsOf(fitted)
    frame = part and (None if part.frame == "revolve" else get(js_at(frames, part.frame), part.index))
    def missing(name):
        raise Error(f"{text(name)} drove the piece that {text(fitted.name)} replaced, and {text(fitted.name)} ({text(fitted.userData.info.variant)}) has nothing for it to move")
    def share(u, name=undefined, *_):
        if name is undefined:
            name = "setOpen"
        return api.setOpen(clamp(u, 0, 1) * frame.max) if frame and api.setOpen else missing(name)
    to = Obj(api=api, share=share, call=lambda name, v=undefined, *_: api[name](v) if js_at(api,
        name) else missing(name))
    nodes = []
    for root in [shell, *removed]:
        root.traverse(lambda o, *_: push(nodes, [o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]))
    def inside(o, *_):
        q = o
        while q:
            if includes(removed, q):
                return True
            q = q.parent
        return False
    forwarded = []
    for name, fn in entries(shell.userData.api or Obj()):
        if not callable(fn) or not name.startswith("set"):
            continue
        moved = False
        try:
            fn(0)
            rest = [[o.position.clone(), o.quaternion.clone()] for o, *_ in nodes]
            fn(0.63)
            moved = any(inside(o) and (o.position.distanceToSquared(rest[i][0]) > 1e-10
                or o.quaternion.angleTo(rest[i][1]) > 1e-6) for i, (o, *_) in enumerate(nodes))
        except Error:
            moved = False
        finally:
            for o, position, quaternion, scale, *_ in nodes:
                o.position.copy(position)
                o.quaternion.copy(quaternion)
                o.scale.copy(scale)
        if not moved:
            continue
        shell.userData.api[name] = lambda u=undefined, *_, name=name: to.share(u, f"{text(shell.name)}.{text(name)}")
        forwarded.append(name)
    for piece in removed:
        # Radians mean the same to another hinged leaf; anything else takes the share of the swing.
        full = default(get(piece.userData.info, "maxAngle"), PI / 2)
        own = merge(to, turn=lambda rad, *_, full=full, piece=piece: to.call("setOpen", rad) if get(part,
            "frame") == "hinge" else to.share(div(rad, full), f"{text(piece.name)}.setDoorAngle"))
        for name_2 in keys(piece.userData.api or Obj()):
            piece.userData.api[name_2] = js_at(LEGACY, name_2)(own) if js_at(LEGACY, name_2) else (lambda *_,
                piece=piece, name_2=name_2: missing(f"{text(piece.name)}.{text(name_2)}"))
    for name_3, value in entries(shell.userData.anchors if truthy(shell.userData.anchors) else Obj()):
        if get(value, "isObject3D") and inside(value):
            js_put(shell.userData.anchors, name_3, fitted)
    return forwarded

def fitOpening(K, shell, openingId, make, opts_2=undefined):
    """Builds a door or window to the size of a shell's declared opening and sets it in the wall.
    `make` is a catalog factory such as `createDoor`; its options pass through. `swing: 'in'` opens
    into the room, `'out'` away from it. Arched openings hand their head to the factory, which
    shapes the leaf or fills the arch above it. Glazing or a gate the shell built there itself is
    taken out first and listed in `info.fit.removed`; `keep: true` leaves it, for curtains and
    shutters. Setters and named anchors of the shell that belonged to it pass to the fitted piece
    and are listed in `info.fit.forwarded`; if that piece cannot move, they throw. Run it before
    static batching.
    """
    opts_2 = default(opts_2, Obj())
    swing = opts_2.swing
    if swing is undefined:
        swing = "in"
    keep = opts_2.keep
    if keep is undefined:
        keep = False
    inset = opts_2.inset
    if inset is undefined:
        inset = 0
    opts = omit(opts_2, "swing", "keep", "inset")
    list_ = openingsOf(shell)
    op = next((o for o in list_ if same(o.id, openingId)), undefined) or next((o for o in list_
        if o.id.endswith(f".{text(openingId)}")), undefined)
    if not op:
        raise RangeError(f"fitOpening: {text(get(shell, "name") or "shell")} declares no opening \"{text(openingId)}\" (it has {join([o.id for o in list_], ", ") or "none"})")
    if swing != "in" and swing != "out":
        raise RangeError(f"fitOpening: swing must be 'in' or 'out' (got {swing})")
    removed = [] if keep else fillersOf(shell, op)
    face = 1 if swing == "in" else -1
    fitted = make(K, shell, merge(opts, opening=Obj(w=op.w, h=op.h, arch=op.arch, depth=op.depth, sill=op.sill),
        x=op.at[0] + op.normal[0] * inset, y=op.at[1], z=op.at[2] + op.normal[2] * inset,
        yaw=op.yaw + (0 if face > 0 else PI)))
    forwarded = handOver(shell, removed, fitted) if len(removed) else []
    for child in removed:
        shell.remove(child)
    # Shells tag a window hole as solid wall, so their audits would report any window in it. Doors
    # stay under the wall and room audits; for a window, `masonryOverlap` measures the fit itself.
    if op.kind == "window":
        nx = shell.userData.nx
        for wall in nx.walls:
            if same(wall.id, op.wallId):
                wall.ignore.append(fitted.name)
        for room in nx.enclosures if truthy(nx.enclosures) else []:
            room.ignore.append(fitted.name)
    expose(fitted, Obj(), Obj(), Obj(fit=freeze(Obj(opening=op.id, wall=op.wallId, depth=op.depth, swing=swing,
        removed=[o.name for o in removed], forwarded=forwarded))))
    return fitted

_v = T.Vector3()

def masonryOverlap(shell, fitted):
    """How far a fitted object reaches into the wall around its opening, in metres: the deepest vertex
    that lies inside the wall's thickness but outside the hole, arch included. Zero is a clean fit.
    """
    op = next((o for o in openingsOf(shell) if same(o.id, get(get(fitted.userData.info, "fit"), "opening"))), undefined)
    if not op:
        raise RangeError(f"masonryOverlap: {text(fitted.name)} was not fitted into {text(shell.name)}")
    shell.updateWorldMatrix(True, True)
    _inverse.copy(shell.matrixWorld).invert()
    worst = 0
    def fn(o, *_):
        nonlocal worst
        if not get(o, "isMesh"):
            return
        pos = o.geometry.attributes.position
        _local.multiplyMatrices(_inverse, o.matrixWorld)
        for i in irange(pos.count):
            _v.fromBufferAttribute(pos, i).applyMatrix4(_local)
            dx, dy, dz = _v.x - op.at[0], _v.y - op.at[1], _v.z - op.at[2]
            if abs(dx * op.normal[0] + dz * op.normal[2]) > op.depth / 2 - 0.001:
                continue
            u = abs(dx * op.normal[2] - dz * op.normal[0])
            spring = op.h if op.arch == "square" else op.h - op.w / 2
            out = math.hypot(u, dy - spring) - op.w / 2 if dy > spring and op.arch != "square" else max(u - op.w / 2,
                dy - op.h, -dy)
            if out > worst:
                worst = out
    fitted.traverse(fn)
    return worst

# ── Audit ────────────────────────────────────────────────────────────────────
OPERATION_CODES = freeze_data(Obj(side="HANDLE_WRONG_SIDE", hinge="HANDLE_NEAR_HINGE", threshold="LATCH_UNREACHABLE",
    setter="SETTER_DISAGREES", missing="NO_OPERATION"))

_o = T.Vector3()
_h = T.Vector3()
_p = T.Vector3()
_q = T.Vector3()
_hx = T.Vector3()
_hy = T.Vector3()
_hz = T.Vector3()
_n = T.Vector3()

def auditOperation(root):
    """Checks what the general anchor audit cannot know: that each handle faces the side it is said to
    serve and stands proud of that face, that it sits on the free half of the leaf, that its
    travel reaches the latch or switching point, and that the named setter moves the part the way
    its hinge or slider frame describes. Every object is left in the pose it was found in.
    """
    violations = []
    checked = 0
    root.updateMatrixWorld(True)
    targets = []
    def fn(o, *_):
        a = anchorsOf(o)
        if operationOf(o):
            targets.append(o)
        elif (get(a, "hinge") or get(a, "slider") or get(a, "revolve")) and get(get(get(o.userData.nx, "physics"),
                "variant"), "family") in ("door", "window",) and get(o.userData.info, "variant"):
            violations.append(Obj(code=OPERATION_CODES.missing, ids=[o.name],
                message=f"{text(o.name)} moves but says nothing about how"))
    root.traverseVisible(fn)
    for obj in targets:
        anchors = anchorsOf(obj)
        api = obj.userData.api
        pose = []
        meshes = []
        def fn_2(o, *_):
            if o.userData.nxDynamic:
                pose.append([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()])
            if get(o, "isMesh") and o.userData.nxNoBake and get(get(o.geometry, "attributes"), "position"):
                g = o.geometry
                meshes.append([g, slice_of(g.attributes.position.array), (undefined if nil(g.attributes.normal)
                    else slice_of(g.attributes.normal.array)) or None, g.boundingBox.clone() if g.boundingBox
                    else None])
        obj.traverse(fn_2)
        for part in operationOf(obj).parts:
            checked += 1
            def fail(code, measured=undefined, required=undefined, message=undefined, *_):
                return push(violations, Obj(code=code, ids=[obj.name], part=part.id, measured=measured,
                    required=required, message=f"{text(obj.name)} {text(part.id)}: {text(message)}"))
            def put(v=undefined, *_):
                if part.slot is None:
                    call(api[part.set], v)
                else:
                    call(api[part.set], part.slot, v)
            if not callable(api[part.set]):
                fail(OPERATION_CODES.setter, part.set, "function",
                    f"names the setter {text(part.set)}, which does not exist")
                continue
            frame = anchors.revolve if part.frame == "revolve" else get(js_at(anchors, part.frame), part.index)
            if not frame:
                fail(OPERATION_CODES.missing, None, part.frame, "points at a frame that does not exist")
                continue
            grips = [Obj(note=h, frame=anchors.handle[h.index]) for h in part.handles]
            if part.frame == "handle":
                if not (part.actuation > 0 and part.actuation <= part.travel):
                    fail(OPERATION_CODES.threshold, part.actuation, part.travel, "switches outside its own travel")
                put(0)
                obj.updateMatrixWorld(True)
                before = anchorPoint(frame, _p).clone()
                facing = anchorAxis(frame, "y", _hx).clone()
                put(part.travel)
                obj.updateMatrixWorld(True)
                if anchorPoint(frame, _q).distanceTo(before) < part.travel * 0.2 and anchorAxis(frame, "y",
                        _n).distanceTo(facing) < 0.02:
                    fail(OPERATION_CODES.setter, 0, part.travel, "does not move when its setter is called")
                continue
            put(0)
            obj.updateMatrixWorld(True)
            if part.frame == "hinge":
                anchorPoint(frame, _o)
                anchorAxis(frame, "x", _hx)
                anchorAxis(frame, "z", _hz)
                for item in grips:
                    note, hf_2 = item.note, item.frame
                    anchorPoint(hf_2, _h).sub(_o)
                    anchorAxis(hf_2, "z", _n)
                    want = 1 if note.side == "pull" else -1
                    turned = _n.dot(_hz) * want
                    proud = _h.dot(_hz) * want
                    if part.handing and (turned < 0.9 or proud < -0.1 or want > 0 and proud < 0):
                        fail(OPERATION_CODES.side, number(fixed(turned, 3)), 1,
                            f"its {text(note.side)} handle faces or stands on the other side of the leaf")
                    out = div(_h.dot(_hx), frame.width)
                    if out < 0.5:
                        fail(OPERATION_CODES.hinge, number(fixed(out, 3)), 0.5,
                            "a handle this near the hinge line cannot swing the leaf")
                    if part.latch and hf_2.motion == "turn" and max(abs(default(hf_2.min, math.inf)),
                            abs(default(hf_2.max, math.inf))) < part.latch.release:
                        fail(OPERATION_CODES.threshold, hf_2.max, part.latch.release,
                            "its handle stops before the bolt is free")
            if not len(grips) or part.frame == "revolve":
                continue
            # Move the part and compare with the rotation or translation its frame promises.
            q = min(0.4, frame.max * 0.5)
            hf = grips[0].frame
            anchorPoint(hf, _p)
            expected = _p.clone()
            scale = _h.setFromMatrixColumn(obj.matrixWorld, 0).length()
            if part.frame == "hinge":
                expected.sub(_o).applyAxisAngle(anchorAxis(frame, "y", _hy), -q).add(_o)
            else:
                expected.addScaledVector(anchorAxis(frame, "x", _hx), q * scale)
            put(q)
            obj.updateMatrixWorld(True)
            off = anchorPoint(hf, _q).distanceTo(expected)
            if off > 0.004 * scale:
                fail(OPERATION_CODES.setter, number(fixed(off, 4)), 0.004,
                    f"{text(part.set)} does not move it as its {text(part.frame)} frame says")
        for o, position, quaternion, size, *_ in pose:
            o.position.copy(position)
            o.quaternion.copy(quaternion)
            o.scale.copy(size)
        for item_2 in meshes:
            g, pos, nrm, box = take(item_2, 4)
            g.attributes.position.array.set(pos)
            g.attributes.position.needsUpdate = True
            if nrm and truthy(g.attributes.normal):
                g.attributes.normal.array.set(nrm)
                g.attributes.normal.needsUpdate = True
            if box and g.boundingBox:
                g.boundingBox.copy(box)
            else:
                g.boundingBox = box
        obj.updateMatrixWorld(True)
    return Obj(ok=len(violations) == 0, violations=violations, stats=Obj(checked=checked, objects=len(targets)))

