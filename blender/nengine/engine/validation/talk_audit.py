# SPDX-License-Identifier: MIT
# Translated from src/validation/talk_audit.js. Do not edit.
"""NEngine Talk Audit (Pure CPU)

Measures what a posed figure does while it talks, listens or works, from the solved rig rather than from
the plan, and checks it against `TALK_LIMITS`. Speeds and accelerations are left to `auditMotionEnvelope()`,
cloth and furniture to the overlap audits. There is no limit on the length of a rest.

The audit cannot tell whether a gesture suits its words, the person and the place. Watch the clip at normal
speed and size: a pass here is not a pass of the scene.

Positions are metres of a 1.768 m figure on the axes of its own root, so a walk is not counted as a gesture.
"""
import math
from ..js import (Obj, RangeError, Regex, at as js_at, default, div, entries, fields, fixed, flat, fold, freeze_data,
    from_end, from_entries, get, i32, index_of, iround, is_finite, keys, length, map_with, max_ as js_max_, max_pair,
    merge, min_, min_pair, nil, pairs, push, rem, sign, slice_of, split, take, text as js_text, truthy, u32, undefined,
    values)
from ..core import three as T
from ..core.math import DEG, clamp
from ..kinematics.biomech import MOTION_LIMITS
from ..characters.arm_posture import ARM_POSTURE_LIMITS, elbowLine
from ..characters.clothing import restClothes

# Limits and where they come from. V: seen or measured in films of unposed talk. M: pooled motion capture.
# A: published value. E: own estimate, checked against what viewers of finished films reported.
TALK_LIMITS = freeze_data(Obj(swingRuns=Obj({"value": [[5, 0.15], [8, 0.25]],
    "from": "V: pauses between hand movements differed by 27 to 87 percent of their mean. Five turns in a row may fall evenly by chance, so they need 15 percent, eight need 25 (E)"}),
    swingRunsBody=Obj({"value": [[7, 0.15], [10, 0.22]],
    "from": "E: head and trunk go with the voice, which has a rhythm of its own, so they need more turns"}),
    swingHand=Obj({"value": 0.008, "from": "E: m, smallest turn counted"}), swingAngle=Obj({"value": 1.0,
    "from": "E: deg, smallest turn counted"}), toneCycles=Obj({"value": 3.8,
    "from": "E: a shorter stretch with three nods in it always looks like a beat; of 75 planned lines 24 were flagged at 2.5"}),
    toneShare=Obj({"value": 0.70,
    "from": "E: share of a movement that one frequency between 0.4 and 2.5 Hz may explain"}),
    stillSeconds=Obj({"value": 0.6, "from": "V: head, trunk and raised hands of a speaker are never quite still"}),
    stillHand=Obj({"value": 0.004, "from": "E: m"}), stillHead=Obj({"value": 0.6, "from": "E: deg"}),
    stillTrunk=Obj({"value": 0.2, "from": "E: deg"}), strokeOff=Obj({"value": 0.16,
    "from": "A: gestures arrive 3 ms before the vowel, SD 79 ms (Franich and Keupdjio 2022, Speech Prosody); two SD"}),
    kink=Obj({"value": 15,
    "from": "E: change of acceleration from one frame to the next, m/s2; a 0.5 m stroke in 0.45 s needs 5.5"}),
    mirror=Obj({"value": 0.94,
    "from": "E: likeness of both hand velocities; in the films one hand leads even when both open"}),
    repeatPath=Obj({"value": 0.012, "from": "E: m, mean distance of two strokes of one person"}),
    repeatTime=Obj({"value": 0.06, "from": "E: s, difference of their lengths"}), alikePeak=Obj({"value": 0.07,
    "from": "E: spread of the moment of highest speed as a share of the move"}), alikeTake=Obj({"value": 0.12,
    "from": "E: spread of the lengths of the moves"}), spread=Obj({"value": 3,
    "from": "V: head and trunk start before the hand and fingers open last; the least spread of 3 frames is E"}),
    wristBack=Obj({"value": 60,
    "from": "A: largest bends in 24 daily tasks, deg (Ryu et al. 1991, doi 10.1016/0363-5023(91)90006-w)"}),
    wristIn=Obj({"value": 54, "from": "A: the same"}), wristSide=Obj({"value": 40, "from": "A: the same"}),
    elbowOut=Obj({"value": 62, "from": "E: deg, upper arm out of the vertical plane of the body"}),
    elbowUnder=Obj({"value": 0.12,
    "from": "V: the elbow of an ordinary gesture stays below the breast line; m under the shoulder along the trunk"}),
    elbowBehind=Obj({"value": 0.24,
    "from": "V: no elbow stood behind the plane of the back; m behind the shoulder, with room for a hand on the hip (E)"}),
    bendTurn=Obj({"value": 75,
    "from": "E: deg the bend of an arm may turn about the line from shoulder to wrist in 0.25 s"}),
    elbowSpeed=Obj({"value": 2.6, "from": "E: m/s against the shoulder"}), parkedSeconds=Obj({"value": 0.75,
    "from": "V: moves were followed by a rest at home or another move after 0.1 to 0.75 s"}),
    parkedWithin=Obj({"value": 0.035, "from": "E: m"}), toSelf=Obj({"value": 0.82,
    "from": "E: cosine between the palm and the way to the own face"}), sinks=Obj({"value": 0.010,
    "from": "E: m a hand may go below the table, sill or knee it rests on"}), inBody=Obj({"value": 0.004,
    "from": "E: m of a hand inside trunk or head of anybody"}), faceShare=Obj({"value": 0.0021,
    "from": "V: the face goes 4 to 8 cm with a phrase; viewers called less than 0.0017 of the picture height frozen"}),
    handShare=Obj({"value": 0.0083,
    "from": "E: way of the hand in a main stroke as a share of the picture height; smaller strokes were not noticed"}),
    headRate=Obj({"value": MOTION_LIMITS.headRate.calm, "from": "M: deg/s against the chest"}),
    dartSeconds=Obj({"value": 0.40, "from": "E: a limb that goes out and back in this time looks like a twitch"}),
    dartWay=Obj({"value": 0.04, "from": "E: m a hand or foot goes out"}), dartKnee=Obj({"value": 0.1,
    "from": "E: m a knee goes out; a straight knee comes 5 cm forward when its foot rises by 1 cm"}),
    dartBack=Obj({"value": 0.25, "from": "E: share of the way out that may be missing on return"}),
    dartLegRest=Obj({"value": 0.034,
    "from": "V: s a leg lies still before and after; a foot that has only just been put down already looks wrong when it darts"}),
    dartArmRest=Obj({"value": 0.15,
    "from": "E: s a hand lies still before and after; quick strokes are common in talk and work"}),
    dartDrift=Obj({"value": 0.04,
    "from": "E: share of the way out, at least 6 mm, that a limb may drift while it lies still"}),
    dartTrunk=Obj({"value": 4,
    "from": "V: deg the chest may turn; with a trunk that moves as well it is a step or a shrug, not a twitch"}),
    dartHips=Obj({"value": 0.12, "from": "V: share of the way out, at least 8 mm, that the hips may move"}),
    dartSeries=Obj({"value": 3,
    "from": "E: so many strokes in a row, at most 0.25 s apart, are work such as knocking"}),
    turnsAfter=Obj({"value": 1.2, "from": "V: s from the end of the first word until a listener faces the speaker"}),
    facing=Obj({"value": 45, "from": "E: deg between the face and the way to the other head"}),
    staysTurned=Obj({"value": 0.85, "from": "E: share of the rest of the line"}), asideSeen=Obj({"value": 95,
    "from": "E: deg from the pelvis and chest; a speaker further round who is not looked at is heard from the side"}),
    reactsChest=Obj({"value": 2.2,
    "from": "E: deg parent-relative pitch or roll span of a listener after a 0.1 s running median; calibrated on 134 healthy listeners (calm leans from 2.31 deg, 14 demo listeners 6.2 to 12.7 deg) vs 144 mere non-nodding idles (median 0.8 to 1.1 deg, 0 healthy false alarms)"}),
    reactsHead=Obj({"value": 3.0,
    "from": "E: deg parent-relative pitch or roll span of a listener after a 0.1 s running median; calibrated on 134 healthy listeners (calm nods, tilts and conversation_listener; 14 demo listeners 11.3 to 31.7 deg) vs 144 mere non-nodding idles (median 1.0 to 1.2 deg, 0 healthy false alarms)"}),
    deadSeconds=Obj({"value": 1.5,
    "from": "E: s a listener may stand completely still during a line before being reported as LISTENER_STILL"}),
    deadChest=Obj({"value": 0.08,
    "from": "E: deg parent-relative chest pitch or roll span below breathing over deadSeconds (healthy and breathing listeners reach at least 0.10 deg)"}),
    deadHead=Obj({"value": 0.2,
    "from": "E: deg parent-relative head pitch or roll span below breathing over deadSeconds (healthy listeners reach at least 0.37 deg)"})))

