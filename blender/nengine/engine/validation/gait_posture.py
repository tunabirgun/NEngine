# SPDX-License-Identifier: MIT
# Translated from src/validation/gait_posture.js. Do not edit.
"""NEngine Gait Posture Audit (Pure CPU)

Judges level walking from the solved rig: knee flexion by gait phase, pelvis height and vertical
excursion, trunk lean, heel rise, toe-off timing, sole height and slip. A walk can satisfy every
speed limit of `auditMotionEnvelope` and still look like a crouch; this gate catches that.

Contact comes from the height of the heel, ball and toe-tip landmarks, not from pose flags. Gait
phases run from one contact of a foot to its next. Only strides near cruising speed are judged.
"""
import math
from ..js import (Obj, RangeError, Regex, assign, at, default, div, fields, fold, for_each, freeze_data, get, iround,
    keys, map_with, max_ as js_max_, max_pair, min_ as js_min_, min_pair, nil, replace, slice_of, some, text, truthy,
    undefined)
from ..core.three import THREE
from .proof import withChecked

DEG = math.pi / 180

def range_(min_, max_, unit=undefined, basis=undefined):
    return freeze_data(Obj(min=min_, max=max_, unit=unit, basis=basis))
PERRY = "Perry & Burnfield (2010), Gait Analysis: Normal and Pathological Function"

# Accepted ranges. Reference knee values are 5, 20, 5, 40 and 60 deg; the ranges add about two
# standard deviations of normal variation and the 7 deg extension limit of the rig.
GAIT_LIMITS = freeze_data(Obj(kneeContact=range_(0, 20, "deg", f"{PERRY}: 5 deg at initial contact"),
    kneeLoading=range_(9, 30, "deg", f"{PERRY}: peak near 20 deg in loading response"), kneeTerminal=range_(0, 17,
    "deg", f"{PERRY}: 5 deg in terminal stance"), kneeToeOff=range_(20, 50, "deg",
    f"{PERRY}: 40 deg at the end of pre-swing"), kneeSwing=range_(50, 75, "deg", f"{PERRY}: 60 deg in initial swing"),
    heelOff=range_(25, 56, "% cycle", f"{PERRY}: terminal stance, 31 to 50%"), toeOff=range_(54, 68, "% cycle",
    f"{PERRY}: 62%"), pelvisHeight=range_(0.96, 1.01, "of standing", "hip height over the standing hip height"),
    pelvisExcursion=range_(0.6, 1.45, "of expected",
    "Orendurff et al. (2004), The effect of walking speed on center of mass displacement"), trunkLean=range_(0, 10,
    "deg forward", f"{PERRY}: erect trunk"), slip=range_(0, 2, "mm per frame", "planted landmarks stay fixed"),
    soleDepth=range_(0, 2, "mm", "shoe below the ground")))

def expectedExcursion(speed, scale=undefined):
    """Expected vertical pelvis excursion (m) at a speed (m/s) for a figure scale (1 = 1.77 m)."""
    if scale is undefined:
        scale = 1
    return scale * (0.0274 + 0.0232 * (min_pair(1.8, max_pair(0.5, div(speed, math.sqrt(scale)))) - 0.7))

_a = THREE.Vector3()
_b = THREE.Vector3()
_c = THREE.Vector3()
TOUCH = 0.003

def readShoe(figure, i, out, *_):
    """Rig landmarks of one shoe: heel, ball and toe tip on the sole, in world space."""
    leg = figure.legs[i]
    ankle = div(figure.dims.ankle, figure.dims.scale)
    out[0].set(0, -ankle, -0.055).applyMatrix4(leg.end.matrixWorld)
    out[1].set(0, -ankle, 0.118).applyMatrix4(leg.end.matrixWorld)
    out[2].set(0, 0, 0.073).applyMatrix4(leg.toePivot.matrixWorld)
    return out

def kneeFlexion(leg):
    leg.start.getWorldPosition(_a)
    leg.joint.getWorldPosition(_b)
    leg.end.getWorldPosition(_c)
    return _b.clone().sub(_a).angleTo(_c.sub(_b)) / DEG

def mean(list_, *_):
    return div(fold(list_, lambda a, b: a + b, 0), len(list_))

