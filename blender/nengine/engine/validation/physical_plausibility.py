# SPDX-License-Identifier: MIT
# Translated from src/validation/physical_plausibility.js. Do not edit.
"""NEngine Physical Plausibility Gates

Six CPU audits over tagged objects that carry a measured body (`mass`, `body`, `variant` in
`tagProp` / `tagFurniture`) or contract anchors (`tagAnchors`):

  auditDimensionPlausibility  DIMENSION_IMPLAUSIBLE  size against the variant row and its family
  auditMassPlausibility       MASS_IMPLAUSIBLE       mass and bulk density against the same row
  auditTippingStability       TIP_UNSTABLE           static angle, seat loads, vessel fill
  auditCenterOfMassContract   COM_CONTRACT           finite, inside the object, one convention
  auditPendulumRate           PENDULUM_RATE          suspension data and observed swing
  auditAnchorContract         ANCHOR_CONTRACT        required frames, axes, reach of the surface

Sizes are judged at world scale. Violations carry `subcode`, `ids`, `measured`, `required`
and a `suggestedFix`. Objects without a variant row are counted, not guessed at; pass
`requireVariant: true` to demand one. Metres, kilograms and radians.
"""
import math
from ..js import (Map, Obj, Set, assign, at as js_at, default, div, entries, every, fields, flat as js_flat, fold,
    freeze_data, from_entries, get, includes, iround, is_finite, join, length, map_with, max_ as js_max_, max_pair,
    merge, min_pair, nil, now as js_now, power, slice_of, split, text, truthy, undefined, values)
from ..core.three import THREE
from ..library.anchors import anchorAxis, anchorPoint, eachAnchor, frameErrors
from ..library.physical import (SUSPENSION_DAMPING, compoundPendulum, composeBody, familyBand, inBand, liquidPart,
    loadedTip, pendulumPeriod, requiredAnchors, seatLoadCases, tipAngle)
from .edge_limits import isMatrixUpright
from .geometry import convexHull2D
from .spatial_tags import localComOf, localTriangles

PHYSICAL_VIOLATION_CODES = freeze_data(Obj(dimension="DIMENSION_IMPLAUSIBLE", mass="MASS_IMPLAUSIBLE",
    tipping="TIP_UNSTABLE", com="COM_CONTRACT", pendulum="PENDULUM_RATE", anchors="ANCHOR_CONTRACT"))

DEG = math.pi / 180

PHYSICAL_LIMITS = freeze_data(Obj(dimensionTolerance=0.15,  # share of the row's size, when the row gives no range
sizeSlack=0.002,  # m
massAgreement=0.02,  # tag mass against measured body
minTipAngle=10 * DEG,  # rows for slender objects lower it through `tipMin`
comSlack=0.001,  # m outside the bounds
comAgreement=0.005,  # m between a declared centre and the measured one
periodTolerance=0.03,  # share of the expected period
growthTolerance=0.02,  # peak against the previous peak on the same side
zetaHung=0.04,  # largest damping ratio of a free-hanging fixture
gripSlack=0.005,  # m beyond the frame's own radius
restSlack=0.006,  # m off the support surface
seatSlack=0.005,  # m
handleHeight=freeze_data([0.865, 1.22]),  # ADA Standards (2010), section 404.2.7
historicBefore=1900,  # rows that begin earlier keep their period's handle height
))

def round(v, n=undefined, *_):
    if n is undefined:
        n = 4
    k = power(10, n)
    return div(iround(v * k), k)

def now():
    return js_now() if not False else js_now()

def makeReport(*_):
    started = now()
    violations = []
    def add(code=undefined, data=undefined, *_):
        violations.append(merge(Obj(code=code, severity="hard"), data))
    def finish(stats=undefined, *_):
        counts = Obj()
        for v in violations:
            counts[v.code] = (js_at(counts, v.code) or 0) + 1
        return Obj(ok=len(violations) == 0, violations=violations, counts=counts, stats=merge(stats,
            ms=round(now() - started, 2)))
    return Obj(add=add, finish=finish)

_scale = THREE.Vector3()

