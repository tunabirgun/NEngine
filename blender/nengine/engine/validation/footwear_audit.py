# SPDX-License-Identifier: MIT
# Translated from src/validation/footwear_audit.js. Do not edit.
"""NEngine Footwear Audit (Pure CPU)

`auditFootwear()` looks at shoes that stand somewhere, `auditWornFootwear()` at shoes on the feet of a figure that moves:

  SOLE_OFF_GROUND    heel or ball of the foot does not touch what the shoe stands on
  SOLE_IN_GROUND     part of the sole is below it
  WRONG_LENGTH       a shoe is longer or shorter than it says, or a worn one does not cover the foot
  WRONG_SIDE         a right shoe is shaped for the left foot, or the other way round
  OPEN_SURFACE       a part has a hole or is turned inside out
  SHOES_OVERLAP      the shoes of a pair stand in each other
  HEM_OPEN           there is a gap between shoe and trousers
  THROUGH_TROUSERS   a boot comes through the trousers, or the trousers through a boot they are tucked into
"""
import math
from ..js import (JsTypeError, Map, Obj, at, call, default, div, fields, fixed, freeze_data, from_end, get, irange,
    iround, length, max_pair, merge, min_, min_pair, nil, pairs as js_pairs, push, rem, sort, take, text, undefined)
from ..core import three as T
from ..characters.clothing import assertClothesDraped
from .proof import withChecked
from .physics_audit import auditManifolds

FOOTWEAR_VIOLATION_CODES = freeze_data(["SOLE_OFF_GROUND", "SOLE_IN_GROUND", "WRONG_LENGTH", "WRONG_SIDE",
    "OPEN_SURFACE", "SHOES_OVERLAP", "HEM_OPEN", "THROUGH_TROUSERS"])
FOOTWEAR_LIMITS = freeze_data(Obj(touch=0.0015,  # m; how far heel and ball of a standing shoe may be from the ground
sink=0.001,  # m; how far a standing sole may be in the ground
length=0.06,  # share of the length that welt and round ends may add or take
apart=0,  # m; least room between the shoes of a pair
worn=0.0035,  # m at 1.77 m body height; how far a planted sole may be off the ground or in it while it rolls
foot=0.008,  # rig units; how far a worn shoe may end before heel or toe of the foot, or behind it
hem=0.004,  # rig units; how far shoe, sock or boot must reach past the hem
cloth=0.001,  # rig units; how far one may come through the other
))

HEEL = [0.02, 0.22]
BALL = [0.62, 0.80]
# Heel and toe of the foot of a figure, seen from its ankle, and the height of the ankle, in rig units
FOOT = freeze_data(Obj(heel=-0.055, toe=0.192, ankle=0.096))

def collector(violations):
    def fn(code, id, message, measured, required, more=undefined, *_):
        if more is undefined:
            more = Obj()
        return push(violations, merge(Obj(code=code, id=id, message=message, measured=measured, required=required),
            more))
    return fn

def heightOf(ground):
    return ground if callable(ground) else (lambda *_: ground)

def eachPoint(meshes, frame, visit):
    """Calls `visit(point, mesh, index)` with every corner of the meshes below `object`, in the frame of `frame` or of the scene."""
    p = T.Vector3()
    into = T.Matrix4()
    for mesh in meshes:
        into.copy(mesh.matrixWorld)
        if frame:
            into.premultiply(frame)
        position = mesh.geometry.attributes.position
        for i in irange(position.count):
            visit(p.fromBufferAttribute(position, i).applyMatrix4(into), mesh, i)

def meshesOf(object_):
    list_ = []
    def fn(o, *_):
        if get(o, "isMesh") and o.visible:
            list_.append(o)
    object_.traverse(fn)
    return list_

def surfaces(object_, id, add):
    report = auditManifolds(object_)
    for o in [*report.open, *report.inverted]:
        add("OPEN_SURFACE", id, f"{text(o.mesh)} is open or turned inside out", default(o.boundary, 0), 0)
    return report.checked

