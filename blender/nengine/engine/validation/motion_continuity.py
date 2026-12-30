# SPDX-License-Identifier: MIT
# Translated from src/validation/motion_continuity.js. Do not edit.
"""NEngine Motion Continuity Audits: Hand Flips and Layers That Are Cut Off

Two faults that pass overlap, range, and speed checks and still catch the eye:

  hand flip    a grip or the turn of a hand changes within one frame, or for one frame only
  layer cut    a movement laid over a pose is switched on or off before it has reached zero

Limbs that dart out and back are found by `auditDarts`. The limits are working values, set on rendered films at 60 frames a second and about 150 pixels
per metre. They are not measurements of people. A figure is judged only while it is visible, so a
change behind a closed door is free. Every report states what it `checked`.
"""
import math
from ..js import (JsTypeError, Obj, RangeError, Set, at as js_at, default, div, fields, fixed, flat, fold, freeze_data,
    get as js_get, irange, is_finite, is_nan, is_number, is_object, keys, max_, max_pair, merge, min_pair, nil, number,
    pairs, rem, text, truthy, undefined, values)
from ..core.three import THREE
from ..characters.clothing import restClothes
from .audit_input import readAuditInput
from .motion_envelope import CLOTH_INTEGRITY_CODES, CLOTH_INTEGRITY_LIMITS, auditClothIntegrity, poseFigures
from .proof import withChecked
from .object_grips import auditObjectGrip

CONTINUITY_VIOLATION_CODES = freeze_data(["GRIP_FLIP", "WRIST_FLIP", "HAND_TURN_FLIP", "LAYER_POPS_IN", "LAYER_CUT_OFF",
    "NON_FINITE_LAYER"])

DEG = math.pi / 180

def round(v, digits=undefined, *_):
    if digits is undefined:
        digits = 2
    return number(fixed(v, digits))

# ── Shared sampling ──────────────────────────────────────────────────────────
def sampleFrames(fn, start, end, loop):
    if not is_finite(start) or not end > start:
        raise RangeError(f"{text(fn)}: expected end > start")
    count = math.floor(end - start + 1e-9) + (0 if loop else 1)
    return [start + i for i in range(count)]

def checkRate(fn, fps=undefined):
    if not fps > 0:
        raise RangeError(f"{text(fn)}: expected a positive frame rate")

def inView(figure):
    o = figure.root
    while o:
        if not o.visible:
            return False
        o = o.parent
    return True

def wasCut(cuts, from_, to):
    return default(undefined if nil(cuts) else any(c > from_ and c <= to for c in cuts), False)

# ── Hand flips ───────────────────────────────────────────────────────────────
# Smallest step from one frame to the next that counts, at 60 frames a second; slower timelines
# scale it up. `ratio` is how far it must stand out from the steps around it.
#
#   grip    mm, farthest travel of the skin within the hand
#   wrist   deg, direction of the forearm as the hand sees it
#   turn    deg, rotation of the hand in the frame of the body
HAND_FLIP_LIMITS = freeze_data(Obj(grip=6, wrist=7, turn=9, ratio=2.5, blipReturn=0.35))

FLIP_CODE = Obj(grip="GRIP_FLIP", wrist="WRIST_FLIP", turn="HAND_TURN_FLIP")
FLIP_UNIT = Obj(grip="mm", wrist="deg", turn="deg")
SKIN_SAMPLES = 240

_m = THREE.Matrix4()
_n = THREE.Matrix4()
_v = THREE.Vector3()
_w = THREE.Vector3()

def handReader(figure, hand):
    arm = figure.arms[hand]
    skins = []
    def fn(o, *_):
        if js_get(o, "isMesh"):
            skins.append(o)
    arm.rig.root.traverse(fn)
    if not len(skins):
        raise RangeError(f"auditHandFlips: {text(figure.name if truthy(figure.name) else "figure")} has no hand mesh on side {text(hand)}")
    total = fold(skins, lambda s, o: s + o.geometry.attributes.position.count, 0)
    every = max_pair(1, math.floor(total / SKIN_SAMPLES))
    def fn_2(*_):
        _m.copy(arm.end.matrixWorld).invert()
        skin = []
        for o in skins:
            _n.multiplyMatrices(_m, o.matrixWorld)
            p = o.geometry.attributes.position
            for i in irange(0, p.count, every):
                _v.fromBufferAttribute(p, i).applyMatrix4(_n)
                skin.extend([_v.x, _v.y, _v.z])
        st = figure.state.hands[hand]
        _v.subVectors(st.wrist, st.elbow).applyQuaternion(figure.root.quaternion.clone().invert()).normalize()
        turn = arm.end.quaternion.clone()
        return Obj(shown=inView(figure), grip=skin, wrist=_v.clone().applyQuaternion(turn.clone().invert()), turn=turn)
    return fn_2