# Every visible object that carries a measured body or contract anchors.
def collectBodies(root):
    root.updateMatrixWorld(True)
    out = []
    def fn(obj, *_):
        nx = obj.userData.nx
        if not nx or not nx.physics and not truthy(nx.anchors):
            return
        tag = nx.prop or nx.furniture or None
        obj.getWorldScale(_scale)
        out.append(Obj(obj=obj, id=get(tag, "id") or obj.name or obj.uuid, prop=nx.prop or None,
            furniture=nx.furniture if truthy(nx.furniture) else None, tag=tag, physics=nx.physics or None,
            variant=get(nx.physics, "variant") or None, scale=[_scale.x, _scale.y, _scale.z]))
    root.traverseVisible(fn)
    return out

def requireRow(report, code, e, opts):
    if truthy(e.variant):
        return True
    if opts.requireVariant:
        report.add(code, Obj(subcode="NO_VARIANT", ids=[e.id], measured=None, required="variant row",
            message=f"{text(e.id)} has no variant row to check against", suggestedFix=Obj(action="add_variant",
            id=e.id)))
    return False

def worldSize(e):
    b = get(e.physics, "bounds")
    if not b:
        return None
    return Obj(w=(b.max[0] - b.min[0]) * e.scale[0], d=(b.max[2] - b.min[2]) * e.scale[2],
        h=(b.max[1] - b.min[1]) * e.scale[1])

AXIS_NAMES = Obj(w="WIDTH", d="DEPTH", h="HEIGHT")

def auditDimensionPlausibility(root, opts=undefined):
    """Size of every measured object against its variant row's range and its family's band."""
    if opts is undefined:
        opts = Obj()
    L = merge(PHYSICAL_LIMITS, opts)
    code = PHYSICAL_VIOLATION_CODES.dimension
    report = makeReport()
    checked = 0
    unregistered = 0
    for e in collectBodies(root):
        if not e.physics:
            continue
        if not requireRow(report, code, e, opts):
            unregistered += 1
            continue
        size = worldSize(e)
        if not size:
            continue
        checked += 1
        src = e.variant
        dims, family, form = src.dims, src.family, src.form
        bands = familyBand(family, default(form, None))
        for k in ["w", "d", "h"]:
            row = get(dims.range, k) or [dims[k] * (1 - L.dimensionTolerance), dims[k] * (1 + L.dimensionTolerance)]
            lo = max_pair(row[0], bands[k][0])
            hi = min_pair(row[1], bands[k][1])
            if size[k] >= lo - L.sizeSlack and size[k] <= hi + L.sizeSlack:
                continue
            target = min_pair(hi, max_pair(lo, size[k]))
            report.add(code, Obj(subcode=AXIS_NAMES[k], ids=[e.id], measured=round(size[k]), required=[round(lo),
                round(hi)],
                message=f"{text(e.id)} is {text(round(size[k], 3))} m in {AXIS_NAMES[k].lower()}; {text(e.variant.id)} allows {text(round(lo, 3))} to {text(round(hi, 3))} m",
                suggestedFix=Obj(action="resize", id=e.id, axis=k, to=round(target), factor=round(div(target,
                size[k])))))
        seatY = get(e.furniture, "seatY")
        if not nil(seatY):
            height = seatY * e.scale[1]
            stretch = [div(v, dims.h) for v in dims.range.h] if get(dims.range, "h") else [1 - L.dimensionTolerance,
                1 + L.dimensionTolerance]
            own = [v * e.variant.seatY for v in stretch] if not nil(e.variant.seatY) else [0, math.inf]
            lo = max_pair(own[0], default(get(bands.seatY, 0), 0))
            hi = min_pair(own[1], default(get(bands.seatY, 1), math.inf))
            if height < lo - L.sizeSlack or height > hi + L.sizeSlack:
                report.add(code, Obj(subcode="SEAT_HEIGHT", ids=[e.id], measured=round(height), required=[round(lo),
                    round(hi)],
                    message=f"{text(e.id)} seats a person at {text(round(height, 3))} m; {text(e.variant.id)} allows {text(round(lo, 3))} to {text(round(hi, 3))} m",
                    suggestedFix=Obj(action="set_seat_height", id=e.id, to=round(min_pair(hi, max_pair(lo, height))))))
    return report.finish(Obj(checked=checked, unregistered=unregistered))