def auditFootwear(root=undefined, opts=undefined):
    """Checks every shoe below `root` that was made by `createFootwear()`.

    @param {object} root
    @param {object} [o]
    @param {number | Function} [o.ground] - Height of what the shoes stand on, or `(x, z) => height`
    @param {object} [o.limits]
    @returns {{ ok: boolean, checked: object, violations: object[] }}
    """
    ground, limits = fields(opts, ground=0, limits=Obj())
    X = merge(FOOTWEAR_LIMITS, limits)
    violations = []
    add = collector(violations)
    height = heightOf(ground)
    checked = Obj(shoes=0, points=0, surfaces=0)
    pairs = Map()
    root.updateMatrixWorld(True)
    def fn(shoe, *_):
        said = shoe.userData.footwear
        if not said:
            return
        checked.shoes += 1
        id = shoe.name
        meshes = meshesOf(shoe)
        checked.surfaces += surfaces(shoe, id, add)
        frame = shoe.parent.matrixWorld.clone().invert()
        # Place and heading of the shoe without its scale, so that a stretched one is measured as it stands there
        own = T.Matrix4().compose(shoe.position, shoe.quaternion, T.Vector3(1, 1, 1)).invert().multiply(frame)
        place = T.Vector3()
        low = Obj(heel=math.inf, ball=math.inf, all=math.inf)
        from_, to, swing, count = math.inf, -math.inf, 0, 0
        slices = [[math.inf, -math.inf] for _ in range(24)]
        def fn(p, *_):
            nonlocal from_, to, swing, count
            checked.points += 1
            above = p.y - height(p.x, p.z)
            place.copy(p).applyMatrix4(own)
            share = div(place.z, length(said))
            low.all = min_pair(low.all, above)
            if share >= HEEL[0] and share <= HEEL[1]:
                low.heel = min_pair(low.heel, above)
            if share >= BALL[0] and share <= BALL[1]:
                low.ball = min_pair(low.ball, above)
            from_, to = min_pair(from_, place.z), max_pair(to, place.z)
            if share > 0.5 and share < 0.8:
                swing += place.x
                count += 1
            p.applyMatrix4(frame)
            slice = slices[min_pair(23, max_pair(0, math.floor((div(p.z, length(said)) + 0.2) * 16)))]
            slice[0] = min_pair(slice[0], p.x)
            slice[1] = max_pair(slice[1], p.x)
        eachPoint(meshes, None, fn)
        if low.all < -X.sink:
            add("SOLE_IN_GROUND", id, f"{text(id)} is {fixed(-low.all * 1000, 1)} mm in the ground", low.all, -X.sink)
        for part in ["heel", "ball"]:
            if low[part] > X.touch:
                add("SOLE_OFF_GROUND", id,
                    f"the {text(part)} of {text(id)} is {fixed(low[part] * 1000, 1)} mm above the ground", low[part],
                    X.touch)
        off = div(to - from_, length(said)) - 1
        if abs(off) > length(X):
            add("WRONG_LENGTH", id,
                f"{text(id)} measures {fixed((to - from_) * 1000, 0)} mm, not {fixed(length(said) * 1000, 0)}", off,
                length(X))
        # The ball of a foot swings outwards: to -x on the right foot, seen by somebody who looks towards +z
        if (div(swing, count) > 0) != (said.side == "left"):
            add("WRONG_SIDE", id, f"{text(id)} is shaped for the other foot", div(swing, count), 0)
        if not pairs.has(shoe.parent):
            pairs.set(shoe.parent, [])
        pairs.get(shoe.parent).append(Obj(id=id, side=said.side, slices=slices))
    root.traverse(fn)
    for shoes in pairs.values():
        right, left = take([[s for s in shoes if s.side == side] for side in ["right", "left"]], 2)
        if len(right) != 1 or len(left) != 1:
            continue
        room = min_(*[s[0] - right[0].slices[i][1] for i, s in enumerate(left[0].slices)])
        if room < X.apart:
            add("SHOES_OVERLAP", left[0].id,
                f"{text(left[0].id)} stands {fixed(-room * 1000, 1)} mm in {text(right[0].id)}", room, X.apart)
    return withChecked(Obj(ok=len(violations) == 0, violations=violations), checked, Obj(name="auditFootwear"))