def skinTravel(a=undefined, b=undefined, *_):
    most = 0
    n = min_pair(len(a), len(b))
    for i in range(0, n, 3):
        most = max_pair(most, math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]))
    return most * 1000

APART = Obj(grip=skinTravel, wrist=lambda a=undefined, b=undefined, *_: a.angleTo(b) / DEG, turn=lambda a, b=undefined,
    *_: a.angleTo(b) / DEG)

def lonelySteps(step, back, limit, opts, loop):
    """Steps that stand alone: `at` is the index of the sample they lead to."""
    ratio, blipReturn = opts.ratio, opts.blipReturn
    n = len(step)
    def get(i, *_):
        return step[rem(i + n, n)] if loop else default(js_at(step, i), math.nan)
    out = []
    def stands(s, around=undefined):
        return all(not s <= ratio * v for v in around)
    for i in range(n):
        s = step[i]
        if not s > limit:
            continue
        if stands(s, [get(i - 1), get(i + 1)]):
            out.append(Obj(at=i, size=s, blip=False))
        elif get(
# In and out again within a frame: the next step undoes this one.
i + 1) > 0.5 * s and back[i] <= blipReturn * s and stands(s, [get(i - 1), get(i + 2)]):
            out.append(Obj(at=i, size=s, blip=True))
    return out

def auditHandFlips(figures, evalFrame, start, end, opts=undefined):
    """Finds hands whose grip or turn changes within one frame.

      figures, evalFrame   as for `auditMotionEnvelope`
      start, end           frames of the timeline at its own rate; with `loop` the frame `end` is the
                           frame `start` again and the step across the join is checked too
      cuts                 first frame after each deliberate change of shot
    """
    fps, loop, cuts, limits = fields(opts, fps=60, loop=False, cuts=None, limits=None)
    fn = "auditHandFlips"
    checkRate(fn, fps)
    list_ = values(readAuditInput(Obj(figures=figures), Obj(name=fn)).figures)
    table = merge(HAND_FLIP_LIMITS, limits)
    violations = []
    loadedDigits = 0
    frames = sampleFrames(fn, start, end, loop)
    hands = flat([[Obj(figure=figure.name if truthy(figure.name) else "figure", side="left" if hand else "right",
        read=handReader(figure, hand), rows=[]) for hand in [0, 1]] for figure in list_])
    def fn_2(*_):
        nonlocal loadedDigits
        for frame in frames:
            poseFigures(list_, evalFrame(frame))
            for figure in list_:
                figure.root.updateWorldMatrix(True, True)
                if not inView(figure):
                    continue
                for hand in range(2):
                    anchor = js_get(js_get(js_get(js_get(figure.state, "hands"), hand), "grip"), "contactFrame")
                    if not anchor or not figure.arms[hand].rig.articulated:
                        continue
                    grip = auditObjectGrip(Obj(figure=figure, hand=hand, anchor=anchor))
                    loadedDigits += grip.checked.digits
                    for v in grip.violations:
                        violations.append(merge(v, frame=frame, hand=hand, figure=figure.name))
            for h in hands:
                h.rows.append(h.read())
    restClothes(list_, fn_2)
    n = len(frames)
    peaks = Obj()
    steps = 0
    for h in hands:
        for channel in keys(FLIP_CODE):
            apart = js_at(APART, channel)
            def value(i):
                return js_at(h.rows[rem(i + n, n)], channel)
            step = []
            back = []
            for i in range(n):
                joined = (not wasCut(cuts, js_at(frames, i - 1), frames[i]) if i > 0
                    else loop) and h.rows[i].shown and js_at(h.rows, rem(i - 1 + n, n)).shown
                step.append(apart(value(i - 1), value(i)) if joined and n > 1 else math.nan)
                back.append(apart(value(i - 1), value(i + 1)) if i > 0 and i < n - 1 or loop else math.inf)
                if channel == "grip" and is_finite(step[i]):
                    steps += 1
            limit = js_at(table, channel) * max_pair(1, div(60, fps))
            for i, s in enumerate(step):
                if s > default(js_get(js_at(peaks, channel), "value"), -1):
                    peaks[channel] = Obj(value=s, frame=frames[i], figure=h.figure, side=h.side, unit=js_at(FLIP_UNIT,
                        channel))
            for item in lonelySteps(step, back, limit, table, loop):
                at, size, blip = item.at, item.size, item.blip
                violations.append(Obj(code=js_at(FLIP_CODE, channel), figure=h.figure, side=h.side, frame=frames[at],
                    measured=round(size), limit=round(limit), unit=js_at(FLIP_UNIT, channel), blip=blip,
                    message=f"{text(h.figure)} {text(h.side)} hand: {text(channel)} {"changes for one frame" if blip else "jumps within one frame"} at frame {text(frames[at])} by {text(round(size, 1))} {text(js_at(FLIP_UNIT, channel))}",
                    suggestedFix=Obj(action="blendHand", frame=frames[at], channel=channel)))
    checked = Obj(hands=len(hands), steps=steps)
    if loadedDigits:
        checked.loadedDigits = loadedDigits
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, peaks=peaks), checked, Obj(name=fn))