def limit(name, *_):
    return TALK_LIMITS[name].value

# ── Recording ────────────────────────────────────────────────────────────────
_a = T.Vector3()
_b = T.Vector3()
_c = T.Vector3()
_q = T.Quaternion()
_q2 = T.Quaternion()
_turn = T.Quaternion()
_up = T.Vector3(0, 1, 0)

def sub(a, b=undefined):
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

def dot(a, b=undefined):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

def size(a, *_):
    return math.hypot(a[0], a[1], a[2])

def unit(a, *_):
    l = got if truthy(got := size(a)) else 1
    return [a[0] / l, a[1] / l, a[2] / l]

def cross(a, b=undefined, *_):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

def arc(x, *_):
    return div(math.acos(clamp(x, -1, 1)), DEG)

# Trunk and head of the rig as capsules and an ellipsoid, in metres of a 1.768 m figure.
TRUNK = [["lumbar", -0.01, 0.18, 0.106], ["thoracic", 0.04, 0.24, 0.122]]
SKULL = [0.10, 0.136, 0.11]

def depthIn(figure, p):
    """Depth of a stage point in trunk or head of a figure in metres, negative outside."""
    s = figure.dims.scale
    deep = -math.inf
    for bone, y0, y1, r in TRUNK:
        figure[bone].localToWorld(_a.set(0, y0, 0))
        figure[bone].localToWorld(_b.set(0, y1, 0)).sub(_a)
        u = clamp(div(_c.copy(p).sub(_a).dot(_b), _b.lengthSq()), 0, 1)
        deep = max_pair(deep, r * s - _c.addScaledVector(_b, -u).length())
    figure.head.worldToLocal(_c.copy(p))
    q = math.hypot(div(_c.x, SKULL[0]), div(_c.y, SKULL[1]), div(_c.z, SKULL[2]))
    return max_pair(deep, (1 - q) * SKULL[0] * s)

def inView(figure):
    o = figure.root
    while o:
        if not o.visible:
            return False
        o = o.parent

    return True

def inWorld(figure):
    world = None
    o = figure.root.parent
    while o:
        if get(o.parent, "isScene"):
            world = o
            break
        o = o.parent
    o = figure.root
    while o and o != world:
        if not o.visible:
            return False
        o = o.parent
    return True

def readFigure(figure):
    figure.root.updateWorldMatrix(True, True)
    s = figure.dims.scale
    r = figure.pose.root
    c = math.cos(r.yaw or 0)
    n = math.sin(r.yaw or 0)
    def own(v=undefined, *_):
        x = v.x - r.x
        z = v.z - r.z
        return [div(x * c - z * n, s), div(v.y - (r.y if truthy(r.y) else 0), s), div(x * n + z * c, s)]
    _turn.setFromAxisAngle(_up, -(r.yaw or 0))
    def axes(o):
        o.getWorldQuaternion(_q).premultiply(_turn)
        return Obj(x=_a.set(1, 0, 0).applyQuaternion(_q).toArray(), y=_a.set(0, 1, 0).applyQuaternion(_q).toArray(),
            z=_a.set(0, 0, 1).applyQuaternion(_q).toArray())
    def angles(opts):
        y, z = opts.y, opts.z
        yaw = math.atan2(z[0], z[2])
        return [div(-math.asin(clamp(z[1], -1, 1)), DEG), div(yaw, DEG), div(-math.asin(clamp(y[0] * math.cos(yaw)
            - y[2] * math.sin(yaw), -1, 1)), DEG)]
    def rel(parent, child=undefined):
        parent.getWorldQuaternion(_q2).invert().multiply(child.getWorldQuaternion(_q))
        return angles(Obj(y=_a.set(0, 1, 0).applyQuaternion(_q2).toArray(), z=_b.set(0, 0,
            1).applyQuaternion(_q2).toArray()))
    lumRel = rel(figure.hips, figure.lumbar)
    thoRel = rel(figure.lumbar, figure.thoracic)
    cerRel = rel(figure.thoracic, figure.cervical)
    hdRel = rel(figure.cervical, figure.head)
    chestRel = [lumRel[0] + thoRel[0], lumRel[1] + thoRel[1], lumRel[2] + thoRel[2]]
    headRel = [cerRel[0] + hdRel[0], cerRel[1] + hdRel[1], cerRel[2] + hdRel[2]]
    hipsDir = figure.hips.getWorldDirection(_a)
    heading = math.atan2(hipsDir.x, hipsDir.z) if math.hypot(hipsDir.x, hipsDir.z) > 1e-4 else r.yaw or 0
    chestDir = figure.thoracic.getWorldDirection(_b)
    chestHeading = math.atan2(chestDir.x, chestDir.z) if math.hypot(chestDir.x, chestDir.z) > 1e-4 else heading
    chest = axes(figure.thoracic)
    head = axes(figure.head)
    def fn(arm, i):
        st = figure.state.hands[i]
        palm, wrist, elbow, shoulder = own(st.grasp), own(st.wrist), own(st.elbow), own(st.shoulder)
        hand = axes(arm.rig.root)
        upper = unit(sub(elbow, shoulder))
        fore = unit(sub(wrist, elbow))
        side = 1 if i else -1
        local = [dot(fore, hand.x), dot(fore, hand.y), dot(fore, hand.z)]
        joints = get(arm.rig.shape, "joints")
        curl = div(default(get(arm.rig.shape, "curl"), 0), DEG)
        if truthy(joints):
            curl = 0
            for d in range(1, 5):
                curl += div(joints[4 * d] + joints[4 * d + 1] + joints[4 * d + 2], DEG) / 4
        rel = sub(elbow, shoulder)
        return Obj(palm=palm, wrist=wrist, elbow=elbow, shoulder=shoulder, upper=upper, palmward=[-x for x in hand.y],
            drop=dot(rel, chest.y), back=-dot(rel, chest.z), bend=div(math.atan2(local[1], local[2]), DEG),
            side=div(side * math.atan2(local[0], local[2]), DEG), curl=curl, deep=-math.inf, inside=None)
    hands = map_with(figure.arms, fn)
    return Obj(root=[r.x, r.z], heading=heading, chestHeading=chestHeading, hips=own(figure.hips.getWorldPosition(_b)),
        shown=inView(figure), inWorld=inWorld(figure), chest=angles(chest), head=angles(head), chestRel=chestRel,
        headRel=headRel, eyes=own(figure.head.getWorldPosition(_b)), hands=hands, neck=[dot(head.z, chest.x),
        dot(head.z, chest.y), dot(head.z, chest.z)], look=figure.head.getWorldDirection(_b).toArray(),
        feet=[own(leg.end.getWorldPosition(_b)) for leg in figure.legs],
        knees=[own(_b.copy(leg.mid).applyMatrix4(figure.body.matrixWorld)) for leg in figure.legs],
        headAt=figure.head.getWorldPosition(_b).toArray(), face=figure.head.localToWorld(_b.set(0, 0, 0.1)).toArray(),
        bust=figure.thoracic.localToWorld(_b.set(0, 0.2, 0.1)).toArray(), palms=[h.grasp.toArray()
        for h in figure.state.hands], ankles=[leg.end.getWorldPosition(_b).toArray() for leg in figure.legs])