def trousersOf(figure, i, shin, along):
    """What can be seen of a trouser leg, against the height along the shin: `radius(along)` and the height of its `hem`.
    The simple leg is a turned solid with few rings, a one-piece leg a cloth with many points; both are read from their mesh.
    """
    cloth = undefined if nil(figure.garments) else at([m for m in figure.garments.parts if m.name.endswith(".trouser")],
        i)
    rows = Map()
    def note(height, out=undefined, *_):
        # A bent cloth has a height for every point, a solid the same few for all of them
        key = iround(height * (200 if cloth else 1e5)) / (200 if cloth else 1e5)
        rows.set(key, max_pair(default(rows.get(key), 0), out))
    if cloth:
        p = T.Vector3()
        position = cloth.geometry.attributes.position
        for n in irange(position.count):
            height, out = take(along(p.fromBufferAttribute(position, n)), 2)
            if height < 0.8 * shin:
                note(height, out)
    else:
        position = figure.legs[i].b.geometry.attributes.position
        for n in irange(position.count):
            note((0.5 - position.getY(n)) * shin, math.hypot(position.getX(n), position.getZ(n)))
    list_ = sort([*rows], lambda a, b: a[0] - b[0])
    def radius(height, *_):
        if height <= list_[0][0]:
            return list_[0][1]
        for n in range(1, len(list_)):
            a, b = at(list_, n - 1), list_[n]
            if height <= b[0]:
                return a[1] + div((b[1] - a[1]) * (height - a[0]), b[0] - a[0])
        return from_end(list_, -1)[1]
    return Obj(radius=radius, hem=list_[0][0], points=rows.size)

SECTORS = 12
LAYER = 0.02