# ── Layers ───────────────────────────────────────────────────────────────────
# Share of its own peak that a layer may still have at the ends of its window.
LAYER_END_SHARE = 0.01

NOT_A_MOVEMENT = Set(["grip", "gripAnchor", "gripTargets", "contact", "planted"])

def flatten(value, out, against):
    if is_number(value):
        out.append(value - (against if is_number(against) else 0))
    elif value and is_object(value):
        for key in keys(value):
            if not NOT_A_MOVEMENT.has(key):
                flatten(js_at(value, key), out, js_get(against, key))
    return out

def poseOffsets(base, pose):
    """What a layer adds to a pose: every number of `pose` minus the same number of `base`."""
    return flatten(pose, [], base)

def magnitude(value):
    most = 0
    for x in [value] if is_number(value) else value:
        if not is_finite(x):
            return math.nan
        most = max_pair(most, abs(x))
    return most

def auditLayerEnds(layers, opts=undefined):
    """Checks that every layer is zero where its window opens and closes. A layer that is switched off
    while it still holds a hundredth of its movement leaves a jump of a few pixels, seconds after the
    action the eye was following.

      layers   `{ name, start, end, value, visible }`: a window in seconds, `value(t)` as a number or
               a list of numbers (see `poseOffsets`), and optionally the smallest value that shows
    """
    fps, share = fields(opts, fps=60, share=LAYER_END_SHARE)
    fn = "auditLayerEnds"
    checkRate(fn, fps)
    if not isinstance(layers, list):
        raise JsTypeError(f"{fn}: layers must be an array")
    violations = []
    peaks = Obj()
    samples = 0
    for i, layer in pairs(layers):
        id = f"layer.{text(i)}" if nil(js_get(layer, "name")) else js_get(layer, "name")
        if not js_get(layer, "end") > js_get(layer, "start") or not callable(js_get(layer, "value")):
            raise RangeError(f"{fn}: \"{text(id)}\" needs start < end and a value function")
        n = max_pair(2, math.ceil((js_get(layer, "end") - js_get(layer, "start")) * fps))
        size = [magnitude(layer.value(js_get(layer, "start") + (js_get(layer, "end") - js_get(layer,
            "start")) * k / n)) for k in range(n + 1)]
        samples += len(size)
        bad = next((i_ for i_, v in enumerate(size) if is_nan(v)), -1)
        if bad >= 0:
            t = js_get(layer, "start") + (js_get(layer, "end") - js_get(layer, "start")) * bad / n
            violations.append(Obj(code="NON_FINITE_LAYER", id=id, time=round(t, 3), measured=math.nan, limit=0,
                message=f"{text(id)} is not a finite number at {text(round(t))} s",
                suggestedFix=Obj(action="repairLayer", id=id)))
            continue
        peak = max_(*size)
        peaks[id] = peak
        limit = max_pair(default(js_get(layer, "visible"), 0), share * peak)
        for code, k, says in [["LAYER_POPS_IN", 0, "starts at"], ["LAYER_CUT_OFF", n, "is cut off at"]]:
            if size[k] > limit:
                violations.append(Obj(code=code, id=id, time=js_get(layer, "end") if k else js_get(layer, "start"),
                    measured=size[k], limit=limit,
                    message=f"{text(id)} {text(says)} {text(round(div(100 * size[k], peak), 1))}% of its largest value",
                    suggestedFix=Obj(action="endAtZero" if k else "startAtZero", id=id)))
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, peaks=peaks), Obj(layers=len(layers),
        samples=samples), Obj(name=fn))

