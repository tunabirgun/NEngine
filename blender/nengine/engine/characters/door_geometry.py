# SPDX-License-Identifier: MIT
# Translated from src/characters/door_geometry.js. Do not edit.
"""NEngine Door Geometry (internal) — a hinged part seen from its hinge line

Every hinged leaf is worked in one plan: `a` metres from the hinge line toward the free edge
and `n` metres out on the side it opens to. Left and right hung doors, and doors that open the
other way, then differ only in this frame, so a choreography is written once. Read from
`userData.info.operation` and the anchor contract alone.
"""
import math
from ..js import (Error, Float64Array, Map, Obj, RangeError, at as js_at, default, div, fixed as js_fixed, get,
    includes, irange, is_finite, length, merge, nil, rem, same, some, take, text, truthy, undefined)
from ..core import three as T
from ..kinematics.leaf_dynamics import evalLeaf, leafState, timeAtPosition
from ..library.anchors import anchorsOf
from ..library.openings import operationOf, planOperation
from ..library.operation_guide import guideOperation
from ..validation.collision_gates import FIG_CAP_COUNT, FIG_CAP_NAMES, FIG_CAP_STRIDE, snapshotCollisionState
from ..validation.geometry import OBB_STRIDE, distSegmentOBBSq, packOBB
from ..validation.interaction_audit import auditInteraction, frameBoxes, leafBoxes
from .prop_choreography import armAngles
from ..validation.motion_envelope import auditMotionEnvelope
from .interaction import (applyInteraction, handlePlace, headingOf, stageFrameOf, stance)

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)

def sideOf(name):
    return 1 if name == "left" else 0

def hingedPart(figure, object_, part=0):
    op = operationOf(object_)
    item = get(op, "parts", part)
    if not item or item.frame != "hinge":
        raise RangeError(f"{text(get(object_, "name") or "object")} has no hinged part {text(part)}")
    hinge = anchorsOf(object_).hinge[item.index]
    f = stageFrameOf(figure, object_)
    H = f.point(hinge.origin)
    A = f.direction(hinge.x)
    N = f.direction(hinge.z)
    def at(a=undefined, n=undefined, y=undefined, *_):
        if y is undefined:
            y = 0
        return V(H.x + A.x * a + N.x * n, y, H.z + A.z * a + N.z * n)
    def heading(a=undefined, n=undefined, *_):
        return headingOf(A.x * a + N.x * n, A.z * a + N.z * n)
    def local(p, *_):
        dx = p.x - H.x
        dz = p.z - H.z
        return [dx * A.x + dz * A.z, dx * N.x + dz * N.z]
    t = default(object_.userData.info.thickness, 0.04) * f.scale
    def handle(side):
        note = next((h for h in item.handles if h.side == side), undefined)
        if not note:
            return None
        place = handlePlace(figure, object_, note.index)
        a, n = take(local(place.point), 2)
        return merge(note, lead=sideOf(note.lead), trail=sideOf(note.trail), a=a, n=n, y=place.point.y, place=place)
    def way(a=undefined, n=undefined, *_):
        p = at(a, n)
        return [p.x, p.z]
    def stance_2(a=undefined, n=undefined, da=undefined, dn=undefined, *_):
        p = at(a, n)
        return stance(p.x, p.z, heading(da, dn))
    return Obj(
# Stage direction of `a` along the closed leaf and `n` out of it, as an array.
direction=lambda a, n=undefined, *_: V(A.x * a + N.x * n, 0, A.z * a + N.z
    * n).normalize().toArray(), object=object_, item=item, hinge=hinge, part=part, w=hinge.width * f.scale, thickness=t, scale=f.scale, at=at, heading=heading, local=local, way=way, stance=stance_2, pull=handle("pull"), push=handle("push"), 
# Place of a point of the leaf, `u` out and `off` from its pull face, at an opening angle.
leafPoint=lambda u, off, q=undefined, *_: at(u * math.cos(q) - off * math.sin(q), u * math.sin(q) + off * math.cos(q)))

_s = leafState()

def momentOf(op, position):
    """Seconds after the start of an operation at which its part passes `position`."""
    return default(op.plan.start, 0) + ((op.plan.swing or op.plan).duration if nil(got := timeAtPosition(op.plan.swing
        or op.plan, position)) else got)

def positionAt(op, t):
    """Position of the part `t` seconds into an operation."""
    return evalLeaf(t - default(op.plan.start, 0), op.plan.swing or op.plan, _s).position

def fitOperation(object_, spec, op, targetSwing):
    """Re-plans an opening operation so its swing or slide phase lasts at least `targetSwing` seconds
    without altering the latch/handle turn (`op.plan.start`).
    """
    start = default(op.plan.start, 0)
    cur = op
    for i in range(3):
        swing = cur.plan.duration - start
        if swing >= targetSwing - 0.08:
            return cur
        leaf = cur.plan.swing or cur.plan
        speed = leaf.peakSpeed * max(0.18, div(swing, targetSwing))
        cur = planOperation(object_, merge(spec, peakSpeed=speed))
    return cur