def recordTalk(figures, evalFrame, start, end, opts=undefined):
    """Reads figures over `[start, end]` in frames. `figures`: `{ who: figure }`; `evalFrame(frame)` poses all of
    them. Returns `{ start, end, fps, rows: { who: [row] } }` for `auditTalk()`.
    """
    opts = default(opts, Obj())
    fps = opts.fps
    if fps is undefined:
        fps = 60
    if not end > start or not fps > 0:
        raise RangeError("Expected end > start and a positive frame rate")
    names = keys(figures)
    if not len(names):
        raise RangeError("Expected at least one figure")
    rows = from_entries([[k, []] for k in names])
    p = T.Vector3()
    def fn(*_):
        f = start
        while f <= end:
            evalFrame(f)
            for k in names:
                rows[k].append(readFigure(figures[k]))
            # Deepest place of palm, knuckles and fingertips in anybody within reach.
            for k in names:
                for i, arm in pairs(figures[k].arms):
                    h = from_end(rows[k], -1).hands[i]
                    for z in [0.04, 0.09, 0.14]:
                        arm.rig.root.localToWorld(p.set(0, 0, z))
                        for other in names:
                            if other != k and math.hypot(p.x - figures[other].root.position.x,
                                    p.z - figures[other].root.position.z) > 1.2:
                                continue
                            d = depthIn(figures[other], p)
                            if d > h.deep:
                                h.deep = d
                                h.inside = other
            f += 1
    restClothes(values(figures), fn)
    return Obj(start=start, end=end, fps=fps, rows=rows)

# ── Series ───────────────────────────────────────────────────────────────────
def mean(x, *_):
    return div(fold(x, lambda a, b: a + b, 0), len(x))

def spread(x, *_):
    return js_max_(*x) - min_(*x)

def spanIn(x, from_, len_):
    lo = x[from_]
    hi = lo
    i = from_ + 1
    end = from_ + len_
    while i < end:
        if x[i] < lo:
            lo = x[i]
        if x[i] > hi:
            hi = x[i]
        i += 1
    return hi - lo

def medianFilter(x, fps):
    """Running median over about 0.1 s (odd window, at least 3 frames at any frame rate) so brief twitches are discarded."""
    n = len(x)
    if n < 3:
        return slice_of(x)
    win = max_pair(3, i32(u32(iround(0.1 * fps)) | 1))
    w = win if n >= win else n if n % 2 else n - 1
    half = i32(w) >> 1
    buf = [undefined] * w
    out = [undefined] * n
    for i in range(n):
        s = clamp(i - half, 0, n - w)
        for j in range(w):
            buf[j] = x[s + j]
        buf.sort()
        out[i] = buf[half]
    return out

def variation(x):
    m = mean(x)
    return div(math.sqrt(mean([(q - m) ** 2 for q in x])), m)

def peakOf(x):
    return fold(x, lambda k, v, i: i if v > x[k] else k, 0)

def speedOf(x, fps):
    """Speed of a series of numbers or points by central differences."""
    last = len(x) - 1
    def fn(_, i):
        a = js_at(x, max_pair(0, i - 1))
        b = x[min_pair(last, i + 1)]
        return (size(sub(b, a)) if isinstance(a, list) else abs(b - a)) * fps / 2
    return map_with(x, fn)

LIMBS = [*map_with(["right", "left"], (lambda s, i: [f"{js_text(s)} hand", lambda r=undefined, *_: r.hands[i].palm])),
    *flat(map_with(["right", "left"], (lambda s, i: [[f"{js_text(s)} foot", lambda r=undefined, *_: r.feet[i]],
    [f"{js_text(s)} knee", lambda r=undefined, *_: r.knees[i]]])))]

def findDarts(rows, fps, loop=False):
    """Every time a hand, foot or knee leaves a place where it lay still and is back within a moment while hips and chest stay
    quiet. `index` is the farthest point; `from` and `to` are the samples of leaving and returning.
    """
    n = len(rows)
    longest = iround(limit("dartSeconds") * fps)
    def at(i=undefined, *_):
        return rows[rem(rem(i, n) + n, n)] if loop else js_at(rows, i)
    found = []
    legs = []  # a knee that goes along with its foot is the same dart
    for name, f, *_ in LIMBS:
        least = limit("dartKnee" if Regex("knee").test(name) else "dartWay")
        hold = max_pair(1, iround(limit("dartArmRest" if Regex("hand").test(name) else "dartLegRest") * fps))
        p = [sub(f(r), r.hips) for r in rows]
        def foot(r):
            return r.feet[1 if Regex("left").test(name) else 0]
        def spot(i, *_):
            return p[rem(rem(i, n) + n, n)] if loop else js_at(p, i)
        # How far the limb drifts from where it is at `a`; endless out of sight or beyond the recording.
        def drift(a, b, *_):
            most = 0
            i = a
            while i <= b:
                if not get(at(i), "shown") or not get(at(a), "shown"):
                    return math.inf
                most = max_pair(most, size(sub(spot(i), spot(a))))
                i += 1
            return most
        strokes = []
        k = 0 if loop else hold
        while k < n - (0 if loop else 2):
            before = drift(k - hold, k)
            if before > 0.06:
                k += 1
                continue
            out = 0
            hips = 0
            index = k
            j = k + 1
            while j <= k + longest and get(at(j), "shown"):
                if math.hypot(*[at(j).chest[c] - at(k).chest[c] for c in [0, 1, 2]]) > limit("dartTrunk"):
                    break
                d = size(sub(spot(j), spot(k)))
                if d > out:
                    out = d
                    index = j
                hips = max_pair(hips, size(sub(at(j).hips, at(k).hips)))
                slack = max_pair(0.006, limit("dartDrift") * out)
                if out < least or d > limit("dartBack") * out or before > slack or drift(j, j + hold) > slack:
                    j += 1
                    continue
                # A knee bends with every small step; it darts only when its foot stays where it was.
                stepped = Regex("knee").test(name) and size(sub(foot(at(j)), foot(at(k)))) > 0.03
                if not stepped and hips <= max_pair(0.008, limit("dartHips") * out):
                    strokes.append(Obj({"name": name, "index": rem(index, n), "from": k, "to": j, "out": out,
                        "least": least}))
                k = j
                break
                j += 1
            k += 1
        a = 0
        while a < len(strokes):
            b = a + 1
            while b < len(strokes) and strokes[b]["from"] - js_at(strokes, b - 1).to <= 0.25 * fps:
                b += 1
            if b - a < limit("dartSeries"):
                for s in slice_of(strokes, a, b):
                    side = split(name, " ")[0]
                    if Regex("knee").test(name) and any(q.side == side and s["from"] <= q.to and s.to >= q["from"]
                            for q in legs):
                        continue
                    if Regex("foot").test(name):
                        legs.append(merge(Obj(side=side), s))
                    found.append(s)
            a = b
    return found