def auditMassPlausibility(root, opts=undefined):
    """Mass of every measured object against its row, scaled to the object's own size."""
    if opts is undefined:
        opts = Obj()
    L = merge(PHYSICAL_LIMITS, opts)
    code = PHYSICAL_VIOLATION_CODES.mass
    report = makeReport()
    checked = 0
    unregistered = 0
    for e in collectBodies(root):
        if not e.physics:
            continue
        declared = get(e.tag, "mass")
        if not nil(declared) and abs(declared - e.physics.mass) > L.massAgreement * e.physics.mass:
            report.add(code, Obj(subcode="MASS_MISMATCH", ids=[e.id], measured=round(declared, 5),
                required=round(e.physics.mass, 5),
                message=f"{text(e.id)} declares {text(round(declared, 3))} kg but its parts weigh {text(round(e.physics.mass, 3))} kg",
                suggestedFix=Obj(action="set_mass", id=e.id, mass=round(e.physics.mass, 5))))
        if not requireRow(report, code, e, opts):
            unregistered += 1
            continue
        size = worldSize(e)
        if not size:
            continue
        checked += 1
        src = e.variant
        dims, mass, family, form = src.dims, src.mass, src.family, src.form
        bands = familyBand(family, default(form, None))
        measured = e.physics.mass * e.scale[0] * e.scale[1] * e.scale[2]
        # Solids gain mass with volume, thin-walled objects with area, so the range spans both laws.
        grown = div(size.w * size.d * size.h, dims.w * dims.d * dims.h)
        area = power(grown, 2 / 3)
        range_ = [mass.lo * min_pair(grown, area), mass.hi * max_pair(grown, area)]
        target = min_pair(range_[1], max_pair(range_[0], measured))
        if target != measured:
            report.add(code, Obj(subcode="MASS_RANGE", ids=[e.id], measured=round(measured, 5),
                required=[round(range_[0], 5), round(range_[1], 5)],
                message=f"{text(e.id)} weighs {text(round(measured, 3))} kg; {text(e.variant.id)} at this size weighs {text(round(range_[0], 3))} to {text(round(range_[1], 3))} kg",
                suggestedFix=Obj(action="set_density", id=e.id, factor=round(div(target, measured)))))
        bulk = div(measured, size.w * size.d * size.h)
        if not inBand(bulk, bands.bulk, 0.5):
            to = min_pair(bands.bulk[1], max_pair(bands.bulk[0], bulk))
            report.add(code, Obj(subcode="BULK_DENSITY", ids=[e.id], measured=round(bulk, 2),
                required=slice_of(bands.bulk),
                message=f"{text(e.id)} averages {text(round(bulk, 1))} kg/m^3 over its bounding box, outside the {text(family)} band",
                suggestedFix=Obj(action="set_density", id=e.id, factor=round(div(to, bulk)))))
    return report.finish(Obj(checked=checked, unregistered=unregistered))

_inverse = THREE.Matrix4()
_point = THREE.Vector3()
_axis = THREE.Vector3()

# Origin of a frame in the owner's local space.
def localPoint(e, frame):
    _inverse.copy(e.obj.matrixWorld).invert()
    return anchorPoint(frame, _point).applyMatrix4(_inverse).toArray()

# Liquid column of a vessel frame at a given fill, in the owner's local space.
def liquidIn(e, frame, fill, density):
    profile = frame.profile or [[frame.radius * 0.85, -frame.depth], [frame.radius, 0]]
    body = liquidPart(profile, fill, density).body
    if not body:
        return None
    at = localPoint(e, frame)
    return merge(body, com=[body.com[0] + at[0], body.com[1] + at[1], body.com[2] + at[2]])

# Built into the fabric of a building, so nothing about them is free to overturn.
FIXED_FAMILIES = freeze_data(["door", "window"])

# A wall behind an object stops it falling backwards (local -Z), as a far support edge would.
def braced(hull):
    minX = math.inf
    maxX = -math.inf
    minZ = math.inf
    for x, z, *_ in hull:
        if x < minX:
            minX = x
        if x > maxX:
            maxX = x
        if z < minZ:
            minZ = z
    return convexHull2D([*hull, [minX, minZ - 10], [maxX, minZ - 10]])

