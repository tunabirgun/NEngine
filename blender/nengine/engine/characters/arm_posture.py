# SPDX-License-Identifier: MIT
# Translated from src/characters/arm_posture.js. Do not edit.
"""NEngine Arm Posture Audit (Pure CPU)

Speed limits and contact checks accept an arm that is solved correctly and still looks wrong: an
elbow drawn in before the trunk while the forearm goes back out ("inside out"), an elbow level
with the shoulder although the hand hangs, an elbow behind the back, or an upper arm winged out.
This gate reads the solved rig in world and ribcage axes and reports those.

Angles describe the upper arm: `abduction` is its angle out of the sagittal plane, `flexion`
forward and up, `extension` back; 0 hangs along the trunk. `across` is how far the elbow lies on
the inner side of its own shoulder and `inside` how deep its centre sits in the trunk, in metres
at 1.768 m. `drawnIn` and `goesOut` measure elbow and wrist along the line through both
shoulders in half shoulder widths; `level` is elbow minus shoulder height along world up,
`raised` wrist minus elbow height along the trunk, and `behind` how far the elbow lies behind the
shoulder along chest axes, all in metres at 1.768 m.
"""
import math
from ..js import (JsTypeError, Obj, RangeError, at, default, div, fields, fixed, freeze_data, from_entries, get,
    includes, max_, merge, min_, nil, same, text, truthy, undefined)
from ..core import three as T
from ..validation.proof import withChecked

DEG = math.pi / 180
# ELBOW_LEVEL measures elbow height along world vertical, so it only applies to an upright trunk:
# forward bends from ~34 deg with arms along the trunk and lying postures exceed 30 deg.
TILT_LIMIT_DEG = 30
COS_TILT_LIMIT = math.cos(TILT_LIMIT_DEG * DEG)

# Limits for quiet everyday use. `across` is no longer in the defaults (a chin touch reaches 7 to
# 14 cm, a page turn 18 cm, sweeping 8 cm), though still measured in `peak` and checked when passed
# in `limits`. Any limit set to `Infinity` switches its rule off.
# deg: hanging or resting upper arm stays within about 45 deg of the trunk
ARM_POSTURE_LIMITS = freeze_data(Obj(abduction=48,
flexion=75,  # deg: quiet everyday forward lift
extension=52,  # deg: shoulder extension ends near 60 deg
inside=0,  # m at 1.768 m: elbow centre outside lumbar/thoracic trunk capsules
drawnIn=0.45,  # half shoulder widths: waist is about 0.8 of the half width, an elbow 0.25 thick
goesOut=0.25,  # half shoulder widths: forearm returning outside the elbow again
level=-0.05,  # m at 1.768 m: judged fault at 0; accepted table poses reach -0.075 for seconds and -0.044 for 0.2 s
raised=0.03,  # m at 1.768 m: hand at the ear or mouth reaches >= 0.16 and is fine
behind=0.24,  # m at 1.768 m: matches TALK_LIMITS.elbowBehind; smoothing a shirt reaches 0.23
seconds=0.25,  # s: duration ELBOW_LEVEL and ELBOW_BEHIND must hold to count as a fault
))

MEASURES = freeze_data(["across", "abduction", "flexion", "extension", "inside", "drawnIn", "goesOut", "level",
    "raised", "behind"])
SINGLE_MEASURES = freeze_data(["abduction", "flexion", "extension", "inside"])

_q = T.Quaternion()
_s = T.Vector3()
_e = T.Vector3()
_w = T.Vector3()
_p = T.Vector3()
_a = T.Vector3()
_b = T.Vector3()
_sc = T.Vector3()

def px(p, *_):
    return p[0] if isinstance(p, list) else get(p, "x")

def py(p, *_):
    return p[1] if isinstance(p, list) else get(p, "y")

def pz(p):
    return p[2] if isinstance(p, list) else get(p, "z")