def auditGaitPosture(figure=undefined, evalFrame=undefined, start=undefined, end=undefined, opts=undefined):
    """Audits level walking over frames `[start, end]`. `evalFrame(frame)` returns the figure pose or
    applies it. Returns `{ ok, violations, metrics, strides }`; `metrics` holds the mean per channel
    over all judged strides and `measured` in a violation the worst value.
    """
    fps, limits = fields(opts, fps=60, limits=GAIT_LIMITS)
    if not end > start or not fps > 0:
        raise RangeError("Expected end > start and a positive frame rate")
    step = fps / 120
    rows = []
    violations = []
    def report(code=undefined, channel=undefined, measured=undefined, frame=undefined, foot=undefined,
            suggestedFix=undefined):
        row = at(limits, channel)
        violations.append(Obj(code=code, channel=channel, figure=figure.name if truthy(figure.name) else "figure",
            foot=foot, frame=frame, measured=measured, min=default(get(row, "min"), None), max=default(get(row, "max"),
            None), unit=default(get(row, "unit"), ""), suggestedFix=suggestedFix))
    marks = [[THREE.Vector3() for _ in [0, 1, 2]] for _ in [0, 1]]
    count = math.floor(div(end - start, step) + 1e-9)
    for k in range(count + 1):
        frame = start + k * step
        result = evalFrame(frame)
        pose = default(get(result, "pose"), result)
        if get(pose, "root") and get(pose, "hands"):
            figure.applyPose(pose)
        figure.root.updateWorldMatrix(True, True)
        live = get(figure.pose, "root") or pose.root
        ground = figure.root.getWorldPosition(_a).y
        hips = figure.hips.getWorldPosition(THREE.Vector3())
        shoulders = _b.set(0, 0, 0)
        for arm in figure.arms:
            shoulders.add(arm.start.getWorldPosition(_c).clone().multiplyScalar(0.5))
        yaw = live.yaw or 0
        lean = math.atan2((shoulders.x - hips.x) * math.sin(yaw) + (shoulders.z - hips.z) * math.cos(yaw),
            shoulders.y - hips.y) / DEG
        def fn(i):
            points = [[p.x, p.y - ground, p.z] for p in readShoe(figure, i, marks[i])]
            return Obj(points=points, on=[p[1] < TOUCH for p in points], knee=kneeFlexion(figure.legs[i]))
        feet = [fn(v) for v in [0, 1]]
        rows.append(Obj(frame=frame, x=hips.x, y=hips.y - ground, z=hips.z, lean=lean, feet=feet))

    def fn_2(r, k):
        p = at(rows, max_pair(0, k - 6))
        q = at(rows, min_pair(len(rows) - 1, k + 6))
        return math.hypot(q.x - p.x, q.z - p.z) * fps / max_pair(1e-9, q.frame - p.frame)
    speeds = map_with(rows, fn_2)
    cruise = js_max_(*speeds)
    depth = Obj(value=0, frame=None, foot=None)
    slip = Obj(value=0, frame=None, foot=None)
    for k_2, r in enumerate(rows):
        def fn_3(foot, i):
            for m in range(3):
                low = -foot.points[m][1] * 1e3
                if low > depth.value:
                    assign(depth, Obj(value=low, frame=r.frame, foot=i))
                # A landmark counts as planted once it has stayed down for 1/30 s on either side of the frame.
                held = all(get(at(rows, k_2 + j), "feet", i, "on", m) for j in [-4, -3, -2, -1, 0, 1, 2])
                if not held:
                    continue
                last = at(rows, k_2 - 2).feet[i]
                slid = math.hypot(foot.points[m][0] - last.points[m][0], foot.points[m][2] - last.points[m][2]) * 1e3
                if slid > slip.value:
                    assign(slip, Obj(value=slid, frame=r.frame, foot=i))
        for_each(r.feet, fn_3)

    strides = []
    for i in range(2):
        touches = []
        for k in range(1, len(rows)):
            if some(rows[k].feet[i].on, truthy) and not some(at(rows, k - 1).feet[i].on, truthy):
                touches.append(k)
        q = 0
        while q + 1 < len(touches):
            a = touches[q]
            b = at(touches, q + 1)
            n = b - a
            if n < 24 or js_min_(*slice_of(speeds, a, b)) < 0.8 * cruise:
                q += 1
                continue
            def part(u, v, *_):
                return slice_of(rows, a + iround(u * n), a + iround(v * n) + 1)
            def knees(u, v):
                return [r.feet[i].knee for r in part(u, v)]
            off = a
            while off < b and some(rows[off + 1].feet[i].on, truthy):
                off += 1
            heel = None
            k = a + iround(0.15 * n)
            while k <= off:
                if rows[k].feet[i].points[0][1] > 0.01:
                    heel = k
                    break
                k += 1
            speed = mean(slice_of(speeds, a, b))
            heights = [r.y for r in slice_of(rows, a, b)]
            leans = [r.lean for r in slice_of(rows, a, b)]
            strides.append(Obj(foot=i, frame=rows[a].frame, speed=speed, values=Obj(kneeContact=rows[a].feet[i].knee,
                kneeLoading=js_max_(*knees(0.03, 0.22)), kneeTerminal=js_min_(*knees(0.25, 0.5)),
                kneeToeOff=rows[off].feet[i].knee, kneeSwing=js_max_(*knees(0.62, 0.95)),
                heelOff=None if nil(heel) else div(100 * (heel - a), n), toeOff=div(100 * (off - a), n),
                pelvisHeight=div(mean(heights), figure.dims.hipStand), pelvisExcursion=div(js_max_(*heights)
                - js_min_(*heights), expectedExcursion(speed, figure.dims.scale)), trunkLean=js_min_(*leans)
                if js_min_(*leans) < limits.trunkLean.min else js_max_(*leans))))
            q += 1

    FIX = Obj(kneeContact="Place the foothold where the nearly straight leg lands",
        kneeLoading="Keep the pelvis on its own path; the knee yields about 20 deg after contact",
        kneeTerminal="Raise the trailing heel instead of lowering the pelvis",
        kneeToeOff="Time the heel rise so the knee unlocks before lift-off",
        kneeSwing="Flex the swing knee to about 60 deg",
        heelOff="Roll the trailing foot over the ball in terminal stance", toeOff="Keep stance near 62% of the cycle",
        pelvisHeight="Carry the pelvis at standing height",
        pelvisExcursion="Let the pelvis rise over mid-stance and fall in double support",
        trunkLean="Keep the trunk upright with a slight forward lean")
    metrics = Obj()
    if not len(strides):
        violations.append(Obj(code="ZERO_GAIT_COVERAGE", channel=None, figure=figure.name if truthy(figure.name)
            else "figure", foot=None, frame=None, measured=0, min=1, max=None, unit="strides",
            suggestedFix="Audit at least one full stride at cruising speed"))
    for channel in keys(FIX):
        row = at(limits, channel)
        worst = None
        values = []
        for stride in strides:
            value = at(stride.values, channel)
            if nil(value):
                worst = Obj(excess=math.inf, value=None, stride=stride)
                continue
            values.append(value)
            excess = max_pair(row.min - value, value - row.max)
            if excess > 0 and (not worst or excess > worst.excess):
                worst = Obj(excess=excess, value=value, stride=stride)
        metrics[channel] = mean(values) if len(values) else None
        if worst:
            code = "NO_HEEL_RISE" if nil(worst.value) else f"GAIT_{(replace(channel, Regex("[A-Z]", "g"), lambda c: f"_{text(c)}").upper())}"
            report(code, channel, worst.value, worst.stride.frame, worst.stride.foot, at(FIX, channel))
    metrics.speed = mean([s.speed for s in strides]) if len(strides) else None
    metrics.slip = slip.value
    metrics.soleDepth = depth.value
    if slip.value > limits.slip.max:
        report("GAIT_SLIP", "slip", slip.value, slip.frame, slip.foot, "Pin the landmark that touches the ground")
    if depth.value > limits.soleDepth.max:
        report("GAIT_SOLE_DEPTH", "soleDepth", depth.value, depth.frame, depth.foot,
            "Raise the shoe or its pivot above the ground")
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, metrics=metrics, strides=strides),
        Obj(strides=len(strides)), Obj(name="auditGaitPosture"))