def auditTippingStability(root, opts=undefined):
    """Overturning of free-standing objects: the static tip angle, the seating load table for seats
    and the angle of vessels at every `fills` level. Held, mounted, hung, laid-down and built-in
    objects are skipped, since something else carries them; wall-backed furniture cannot fall
    toward its wall.
    """
    if opts is undefined:
        opts = Obj()
    L = merge(PHYSICAL_LIMITS, opts)
    fills = opts.fills or [0, 0.5, 1]
    code = PHYSICAL_VIOLATION_CODES.tipping
    report = makeReport()
    angles = Obj()
    checked = 0
    skipped = 0
    for e in collectBodies(root):
        body = e.physics
        if not body:
            continue
        hull = get(e.prop, "localBaseHull") or body.support
        if hull and get(e.furniture, "wallBacked"):
            hull = braced(hull)
        carried = e.prop.held or e.prop.mounted if e.prop else not e.furniture.grounded if truthy(e.furniture) else True
        fixed = includes(FIXED_FAMILIES, get(e.variant, "family"))
        hung = get(e.obj.userData.nx.anchors, "suspension") and not truthy(e.obj.userData.nx.anchors.grips)
        if carried or fixed or hung or not hull or not isMatrixUpright(e.obj.matrixWorld.elements):
            skipped += 1
            continue
        checked += 1
        floorY = e.prop.localMinY if e.prop else default(get(body.bounds, "min", 1), 0)
        need = L.minTipAngle if nil(got := get(e.variant, "tipMin") if nil(opts.minTipAngle)
            else opts.minTipAngle) else got

        def judge(subcode, tip, extra):
            if tip.angle >= need:
                return
            widen = max_pair(0, math.tan(need) * tip.height - tip.inset)
            report.add(code, merge(Obj(subcode=subcode, ids=[e.id], measured=round(tip.angle / DEG, 2),
                required=round(need / DEG, 2), direction=[round(v) for v in tip.direction]), extra,
                message=f"{text(e.id)} tips at {text(round(tip.angle / DEG, 1))} degrees{f" when {text(round(extra.fill * 100, 0))}% full" if extra else ""}; at least {text(round(need / DEG, 1))} is required",
                suggestedFix=Obj(action="widen_base", id=e.id, by=round(widen), direction=[round(v)
                for v in tip.direction], lowerCom=round(max_pair(0, tip.height - div(tip.inset, math.tan(need)))))))

        standing = tipAngle(body, hull, floorY)
        angles[e.id] = round(standing.angle / DEG, 2)
        judge("STATIC_ANGLE", standing, None)

        anchors = e.obj.userData.nx.anchors
        if get(anchors, "vessel"):
            for fill in fills:
                liquid = liquidIn(e, anchors.vessel, fill, opts.liquidDensity) if fill > 0 else None
                if liquid:
                    judge("VESSEL_FILL", tipAngle(composeBody([body, liquid]), hull, floorY), Obj(fill=fill))
        if get(anchors, "seat") and not anchors.seat.legless:
            seat = anchors.seat
            at = localPoint(e, seat)
            cases = seatLoadCases(Obj(seatY=seat.height, seatWidth=seat.width, seatFrontZ=at[2] + seat.depth / 2,
                backY=seat.backHeight, loadZ=at[2]))
            for c in cases:
                tip = loadedTip(body, hull, c.loads, floorY)
                if tip.stable:
                    continue
                report.add(code, Obj(subcode="SEAT_LOAD", ids=[e.id], loadCase=c.name, measured=round(tip.overturning,
                    2), required=round(tip.restoring, 2), direction=[round(v) for v in tip.direction],
                    message=f"{text(e.id)} overturns under the {text(c.name)} seat load: {text(round(tip.overturning, 1))} N m against {text(round(tip.restoring, 1))} N m",
                    suggestedFix=Obj(action="widen_base", id=e.id, by=round(-tip.margin / 600),
                    direction=[round(v) for v in tip.direction])))
    return report.finish(Obj(checked=checked, skipped=skipped, angles=angles))

def threeFinite(v):
    return isinstance(v, list) and len(v) == 3 and every(v, is_finite)