def objectGuide(figure, object_, opts=undefined):
    """Calls `guideOperation` in object metres and projects its stand position, pass-through waypoints,
    reachability verdict (`reach.ok`), hand selection and `keepOut` query into stage space.
    """
    if opts is undefined:
        opts = Obj()
    f = stageFrameOf(figure, object_)
    floorObj = div(-f.matrix.elements[13], f.scale) if js_at(f.matrix.elements, 13) else None
    g = guideOperation(object_, merge(Obj(height=div(figure.dims.height, f.scale)),
        Obj(floor=floorObj) if floorObj is not None and opts.floor is undefined else Obj(), opts))
    def toStageXZ(xz=undefined, *_):
        p = f.point([xz[0], 0, xz[1]])
        return [p.x, p.z]
    standP = f.point([g.stand.at[0], 0, g.stand.at[1]])
    standDir = f.direction([math.sin(g.stand.yaw), 0, math.cos(g.stand.yaw)])
    stand = stance(standP.x, standP.z, headingOf(standDir.x, standDir.z))
    path = merge(g.path, waypoints=[toStageXZ(v) for v in g.path.points]) if truthy(g.path) else None
    def stanceOf(xz=undefined, yaw=undefined, *_):
        p = f.point([xz[0], 0, xz[1]])
        dir = f.direction([math.sin(yaw), 0, math.cos(yaw)])
        return stance(p.x, p.z, headingOf(dir.x, dir.z))
    return Obj(guide=g, frame=f, stand=stand, path=path, reach=g.reach, hands=Obj(lead=sideOf(g.hands.lead),
        trail=sideOf(g.hands.trail) if g.hands.trail else None, both=g.hands.both), timeline=g.timeline,
        values=g.values, at=lambda t=undefined, out=undefined, *_: g.at(t, out), keepOut=lambda t, horizon, out,
        *_: g.keepOut(t, horizon, out), point=lambda p, *_: f.point(p), direction=lambda d, *_: f.direction(d),
        way=toStageXZ, stanceOf=stanceOf)

_snap = Obj(props=Map(), figures=Map(), _propPool=[], _figPool=[])
_box = Float64Array(OBB_STRIDE)
ROOM = 0.014  # m the body keeps from every leaf
WRIST = 1.2  # rad between hand and forearm past which a hand would rather let go
_angles = Obj(flex=0, dev=0, twist=0, elbow=0)
SLEEVE = 0.022  # m the capsule of a working arm may overlap, and a little to spare

def rememberObject(object_):
    kept = []
    def fn(o, *_):
        if o.userData.nxDynamic:
            kept.append([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()])
    object_.traverse(fn)
    def fn_2(*_):
        for o, p, q, s, *_ in kept:
            o.position.copy(p)
            o.quaternion.copy(q)
            o.scale.copy(s)
        object_.updateMatrixWorld(True)
    return fn_2