def depthInCapsule(p, a, b, r):
    _b.sub(a)
    t = min_(1, max_(0, div(_p.copy(p).sub(a).dot(_b), _b.lengthSq())))
    return r - _p.copy(p).sub(a).addScaledVector(_b, -t).length()

def worldScaleOf(figure):
    figure.root.getWorldScale(_sc)
    ax = abs(_sc.x)
    ay = abs(_sc.y)
    az = abs(_sc.z)
    maxS = max_(ax, ay, az)
    if not maxS > 1e-12 or max_(abs(ax - ay), abs(ay - az), abs(ax - az)) > 1e-6 * maxS:
        raise RangeError(f"readArmPosture: the figure needs a parent scaled evenly, got ({fixed(_sc.x, 4)}, {fixed(_sc.y, 4)}, {fixed(_sc.z, 4)})")
    return figure.dims.scale if abs(ax - 1) < 1e-12 else figure.dims.scale * ax

def isTrunkTilted(figure):
    figure.thoracic.getWorldQuaternion(_q)
    # Y-component of thoracic +Y rotated into world space equals cos(tilt from world vertical).
    return 1 - 2 * (_q.x * _q.x + _q.z * _q.z) < COS_TILT_LIMIT

def elbowLine(shoulder, other, elbow, wrist, out=undefined):
    """Projects `elbow` and `wrist` onto the 3D line through `shoulder` and `other`, in half shoulder
    widths: `drawnIn` is 0 at the own shoulder and 1 at the midline; `goesOut` is how far the wrist
    lies outside the elbow again (negative when the hand reaches further in). Matches the horizontal
    projection identically when both shoulders are level and stays valid when lying on a side.
    Accepts `{ x, y, z }` vectors or `[x, y, z]` arrays.
    """
    if out is undefined:
        out = Obj()
    sx = px(shoulder)
    sy = py(shoulder)
    sz = pz(shoulder)
    ox = px(other)
    oy = py(other)
    oz = pz(other)
    ax = (sx - ox) * 0.5
    ay = (sy - oy) * 0.5
    az = (sz - oz) * 0.5
    a2 = ax * ax + ay * ay + az * az
    if not a2 > 1e-12:
        out.drawnIn = 0
        out.goesOut = 0
        return out
    mx = (sx + ox) * 0.5
    my = (sy + oy) * 0.5
    mz = (sz + oz) * 0.5
    eLine = div((px(elbow) - mx) * ax + (py(elbow) - my) * ay + (pz(elbow) - mz) * az, a2)
    wLine = div((px(wrist) - mx) * ax + (py(wrist) - my) * ay + (pz(wrist) - mz) * az, a2)
    out.drawnIn = 1 - eLine
    out.goesOut = wLine - eLine
    return out

def readArmPosture(figure, hand, out=undefined):
    """Upper-arm measures of one side (0 right, 1 left) of the pose the figure now holds."""
    if out is undefined:
        out = Obj()
    if hand != 0 and hand != 1:
        raise RangeError(f"Expected hand index 0 (right) or 1 (left), got {text(hand)}")
    figure.root.updateWorldMatrix(True, True)
    s = worldScaleOf(figure)
    side = 1 if hand else -1
    arm = figure.arms[hand]
    toRibs = figure.thoracic.getWorldQuaternion(_q).invert()
    arm.start.getWorldPosition(_s)
    arm.joint.getWorldPosition(_e)
    arm.end.getWorldPosition(_w)
    level = div(_e.y - _s.y, s)
    raised = _w.sub(_e).applyQuaternion(toRibs).divideScalar(s).y
    inside = -math.inf
    for bone, y0, y1, r in [[figure.lumbar, -0.01, 0.18, 0.106], [figure.thoracic, 0.04, 0.24, 0.122]]:
        bone.localToWorld(_a.set(0, y0, 0))
        bone.localToWorld(_b.set(0, y1, 0))
        inside = max_(inside, div(depthInCapsule(_e, _a, _b, r * s), s))
    v = _e.sub(_s).applyQuaternion(toRibs).divideScalar(s)
    # Three.js Matrix4.decompose() absorbs negative determinant into scale.x, flipping local X in toRibs.
    if figure.thoracic.matrixWorld.determinant() < 0:
        v.x = -v.x
    outward = v.x * side
    out.across = max_(0, -outward)
    out.abduction = max_(0, math.asin(min_(1, div(outward, v.length()))) / DEG)
    out.flexion = max_(0, math.atan2(v.z, -float(v.y)) / DEG)
    out.extension = max_(0, math.atan2(-float(v.z), -float(v.y)) / DEG)
    out.inside = inside
    h = figure.state.hands
    elbowLine(h[hand].shoulder, at(h, 1 - hand).shoulder, h[hand].elbow, h[hand].wrist, out)
    out.level = level
    out.raised = raised
    out.behind = -v.z
    return out