def auditCenterOfMassContract(root, opts=undefined):
    """One centre-of-mass convention: three finite local metres inside the object, a valid inertia
    tensor, and any declared `com` (two or three parts) agreeing with the measured body.
    """
    if opts is undefined:
        opts = Obj()
    L = merge(PHYSICAL_LIMITS, opts)
    code = PHYSICAL_VIOLATION_CODES.com
    report = makeReport()
    checked = 0
    for e in collectBodies(root):
        body = e.physics
        if not body:
            continue
        checked += 1
        def fail(subcode, measured=undefined, required=undefined, message=undefined, suggestedFix=undefined, *_):
            return report.add(code, Obj(subcode=subcode, ids=[e.id], measured=measured, required=required,
                message=f"{text(e.id)} {text(message)}", suggestedFix=merge(Obj(id=e.id), suggestedFix)))

        if not threeFinite(body.com):
            fail("SHAPE", default(body.com, None), "[x, y, z] finite metres", "has no three-part centre of mass",
                Obj(action="measure_body"))
            continue
        if body.bounds:
            src = body.bounds
            min_, max_ = src.min, src.max
            nearest = [min_pair(max_[k], max_pair(min_[k], v)) for k, v in enumerate(body.com)]
            out = math.hypot(*[v - body.com[k] for k, v in enumerate(nearest)])
            if out > L.comSlack:
                fail("OUTSIDE_BOUNDS", [round(v) for v in body.com], Obj(min=[round(v) for v in min_],
                    max=[round(v) for v in max_]),
                    f"has its centre of mass {text(round(out, 3))} m outside its own bounds", Obj(action="set_com",
                    com=[round(v) for v in nearest]))
        I = body.inertia
        sum = I[0] + I[1] + I[2]
        slack = 1e-9 * abs(sum) + 1e-15
        valid = isinstance(I, list) and len(I) == 6 and every(I,
            is_finite) and I[0] > 0 and I[1] > 0 and I[2] > 0 and I[0] + I[1] >= I[2] - slack and I[1] + I[2] >= I[0] - slack and I[2] + I[0] >= I[1] - slack
        if not valid:
            fail("INERTIA", I, "positive moments that satisfy the triangle inequality",
                "has an impossible inertia tensor", Obj(action="measure_body"))

        declared = get(e.tag, "com")
        if not nil(declared):
            if not isinstance(declared, list) or len(declared) != 2 and len(declared) != 3 or not every(declared,
                    is_finite):
                fail("SHAPE", declared, "[x, z] or [x, y, z]", "declares a malformed centre of mass",
                    Obj(action="set_com", com=[round(v) for v in body.com]))
            else:
                c = localComOf(e.prop) if e.prop else declared if len(declared) == 3 else [declared[0], body.com[1],
                    declared[1]]
                off = math.hypot(c[0] - body.com[0], c[1] - body.com[1], c[2]
                    - body.com[2]) if len(declared) == 3 else math.hypot(c[0] - body.com[0], c[2] - body.com[2])
                if off > L.comAgreement:
                    fail("MISMATCH", [round(v) for v in declared], [round(v) for v in body.com],
                        f"declares a centre of mass {text(round(off, 3))} m from the measured one",
                        Obj(action="set_com", com=[round(v) for v in body.com]))
    return report.finish(Obj(checked=checked))

def measureSwing(samples, dt, centre=0):
    """Period, peaks and damping of a sampled swing (radians at even steps of `dt` seconds). The
    period comes from interpolated zero crossings of the signal about `centre`; `null` when fewer
    than two full half-swings are present.
    """
    crossings = []
    peaks = []
    peak = 0
    for i in range(len(samples)):
        a = samples[i] - centre
        if i > 0:
            b = js_at(samples, i - 1) - centre
            if b != 0 if a == 0 else a * b < 0:
                crossings.append((i - 1 + div(b, b - a)) * dt)
                peaks.append(peak)
                peak = 0
        if abs(a) > abs(peak):
            peak = a
    amplitude = js_max_(0, *map_with(peaks, abs), abs(peak))
    if len(crossings) < 3:
        return Obj(period=None, amplitude=amplitude, peaks=peaks, zeta=None)
    period = div(2 * (crossings[len(crossings) - 1] - crossings[0]), len(crossings) - 1)
    # The first stretch may start mid-swing, so whole peaks begin after the first crossing.
    whole = map_with(peaks[1:], abs)
    zeta = None
    if len(whole) >= 2 and whole[len(whole) - 1] > 0:
        delta = div(math.log(div(whole[0], whole[len(whole) - 1])), len(whole) - 1)
        zeta = delta / math.hypot(math.pi, delta)
    return Obj(period=period, amplitude=amplitude, peaks=whole, zeta=zeta)

