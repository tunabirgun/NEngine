# SPDX-License-Identifier: MIT
# Translated from src/validation/landings.js. Do not edit.
"""NEngine Footfall Landings Reader

Reads real foot contacts from the solved shoes (`figure.state.feet` and shoe ball) together with
`figure.pose.feet` across any frame-pure timeline (walks, stairs, work, turns on the spot).
A foot is grounded when `foot.planted || foot.rocker === 1 || foot.rocker === 4` and the solved
sole reaches within 3 cm of the commanded ground height. `way` is the horizontal path of the
shoe's ball; feet that never leave their support (lift under 1 mm) and weight shifts below
`least` (default 0.04 m) are ignored. Leaves the scene posed at the last evaluated frame.
"""
import math
from ..js import (Float64Array, Int32Array, JsTypeError, Map, Obj, RangeError, Set, Uint8Array, at, div,
    entries as js_entries, fields, fill, freeze_data, get, has_own, index_of, irange, iround, is_finite, is_object,
    length, max_pair, merge, min_, nil, rem, sort, text, truthy, undefined)
from ..core.three import THREE
from ..characters.figures import RIG
from .proof import withChecked

# Max height of the solved sole above the commanded ground to count as touching (3 cm: adult
# bar-stool mount reaches 2.2 cm, whereas an unreached child floor hangs 18-21 cm in the air).
AIR_GAP_MAX = 0.03
# Min vertical clearance (1 mm) for a foot to have left its support (drops flat rung swivels).
MIN_LIFT_CLEARANCE = 0.001
# Lookback window (50 ms) for downward sole speed at contact, separating calm steps from stamps.
SPEED_WINDOW_S = 0.05

_mStage = THREE.Matrix4()
_mEnd = THREE.Matrix4()
_ballPt = THREE.Vector3()
_shoeOut = Obj(bx=0, bz=0, soleY=0, cx=0, cz=0, airGap=0)

def isFigure(obj):
    return bool(obj and is_object(obj) and (callable(get(obj, "applyPose")) or isinstance(get(get(obj, "pose"), "feet"),
        list) or isinstance(get(obj, "legs"), list)))

def isPose(obj):
    return bool(obj and is_object(obj) and truthy(obj.root) and isinstance(obj.feet, list))

def normalizeFigures(figures, *_):
    if nil(figures) or not is_object(figures):
        raise JsTypeError("readLandings: expected a figure, an array of figures, or a { name: figure } map")
    if isFigure(figures):
        return [Obj(who=get(figures, "name") if truthy(get(figures, "name")) else "figure", figure=figures)]
    seenFigures = Set()
    seenNames = Map()
    entries = []
    if isinstance(figures, list):
        for idx in range(len(figures)):
            figure = figures[idx]
            if not isFigure(figure):
                raise JsTypeError(f"readLandings: invalid figure at index {idx}")
            if seenFigures.has(figure):
                continue
            who = figure.name if truthy(figure.name) else "figure" if len(figures) == 1 else f"figure_{idx}"
            if seenNames.has(who):
                raise RangeError(f"readLandings: two different figures share the name \"{text(who)}\"; give them distinct names or pass a {{ name: figure }} map")
            seenFigures.add(figure)
            seenNames.set(who, figure)
            entries.append(Obj(who=who, figure=figure))
        return entries
    for who, figure in js_entries(figures):
        if not isFigure(figure):
            raise JsTypeError(f"readLandings: invalid figure \"{text(who)}\"")
        if seenFigures.has(figure):
            continue
        seenFigures.add(figure)
        entries.append(Obj(who=who, figure=figure))
    return entries

def applyPoseSafe(figure, pose):
    if not callable(get(figure, "applyPose")):
        return
    if not truthy(pose.hands) and callable(get(figure, "restPose")):
        figure.applyPose(merge(figure.restPose(pose.root), pose))
    else:
        figure.applyPose(pose)

def unwrapPose(val):
    if isPose(val):
        return val
    if val and is_object(val) and isPose(val.pose):
        return val.pose
    return None

def applyEvalResult(entries, result, poseCalls):
    if not truthy(result) or not is_object(result):
        return
    if isinstance(result, list):
        for k in range(len(entries)):
            if poseCalls[k] > 0:
                continue
            pose = unwrapPose(result[k])
            if pose:
                applyPoseSafe(entries[k].figure, pose)
        return
    if len(entries) == 1:
        if poseCalls[0] > 0:
            return
        byKey = unwrapPose(result[entries[0].who]) if has_own(result, entries[0].who) else None
        pose = unwrapPose(result) if nil(byKey) else byKey
        if pose:
            applyPoseSafe(entries[0].figure, pose)
        return
    for k in range(len(entries)):
        if poseCalls[k] > 0 or not has_own(result, entries[k].who):
            continue
        pose = unwrapPose(result[entries[k].who])
        if pose:
            applyPoseSafe(entries[k].figure, pose)