def bodyRoom(plan, opts=undefined):
    """Least clearance in metres of the figure's 15 capsules from the hinged leaves of the object, from
    where those leaves will be `lookAhead` seconds later, and from the jambs beside them, over
    `[from, to]`. `bent` holds the first moment at which each wrist is bent past comfort in a contact.
    Leaves object and figure as it found them.
    """
    opts = default(opts, Obj())
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    to = opts.to
    if to is undefined:
        to = plan.seconds
    fps = opts.fps
    if fps is undefined:
        fps = 30
    lookAhead = opts.lookAhead
    if lookAhead is undefined:
        lookAhead = 0.12
    figure, object_ = plan.figure, plan.object
    leaves = leafBoxes(object_)
    fixed = [b for b in frameBoxes(object_) if not b.part]
    slabs = [merge(b, channel=next((i_ for i_, c in enumerate(plan.channels) if same(c.part, b.part.id)),
        -1)) for b in [b for b in frameBoxes(object_) if b.part]]
    restoreObj = rememberObject(object_)
    savedPose = figure.pose
    scene = figure.root.parent or figure.root
    caps = Float64Array(FIG_CAP_COUNT * FIG_CAP_STRIDE)
    res = Obj(least=math.inf, when=0, what="", bent=[math.inf, math.inf])
    def keep(room, t, what=undefined, *_):
        if room < res.least:
            res.least = room
            res.when = t
            res.what = what
    def core(c, *_):
        o = c * FIG_CAP_STRIDE
        return math.sqrt(max(0, distSegmentOBBSq(caps[o], caps[o + 1], caps[o + 2], caps[o + 3], caps[o + 4],
            caps[o + 5], _box, 0)))
    def radius(c, *_):
        return caps[c * FIG_CAP_STRIDE + 6]
    try:
        for f in range(math.floor(from_ * fps), math.ceil(to * fps) + 1):
            t = min(plan.seconds, div(f, fps))
            applyInteraction(figure, plan, t * 60, 60)
            scene.updateMatrixWorld(True)
            snapshotCollisionState(figure.root, [figure], _snap)
            caps.set(next(iter(_snap.figures.values()), undefined).caps)
            for side in [0, 1]:
                q = js_at(plan.contacts, js_at(plan.state.touch, side))
                if not q or t < q["from"] + 0.05 or res.bent[side] < q.to:
                    continue
                src = armAngles(figure, side, _angles)
                flex, dev = src.flex, src.dev
                if math.hypot(flex, dev) > WRIST:
                    res.bent[side] = t
            for b in fixed:
                packOBB(*b.lo, *b.hi, b.node.matrixWorld.elements, _box, 0)
                # What stands still needs no margin: clear of it is clear.
                for c in range(FIG_CAP_COUNT):
                    if radius(c) > 0 and (truthy(b.limbs) or c < 3 or c > 8):
                        side_2 = rem(c - 3, 2) if c >= 5 and c <= 8 else -1
                        works = side_2 >= 0 and any(q.side == side_2 and t > q["from"] - 0.3 and t < q.to + 0.3
                            for q in plan.contacts)
                        gap = core(c) - radius(c) + (0.01 if works else 0)
                        keep(gap + ROOM if gap > 0 else gap + 0.002, t, f"{text(FIG_CAP_NAMES[c])} {text(b.name)}")
            for b_2 in slabs:
                # Slabs that slide, with the hands and forearms that work them left out.
                v = plan.state.values[b_2.channel].value if b_2.channel >= 0 else 0
                packOBB(*[q + b_2.along[i] * v for i, q in enumerate(b_2.lo)], *[q + b_2.along[i] * v for i,
                    q in enumerate(b_2.hi)], b_2.node.matrixWorld.elements, _box, 0)
                for c in range(FIG_CAP_COUNT):
                    if radius(c) > 0 and (c < 3 or c > 8):
                        gap = core(c) - radius(c)
                        keep(gap + ROOM if gap > 0 else gap + 0.002, t, f"{text(FIG_CAP_NAMES[c])} {text(b_2.name)}")
            for phase in [0, 1]:
                if phase:
                    plan.drive(min(plan.seconds, t + lookAhead))
                    scene.updateMatrixWorld(True)
                for leaf in leaves:
                    packOBB(*leaf.lo, *leaf.hi, leaf.node.matrixWorld.elements, _box, 0)
                    for c in range(FIG_CAP_COUNT):
                        r = radius(c)
                        if r <= 0:
                            continue
                        side_3 = rem(c - 3, 2) if c >= 3 and c <= 8 else -1
                        if side_3 >= 0 and any(q.side == side_3 and t > q["from"] - 0.3 and t < q.to + 0.3
                                for q in plan.contacts):
                            # An arm at work touches the leaf with its hand; the sleeve behind it keeps off.
                            if not phase and c < 7:
                                keep(core(c) - r + SLEEVE, t, f"{text(FIG_CAP_NAMES[c])} {text(leaf.part.id)}")
                        else:
                            keep(core(c) - r, t,
                                f"{text(FIG_CAP_NAMES[c])} {text(leaf.part.id)}{" ahead" if phase else ""}")
            plan.drive(t)
    finally:
        restoreObj()
        if savedPose:
            figure.applyPose(savedPose)
    return res

# Speed limits of everyday movement that a plan breaks.
def hurried(plan):
    figure = plan.figure
    before = figure.pose
    restore = rememberObject(plan.object)
    try:
        return length(auditMotionEnvelope(figure, lambda f=undefined, *_: applyInteraction(figure, plan, f), 0,
            plan.frames(), Obj(fps=60, tier="everyday")).violations)
    finally:
        restore()
        if before:
            figure.applyPose(before)

def planPasses(plan, codes):
    """True when `plan` has none of the requested 60 fps `auditInteraction` violations, leaving figure and object untouched."""
    figure, object_ = plan.figure, plan.object
    before = figure.pose
    restore = rememberObject(object_)
    try:
        def apply(f, *_):
            plan.drive(f / 60)
            applyInteraction(figure, plan, f, 60)
        rep = auditInteraction(figure, object_, plan, Obj(apply=apply, fps=60, swept=includes(codes, "BODY_IN_SWEEP"),
            codes=codes))
        return not any(includes(codes, v.code) for v in rep.violations)
    finally:
        restore()
        if before:
            figure.applyPose(before)

def untilClear(build, tries=9):
    """Repeats a build with small adjustments until the whole figure keeps clear of leaves and jambs. Each
    try is told how the one before it went. `build(i, last)` returns `{ plan, room, bent, why }`.
    """
    best = None
    lastErr = None
    last = None
    for i in irange(tries):
        try:
            made = (last := build(i, last))
            # A bent wrist is mended by letting go sooner next time; it counts, but less than a collision.
            strained = 0.01 if not nil(made.bent) and some(made.bent, is_finite) else 0.002 * min(4,
                hurried(made.plan)) if made.room >= ROOM else 0
            made.score = min(made.room, ROOM) - strained
            if not best or made.score > best.score:
                best = made
            if made.score >= ROOM:
                return made.plan
        except Error as err:
            lastErr = err
    if not best:
        raise lastErr
    if not best.room > -0.004:
        raise RangeError(f"{text(best.plan.name)}: no room for the body beside the leaf ({js_fixed(best.room * 1000, 0)} mm{f", {text(best.why)}" if best.why else ""})")
    return best.plan