def auditPendulumRate(root, opts=undefined):
    """Suspended objects. Without motion it checks that each `suspension` frame agrees with the
    measured body. With `motions` (`{ [id]: (t) => angle }`) or `update(t)`, a pure function that
    poses the scene at time `t`, it samples the swing and checks its period against gravity, that
    it never grows, and that it decays no faster than the frame's damping allows.
    """
    if opts is undefined:
        opts = Obj()
    L = merge(PHYSICAL_LIMITS, opts)
    code = PHYSICAL_VIOLATION_CODES.pendulum
    report = makeReport()
    motions, update, dt = fields(opts, motions=None, update=None, dt=undefined)
    if dt is undefined:
        dt = 1 / 60
    if update:
        update(0)
    hung = [e for e in collectBodies(root) if get(e.obj.userData.nx.anchors, "suspension")]
    periods = Obj()
    swings = Map()

    for e in hung:
        s = e.obj.userData.nx.anchors.suspension
        def fail(subcode, measured=undefined, required=undefined, message=undefined, suggestedFix=undefined, *_, e=e):
            return report.add(code, Obj(subcode=subcode, ids=[e.id], measured=measured, required=required,
                message=f"{text(e.id)} {text(message)}", suggestedFix=merge(Obj(id=e.id), suggestedFix)))
        expected = length(s) if nil(s.equivalentLength) else s.equivalentLength
        if e.physics:
            # The measured body is exact when the object hangs rigid from the pivot.
            pivot = localPoint(e, s)
            real = compoundPendulum(e.physics, pivot, [1, 0, 0])
            if abs(length(s) - length(real)) > max_pair(L.sizeSlack, L.periodTolerance * length(real)) and s.rigid:
                fail("LENGTH", round(length(s)), round(length(real)),
                    f"hangs its centre of mass {text(round(length(real), 3))} m below the pivot, not {text(round(length(s), 3))} m",
                    Obj(action="set_suspension", length=round(length(real)),
                    equivalentLength=round(real.equivalentLength)))
            if s.rigid:
                # Period follows the square root of length, so the length may differ twice as much.
                if abs(div(expected, real.equivalentLength) - 1) > 2 * L.periodTolerance:
                    fail("EQUIVALENT_LENGTH", round(expected), round(real.equivalentLength),
                        "declares a pendulum length its body does not have", Obj(action="set_suspension",
                        length=round(length(real)), equivalentLength=round(real.equivalentLength)))
                expected = real.equivalentLength
        carried = bool(truthy(e.obj.userData.nx.anchors.grips))
        zetaMax = SUSPENSION_DAMPING.hand.hi if carried else L.zetaHung
        if s.zeta > zetaMax:
            fail("DAMPING", round(s.zeta), [0, zetaMax],
                f"loses its swing far too fast for a {"carried" if carried else "hung"} object",
                Obj(action="set_damping", zeta=SUSPENSION_DAMPING.hand.value if carried
                else SUSPENSION_DAMPING.metal.value))
        periods[e.id] = round(pendulumPeriod(expected), 4)
        swings.set(e, Obj(expected=expected, zetaMax=zetaMax, samples=None, fail=fail))

    if motions or update:
        longest = js_max_(0, *values(periods))
        steps = max_pair(2, math.ceil(div(default(opts.duration, 6 * longest), dt)))
        leans = Map([[e, []] for e in hung])
        for i in range(steps + 1):
            if update:
                update(i * dt)
                root.updateMatrixWorld(True)
            for e_2 in hung:
                own = get(motions, e_2.id)
                if own:
                    leans.get(e_2).append([own(i * dt), 0])
                elif update:
                    anchorAxis(e_2.obj.userData.nx.anchors.suspension, "y", _axis)
                    flat = math.hypot(_axis.x, _axis.z)
                    k = math.atan2(flat, _axis.y) / flat if flat > 1e-12 else 0
                    leans.get(e_2).append([_axis.x * k, _axis.z * k])
        for e_2 in hung:
            lean = leans.get(e_2)
            if not len(lean):
                continue
            src = swings.get(e_2)
            expected, zetaMax, fail = src.expected, src.zetaMax, src.fail
            # Project onto the direction of the widest lean, the plane of the swing.
            far = [0, 0]
            for p in lean:
                if math.hypot(*p) > math.hypot(*far):
                    far = p
            n = math.hypot(*far)
            if n < 1e-5:
                continue
            swing = measureSwing([div(p[0] * far[0] + p[1] * far[1], n) for p in lean], dt)
            if swing.period is None:
                fail("NO_SWING", None, round(pendulumPeriod(expected)), "leans but never swings back through rest",
                    Obj(action="set_period", period=round(pendulumPeriod(expected))))
                continue
            # Finite amplitude lengthens the period: 1 + a^2 / 16 with a the mean peak.
            mean = fold(swing.peaks, lambda a, b: a + b, 0) / max_pair(1, length(swing.peaks))
            wanted = pendulumPeriod(expected) * (1 + mean * mean / 16)
            if abs(div(swing.period, wanted) - 1) > L.periodTolerance:
                fail("PERIOD", round(swing.period), round(wanted),
                    f"swings every {text(round(swing.period, 2))} s; gravity gives {text(round(wanted, 2))} s",
                    Obj(action="set_period", period=round(wanted)))
            for i in range(1, length(swing.peaks)):
                if swing.peaks[i] > js_at(swing.peaks, i - 1) * (1 + L.growthTolerance):
                    fail("GROWTH", round(swing.peaks[i]), round(js_at(swing.peaks, i - 1)), "swings wider on its own",
                        Obj(action="set_damping", zeta=SUSPENSION_DAMPING.metal.value))
                    break
            if swing.zeta is not None and swing.zeta > zetaMax * 1.1:
                fail("DECAY", round(swing.zeta), [0, zetaMax], "comes to rest far too soon", Obj(action="set_damping",
                    zeta=SUSPENSION_DAMPING.metal.value))
    return report.finish(Obj(checked=len(hung), sampled=len(hung) if motions or update else 0, periods=periods))