def restFigures(entries, work):
    """Rests continuous cloth on all given figures during bulk posing and drapes once at the end."""
    run = work
    i = length(entries) - 1
    while i >= 0:
        rest = get(entries[i].figure.garments, "rest")
        if callable(rest):
            next_ = run
            run = lambda *_, rest=rest, next_=next_: rest(next_)
        i -= 1
    return run()

def readShoe(figure, i, foot, out=undefined):
    """Reads stage-space shoe ball, sole height, landing contact, and IK air gap for one foot."""
    leg = get(figure.legs, i)
    st = get(get(figure.state, "feet"), i)
    if get(leg, "end") and st and truthy(figure.root) and truthy(figure.body):
        _mStage.multiplyMatrices(figure.root.matrix, figure.body.matrix)
        _mEnd.multiplyMatrices(_mStage, leg.end.matrix)
        _ballPt.set(0, -RIG.ankleY, RIG.ball).applyMatrix4(_mEnd)
        out.bx = _ballPt.x
        out.bz = _ballPt.z
        out.soleY = st.soleY
        out.cx = st.contact.x
        out.cz = st.contact.z
        out.airGap = st.soleY - foot.pos[1]
        return
    out.bx = foot.pos[0]
    out.bz = foot.pos[2]
    out.soleY = foot.pos[1]
    out.cx = foot.pos[0]
    out.cz = foot.pos[2]
    out.airGap = 0

def isGrounded(foot, airGap):
    return (bool(foot.planted) or foot.rocker == 1 or foot.rocker == 4) and airGap <= AIR_GAP_MAX

def scanTrack(opts, opts_2, out):
    """Scans one foot's recorded samples for air-to-ground transitions. For loops, starts at the first
    grounded frame and wraps once around so a foot airborne across the join keeps its true takeoff
    and peak height and lands once. Without loop, an airborne start at frame 0 marks its first
    landing `partial: true`.
    """
    who, foot, xs, zs, soleYs, cx, cz, down = opts.who, opts.foot, opts.xs, opts.zs, opts.soleYs, opts.cx, opts.cz, opts.down
    start, count, fps, loop, least = opts_2.start, opts_2.count, opts_2.fps, opts_2.loop, opts_2.least
    offset = 0
    steps = count - 1
    if loop:
        offset = index_of(down, 1)
        if offset == -1:
            return
        steps = count
    speedWin = max_pair(1, iround(SPEED_WINDOW_S * fps))
    wasDown = at(down, offset) == 1
    startedInAir = not loop and not wasDown
    airFrames = 0 if wasDown else 1
    prevX = xs[offset]
    prevZ = zs[offset]
    path = 0
    fromSoleY = soleYs[offset]
    highSole = soleYs[offset]

    for step in irange(1, steps, last=True):
        idx = rem(offset + step, count)
        d = at(down, idx) == 1
        x = xs[idx]
        z = zs[idx]
        y = soleYs[idx]
        if not d or not wasDown:
            path += math.hypot(x - prevX, z - prevZ)
        if d and not wasDown:
            lift = max_pair(0, highSole - y)
            cleared = max_pair(lift, highSole - fromSoleY)
            if cleared >= MIN_LIFT_CLEARANCE and max_pair(path, lift) >= least:
                back = min_(speedWin, airFrames, count - 1) if loop else min_(speedWin, airFrames, idx)
                prevIdx = rem(idx - back + count, count) if loop else idx - back
                speed = max_pair(0, div(soleYs[prevIdx] - y, div(back, fps))) if back > 0 else 0
                frame = start + idx
                rec = Obj(who=who, foot=foot, t=div(frame, fps), frame=frame, position=freeze_data([cx[idx], y,
                    cz[idx]]), way=path, lift=lift, speed=speed)
                if startedInAir:
                    rec.partial = True
                out.append(freeze_data(rec))
            startedInAir = False
        if d:
            path = 0
            fromSoleY = y
            highSole = y
            airFrames = 0
            startedInAir = False
        else:
            airFrames += 1
            if y > highSole:
                highSole = y
        prevX = x
        prevZ = z
        wasDown = d