def auditDarts(opts, opts_2=undefined):
    """Looks for hands, feet and knees that dart out and back while the trunk stays still, in a recording of any activity
    (see `recordTalk()`). With `loop` the last frame is the first one again and the join is looked at too. `allow` names
    quick movements that are wanted: `[{ who, limb, start, end }]` in frames, `who` and `limb` may be left out. A figure is
    judged only while it is visible. Returns `{ ok, violations, checked }`.
    """
    rows, fps, start = opts.rows, opts.fps, opts.start
    loop, allow = fields(opts_2, loop=False, allow=None)
    violations = []
    checked = Obj(people=0, limbs=0, frames=0)
    for who, own in entries(rows):
        checked.people += 1
        checked.limbs += len(LIMBS)
        checked.frames += len(own)
        read = slice_of(own, 0, len(own) - 1) if loop else own
        for item in findDarts(read, fps, loop):
            name = item.name
            index = item.index
            from_ = item["from"]
            to = item.to
            out = item.out
            least = item.least
            first, last = start + from_, start + to
            if not nil(allow) and any((nil(w.who) or w.who == who) and (nil(w.limb) or w.limb == name)
                    and first <= w.end and last >= w.start for w in allow):
                continue
            violations.append(Obj({"code": "DART", "who": who, "limb": name, "frame": start + index, "from": first,
                "to": last, "value": out, "limit": least,
                "message": f"{js_text(who)}: {js_text(name)} darts out {fixed(100 * out, 0)} cm and back at frame {js_text(start + index)} while the trunk stays still"}))
    if checked.frames <= iround(limit("dartSeconds") * fps) * checked.people:
        violations.append(Obj(code="NOTHING_CHECKED", value=checked.frames, limit=1,
            message="the recording is too short to show a dart"))
    return Obj(ok=len(violations) == 0, violations=violations, checked=checked)

def turnsOf(x, least):
    """Turning points of a series that move at least `least`, as indices."""
    out = []
    last = 0
    dir = 0
    for i in range(1, len(x)):
        d = x[i] - x[last]
        if dir == 0:
            if abs(d) >= least:
                dir = sign(d)
                out.append(last)
                last = i
        elif sign(d) == dir or d == 0:
            last = i
        elif abs(d) >= least:
            out.append(last)
            dir = -dir
            last = i
    return out

def along(points, *_):
    """The points along the straight line on which they spread most."""
    m = [mean([p[k] for p in points]) for k in [0, 1, 2]]
    v = [0.577, 0.577, 0.577]
    for n in range(24):
        w = [0, 0, 0]
        for p in points:
            d = sub(p, m)
            s = dot(d, v)
            for k in range(3):
                w[k] += s * d[k]
        v = unit(w)
    return [dot(sub(p, m), v) for p in points]

def toneOf(x, fps, least):
    """Largest share of a detrended series that one frequency between 0.4 and 2.5 Hz explains."""
    n = len(x)
    m = mean(x)
    u = [div(k, n - 1) - 0.5 for k, _ in enumerate(x)]
    slope = div(fold(u, lambda q, w, k: q + w * (x[k] - m), 0), fold(u, lambda q, w: q + w * w, 0))
    y = [v - m - slope * u[k] for k, v in enumerate(x)]
    all_ = fold(y, lambda q, v: q + v * v, 0)
    best = Obj(share=0, hz=0)
    if math.sqrt(div(all_, n)) < least:
        return best
    f = max_pair(0.4, div(limit("toneCycles") * fps, n))
    while f <= 2.5:
        a = 0
        b = 0
        for k in range(n):
            w = div(2 * math.pi * f * k, fps)
            a += y[k] * math.cos(w)
            b += y[k] * math.sin(w)
        share = div(2 * (a * a + b * b), n * all_)
        if share > best.share:
            best = Obj(share=share, hz=f)
        f += 0.04
    return best

def strokesOf(rows, i, fps, least):
    """Single movements of a hand as `[from, peak, until]`."""
    v = speedOf([r.hands[i].palm for r in rows], fps)
    out = []
    for k in range(2, len(v) - 2):
        if v[k] < least or v[k] < js_at(v, k - 1) or v[k] <= v[k + 1] or js_max_(*v[max_pair(0, k - 5):k + 6]) > v[k]:
            continue
        a = k
        b = k
        while a > 0 and v[a] > 0.1 * v[k] and (js_at(v, a - 1) <= v[a] or v[a] > 0.6 * v[k]):
            a -= 1
        while b < len(v) - 1 and v[b] > 0.12 * v[k] and (v[b + 1] <= v[b] or v[b] > 0.6 * v[k]):
            b += 1
        out.append([a, k, b])
    return out

SIDE = ["right", "left"]