_triangle = THREE.Triangle()
_closest = THREE.Vector3()

# Distance from a local point to the object's surface, in world metres.
def surfaceDistance(e, tris, point):
    best = math.inf
    _point.fromArray(point)
    i = 0
    while i + 8 < length(tris):
        _triangle.a.fromArray(tris, i)
        _triangle.b.fromArray(tris, i + 3)
        _triangle.c.fromArray(tris, i + 6)
        _triangle.closestPointToPoint(_point, _closest)
        d = _closest.distanceToSquared(_point)
        if d < best:
            best = d
        i += 9
    return math.sqrt(best) * js_max_(*e.scale)

# Furniture whose meshes static batching merged with those of other objects.
def mergedOwners(root):
    owners = Set()
    def fn(o, *_):
        if truthy(o.userData.nxSourceOwners) and not o.userData.nxSingleOwner:
            for owner in o.userData.nxSourceOwners:
                owners.add(owner)
    root.traverse(fn)
    return owners

def auditAnchorContract(root, opts=undefined):
    """Contract anchors: the frames an object owes for its family, valid axes and fields, nodes that
    still belong to the object, grips and rests on the real surface, seat height, and door
    handles within reach. Run it before static batching: furniture that shares merged buffers has
    no surface of its own left, and its grips and rests are only counted in `stats.unmeasured`.
    """
    if opts is undefined:
        opts = Obj()
    L = merge(PHYSICAL_LIMITS, opts)
    code = PHYSICAL_VIOLATION_CODES.anchors
    report = makeReport()
    merged = mergedOwners(root)
    checked = 0
    frames = 0
    unmeasured = 0
    for e in collectBodies(root):
        checked += 1
        anchors = e.obj.userData.nx.anchors if truthy(e.obj.userData.nx.anchors) else Obj()
        def fail(subcode, frame=undefined, measured=undefined, required=undefined, message=undefined,
                suggestedFix=undefined):
            return report.add(code, Obj(subcode=subcode, ids=[e.id], frame=frame, measured=measured, required=required,
                message=f"{text(e.id)} {text(message)}", suggestedFix=merge(Obj(id=e.id, frame=frame), suggestedFix)))

        if truthy(e.variant):
            for want in requiredAnchors(e.variant):
                options = split(want, "|")
                if not any((length(anchors[k]) > 0 if isinstance(anchors[k], list) else anchors[k]) for k in options):
                    fail("MISSING_FRAME", want, None, want, f"offers no {join(options, " or ")} frame",
                        Obj(action="add_frame"))

        hasDynamicChild = False
        def fn(c, *_):
            nonlocal hasDynamicChild
            if c != e.obj and (get(c.userData, "nxDynamic") or get(c.userData, "nxDynamicGeometry")):
                hasDynamicChild = True
        e.obj.traverse(fn)
        tris = None
        def reach(point, *_):
            nonlocal tris
            return surfaceDistance(e, tris or (tris := not hasDynamicChild and get(e.prop,
                "tris") or localTriangles(e.obj)), point)
        def fn_2(kind, frame, index):
            nonlocal frames, unmeasured
            frames += 1
            name = f"{text(kind)}[{text(index)}]"
            errors = frameErrors(kind, frame)
            if len(errors):
                fail("BAD_FRAME", name, errors, "valid frame", f"has a malformed {name}: {join(errors, "; ")}",
                    Obj(action="fix_frame"))
                return
            up = frame.node
            while up and up != e.obj:
                up = up.parent
            if not up:
                fail("DETACHED_NODE", name, frame.node.name if truthy(frame.node.name) else frame.node.uuid, e.id,
                    f"holds {name} on a node outside itself", Obj(action="fix_frame"))
                return
            at = localPoint(e, frame)
            surfaceLimit = frame.radius * js_max_(*e.scale) + L.gripSlack if kind == "grips" or kind == "handle" else L.restSlack if kind == "rest" else None
            if surfaceLimit is not None and not e.prop and merged.has(e.obj):
                unmeasured += 1
            elif surfaceLimit is not None:
                gap = reach(at)
                if gap > surfaceLimit:
                    fail("REST_OFF_SURFACE" if kind == "rest" else "GRIP_OFF_SURFACE", name, round(gap),
                        round(surfaceLimit), f"puts {name} {text(round(gap * 1000, 1))} mm from its surface",
                        Obj(action="move_frame", by=round(gap - surfaceLimit)))
            if kind == "seat":
                height = (at[1] - default(get(get(e.physics, "bounds"), "min", 1), 0)) * e.scale[1]
                said = frame.height if nil(got := get(e.variant, "seatY") if nil(got_2 := get(e.furniture,
                    "seatY")) else got_2) else got
                if abs(height - frame.height * e.scale[1]) > L.seatSlack or abs(said - frame.height) > L.seatSlack:
                    fail("SEAT_HEIGHT", name, round(frame.height), round(div(height, e.scale[1])),
                        f"states a seat height of {text(round(frame.height, 3))} m that does not match its seat",
                        Obj(action="fix_frame", height=round(div(height, e.scale[1]))))
            if kind == "handle" and get(e.variant, "family") == "door" and e.variant.eraStart >= L.historicBefore:
                height = (at[1] - default(get(get(e.physics, "bounds"), "min", 1), 0)) * e.scale[1]
                if not inBand(height, L.handleHeight, L.sizeSlack):
                    target = min_pair(L.handleHeight[1], max_pair(L.handleHeight[0], height))
                    fail("HANDLE_HEIGHT", name, round(height), slice_of(L.handleHeight),
                        f"sets {name} at {text(round(height, 3))} m, out of reach", Obj(action="move_frame",
                        to=round(target)))
        eachAnchor(e.obj, fn_2)
    return report.finish(Obj(checked=checked, frames=frames, unmeasured=unmeasured))

def auditPhysicalPlausibility(root, opts=undefined):
    """Runs all six gates and returns one report; `gates` holds each gate's own result."""
    if opts is undefined:
        opts = Obj()
    gates = Obj(dimension=auditDimensionPlausibility(root, opts), mass=auditMassPlausibility(root, opts),
        tipping=auditTippingStability(root, opts), com=auditCenterOfMassContract(root, opts),
        pendulum=auditPendulumRate(root, opts), anchors=auditAnchorContract(root, opts))
    violations = js_flat([g.violations for g in values(gates)])
    counts = assign(Obj(), *[g.counts for g in values(gates)])
    stats = from_entries([[k, g.stats] for k, g in entries(gates)])
    return Obj(ok=len(violations) == 0, violations=violations, counts=counts, stats=stats, gates=gates)