def readLandings(figures=undefined, evalFrame=undefined, opts=undefined):
    """Poses every frame in order and lists every foot landing in order of time. Leaves the scene
    standing at the last evaluated frame afterwards.

      figures    a figure, an array of figures, or `{ name: figure }` (duplicate references count
                 once; two different figures sharing one name throw a RangeError)
      evalFrame  `(frame) => pose | poses | void`, posing the figures at `frame`
      start      first frame (default 0)
      end        last frame (inclusive when `loop` is false; exclusive period end when `loop` is true)
      fps        frame rate (default 60)
      loop       when true, a foot still in the air at the end lands after the join, once
      least      minimum `max(way, lift)` in metres to count as a step (default 0.04)

    Returns `{ ok, violations, landings, checked: { figures, frames, landings } }` through
    `withChecked` for figures and frames; zero landings passes for standing figures. Each landing
    records `{ who, foot, t, frame, position, way, lift, speed }`, where `speed` is the downward
    sole speed in m/s over the last 0.05 s before contact. A foot already in the air at `start`
    without `loop` marks its first landing `partial: true` with `way` measured from `start`.
    """
    start, end, fps, loop, least = fields(opts, start=0, end=undefined, fps=60, loop=False, least=0.04)
    entries = normalizeFigures(figures)
    if not callable(evalFrame):
        raise JsTypeError("readLandings: expected an evalFrame function")
    if not is_finite(start) or not is_finite(end) or not end > start:
        raise RangeError("readLandings: expected finite start and end with end > start")
    if not is_finite(fps) or not fps > 0:
        raise RangeError(f"readLandings: expected a positive frame rate (got {text(fps)})")
    if not is_finite(least) or least < 0:
        raise RangeError(f"readLandings: least must be a non-negative finite number (got {text(least)})")

    count = math.floor(end - start + 1e-9) + (0 if loop else 1)
    if count < 1:
        raise RangeError("readLandings: frame range must cover at least one frame")

    if not len(entries):
        empty = withChecked(Obj(ok=True, violations=[], landings=[]), Obj(figures=0, frames=0),
            Obj(name="readLandings"))
        return merge(empty, checked=freeze_data(merge(empty.checked, landings=0)))

    # Flat typed buffers per figure and foot keep the posing loop allocation-free.
    tracks = [[Obj(who=it.who, foot=foot, xs=Float64Array(count), zs=Float64Array(count), soleYs=Float64Array(count),
        cx=Float64Array(count), cz=Float64Array(count), down=Uint8Array(count)) for foot in [0, 1]] for it in entries]

    # Wrap applyPose temporarily to count calls inside evalFrame so each frame poses every figure
    # exactly once, even when evalFrame returns an already-applied pose or a reused pose buffer.
    origApply = [e.figure.applyPose for e in entries]
    poseCalls = Int32Array(len(entries))
    for i in range(len(entries)):
        fn = origApply[i]
        if callable(fn):
            def countApplyPose_2(pose, *_, i=i, fn=fn):
                poseCalls[i] += 1
                return fn(pose)
            entries[i].figure.applyPose = countApplyPose_2

    try:
        def fn_2(*_):
            for k in range(count):
                frame = start + k
                fill(poseCalls, 0)
                applyEvalResult(entries, evalFrame(frame), poseCalls)
                for fi in range(len(entries)):
                    entry = entries[fi]
                    feet = get(entry.figure.pose, "feet")
                    if not isinstance(feet, list) or len(feet) < 2:
                        raise RangeError(f"readLandings: \"{text(entry.who)}\" has no pose.feet at frame {text(frame)}")
                    for i in range(2):
                        ft = at(feet, i)
                        pos = get(ft, "pos")
                        if not isinstance(pos,
                                list) or len(pos) < 3 or not is_finite(pos[0]) or not is_finite(pos[1]) or not is_finite(pos[2]):
                            raise RangeError(f"readLandings: \"{text(entry.who)}\" foot {i} has invalid pos at frame {text(frame)}")
                        readShoe(entry.figure, i, ft, _shoeOut)
                        tr = tracks[fi][i]
                        tr.xs[k] = _shoeOut.bx
                        tr.zs[k] = _shoeOut.bz
                        tr.soleYs[k] = _shoeOut.soleY
                        tr.cx[k] = _shoeOut.cx
                        tr.cz[k] = _shoeOut.cz
                        tr.down[k] = 1 if isGrounded(ft, _shoeOut.airGap) else 0
        restFigures(entries, fn_2)
    finally:
        for i_2 in range(len(entries)):
            if callable(origApply[i_2]):
                entries[i_2].figure.applyPose = origApply[i_2]

    landings = []
    scanOpts = Obj(start=start, count=count, fps=fps, loop=loop, least=least)
    for fi in range(len(tracks)):
        scanTrack(tracks[fi][0], scanOpts, landings)
        scanTrack(tracks[fi][1], scanOpts, landings)

    sort(landings, lambda a, b: got_3 if truthy(got_3 := got_2 if truthy(got_2 := got if truthy(got := a.t - b.t)
        else a.frame - b.frame) else -1 if a.who < b.who else 1 if a.who > b.who else 0) else a.foot - b.foot)

    report = withChecked(Obj(ok=True, violations=[], landings=landings), Obj(figures=len(entries), frames=count),
        Obj(name="readLandings"))
    return merge(report, checked=freeze_data(merge(report.checked, landings=len(landings))))