def auditWornFootwear(figure=undefined, opts=undefined):
    """Checks shoes from `wearFootwear()` while the figure moves.

    @param {object} figure
    @param {object} o
    @param {number} [o.frames] - Number of poses
    @param {Function} [o.evaluate] - `(frame) => void`, puts the figure into the pose of that frame
    @param {number | Function} [o.ground] - As for `auditFootwear()`
    @param {object} [o.limits]
    @returns {{ ok: boolean, checked: object, violations: object[], worst: object }} `worst`: largest gap below and depth of a planted sole
    """
    frames, evaluate, ground, limits = fields(opts, frames=1, evaluate=None, ground=0, limits=Obj())
    assertClothesDraped(figure, "auditWornFootwear")
    shoes = figure.footwear
    if not shoes:
        raise JsTypeError(f"auditWornFootwear: {text(figure.name)} wears no footwear from wearFootwear()")
    X = merge(FOOTWEAR_LIMITS, limits)
    height = heightOf(ground)
    found = Map()
    checked = Obj(feet=0, planted=0, points=0, surfaces=0, trousers=0)
    worst = Obj(above=0, below=0)
    # Of the same fault on the same foot only the worst frame is kept
    def add(code=undefined, foot=undefined, frame=undefined, message=undefined, measured=undefined, required=undefined,
            *_):
        key = f"{text(code)}/{text(foot)}"
        by = abs(measured - required)
        if not found.has(key) or by > found.get(key).by:
            found.set(key, Obj(by=by, violation=Obj(code=code, id=f"{text(figure.name)}.{text(foot)}", frame=frame,
                message=message, measured=measured, required=required)))
    for meshes in shoes.meshes:
        for mesh in meshes:
            report = auditManifolds(mesh)
            checked.surfaces += report.checked
            if not report.ok:
                add("OPEN_SURFACE", mesh.userData.nxFootwear, 0, f"{text(mesh.name)} is open or turned inside out", 1,
                    0)
    toBody = T.Matrix4()
    axis, d = T.Vector3(), T.Vector3()
    u, w = T.Vector3(), T.Vector3()
    for f in irange(frames):
        call(evaluate, f)
        assertClothesDraped(figure, "auditWornFootwear")
        figure.root.updateWorldMatrix(True, True)
        toBody.copy(figure.body.matrixWorld).invert()
        for i, leg in js_pairs(figure.legs):
            meshes = shoes.meshes[i]
            foot = meshes[0].userData.nxFootwear
            checked.feet += 1

            # Sole against the ground
            above = math.inf
            def fn(p, *_):
                nonlocal above
                above = min_pair(above, p.y - height(p.x, p.z))
                checked.points += 1
            eachPoint(meshes, None, fn)
            allowed = X.worn * figure.scale
            if figure.state.feet[i].planted:
                checked.planted += 1
                worst.above = max_pair(worst.above, above)
                if above > allowed:
                    add("SOLE_OFF_GROUND", foot, f, f"planted shoe is {fixed(above * 1000, 1)} mm above the ground",
                        above, allowed)
            worst.below = min_pair(worst.below, above)
            if above < -allowed:
                add("SOLE_IN_GROUND", foot, f, f"shoe is {fixed(-above * 1000, 1)} mm in the ground", above, -allowed)

            # Shoe against the foot
            if abs(leg.toePivot.rotation.x) < 0.02:
                from_, to, low = math.inf, -math.inf, math.inf
                def fn_2(p, mesh, n):
                    nonlocal from_, to, low
                    if p.y > -0.03 or get(mesh.geometry.userData.nxShinShare, n) > 0:
                        return
                    from_, to, low = min_pair(from_, p.z), max_pair(to, p.z), min_pair(low, p.y)
                eachPoint(meshes, leg.end.matrixWorld.clone().invert(), fn_2)
                miss = max_pair(abs(from_ - FOOT.heel), abs(to - FOOT.toe))
                if miss > X.foot:
                    add("WRONG_LENGTH", foot, f, f"shoe and foot end {fixed(miss * 1000, 0)} mm apart", miss, X.foot)
                if abs(low + FOOT.ankle) > X.foot:
                    add("WRONG_LENGTH", foot, f, "sole is not at the height of the foot", low, -FOOT.ankle)

            # Shoe against the trousers, along the shin; 0 is the ankle
            axis.subVectors(leg.mid, leg.end.position)
            shin = axis.length()
            axis.divideScalar(shin)
            u.set(1, 0, 0).addScaledVector(axis, -axis.x).normalize()
            w.crossVectors(axis, u)
            def inShin(p, *_, leg=leg):
                d.subVectors(p, leg.end.position)
                return [d.dot(axis), math.hypot(d.dot(u), d.dot(w))]
            src = trousersOf(figure, i, shin, inShin)
            clothAt, hem, outline = src.radius, src.hem, src.points
            checked.trousers += outline
            top = -math.inf
            through = -math.inf
            wall = Map()
            def fn_3(p, mesh, i):
                nonlocal top, through
                along, out = take(inShin(p), 2)
                top = max_pair(top, along)
                # Only what goes with the shin belongs into the trousers; on the instep they rest
                if along < hem + 0.004 or not get(mesh.geometry.userData.nxShinShare, i) > 0.5:
                    return
                if not shoes.over:
                    through = max_pair(through, out - clothAt(along))
                else:
                    key = math.floor(along / LAYER) * SECTORS + math.floor(rem(math.atan2(d.dot(w),
                        d.dot(u)) / (2 * math.pi) + 1, 1) * SECTORS)
                    wall.set(key, max_pair(default(wall.get(key), 0), out))
            eachPoint(meshes, toBody, fn_3)
            if shoes.over:
                for key, out in wall:
                    if (math.floor(key / SECTORS) + 1) * LAYER < top - 0.012:
                        through = max_pair(through, clothAt((math.floor(key / SECTORS) + 0.5) * LAYER) - out)
            if top < hem + X.hem:
                add("HEM_OPEN", foot, f, f"shoe ends {fixed((hem - top) * 1000, 0)} mm below the hem", top, hem + X.hem)
            if through > X.cloth:
                add("THROUGH_TROUSERS", foot, f,
                    f"{"shoe comes through the trousers" if not shoes.over else "trousers come through the boot"} by {fixed(through * 1000, 1)} mm",
                    through, X.cloth)
    violations = [v.violation for v in [*found.values()]]
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, worst=worst), checked,
        Obj(name="auditWornFootwear"))