# ── Audit ────────────────────────────────────────────────────────────────────
def auditTalk(recording=undefined, talk=undefined, opts=undefined):
    """Checks a recording against the talk that moved it.

    `talk` comes from `createTalk()`. `project(point)` returns the pixel position of a stage point
    (`createProjector()` in `core`) and `height` is the picture height in pixels; without them the size of
    the movement in the picture is not checked and `checked.sizes` is 0. `still` names listeners who may keep
    still or look elsewhere: `[[line, who]]`.

    Returns `{ ok, violations, warnings, checked, rest }`. `checked` counts what was looked at; an audit that
    looked at no speech, or at none of the planned hands or listeners, fails with `NOTHING_CHECKED`. `rest`
    is the share of each line during which both hands were quiet, for information only.
    """
    project, height, still = fields(opts, project=None, height=None, still=[])
    if project and not ((height := get(project, "height")) if nil(height) else height) > 0:
        raise RangeError("auditTalk: project needs a positive picture height")
    all_, fps, start = recording.rows, recording.fps, recording.start
    violations = []
    warnings = []
    checked = Obj(people=len(keys(all_)), frames=recording.end - start + 1, lines=0, listeners=0, aside=0, still=0,
        shortLines=0, hidden=0, hands=0, strokes=0, sizes=0, limbs=0)
    rest = Obj()
    stillList = default(still, [])
    anyShown = any(any(r.shown for r in rows) for rows in values(all_))
    def isShown(r):
        return r.shown if anyShown else r.shown if nil(r.inWorld) else r.inWorld
    def add(code=undefined, who=undefined, where=undefined, at=undefined, value=undefined, max_=undefined,
            message=undefined, list_=undefined):
        if list_ is undefined:
            list_ = violations
        return push(list_, Obj(code=code, who=who, where=where, at=at, value=value, limit=max_,
            message=f"{js_text(who)}, {js_text(where)}: {js_text(message)}"))
    # A recording of a whole loop is read on across its join.
    loop = iround(talk.loop * fps) if is_finite(talk.loop) else 0
    round = loop > 0 and recording.end - start + 1 >= loop
    def cut(who, a=undefined, b=undefined):
        rows = []
        x = iround(a * fps) - start
        y = iround(b * fps) - start
        if not round:
            x = max_pair(0, x)
            y = min_pair(recording.end - start, y)
        k = x
        while k <= y:
            rows.append(all_[who][rem(rem(k, loop) + loop, loop) if round else k])
            k += 1
        return Obj(rows=rows, time=lambda k, *_: div(x + k + start, fps))
    def recorded(a, b):
        return round or a * fps >= start - 1e-6 and b * fps <= recording.end + 1e-6
    def walks(rows):
        return len(rows) > 1 and math.hypot(from_end(rows, -1).root[0] - rows[0].root[0], from_end(rows,
            -1).root[1] - rows[0].root[1]) > 0.15

    def evenSwing(opts, who, where, hands):
        rows, time = opts.rows, opts.time
        # Whoever walks has the beat of the steps in the whole body.
        if len(rows) < 0.5 * fps or walks(rows):
            return
        series = [*[[f"{js_text(SIDE[i])} hand", along([r.hands[i].palm for r in rows]),
            limit("swingHand")] for i in hands], *[[f"head {js_text(n)}", [r.head[k] for r in rows],
            limit("swingAngle")] for k, n in enumerate(["nodding", "turning", "tilting"])], *[[f"trunk {js_text(n)}",
            [r.chest[k] for r in rows], limit("swingAngle")] for k, n in enumerate(["leaning", "twisting", "tilting"])]]
        for name, x, least, *_ in series:
            turns = turnsOf(x, least)
            gaps = [div(q - turns[i], fps) for i, q in enumerate(turns[1:])]
            found = False
            for need, max_, *_ in limit("swingRuns" if name.endswith("hand") else "swingRunsBody"):
                i = 0
                while not found and i + need - 1 <= len(gaps):
                    g = slice_of(gaps, i, i + need - 1)
                    cv = variation(g)
                    if cv < max_:
                        found = True
                        add("EVEN_SWING", who, where, time(turns[i]), cv, max_,
                            f"{js_text(name)} swings evenly at {fixed(div(0.5, mean(g)), 2)} Hz from {fixed(time(turns[i]), 2)} s")
                    i += 1
            if found or name.startswith("trunk"):
                continue
            tone = toneOf(x, fps, 0.35 * least)
            if tone.share > limit("toneShare"):
                add("EVEN_SWING", who, where, time(0), tone.share, limit("toneShare"),
                    f"{js_text(name)} follows a beat of {fixed(tone.hz, 2)} Hz")

    def stillness(opts, who, where):
        rows, time = opts.rows, opts.time
        n = iround(limit("stillSeconds") * fps)
        for name, key, max_ in [["head", "head", limit("stillHead")], ["trunk", "chest", limit("stillTrunk")]]:
            k = 0
            while k + n < len(rows):
                w = slice_of(rows, k, k + n)
                if not all(spread([r[key][c] for r in w]) < max_ for c in [0, 1, 2]):
                    k += 3
                    continue
                add("STILL_SPEAKER", who, where, time(k), 0, max_,
                    f"{js_text(name)} does not move from {fixed(time(k), 2)} s on")
                break
                k += 3

    def kinks(opts, who, where, hands):
        rows, time = opts.rows, opts.time
        for i in hands:
            p = [r.hands[i].palm for r in rows]
            worst = [0, 0]
            k_2 = 2
            while k_2 + 1 < len(p):
                jerk = size([p[k_2 + 1][c] - 3 * p[k_2][c] + 3 * js_at(p, k_2 - 1)[c] - js_at(p,
                    k_2 - 2)[c] for c in [0, 1, 2]]) * fps * fps
                if jerk > worst[0]:
                    worst = [jerk, k_2]
                k_2 += 1
            if worst[0] > limit("kink"):
                add("HAND_KINK", who, where, time(worst[1]), worst[0], limit("kink"),
                    f"{js_text(SIDE[i])} hand changes its acceleration by {fixed(worst[0], 0)} m/s2 in one frame at {fixed(time(worst[1]), 2)} s")
        v = [div(x, DEG) for x in speedOf([r.neck for r in rows], fps)]
        k = peakOf(v)
        if v[k] > limit("headRate"):
            add("HEAD_FLIP", who, where, time(k), v[k], limit("headRate"),
                f"head turns at {fixed(v[k], 0)} deg/s at {fixed(time(k), 2)} s")

    def together(opts, who=undefined, where=undefined, hands=undefined):
        """In a stroke the parts of the body start one after the other."""
        rows, time = opts.rows, opts.time
        for i in hands:
            for s, _, e, *_ in strokesOf(rows, i, fps, 0.45):
                w0 = max_pair(0, s - 18)
                parts = [v for v in [slice_of(speedOf(x, fps), w0, e + 12) for x in [[r.head[0] + 0.6 * r.head[1]
                    for r in rows], [r.chest[0] + r.chest[1] for r in rows], [[div(x, DEG) for x in r.hands[i].upper]
                    for r in rows], [r.hands[i].bend + 0.5 * r.hands[i].side for r in rows],
                    [r.hands[i].curl for r in rows]]] if js_max_(*v) >= 6]
                def fn(v):
                    k = peakOf(v)
                    top = v[k]
                    while k > 0 and v[k] > 0.08 * top:
                        k -= 1
                    return k
                begins = [fn(v) for v in [slice_of(speedOf([r.hands[i].palm for r in rows], fps), w0, e + 12), *parts]]
                if len(begins) >= 3 and spread(begins) < limit("spread"):
                    add("PARTS_TOGETHER", who, where, time(s), spread(begins), limit("spread"),
                        f"all parts of the body start at once at {fixed(time(s), 2)} s")

    def mirrored(opts, who=undefined, where=undefined):
        rows, time = opts.rows, opts.time
        v = [[[x * fps / 2 for x in sub(js_at(rows, min_pair(len(rows) - 1, k + 1)).hands[i].palm, js_at(rows,
            max_pair(0, k - 1)).hands[i].palm)] for k, r in enumerate(rows)] for i in [0, 1]]
        n = iround(0.4 * fps)
        k = 0
        while k + n < len(rows):
            for flip in [-1, 1]:
                s = 0
                r2 = 0
                l2 = 0
                for j in range(k, k + n):
                    x = v[0][j]
                    y = v[1][j]
                    s += flip * x[0] * y[0] + x[1] * y[1] + x[2] * y[2]
                    r2 += dot(x, x)
                    l2 += dot(y, y)
                like = div(s, math.sqrt(r2 * l2 + 1e-12))
                if math.sqrt(div(min_pair(r2, l2), n)) <= 0.12 or like <= limit("mirror") or max_pair(r2,
                        l2) >= 1.7 * min_pair(r2, l2):
                    continue
                add("HANDS_MIRRORED", who, where, time(k), like, limit("mirror"),
                    f"both hands do the same at {fixed(time(k), 2)} s")
                return
            k += 6

    def arms(opts, who, where, wide):
        rows, time = opts.rows, opts.time
        n = iround(0.25 * fps)
        for i in [0, 1]:
            name = SIDE[i]
            checked.limbs += 1
            def over(code=undefined, max_=undefined, f=undefined, text=undefined):
                x = map_with(rows, f)
                k = peakOf(x)
                if x[k] > max_:
                    add(code, who, where, time(k), x[k], max_,
                        f"{js_text(name)} {js_text(text(x[k]))} at {fixed(time(k), 2)} s")
            over("WRIST_RANGE", limit("wristBack"), lambda r=undefined, *_, i=i: -r.hands[i].bend,
                lambda v: f"wrist bent back by {fixed(v, 0)} deg")
            over("WRIST_RANGE", limit("wristIn"), lambda r=undefined, *_, i=i: r.hands[i].bend,
                lambda v: f"wrist bent in by {fixed(v, 0)} deg")
            over("WRIST_RANGE", limit("wristSide"), lambda r=undefined, *_, i=i: abs(r.hands[i].side),
                lambda v: f"wrist bent sideways by {fixed(v, 0)} deg")
            over("HAND_IN_BODY", limit("inBody"), lambda r=undefined, *_, i=i: r.hands[i].deep,
                lambda v: f"hand is {fixed(1000 * v, 0)} mm inside a body")
            line = Obj(drawnIn=0, goesOut=0)
            insideOut = [-math.inf, 0, 0]
            for k in range(len(rows)):
                h = rows[k].hands[i]
                elbowLine(h.shoulder, js_at(rows[k].hands, 1 - i).shoulder, h.elbow, h.wrist, line)
                if line.drawnIn > ARM_POSTURE_LIMITS.drawnIn and line.goesOut > ARM_POSTURE_LIMITS.goesOut and line.drawnIn > insideOut[0]:
                    insideOut = [line.drawnIn, k, line.goesOut]
            if insideOut[0] > ARM_POSTURE_LIMITS.drawnIn:
                add("ELBOW_INSIDE_OUT", who, where, time(insideOut[1]), insideOut[0], ARM_POSTURE_LIMITS.drawnIn,
                    f"{js_text(name)} elbow drawn inside its shoulder ({fixed(insideOut[0], 2)}) while forearm goes out ({fixed(insideOut[2], 2)}) at {fixed(time(insideOut[1]), 2)} s")
            if not js_at(wide, i):
                over("ELBOW_OUT", limit("elbowOut"), lambda r=undefined, *_, i=i: div(math.asin(clamp((1 if i else -1)
                    * r.hands[i].upper[0], -1, 1)), DEG), lambda v: f"elbow lifted out by {fixed(v, 0)} deg")
                over("ELBOW_UP", -limit("elbowUnder"), lambda r=undefined, *_, i=i: r.hands[i].drop,
                    lambda v: f"elbow only {fixed(-100 * v, 0)} cm under the shoulder")
                over("ELBOW_BACK", limit("elbowBehind"), lambda r=undefined, *_, i=i: r.hands[i].back,
                    lambda v: f"elbow {fixed(100 * v, 0)} cm behind the shoulder")
            rel = [sub(r.hands[i].elbow, r.hands[i].shoulder) for r in rows]
            def fn(r, k):
                u = unit(sub(r.hands[i].wrist, r.hands[i].shoulder))
                d = dot(rel[k], u)
                return [x - d * u[c] for c, x in enumerate(rel[k])]
            bow = map_with(rows, fn)
            flip = [0, 0]
            fast = [0, 0]
            for k in range(len(rows)):
                q = js_at(bow, k + n)
                if q and size(bow[k]) > 0.05 and size(q) > 0.05:
                    turn = arc(dot(unit(bow[k]), unit(q)))
                    if turn > flip[0]:
                        flip = [turn, k]
                if k > 1:
                    v = size(sub(rel[k], js_at(rel, k - 2))) * fps / 2
                    if v > fast[0]:
                        fast = [v, k]
            if flip[0] > limit("bendTurn"):
                add("ELBOW_TURNS_OVER", who, where, time(flip[1]), flip[0], limit("bendTurn"),
                    f"the bend of the {js_text(name)} arm turns by {fixed(flip[0], 0)} deg in 0.25 s at {fixed(time(flip[1]), 2)} s")
            if fast[0] > limit("elbowSpeed"):
                add("ELBOW_TURNS_OVER", who, where, time(fast[1]), fast[0], limit("elbowSpeed"),
                    f"{js_text(name)} elbow moves at {fixed(fast[0], 1)} m/s at {fixed(time(fast[1]), 2)} s")

    def darts(opts, who, where):
        rows, time = opts.rows, opts.time
        if walks(rows):
            return
        checked.limbs += len(LIMBS)
        for item in findDarts(rows, fps):
            name, index, out = item.name, item.index, item.out
            add("DART", who, where, time(index), out, limit("dartWay"),
                f"{js_text(name)} darts out {fixed(100 * out, 0)} cm and back at {fixed(time(index), 2)} s while the trunk stays still")

    def strokes(act, i, moves):
        who, where = act.who, act.label
        said = [q.on for q in [q for q in talk.words.of(act.line)
            if q.stress]] if act.line and act.role == "speaker" else []
        for m in moves:
            if m.kind != "stroke" or nil(m.hit):
                continue
            a = m.start - 0.05
            part = cut(who, a, m.start + m.take + 0.35)
            rows = part.rows
            if len(rows) < 4:
                continue
            checked.strokes += 1
            v = speedOf([r.hands[i].palm for r in rows], fps)
            k = peakOf(v[0:iround((m.take + 0.05) * fps)])
            word = f" on \"{js_text(m.word)}\"" if m.word else ""
            if v[k] < 0.08:
                add("STROKE_MISSING", who, where, m.hit, v[k], 0.08,
                    f"no movement of the {js_text(SIDE[i])} hand for the stroke{word}")
                continue
            if len(said):
                # It has arrived when it has slowed to 35 percent of its peak and needs about 0.03 s more, or when it
                # is slowest before the next move takes over.
                e = k
                while e < len(v) - 1 and v[e] > 0.35 * v[k] and not (v[e] < 0.7 * v[k] and v[e + 1] > v[e]):
                    e += 1
                when = part.time(e) + 0.03
                off = fold(said, lambda q, s: when - s if abs(when - s) < abs(q) else q, math.inf)
                if abs(off) > limit("strokeOff"):
                    add("STROKE_OFF_SYLLABLE", who, where, when, off, limit("strokeOff"),
                        f"the stroke{word} arrives {fixed(1000 * off, 0)} ms from the nearest stressed vowel")
            if project and not m.calm and m["in"] != "home":
                p = [slice_of(project(r.palms[i]), 0, 2) for r in slice_of(rows, 0, iround((m.take + 0.15) * fps))]
                way = math.hypot(spread([q[0] for q in p]), spread([q[1] for q in p]))
                checked.sizes += 1
                if way < limit("handShare") * height:
                    add("TOO_SMALL", who, where, m.hit, way, limit("handShare") * height,
                        f"the stroke{word} travels {fixed(way, 0)} pixels and needs {fixed(limit("handShare") * height, 0)}",
                        warnings)
            if m.calm or m.stay or m["in"] == "world":
                continue
            after = cut(who, m.hit + 0.08, m.hit + 0.08 + limit("parkedSeconds")).rows
            if len(after) < 2:
                continue
            h = after[0].hands[i]
            if all(size(sub(r.hands[i].palm, h.palm)) < limit("parkedWithin") for r in after):
                add("HAND_PARKED", who, where, m.hit, limit("parkedSeconds"), limit("parkedSeconds"),
                    f"{js_text(SIDE[i])} hand waits in the air after the stroke{word}")
            facing = dot(unit(sub(after[0].eyes, h.palm)), h.palmward)
            if not m.self and m["in"] != "head" and h.palm[1] > h.shoulder[1] - 0.2 and facing > limit("toSelf"):
                add("PALM_TO_SELF", who, where, m.hit, facing, limit("toSelf"),
                    f"{js_text(SIDE[i])} palm looks at the own face{word}")

    def heldHand(act, i, moves):
        # A hand at the own face, or one that is being looked at, may keep still.
        if any(m.self or m["in"] == "head" for m in moves):
            return
        who, where = act.who, act.label
        n = iround(limit("stillSeconds") * fps)
        src = cut(who, moves[0].start + moves[0].take, from_end(moves, -1).start)
        rows, time = src.rows, src.time
        k = 0
        while k + n < len(rows):
            w = [r.hands[i].palm for r in slice_of(rows, k, k + n)]
            if not all(spread([p[c] for p in w]) < limit("stillHand") for c in [0, 1, 2]):
                k += 3
                continue
            add("HAND_FROZEN", who, where, time(k), 0, limit("stillHand"),
                f"{js_text(SIDE[i])} hand stands still in the air at {fixed(time(k), 2)} s")
            break
            k += 3

    def restingHand(act, i, moves):
        if any(not m.home and m["in"] != "home" for m in moves):
            return
        src = cut(act.who, moves[0].start, from_end(moves, -1).start + from_end(moves, -1).take)
        rows, time = src.rows, src.time
        if len(rows) < 2:
            return
        y = [r.hands[i].palm[1] for r in rows]
        low = min_pair(y[0], y[len(y) - 1])
        k = index_of(y, min_(*y))
        if y[k] < low - limit("sinks"):
            add("HAND_SINKS", act.who, act.label, time(k), low - y[k], limit("sinks"),
                f"{js_text(SIDE[i])} hand sinks {fixed(1000 * (low - y[k]), 0)} mm below its resting place at {fixed(time(k), 2)} s")

    def alike(opts, who, where, i):
        rows, time = opts.rows, opts.time
        got = [[(k - s) / max_pair(1, e - s), div(e - s, fps)] for s, k, e, *_ in strokesOf(rows, i, fps, 0.2)]
        if len(got) >= 3 and spread([g[0] for g in got]) < limit("alikePeak") and variation([g[1]
                for g in got]) < limit("alikeTake"):
            add("STROKES_ALIKE", who, where, time(0), len(got), 3,
                f"{len(got)} movements of the {js_text(SIDE[i])} hand share one speed curve")

    paths = []

    def collectPaths(opts, who, hands):
        rows, time = opts.rows, opts.time
        for i in hands:
            for s, _, e, *_ in strokesOf(rows, i, fps, 0.3):
                def fn(_, k):
                    x = s + (e - s) * k / 15
                    j = math.floor(x)
                    q, r = take([w.hands[i].palm for w in [rows[j], js_at(rows, min_pair(len(rows) - 1, j + 1))]], 2)
                    return [v + (r[c] - v) * (x - j) for c, v in enumerate(q)]
                p = [fn(undefined, i) for i in range(16)]
                if size(sub(p[15], p[0])) > 0.05:
                    paths.append(Obj(who=who, hand=i, at=time(s), take=div(e - s, fps), p=[sub(q, p[0]) for q in p]))

    def seen(act, rows0):
        if not project or walks(rows0):
            return
        stressed = talk.words.of(act.line)
        top = js_max_(0, *[q.stress for q in stressed])
        def fn(q):
            p = [slice_of(project(r.face), 0, 2) for r in cut(act.who, q.on - 0.35, q.on + 0.35).rows]
            return 0 if len(p) < 2 else math.hypot(spread([x[0] for x in p]), spread([x[1] for x in p]))
        ways = [fn(v) for v in [q for q in stressed if top and q.stress == top]]
        if not len(ways):
            return
        checked.sizes += 1
        mid = mean(ways)
        need = limit("faceShare") * height
        if mid < need:
            add("TOO_SMALL", act.who, act.label, act.first, mid, need,
                f"the face travels {fixed(mid, 1)} pixels around a stressed word and needs {fixed(need, 1)}")

    def listens(act):
        speaker = act.to[0]
        if act.still or any(l == act.line and w == act.who for l, w, *_ in stillList):
            checked.still += 1
            return
        src = cut(act.who, act.first, act.last)
        rows, time = src.rows, src.time
        visIdx = []
        for k in range(len(rows)):
            if isShown(rows[k]):
                visIdx.append(k)
        if not len(visIdx):
            checked.hidden += 1
            return
        # Lines shorter than 0.8 s leave too little time to turn or react; count them once in shortLines.
        if act.last - act.first < 0.8 - 1e-9:
            checked.shortLines += 1
            return
        if not js_at(all_, speaker):
            add("NOT_RECORDED", act.who, act.label, act.first, 0, 0,
                f"speaker {js_text(speaker)} is not in the recording", warnings)
            return
        if len(visIdx) < 2:
            checked.hidden += 1
            return
        other = cut(speaker, act.first, act.last).rows
        def yawDiff(a, b):
            return div(abs(math.atan2(math.sin(a - b), math.cos(a - b))), DEG)
        def fn(k):
            r = rows[k]
            d = unit(sub(other[k].headAt, r.headAt))
            to = math.atan2(d[0], d[2])
            return Obj(k=k, face=arc(dot(d, r.look)), hips=yawDiff(to, r.heading), chest=yawDiff(to,
                r.heading if nil(r.chestHeading) else r.chestHeading))
        angle = [fn(v) for v in visIdx]
        if all(q.hips > limit("asideSeen") and q.chest > limit("asideSeen") and q.face >= limit("facing")
                for q in angle):
            checked.aside += 1
            add("LISTENER_ASIDE", act.who, act.label, act.first, min_(*[min_pair(q.hips, q.chest) for q in angle]),
                limit("asideSeen"), f"hears {js_text(speaker)} from the side and does not turn", warnings)
        else:
            checked.listeners += 1
            k = next((i_ for i_, q in enumerate(angle) if q.face < limit("facing")), -1)
            due = talk.words.firstWord(act.line) + limit("turnsAfter")
            # A line shorter than the time to turn is over before anybody has turned.
            if k < 0 or time(angle[k].k) > due:
                if act.last > due:
                    add("LISTENER_LATE", act.who, act.label, due, math.inf if k < 0 else time(angle[k].k) - act.first,
                        limit("turnsAfter"), f"never turns to {js_text(speaker)}" if k < 0
                        else f"turns to {js_text(speaker)} only at {fixed(time(angle[k].k), 2)} s")
            else:
                later = angle[k:]
                share = div(len([q for q in later if q.face < limit("facing")]), len(later))
                if share < limit("staysTurned"):
                    add("LISTENER_TURNS_AWAY", act.who, act.label, time(angle[k].k), share, limit("staysTurned"),
                        f"faces {js_text(speaker)} for only {fixed(100 * share, 0)} percent of the line")
        # Reaction window runs through 0.8 s after the last word, clipped when the listener begins to speak or walks away.
        wantEnd = act.last + 0.8
        shifts = [0, talk.loop, -talk.loop] if is_finite(talk.loop) else [0]
        for a in talk.acts:
            if a.role != "speaker" or a.who != act.who:
                continue
            for sh in shifts:
                sf = a.first + sh
                sl = a.last + sh
                if sf < wantEnd and sl > act.last:
                    wantEnd = min_pair(wantEnd, max_pair(act.last, sf))
        cutReact = cut(act.who, act.first, wantEnd)
        lineLast = len(rows) - 1
        reactEnd = length(cutReact.rows)
        walkedAway = False
        r0 = get(js_at(cutReact.rows, lineLast), "root")
        if truthy(r0):
            k = lineLast + 1
            while k < reactEnd:
                if math.hypot(cutReact.rows[k].root[0] - r0[0], cutReact.rows[k].root[1] - r0[1]) > 0.03:
                    reactEnd = k
                    walkedAway = True
                    break
                k += 1
        if not walkedAway and not round and wantEnd * fps > recording.end + 1e-6:
            add("NOT_RECORDED", act.who, act.label, div(recording.end, fps), div(recording.end, fps), wantEnd,
                f"recording ends at {fixed(div(recording.end, fps), 2)} s before the reaction window ends at {fixed(wantEnd, 2)} s",
                warnings)
        visReact = []
        lineVisCount = 0
        for k in range(reactEnd):
            row = cutReact.rows[k]
            if not isShown(row):
                continue
            visReact.append(Obj(idx=k, row=row))
            if k <= lineLast:
                lineVisCount += 1
        if len(visReact) < 2:
            return
        # Parent-relative pitch and roll after a ~0.1 s running median (yaw is checked by gaze turning above).
        cp = medianFilter([(q.row.chest if nil(q.row.chestRel) else q.row.chestRel)[0] for q in visReact], fps)
        cr = medianFilter([(q.row.chest if nil(q.row.chestRel) else q.row.chestRel)[2] for q in visReact], fps)
        hp = medianFilter([(q.row.head if nil(q.row.headRel) else q.row.headRel)[0] for q in visReact], fps)
        hr = medianFilter([(q.row.head if nil(q.row.headRel) else q.row.headRel)[2] for q in visReact], fps)
        chest = max_pair(spread(cp), spread(cr))
        head = max_pair(spread(hp), spread(hr))
        if chest < limit("reactsChest") and head < limit("reactsHead"):
            add("LISTENER_STILL", act.who, act.label, act.first, chest, limit("reactsChest"),
                f"chest moves only {fixed(chest, 1)} deg and head {fixed(head, 1)} deg while listening to {js_text(speaker)}")
            return
        deadN = iround(limit("deadSeconds") * fps) + 1
        if lineVisCount >= deadN:
            dChest = limit("deadChest")
            dHead = limit("deadHead")
            k = 0
            while k + deadN <= lineVisCount:
                if js_at(visReact, k + deadN - 1).idx - visReact[k].idx != deadN - 1:
                    k += 1
                    continue
                cSpan = max_pair(spanIn(cp, k, deadN), spanIn(cr, k, deadN))
                hSpan = max_pair(spanIn(hp, k, deadN), spanIn(hr, k, deadN))
                if cSpan < dChest and hSpan < dHead:
                    at = cutReact.time(visReact[k].idx)
                    add("LISTENER_STILL", act.who, act.label, at, cSpan, dChest,
                        f"chest ({fixed(cSpan, 2)} deg) and head ({fixed(hSpan, 2)} deg) stand still for {fixed(limit("deadSeconds"), 1)} s from {fixed(at, 2)} s while listening to {js_text(speaker)}")
                    break
                k += 1

    for act in talk.acts:
        if not js_at(all_, act.who):
            continue
        hands = [i for i in [0, 1] if act.hands[i]]
        if not recorded(act.first, act.last):
            add("NOT_RECORDED", act.who, act.label, act.first, 0, 0, "lies outside the recorded frames", warnings)
            continue
        if act.role == "speaker":
            span = cut(act.who, act.first, act.last)
            wider = cut(act.who, act.first - 0.2, act.last + 0.2)
            checked.lines += 1
            evenSwing(wider, act.who, act.label, [0, 1])
            if not act.still:
                stillness(span, act.who, act.label)
            seen(act, span.rows)
            v = [speedOf([r.hands[i].palm for r in span.rows], fps) for i in [0, 1]]
            rest[act.label] = div(len([_ for k, _ in enumerate(v[0]) if max_pair(v[0][k], v[1][k]) < 0.12]),
                length(v[0]))
        elif act.role == "listener":
            listens(act)
            evenSwing(cut(act.who, act.first, act.last + 0.6), act.who, act.label, hands)
        whole = cut(act.who, act["from"], act.until)
        if length(whole.rows) < 4:
            continue
        wide = [bool(not nil(js_at(act.hands, i)) and any(m.wide for m in js_at(act.hands, i).moves)) for i in [0, 1]]
        arms(whole, act.who, act.label, wide)
        darts(whole, act.who, act.label)
        kinks(whole, act.who, act.label, hands)
        if not len(hands):
            continue
        together(whole, act.who, act.label, hands)
        if len(hands) == 2:
            mirrored(whole, act.who, act.label)
        collectPaths(whole, act.who, hands)
        for i in hands:
            moves = act.hands[i].moves
            checked.hands += 1
            restingHand(act, i, moves)
            if moves[0].keep:
                continue
            strokes(act, i, moves)
            heldHand(act, i, moves)
            alike(whole, act.who, act.label, i)
    for i in range(len(paths)):
        for j in range(i + 1, len(paths)):
            x, y = paths[i], paths[j]
            if x.who != y.who or x.hand != y.hand or abs(x.at - y.at) < 0.2 or abs(x.take
                    - y.take) >= limit("repeatTime"):
                continue
            d = mean([size(sub(q, y.p[k])) for k, q in enumerate(x.p)])
            if d < limit("repeatPath"):
                add("GESTURE_REPEATED", x.who, f"{fixed(x.at, 2)} s", x.at, d, limit("repeatPath"),
                    f"the same movement of the {js_text(SIDE[x.hand])} hand again at {fixed(y.at, 2)} s")

    # A check that looked at nothing has not passed.
    planned = Obj(lines=0, listeners=0, hands=0)
    for act_2 in talk.acts:
        if act_2.role == "speaker":
            planned.lines += 1
        if act_2.role == "listener":
            planned.listeners += 1
        planned.hands += len([v for v in act_2.hands if truthy(v)])
    for name, want in entries(planned):
        got = checked.listeners + checked.aside + checked.still + checked.shortLines + checked.hidden if name == "listeners" else js_at(checked,
            name)
        if want and not got:
            add("NOTHING_CHECKED", "-", "audit", None, 0, want,
                f"none of {js_text(want)} planned {js_text(name)} was checked")
    if not length(talk.acts):
        add("NOTHING_CHECKED", "-", "audit", None, 0, 1, "the talk is empty")
    return Obj(ok=len(violations) == 0, violations=violations, warnings=warnings, checked=checked, rest=rest)