def singleMessage(side, key, measured, limit, frame):
    if key == "inside":
        return f"{text(side)} elbow sits {fixed(measured * 100, 1)} cm inside the trunk at frame {text(frame)}"
    if key == "across":
        return f"{text(side)} elbow lies {fixed(measured * 100, 1)} cm across its shoulder at frame {text(frame)}"
    return f"{text(side)} upper arm {text(key)} reaches {fixed(measured, 1)} deg (limit {text(limit)} deg) at frame {text(frame)}"

def stepRun(open, active, frame, value, aux, flush):
    if active:
        if not open:
            return Obj(start=frame, end=frame, worst=value, aux=aux)
        open.end = frame
        if value > open.worst:
            open.worst = value
            open.aux = aux
        return open
    if open:
        flush(open)
    return None

def auditArmPosture(figure, evalFrame, start, end, opts=undefined):
    """Audits the arms over frames `[start, end]`. `evalFrame(frame)` returns the figure pose or applies
    it. `hands` picks the arms, `limits` overrides single limits for a task, `step` defaults to 1,
    and `fps` (default 60) converts `limits.seconds` for duration rules. Returns
    `{ ok, violations, warnings, peak, checked }` through `withChecked()`.
    """
    hands, limits, step, fps = fields(opts, hands=[0, 1], limits=Obj(), step=1, fps=60)
    if not end >= start or not step > 0 or not fps > 0:
        raise RangeError("Expected end >= start, a positive step and a positive fps")
    if not isinstance(hands, list):
        raise JsTypeError("Expected hands to be an array of arm indices (0 or 1)")
    sideList = []
    for h in hands:
        if h != 0 and h != 1:
            raise RangeError(f"Expected hand index 0 (right) or 1 (left), got {text(h)}")
        if not includes(sideList, h):
            sideList.append(h)
    L = merge(ARM_POSTURE_LIMITS, limits)
    figName = figure.name if truthy(figure.name) else "figure"
    now = Obj()
    violations = []
    warnings = []
    peak = [from_entries([[k, Obj(value=-math.inf, frame=None)] for k in MEASURES]) for _ in [0, 1]]
    runs = [Obj(insideOut=None, level=None, behind=None) for _ in [0, 1]]
    minSpan = L.seconds * fps - 1e-9
    def longEnough(run):
        return (L.seconds <= 0 or run.end > run.start) and run.end - run.start + 1 >= minSpan
    levelEnabled = L.level != math.inf and L.raised != math.inf and L.raised != -math.inf and L.seconds != math.inf

    def push(code=undefined, h=undefined, frame=undefined, until=undefined, measured=undefined, limit=undefined,
            message=undefined, *_):
        side = "left" if h else "right"
        violations.append(Obj(code=code, id=f"{text(figName)}.{side}", side=side, figure=figName, frame=frame,
            until=until, measured=measured, limit=limit, required=limit, message=message))
    def flushInsideOut(h):
        def fn(run, *_):
            side = "left" if h else "right"
            when = f"from frame {text(run.start)} to {text(run.end)}" if run.end > run.start else f"at frame {text(run.start)}"
            push("ELBOW_INSIDE_OUT", h, run.start, run.end, run.worst, L.drawnIn,
                f"{side} elbow drawn inside its shoulder ({fixed(run.worst, 2)}) while forearm goes out ({fixed(run.aux, 2)}) {when}")
        return fn
    def flushLevel(h):
        def fn(run, *_):
            if not longEnough(run):
                return
            side = "left" if h else "right"
            heightText = f"{fixed(run.worst * 100, 1)} cm above the shoulder" if run.worst >= 0 else f"{fixed(-run.worst * 100, 1)} cm below the shoulder"
            push("ELBOW_LEVEL", h, run.start, run.end, run.worst, L.level,
                f"{side} elbow stays {heightText} with hand hanging (raised {fixed(run.aux * 100, 1)} cm) from frame {text(run.start)} to {text(run.end)}")
        return fn
    def flushBehind(h):
        def fn(run, *_):
            if not longEnough(run):
                return
            side = "left" if h else "right"
            push("ELBOW_BEHIND", h, run.start, run.end, run.worst, L.behind,
                f"{side} elbow stays {fixed(run.worst * 100, 1)} cm behind the shoulder from frame {text(run.start)} to {text(run.end)}")
        return fn

    frames = 0
    skipRun = None
    def flushSkip():
        nonlocal skipRun
        if not skipRun:
            return
        span = f"frame {text(skipRun.start)}" if same(skipRun.start,
            skipRun.end) else f"frames {text(skipRun.start)} to {text(skipRun.end)}"
        warnings.append(Obj(code="ELBOW_LEVEL_SKIPPED", id=figName, frame=skipRun.start, until=skipRun.end,
            measured=skipRun.count, required=0,
            message=f"ELBOW_LEVEL skipped on {text(skipRun.count)} arm-frame{"" if skipRun.count == 1 else "s"} with trunk tilted more than {TILT_LIMIT_DEG} deg ({span})"))
        skipRun = None
    f = start
    while f <= end:
        frames += 1
        result = evalFrame(f)
        pose = default(get(result, "pose"), result)
        if get(pose, "root") and get(pose, "hands"):
            figure.applyPose(pose)
        tilted = False
        if len(sideList) > 0:
            figure.root.updateWorldMatrix(True, True)
            tilted = isTrunkTilted(figure)
            if tilted and levelEnabled:
                if not skipRun:
                    skipRun = Obj(start=f, end=f, count=len(sideList))
                else:
                    skipRun.end = f
                    skipRun.count += len(sideList)
            else:
                flushSkip()
        for h in sideList:
            readArmPosture(figure, h, now)
            for k in MEASURES:
                if now[k] > peak[h][k].value:
                    peak[h][k] = Obj(value=now[k], frame=f)
            r = runs[h]
            r.insideOut = stepRun(r.insideOut, now.drawnIn > L.drawnIn and now.goesOut > L.goesOut, f, now.drawnIn,
                now.goesOut, flushInsideOut(h))
            levelActive = not tilted and levelEnabled and now.level > L.level and now.raised < L.raised
            r.level = stepRun(r.level, levelActive, f, now.level, now.raised, flushLevel(h))
            r.behind = stepRun(r.behind, now.behind > L.behind, f, now.behind, 0, flushBehind(h))
        f += step
    for h in sideList:
        r = runs[h]
        if r.insideOut:
            flushInsideOut(h)(r.insideOut)
        if r.level:
            flushLevel(h)(r.level)
        if r.behind:
            flushBehind(h)(r.behind)
    flushSkip()

    singles = ["across", *SINGLE_MEASURES] if not nil(L.across) else SINGLE_MEASURES
    for h in sideList:
        for k in singles:
            if peak[h][k].value > L[k]:
                side = "left" if h else "right"
                push(f"ELBOW_{k.upper()}", h, peak[h][k].frame, peak[h][k].frame, peak[h][k].value, L[k],
                    singleMessage(side, k, peak[h][k].value, L[k], peak[h][k].frame))
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, warnings=warnings, peak=peak),
        Obj(frames=frames, arms=len(sideList)), Obj(name="auditArmPosture"))

