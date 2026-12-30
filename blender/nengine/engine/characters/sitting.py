# SPDX-License-Identifier: MIT
# Translated from src/characters/sitting.js. Do not edit.
"""NEngine Ways of Sitting Planner (`SITTING_WAYS`, `waysFor`, `planSitting`, `seatRoom`)

Plans natural seated postures for any seat (library piece or measured step/kerb/wall/cushion/
floor). On a library seat the pelvis starts where this person settles (`fitSeat()`), and the back
touches the drawn back rest or stays upright. Hands always rest on something: thigh, knee, shin,
arm rest, back rest or floor. `seatRoom()` seats several people, neighbours differently.
"""
import math
from ..js import (JsTypeError, Map, Obj, RangeError, Regex, Set, assign, at as js_at, char_code, concat, default,
    define_property, div, entries as js_entries, fields, find_with, fixed, freeze_data, from_end, from_entries, get,
    has_own, imul, includes, iround, is_finite, is_nan, is_number, is_object, join, keys, length, merge, nil, number,
    omit, put, rem, same, slice_of, sort, take as js_take, text, truthy, u32, undefined)
from ..validation import sitting_audit as _sitting_audit
from . import motions as _motions
from . import seat_fit as _seat_fit
from . import sitting_legs as _sitting_legs
from ..core import three as T
from ..core.math import clamp, lerp, lerpAngle
from ..kinematics.index import distributeSpine, solve2BoneSoftIK
from ..validation.body_gate import auditBodies
from ..validation.geometry import distSegmentSegmentSq
from .figures import (HAND_PRESETS, RIG, blendHandShape, clonePose, legJoints)
from .pose_schema import clonePoseInto
from .arm_posture import readArmPosture

RAD = math.pi / 180
min_ = min
max_ = max
hypot = math.hypot
abs_ = abs
atan2 = math.atan2
asin = math.asin
sqrt = math.sqrt
cos = math.cos
sin = math.sin

_v0 = T.Vector3()
_v1 = T.Vector3()
_v2 = T.Vector3()
_v3 = T.Vector3()
_v4 = T.Vector3()
_v5 = T.Vector3()
_q0 = T.Quaternion()
_q1 = T.Quaternion()
_q2 = T.Quaternion()
_q3 = T.Quaternion()
_e0 = T.Euler(0, 0, 0, "YXZ")
_armOut = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0])
_armOpts = Obj(limbType="arm", torsoQuat=T.Quaternion(), softZone=0)
_restDir = T.Vector3(0, -0.6, 0.8)
_restPoleR = T.Vector3(-0.28, -0.8, -0.6).normalize()
_restPoleL = T.Vector3(0.28, -0.8, -0.6).normalize()
# Soft, gravity-rested hand shapes (never stiff flat boards or claws); `grasp` sits at the bottom of the palm.
HAND_REST = freeze_data(Obj(curl=0.18, cup=0.09, thumbAbduct=0.22, thumbOppose=0.12, wristPitch=0.02, wristYaw=0,
    grasp=freeze_data([0, -0.015, 0.056])))
HAND_KNEE = freeze_data(Obj(curl=0.31, cup=0.14, thumbAbduct=0.18, thumbOppose=0.14, wristPitch=0.05, wristYaw=0,
    grasp=freeze_data([0, -0.017, 0.058])))
HAND_HANG = freeze_data(Obj(curl=0.22, cup=0.10, thumbAbduct=0.16, thumbOppose=0.12, wristPitch=0.16, wristYaw=0,
    grasp=freeze_data([0, -0.016, 0.055])))

def W(name, floor, crossed, group, description):
    return freeze_data(Obj(name=name, floor=floor, crossed=crossed, group=group, description=description))

SITTING_WAYS = freeze_data(Obj(feet_down=W("feet_down", False, False, "chair",
    "Both feet planted on the ground, natural upright or settled posture."), crossed_knee=W("crossed_knee", False, True,
    "crossed", "One knee crossed over the other thigh, upper foot hanging relaxed."), ankle_on_knee=W("ankle_on_knee",
    False, True, "crossed", "Figure-four cross with outer ankle resting on the opposite thigh."),
    ankles_out=W("ankles_out", False, True, "crossed",
    "Legs stretched forward with ankles crossed and trunk leaning back."), ankles_under=W("ankles_under", False, True,
    "crossed", "Feet tucked back under an open seat with ankles crossed on the balls of the feet."),
    knees_turned=W("knees_turned", False, False, "chair", "Knees held together and angled neatly to one side."),
    forearms=W("forearms", False, False, "lean", "Leaning forward with forearms resting on the thighs, knees apart."),
    one_forward=W("one_forward", False, False, "chair",
    "One foot set ahead on the heel or sole, the other under the knee."), on_a_step=W("on_a_step", False, False, "step",
    "Low step, kerb or wall (0.10 to 0.30 m) with knees higher than the hips."), foot_on_rung=W("foot_on_rung", False,
    False, "high", "High stool or chair with one or both feet hooked onto the rail or rung."), feet_hang=W("feet_hang",
    False, False, "high", "Seat too high for the feet to reach, legs hanging asymmetrically."),
    cross_legged=W("cross_legged", True, True, "floor",
    "Seated on the floor or a cushion with shins crossed in front."), knee_up=W("knee_up", True, False, "floor",
    "Seated on the floor with one knee drawn up and the other leg folded flat."), side_saddle=W("side_saddle", True,
    True, "floor", "Seated on the floor with both legs swept to one side and one hand on the ground."),
    kneeling=W("kneeling", True, False, "floor", "Kneeling on the floor or a low cushion with shins back."),
    slouched=W("slouched", False, False, "lean", "Pelvis slid forward and trunk reclined back against a backrest."),
    arm_back=W("arm_back", False, False, "lean", "Seated with one arm draped casually along the top of the backrest.")))

# How the hands rest: `folded` one over the other in the lap, `wrist` one holds the other's wrist, `one_in_lap`, `thighs`, `knee` round the upper knee, `between` meeting between the knees.
HAND_RESTS = freeze_data(["folded", "wrist", "one_in_lap", "thighs", "knee", "between"])
LAP_RESTS = ["folded", "one_in_lap", "wrist", "thighs"]
RESTS_OF = Obj(feet_down=LAP_RESTS, one_forward=LAP_RESTS, ankles_out=LAP_RESTS, ankles_under=LAP_RESTS,
    knees_turned=LAP_RESTS, slouched=LAP_RESTS, feet_hang=LAP_RESTS, foot_on_rung=LAP_RESTS, crossed_knee=["knee",
    "knee", "wrist"], forearms=["between"])

def FALLBACK_RESTS(wayName):
    return ["folded"] if wayName == "crossed_knee" or wayName == "forearms" else []

STEP_FORMS = freeze_data(["forearms", "knees_turned", "arms_round_knees"])
SIDES = freeze_data(["right", "left"])
WAY_NAMES = freeze_data(keys(SITTING_WAYS))
SIMPLE_REFUSED = Set(["crossed_knee", "ankle_on_knee", "ankles_out", "ankles_under", "knees_turned", "cross_legged",
    "side_saddle"])
LONG_HEM_REFUSED = Set(["ankle_on_knee", "knee_up"])
LONG_COAT_REFUSED = Set(["ankles_under", "cross_legged", "kneeling", "side_saddle"])
# Ways nobody is given unasked: the hem does not yet lie well over the spread knees.
BY_NAME = Set(["cross_legged", "knee_up"])
NEAREST_ORDER = freeze_data(Obj(crossed_knee=["knees_turned", "ankles_under", "ankles_out", "one_forward", "feet_down",
    "feet_hang"], ankle_on_knee=["crossed_knee", "one_forward", "ankles_out", "feet_down", "feet_hang"],
    ankles_out=["one_forward", "feet_down", "crossed_knee", "feet_hang"], ankles_under=["knees_turned", "feet_down",
    "one_forward", "crossed_knee", "feet_hang"], knees_turned=["feet_down", "one_forward", "on_a_step", "feet_hang"],
    forearms=["on_a_step", "feet_down", "one_forward", "feet_hang"], one_forward=["feet_down", "knees_turned",
    "on_a_step", "feet_hang"], feet_down=["on_a_step", "foot_on_rung", "feet_hang", "cross_legged"],
    on_a_step=["forearms", "feet_down", "cross_legged"], foot_on_rung=["feet_hang", "feet_down"],
    feet_hang=["foot_on_rung", "feet_down", "on_a_step"], cross_legged=["kneeling", "side_saddle", "knee_up",
    "on_a_step", "feet_down"], knee_up=["cross_legged", "side_saddle", "kneeling", "on_a_step"],
    side_saddle=["cross_legged", "kneeling", "knee_up", "on_a_step"], kneeling=["cross_legged", "side_saddle",
    "on_a_step", "feet_down"], slouched=["ankles_out", "feet_down", "one_forward", "feet_hang"], arm_back=["feet_down",
    "one_forward", "crossed_knee", "feet_hang"]))

# ── Fit Checking & Refusal Messages ──────────────────────────────────────────
def hashSeed(seed, *_):
    str_ = text(default(seed, 0))
    h = 2166136261
    for i in range(len(str_)):
        h = imul(h ^ u32(char_code(str_, i)), 16777619)
    return h & 0xFFFFFFFF

def stepFormFor(options):
    return options.form if options.form and includes(STEP_FORMS,
        options.form) else STEP_FORMS[rem(hashSeed(options.seed), len(STEP_FORMS))]

def stepSolveOverrides(form):
    if form == "knees_turned":
        return Obj(form=form, startOverride=Obj(x=[0.18, 0.035], gap=[0.105, 0.015], z=[0.35, 0.05], knee=[14, 5],
            hipYaw=[6, 3]), makeOverride=lambda v, s, *_: Obj(hips=Obj(roll=0, yaw=-s * v.hipYaw, pitch=0), up=["foot",
            Obj(x=-s * (v.x - v.gap * 0.5), z=v.z, knee=-v.knee - 2, yaw=-s * 14)], low=["foot",
            Obj(x=-s * (v.x + v.gap * 0.5), z=v.z - 0.025, knee=v.knee, yaw=-s * 14)]))
    if form == "arms_round_knees":
        return Obj(form=form, startOverride=Obj(x=[0.125, 0.025], z=[0.36, 0.05], knee=[6, 4]), makeOverride=lambda v,
            s, *_: Obj(hips=Obj(roll=0, yaw=0, pitch=0), up=["foot", Obj(x=s * v.x, z=v.z, knee=v.knee, yaw=s * 6)],
            low=["foot", Obj(x=-s * v.x, z=v.z + 0.015, knee=v.knee, yaw=-s * 6)]))
    return Obj(form="forearms")

def reasonFromWhy(wayName, side, seat, why):
    if why.table > 0.002:
        return f"Knees are too high to clear the table apron ({fixed(seat.tableUnderY * 100, 0)} cm)."
    if why.armrest > 0.003:
        return f"Armrests are too close on the {text(side)} side for {text(wayName)}."
    if why.offSeat > 0.001:
        return "Seat is too shallow or high to keep the pelvis 5 cm behind the front edge."
    if why.reach > 0.005:
        return f"Seat is too high ({fixed(seat.top, 2)} m) for feet to reach in {text(wayName)}."
    if why.shinSeat > 0.004 or why.shoeSeat > 0.004:
        return "Seat frame or stretcher blocks the ankles underneath." if wayName == "ankles_under" else "Seat structure blocks the legs in this posture."
    if why.seat > 0.005 or why.floor > 0.003:
        return f"Seat height ({fixed(seat.top, 2)} m) does not fit {text(wayName)} for this stature."
    return f"Legs or shoes cannot clear cleanly in {text(wayName)} on this seat."

def checkWaySide(figure, seat, wayName, side, opts=undefined):
    if opts is undefined:
        opts = Obj()
    s = figure.dims.scale
    meta = js_at(SITTING_WAYS, wayName)
    if not meta:
        return Obj(fits=False, why=f"Unknown sitting way \"{text(wayName)}\".", solved=None)
    if not figure.garments and SIMPLE_REFUSED.has(wayName):
        return Obj(fits=False, why="Needs `garments: 'continuous'`, the legs of a simple figure cannot give way.",
            solved=None)
    hem = _sitting_legs.effectiveHemOf(figure)
    longCoat = hem < -0.30 and not _sitting_legs.hasApronOf(figure)
    if hem < -0.30 and LONG_HEM_REFUSED.has(wayName):
        return Obj(fits=False, why="Long coat, skirt or apron (hem below -0.30) would tent over the raised leg.",
            solved=None)
    if longCoat and (not meta.floor and seat.top <= 0.34 or LONG_COAT_REFUSED.has(wayName) or wayName == "foot_on_rung"
            and seat.rail and seat.rail.z < seat.front + 0.02):
        return Obj(fits=False,
            why=f"Long coat or skirt (hem below -0.30) catches against the folded shins in {text(wayName)}.",
            solved=None)
    if get(figure.footwear, "over") and (wayName == "knee_up" or wayName == "kneeling" or wayName == "crossed_knee"
            or wayName == "ankles_under" or meta.crossed and seat.top <= 0.34):
        return Obj(fits=False, why=f"High rigid boots cannot fold sharply against the other leg in {text(wayName)}.",
            solved=None)

    clearW = min_(seat.width, seat.armClearL - seat.armClearR)
    wideForCross = clearW >= max_(0.56, 0.65 * s) and seat.depth >= 0.50 * s and not seat.rail and seat.top <= 0.52
    if meta.floor:
        if seat.top > 0.12 and not wideForCross if wayName == "cross_legged" else seat.top > 0.12:
            return Obj(fits=False,
                why=f"{text(wayName)} is a floor posture and does not fit a raised seat ({fixed(seat.top, 2)} m).",
                solved=None)
    elif wayName == "on_a_step":
        if seat.top < 0.095 or seat.top > 0.305:
            return Obj(fits=False,
                why=f"Seat height ({fixed(seat.top, 2)} m) is outside the step range (0.10 to 0.30 m).", solved=None)
    elif seat.top < 0.13:
        return Obj(fits=False,
            why=f"Seat ({fixed(seat.top, 2)} m) is too low for {text(wayName)}; use a floor posture.", solved=None)
    if wayName == "ankles_under" and not seat.open:
        return Obj(fits=False, why="Seat is closed below, so the ankles cannot tuck underneath.", solved=None)
    if wayName == "foot_on_rung" and not seat.rail:
        return Obj(fits=False, why="Seat has no foot rail or rung.", solved=None)
    if (wayName == "arm_back" or wayName == "slouched") and not seat.hasBack:
        return Obj(fits=False, why=f"Seat has no backrest for {text(wayName)}.", solved=None)
    if wayName == "arm_back" and seat.backTop and seat.backTop.y > seat.top + 0.48 * s:
        return Obj(fits=False,
            why=f"Backrest top ({fixed(seat.backTop.y, 2)} m) is above shoulder height for arm_back.", solved=None)
    if wayName == "feet_hang" and seat.top - 0.444 * s < 0.06:
        return Obj(fits=False,
            why="Feet reach the ground on this seat (feet_hang needs at least 6 cm below the soles).", solved=None)
    if wayName == "ankle_on_knee":
        room = seat.armClearL if side == "left" else -seat.armClearR
        if room < 0.35 * s:
            return Obj(fits=False,
                why=f"Armrests are too close on the {text(side)} side ({fixed(room * 100, 0)} cm) for ankle_on_knee.",
                solved=None)
    if wayName == "forearms" and (seat.armClearL < 0.28 or -seat.armClearR < 0.28):
        return Obj(fits=False, why="Armrests or side walls are too narrow for elbows on the thighs in forearms.",
            solved=None)
    if wayName == "knees_turned" and min_(seat.armClearL,
            -seat.armClearR) < 0.30 and seat.drawn and not truthy(seat.drawn.fit.back):
        return Obj(fits=False, why="Side walls are too narrow to turn the knees in front of the seat.", solved=None)
    if wayName == "kneeling" and seat.hasBack:
        return Obj(fits=False, why="Seat backrest blocks the heels behind the hips in kneeling.", solved=None)

    solveOpts = stepSolveOverrides(stepFormFor(opts)) if wayName == "on_a_step" else Obj()
    solved = _sitting_legs.solveSittingLegs(figure, wayName, side, seat, solveOpts)
    if not solved.ok and wayName == "on_a_step" and not opts.form:
        for f in STEP_FORMS:
            if f == solveOpts.form:
                continue
            altOpts = stepSolveOverrides(f)
            alt = _sitting_legs.solveSittingLegs(figure, wayName, side, seat, altOpts)
            if alt.ok:
                solveOpts = altOpts
                solved = alt
                break
    if not solved.ok and wayName == "foot_on_rung":
        both = _sitting_legs.solveSittingLegs(figure, wayName, side, seat, Obj(bothOnRail=True))
        if both.ok:
            solved = both
    if not solved.ok:
        return Obj(fits=False, why=reasonFromWhy(wayName, side, seat, solved.why), solved=solved)
    if wayName == "arm_back" and seat.backTop:
        backZ = seat.backFaceZ if is_finite(seat.backFaceZ) else seat.backTop.z
        if solved.hips.dz * s - backZ > 0.28 * s:
            return Obj(fits=False, why="Backrest is too far behind the hips to drape an arm over it in arm_back.",
                solved=solved)
    if wayName == "on_a_step" and 0.5 * (solved.legs[0].knee[1] + solved.legs[1].knee[1]) <= solved.hips.dy + 0.01:
        return Obj(fits=False, why="Knees are not above the hips on this seat.", solved=solved)
    if wayName == "slouched":
        backDz = seat.drawn.fit.z if seat.drawn else (seat.backFaceZ if is_finite(seat.backFaceZ)
            else seat.backZ) + 0.13 * s
        if solved.hips.dz * s - backDz < 0.075:
            return Obj(fits=False, why="Seat is too shallow to slouch 8 cm forward while staying on the seat.",
                solved=solved)
        slLean = _sitting_legs.leanToBack(figure, seat, solved.hips.dx * s, solved.hips.dz * s, solved.hips.dy * s,
            40 * RAD)
        if nil(slLean) or is_nan(slLean) or slLean < 10 * RAD:
            return Obj(fits=False, why="Backrest cannot be reached while slouched forward on this seat.", solved=solved)
    restPool = [None, *(js_at(RESTS_OF, wayName) or []), *FALLBACK_RESTS(wayName)]
    clearOk = any(clearPose(figure, seat, solved, solveOpts.form or None, rest) for rest in restPool)
    if not clearOk and wayName == "on_a_step" and not opts.form:
        for f in STEP_FORMS:
            if f == solveOpts.form:
                continue
            altOpts_2 = stepSolveOverrides(f)
            alt_2 = _sitting_legs.solveSittingLegs(figure, wayName, side, seat, altOpts_2)
            if alt_2.ok and 0.5 * (alt_2.legs[0].knee[1]
                    + alt_2.legs[1].knee[1]) > alt_2.hips.dy + 0.01 and any(clearPose(figure, seat, alt_2,
                    altOpts_2.form or None, rest) for rest in restPool):
                solveOpts = altOpts_2
                solved = alt_2
                clearOk = True
                break
    if not clearOk:
        return Obj(fits=False, why=f"Arms, legs or coat find no clear place on this seat in {text(wayName)}.",
            solved=solved)
    return Obj(fits=True, why="", solved=solved, form=solveOpts.form or None)

def toCloth(figure, at):
    """Distance of a place on the stage from the drawn coat, m."""
    mesh = figure.garments.parts[0]
    pos = mesh.geometry.attributes.position.array
    p = mesh.worldToLocal(T.Vector3(*at))
    least = math.inf
    for k in range(0, len(pos), 3):
        least = min_(least, (pos[k] - p.x) ** 2 + (pos[k + 1] - p.y) ** 2 + (pos[k + 2] - p.z) ** 2)
    return sqrt(least) * mesh.getWorldScale(p).x

_clear = Map()

def clearPose(figure, seat, solved, form=undefined, rest=undefined):
    """The last word on a way: `buildSittingPose()` if the dressed person, drawn in it, passes through neither itself nor the
    seat and forearms rest, else `null`. Hands that rest together move the way the check points until they only touch.
    Asked once for each solution and rest.
    """
    if form is undefined:
        form = None
    if rest is undefined:
        rest = None
    if not figure.garments or figure.garments.resting or not figure.pose:
        return buildSittingPose(figure, seat, solved, Obj(form=form, rest=rest))
    if not _clear.has(figure):
        _clear.set(figure, Map())
    known = _clear.get(figure)
    if not known.has(solved):
        known.set(solved, Map())
    asked = known.get(solved)
    if not asked.has(rest):
        hidden = []
        for o in [figure.root, seat.piece]:
            up_2 = o
            while up_2:
                if not up_2.visible:
                    hidden.append(up_2)  # a stage may be planned before it is shown
                    up_2.visible = True
                up_2 = up_2.parent
        before = clonePose(figure.pose)
        built = buildSittingPose(figure, seat, solved, Obj(form=form, rest=rest))
        pose = built.pose
        alone = T.Object3D()  # looks at the seat only, whatever else stands on the stage
        alone.children = [figure.root if nil(seat.piece) else seat.piece]
        def look(limits=undefined, *_):
            def evalFrame(*_):
                figure.applyPose(pose)
                figure.root.updateMatrixWorld(True)
            return auditBodies(Obj(limits=limits, root=alone, figures=[figure], evalFrame=evalFrame, frames=[0],
                stage="exact", things=bool(seat.piece)))
        # resting hands only just touch: small movements must not press them in
        light = Obj(default=0.0015, upperarmTrunk=0.0015)
        report = look(light)
        moved = [0, 0]
        far = False
        round = 0
        while round < 9 and not report.ok:
            over = "R" if built.hands[0].on == "hand" else "L" if built.hands[1].on == "hand" else ""
            for v in slice_of(report.violations, 0, 3):
                # An arm beside the coat: the elbow opens a little. An arm on the coat's lap and everything else: the hand moves.
                inCoat = Regex("^(upperarm[LR],.*|forearm[LR],trunk|trunk,forearm[LR]|.*,upperarm[LR])$").test(f"{text(v.partA)},{text(v.partB)}") and Regex("arm([LR])").exec(f"{text(v.partA)},{text(v.partB)}")
                if truthy(inCoat) and not get(v.wayOut, 1) > 0.7 * math.hypot(*v.wayOut):
                    i_2 = 1 if js_at(inCoat, 1) == "L" else 0
                    pose.hands[i_2].swivel += 0.1 if figure.standingSwivel > -0.5 else -0.1
                    moved[i_2] += 1e-6
                    continue
                def arm(part, *_):
                    return from_end(part, -1) if Regex("^(hand|forearm)[LR]$").test(part if truthy(part)
                        else "") else ""
                A = arm(v.partA)
                B = arm(v.partB)
                own = B if B and (not A or B == over) else A
                if not own or not v.wayOut:
                    continue
                # the belly breathes
                i = 1 if own == "L" else 0
                sign = (1 if own == A else -1) * (1.8 if Regex("trunk").test(v.partA + v.partB) else 1.1)
                for c in range(3):
                    pose.hands[i].pos[c] += sign * v.wayOut[c]
                moved[i] += math.hypot(*v.wayOut)
            if (far := any(m > (0.07 if Regex("hand|between").test(built.hands[i].on) else 0.032 if rest else 0.052)
                    * figure.dims.scale for i, m in enumerate(moved))):
                break  # no longer resting
            report = look(light)
            round += 1
        if not report.ok:
            report = look()
        # Gravity-settle resting hands cleanly onto the drawn thigh, knee, ankle, backrest, cloth lap, armrest, or lower hand
        # ONLY when a hand's measured support gap exceeds 4 mm (skips zero-float poses cleanly for speed).
        maxGap = 0.0046 * figure.dims.scale
        initGaps = None
        if report.ok:
            figure.applyPose(pose)
            figure.root.updateMatrixWorld(True)
            initGaps = _sitting_audit.measureSeatedHandGaps(figure, seat, solved.wayName, solved.side, pose, maxGap)
            gapTrig = (0.003 if solved.wayName == "cross_legged" else 0.004) * figure.dims.scale
            def needSettle(i):
                on = built.hands[i].on if truthy(built.hands[i].on) else ""
                return initGaps[i] > (0.002 * figure.dims.scale if on == "crossed_knee" else gapTrig)
            if needSettle(0) or needSettle(1):
                handTight = Obj(default=0.0004, upperarmTrunk=0.0015)
                lowerFirst = [0, 1] if pose.hands[0].pos[1] <= pose.hands[1].pos[1] else [1, 0]
                anyDropped = False
                for i in lowerFirst:
                    on = built.hands[i].on if truthy(built.hands[i].on) else ""
                    if not Regex("^(thigh|lap|crossed_knee|crossed_thigh|knee|ankle|shin|hand|armrest|backrest|floor|between|forearm_on_thigh|raised_knee)$").test(on):
                        continue
                    if not (anyDropped and on == "hand") and not needSettle(i):
                        continue
                    handRe = Regex("^(hand|palm|thumb|index|middle|ring|little)L$") if i else Regex("^(hand|palm|thumb|index|middle|ring|little)R$")
                    upperRe = Regex("^upperarmL$") if i else Regex("^upperarmR$")
                    arFloorY = (seat.root.y if truthy(seat.root.y) else 0) + ((seat.armRests[i].y
                        if nil(got := seat.armRests[i].topAt(placeLocalOf(seat.root, pose.hands[i].pos)[2])) else got)
                        if seat.armRests[i].topAt
                        else seat.armRests[i].y) + 0.016 * figure.dims.scale if on == "armrest" and get(seat.armRests,
                        i) else (seat.root.y if truthy(seat.root.y)
                        else 0) + seat.backTop.y + 0.008 * figure.dims.scale if on == "backrest" and seat.backTop else -math.inf
                    dropped = 0
                    deepSettle = Regex("^(crossed_knee|between|forearm_on_thigh|raised_knee|ankle|shin|hand|backrest)$").test(on)
                    maxDrop = (0.11 if Regex("^(between|forearm_on_thigh|raised_knee)$").test(on) else 0.072
                        if deepSettle else 0.036) * figure.dims.scale
                    steps = [0.024, 0.012, 0.006, 0.003,
                        0.0015] if Regex("^(between|forearm_on_thigh|raised_knee)$").test(on) else [0.018, 0.009, 0.004,
                        0.002] if deepSettle else [0.012, 0.006, 0.003, 0.0015]
                    swStep = 0.12 if figure.standingSwivel > -0.5 else -0.12
                    for step in steps:
                        d = step * figure.dims.scale
                        while dropped + d <= maxDrop and pose.hands[i].pos[1] - d >= arFloorY:
                            prevSw = pose.hands[i].swivel
                            pose.hands[i].pos[1] -= d
                            # Single fast check with handTight first: if handTight passes, default passes automatically.
                            tryTight = look(handTight)
                            ownOk = tryTight.ok
                            if not ownOk and not any(handRe.test(v.partA or "") or handRe.test(v.partB or "")
                                    for v in tryTight.violations):
                                defRep = look()
                                if not defRep.ok and all(upperRe.test(v.partA or "") or upperRe.test(v.partB or "")
                                        for v in defRep.violations):
                                    pose.hands[i].swivel = prevSw + swStep
                                    swRep = look()
                                    if swRep.ok and (not rest or readArmPosture(figure, i).abduction <= 22.5):
                                        defRep = swRep
                                    else:
                                        pose.hands[i].swivel = prevSw
                                ownOk = defRep.ok
                            if ownOk:
                                dropped += d
                                anyDropped = True
                            else:
                                pose.hands[i].pos[1] += d
                                pose.hands[i].swivel = prevSw
                                break
                    if dropped > 0:
                        figure.applyPose(pose)
                        figure.root.updateMatrixWorld(True)
                if anyDropped:
                    initGaps = None
        # The upper hand still lies on the other hand or its wrist, the lower one on a thigh, and no elbow stands out.
        legs = [legJoints(figure, pose, 0), legJoints(figure, pose, 1)]
        # a coat's lap spans above the gap of the thighs
        def off(h, i):
            return Regex("lap|thigh").test(h.on) and min([sqrt(distSegmentSegmentSq(*pose.hands[i].pos,
                *pose.hands[i].pos, *l.hip, *l.knee)) for l in legs],
                default=math.inf) > 0.155 * figure.dims.scale and toCloth(figure,
                pose.hands[i].pos) > 0.09 * figure.dims.scale
        up = next((i_ for i_, h in enumerate(built.hands) if h.on == "hand"), -1) if rest else -1
        p = pose.hands[max_(0, up)].pos
        apart = up >= 0 and sqrt(distSegmentSegmentSq(*p, *p, *js_at(figure.state.hands, 1 - up).elbow.toArray(),
            *js_at(pose.hands, 1 - up).pos)) > 0.135 * figure.dims.scale or rest and any(off(built.hands[i],
            i) or readArmPosture(figure, i).abduction > 23 for i in [0, 1])
        # Without a rest, an arm that was moved must still lie on the cloth or flush on an armrest with its elbow in.
        most = 90 if solved.wayName == "arm_back" else 35 if Regex("cross_legged|ankle_on_knee").test(solved.wayName) or form == "arms_round_knees" else 25
        def arFloat(h, i):
            if h.on != "armrest":
                return False
            ar = get(seat.armRests, i)
            if not ar:
                return True
            sc = figure.dims.scale
            hemF = _sitting_legs.effectiveHemOf(figure)
            sleevePad = (0.014 if hemF < -0.30 else 0.011 if hemF < -0.15 else 0.005) * sc
            palmLoc = placeLocalOf(seat.root, pose.hands[i].pos)
            wristLoc = placeLocalOf(seat.root, figure.state.hands[i].wrist.toArray())
            elbowLoc = placeLocalOf(seat.root, figure.state.hands[i].elbow.toArray())
            halfArm = max_(0.095 * sc, (ar.width or 0.05) * 1.1 + 0.06 * sc)
            bestGap = math.inf
            pTop = ar.topAt(palmLoc[2]) if ar.topAt else ar.y
            if not nil(pTop) and abs_(palmLoc[0] - (ar.xAt(palmLoc[2]) if ar.xAt else ar.x)) <= halfArm:
                bestGap = min_(bestGap, palmLoc[1] - 0.022 * sc - pTop)
            for frac in [0.10, 0.35, 0.65, 1.0]:
                fx = lerp(elbowLoc[0], wristLoc[0], frac)
                fy = lerp(elbowLoc[1], wristLoc[1], frac)
                fz = lerp(elbowLoc[2], wristLoc[2], frac)
                fTop = ar.topAt(fz) if ar.topAt else ar.y
                if not nil(fTop) and abs_(fx - (ar.xAt(fz) if ar.xAt else ar.x)) <= halfArm:
                    rad = lerp(0.052, 0.038, frac) * sc + sleevePad
                    bestGap = min_(bestGap, fy - rad - fTop)
            return bestGap > 0.006 * sc
        if not rest:
            for i in [0, 1]:
                onHighArm = built.hands[i].on == "armrest" and get(seat.armRests,
                    i) and seat.armRests[i].y > pose.hips.dy + 0.10 * figure.dims.scale
                sideMost = max_(most, 46) if onHighArm else most
                abd = readArmPosture(figure, i).abduction
                # Articulated shoulders shift slightly inward relative to `predictArm()`, so a high-armrest swivel can land
                # a degree over 46.5 deg; tuck it slightly inward while staying clear before discarding the armrest pose.
                if onHighArm and report.ok and abd > 46.5:
                    swIn = -0.06 if figure.standingSwivel > -0.5 else 0.06
                    step = 0
                    while step < 3 and abd > 45.5:
                        prevSw = pose.hands[i].swivel
                        pose.hands[i].swivel = prevSw + swIn
                        if look().ok:
                            abd = readArmPosture(figure, i).abduction
                            initGaps = None
                        else:
                            pose.hands[i].swivel = prevSw
                            figure.applyPose(pose)
                            figure.root.updateMatrixWorld(True)
                            break
                        step += 1
                if not far:
                    far = abd > (90 if solved.wayName == "arm_back" else 46.5) or moved[i] > 0 and (abd > sideMost
                        or off(built.hands[i], i))
        ok = report.ok and not apart and not (far and not rest) and built.lifted <= 0.06 * figure.dims.scale
        if ok:
            def fn():
                figure.applyPose(pose)
                figure.root.updateMatrixWorld(True)
                return _sitting_audit.measureSeatedHandGaps(figure, seat, solved.wayName, solved.side, pose, maxGap)
            gaps = initGaps or fn()
            if gaps[0] > maxGap or gaps[1] > maxGap:
                ok = False
        figure.applyPose(before)
        figure.root.updateMatrixWorld(True)
        for o in hidden:
            o.visible = False
        asked.set(rest, built if ok else None)
    return asked.get(rest)

def clearSittingPose(figure, seat, solved):
    """`buildSittingPose()` with the first places for both hands that `clearPose()` accepts, or as it is where none does."""
    for rest in [None, *(js_at(RESTS_OF, solved.wayName) or [])]:
        built = clearPose(figure, seat, solved, None, rest)
        if built:
            return built
    return buildSittingPose(figure, seat, solved)

def waysFor(figure, seat, options=undefined):
    """Every way of sitting with `{ way, fits, sides, why, byName }`: `sides` are the legs that can lead or lie on top, `why` says what is in the way."""
    if options is undefined:
        options = Obj()
    norm = _sitting_legs.normalizeSeat(figure, seat, options)
    def fn(way):
        checks = [merge(Obj(side=side), checkWaySide(figure, norm, way, side, options)) for side in [side
            for side in SIDES if not options.side or side == options.side]]
        sides = [c.side for c in [c for c in checks if c.fits]]
        return Obj(way=way, byName=BY_NAME.has(way), fits=len(sides) > 0, sides=sides,
            why="" if len(sides) else checks[0].why)
    return [fn(v) for v in WAY_NAMES]

# ── Spine & Surface-Bound Hand Placement (Never Floating) ────────────────────
def makeSpineDist(pitch, yaw=undefined, roll=undefined):
    if yaw is undefined:
        yaw = 0
    if roll is undefined:
        roll = 0
    return distributeSpine(pitch, yaw, roll, Obj(gazeStabilize=0, pitchWeights=[0.42, 0.58, 0], yawWeights=[0.14, 0.86,
        0], rollWeights=[0.35, 0.65, 0], cervicalCoupling=0))

def handQuat(rootYaw, pitch=undefined, localYaw=undefined, roll=undefined):
    if pitch is undefined:
        pitch = 0
    if localYaw is undefined:
        localYaw = 0
    if roll is undefined:
        roll = 0
    return _q0.setFromEuler(_e0.set(pitch, rootYaw + localYaw, roll, "YXZ")).toArray()

def torsoAndShoulder(figure, pose, i):
    side = 1 if i else -1
    s = figure.dims.scale
    h = pose.hips
    sd = pose.spineDistribution or makeSpineDist(pose.spine.pitch or 0, pose.spine.yaw or 0, pose.spine.roll or 0)
    qLum = _q1.setFromEuler(_e0.set(h.pitch or 0, h.yaw or 0, h.roll or 0,
        "YXZ")).clone().multiply(_q2.setFromEuler(_e0.set(sd.lumbar.pitch or 0, sd.lumbar.yaw or 0, sd.lumbar.roll or 0,
        "YXZ")))
    qThor = qLum.clone().multiply(_q3.setFromEuler(_e0.set(sd.thoracic.pitch or 0, sd.thoracic.yaw or 0,
        sd.thoracic.roll or 0, "YXZ")))
    _v0.set(0, RIG.lumbarY * s, 0).applyQuaternion(qLum)
    _v1.set(side * figure.dims.shoulderX, (RIG.shoulderY - RIG.lumbarY) * s, 0).applyQuaternion(qThor)
    return Obj(shoulder=[(h.dx or 0) + _v0.x + _v1.x, (h.dy or 0) + _v0.y + _v1.y, (h.dz or 0) + _v0.z + _v1.z],
        qLum=qLum, qThor=qThor)

def predictArm(figure, pose, i, goal, swivel, pitch, localYaw, roll):
    side = 1 if i else -1
    s = figure.dims.scale
    eDrop = 0.035 if figure.dims.articulated else 0
    l1 = (RIG.upperArm + eDrop) * s
    l2 = (RIG.forearm - eDrop) * s
    src = torsoAndShoulder(figure, pose, i)
    shoulder, qLum, qThor = src.shoulder, src.qLum, src.qThor
    qHand = _q0.setFromEuler(_e0.set(pitch, localYaw, roll, "YXZ"))
    _v2.set(0, -0.0205 * s, 0.055 * s).applyQuaternion(qHand)
    target = [goal[0] - _v2.x, goal[1] - _v2.y, goal[2] - _v2.z]
    dx = target[0] - shoulder[0]
    dy = target[1] - shoulder[1]
    dz = target[2] - shoulder[2]
    dist = hypot(dx, dy, dz)
    lim = figure.dims.armReach * 0.93
    if dist > lim and dist > 1e-6:
        k = lim / dist
        put(target, 0, shoulder[0] + dx * k)
        put(target, 1, shoulder[1] + dy * k)
        put(target, 2, shoulder[2] + dz * k)

    _armOpts.torsoQuat.copy(qThor)

    _armOpts.softZone = 0.004 * (l1 + l2)
    solve2BoneSoftIK(shoulder, target, l1, l2, -side * (0.28 + swivel), _armOpts, _armOut)
    origin = _v0.set(*shoulder)
    eff = _v1.set(*_armOut.end)
    mid = _v2.set(*_armOut.mid)
    if not nil(figure.standingSwivel) and abs_(figure.standingSwivel + 0.08) < 0.05:
        dir = _v3.subVectors(eff, origin)
        len_ = max_(1e-5, dir.length())
        dir.divideScalar(len_)
        along = div(l1 * l1 - l2 * l2 + len_ * len_, 2 * len_)
        rad = sqrt(max_(0, l1 * l1 - along * along))
        localDir = _v4.copy(dir).applyQuaternion(_q1.copy(qThor).invert())
        pole = _v5.copy(_restPoleL if side > 0 else _restPoleR).applyQuaternion(_q2.setFromUnitVectors(_restDir,
            localDir))
        if swivel:
            pole.applyAxisAngle(localDir, side * swivel)
        mid.copy(origin).addScaledVector(dir, along).addScaledVector(pole.applyQuaternion(qThor).normalize(), rad)
    _v3.set(0, -0.010 * s, 0.112 * s).applyQuaternion(qHand)
    return Obj(shoulder=shoulder, elbow=[mid.x, mid.y, mid.z], wrist=[eff.x, eff.y, eff.z], tip=[eff.x + _v3.x,
        eff.y + _v3.y, eff.z + _v3.z], qLum=qLum, qThor=qThor)

def placeGroundedHand(figure, pose, seat, legsM, i, spots, prevArm=None, maxAbdDeg=22.8):
    s = figure.dims.scale
    side = 1 if i else -1
    fill = 0.94 + 0.06 * figure.build
    hem = _sitting_legs.effectiveHemOf(figure)
    apron = _sitting_legs.hasApronOf(figure)
    clothPad = ((0.015 if hem < -0.30 else 0.005 if hem < -0.16 else 0) + (0.026 if apron else 0)) * s
    uR = 0.056 * s
    fR = 0.052 * s
    hR = 0.035 * s
    thighR = 0.081 * fill * s + clothPad
    shinR = 0.068 * fill * s + (0.020 * s if apron else 0)
    relaxed = not nil(figure.standingSwivel) and abs_(figure.standingSwivel + 0.08) < 0.05
    swList = [0, -0.08, 0.08, -0.16, 0.16, -0.24, 0.24, 0.34, 0.46, 0.60, 0.76] if relaxed else [-0.52, -0.74, -0.96,
        -1.24, -1.48, -0.30, -0.08]
    hx = pose.hips.dx or 0
    hy = pose.hips.dy or 0
    hz = pose.hips.dz or 0
    solids = seat.solids
    trunkCloth = ((0.028 if hem < -0.30 else 0.011 if hem < -0.15 else 0.005) + (0.018 if apron else 0)) * s
    rzRatio = 0.80 if figure.build > 1.05 or hem < -0.30 else 0.74

    def evalSpot(sp, sw):
        pitch = default(sp.pitch, 0.06)
        localYaw = default(sp.localYaw, -side * 0.18)
        roll = default(sp.roll, 0)
        arm = predictArm(figure, pose, i, sp.pt, sw, pitch, localYaw, roll)
        invLum = _q1.copy(arm.qLum).invert()
        invThor = _q2.copy(arm.qThor).invert()
        targetClear = (-0.012 if sp.free else 0.006) * s
        _v3.set(0, RIG.lumbarY * s, 0).applyQuaternion(arm.qLum)
        tx = hx + _v3.x
        ty = hy + _v3.y
        tz = hz + _v3.z
        pen = 0
        worst = math.inf
        def note(c, w=undefined, *_):
            nonlocal worst, pen
            if w is undefined:
                w = 1
            if c < worst:
                worst = c
            if c < targetClear:
                pen += w * (targetClear - c) ** 2
        for a, b, r, t0 in [[arm.shoulder, arm.elbow, uR * 0.94, 0.42], [arm.elbow, arm.wrist, fR, 0], [arm.wrist,
                arm.tip, hR, 0]]:
            for k in range(4 + 1):
                t = lerp(t0, 1, div(k, 4))
                px = lerp(a[0], b[0], t)
                py = lerp(a[1], b[1], t)
                pz = lerp(a[2], b[2], t)
                _v0.set(px - hx, py - hy, pz - hz).applyQuaternion(invLum)
                yRig = div(_v0.y, s)
                if yRig > RIG.lumbarY:
                    _v0.set(px - tx, py - ty, pz - tz).applyQuaternion(invThor)
                    yRig = RIG.lumbarY + div(_v0.y, s)
                if yRig < (-0.18 if hem < -0.30 else -0.08) or yRig > 0.48:
                    continue
                rx = (lerp(0.178, 0.208, clamp((yRig - 0.24) / 0.22, 0, 1)) if yRig > 0.24
                    else 0.174) * figure.build * s + trunkCloth
                note((hypot(div(_v0.x, rx), div(_v0.z, rx * rzRatio)) - 1) * rx * rzRatio - r, 2.8)
        isEdge = sp.on == "knee" or sp.on == "crossed_knee" or sp.on == "ankle"
        isForearmRest = sp.on == "forearm_on_thigh" or sp.on == "raised_knee"
        faEnd = [lerp(arm.elbow[0], arm.wrist[0], 0.96 if isForearmRest else 0.70), lerp(arm.elbow[1], arm.wrist[1],
            0.96 if isForearmRest else 0.70), lerp(arm.elbow[2], arm.wrist[2], 0.96 if isForearmRest else 0.70)]
        palmR = 0.014 * s if sp.on == "ankle" else 0.008 * s if isEdge else 0.016 * s
        ankPad = 0.058 * s if sp.on == "ankle" else 0.095 * s
        faThighR = fR + 0.006 * s if isForearmRest else fR
        for li in range(2):
            L = legsM[li]
            note(sqrt(distSegmentSegmentSq(*arm.elbow, *faEnd, *L.hip, *L.knee)) - (faThighR + thighR),
                2.2 if isForearmRest else 3)
            note(sqrt(distSegmentSegmentSq(*arm.elbow, *arm.wrist, *L.knee, *L.ankle)) - (fR + shinR), 3)
            note(sqrt(distSegmentSegmentSq(*arm.wrist, *arm.tip, *L.hip, *L.knee)) - (palmR + thighR),
                1.2 if isEdge else 3)
            note(sqrt(distSegmentSegmentSq(*arm.wrist, *arm.tip, *L.knee, *L.ankle)) - (palmR + shinR),
                1.5 if isEdge else 3.5)
            note(sqrt(distSegmentSegmentSq(*arm.shoulder, *arm.elbow, *L.hip, *L.knee)) - (uR + thighR), 2)
            note(sqrt(distSegmentSegmentSq(*arm.shoulder, *arm.elbow, *L.knee, *L.ankle)) - (uR + shinR), 2)
            note(hypot(arm.wrist[0] - L.ankle[0], arm.wrist[1] - L.ankle[1], arm.wrist[2] - L.ankle[2]) - (hR + ankPad),
                2.5)
            note(hypot(arm.tip[0] - L.ankle[0], arm.tip[1] - L.ankle[1], arm.tip[2] - L.ankle[2]) - (hR + ankPad + 0.005
                * s), 2.5)
        uax = arm.elbow[0] - arm.shoulder[0]
        uay = arm.elbow[1] - arm.shoulder[1]
        uaz = arm.elbow[2] - arm.shoulder[2]
        fax = arm.wrist[0] - arm.elbow[0]
        fay = arm.wrist[1] - arm.elbow[1]
        faz = arm.wrist[2] - arm.elbow[2]
        fold = (uax * fax + uay * fay + uaz * faz) / ((hypot(uax, uay, uaz) or 1) * (hypot(fax, fay, faz) or 1))
        if fold < -0.45:
            note((fold + 0.45) * 0.08 * s, 2)
        if prevArm:
            note(sqrt(distSegmentSegmentSq(*arm.wrist, *arm.tip, *prevArm.wrist,
                *prevArm.tip)) - (0.082 * s if sp.clasp else 4.2 * hR), 5)
            note(sqrt(distSegmentSegmentSq(*arm.wrist, *arm.tip, *prevArm.elbow, *prevArm.wrist)) - (hR + fR), 3.5)
            note(sqrt(distSegmentSegmentSq(*arm.elbow, *arm.wrist, *prevArm.elbow, *prevArm.wrist)) - 2 * fR, 2)
        if not sp.onFloor:
            note(arm.elbow[1] - fR, 2)
            note(arm.wrist[1] - hR, 2)
            note(arm.tip[1] - hR, 2)
        for si in range(len(solids)):
            sol = solids[si]
            ar = get(seat.armRests, i)
            risesAboveArm = sol.maxY > ar.y + 0.035 if ar else False
            isOwnArmSolid = sp.on == "armrest" and ar and (sol.minX > 0.06 if i
                else sol.maxX < -0.06) and sol.maxY > seat.top + 0.05 and (not risesAboveArm
                or sol.maxZ > default(ar.zMin, -math.inf) and sol.minZ < default(ar.zMax, math.inf))
            if isOwnArmSolid and ar.topAt:
                # Test against the sampled curved armrest top where sampled; outside the armrest span
                # (e.g. a rising wrap/backrest behind `zMin`), fall back to the solid box so elbows cannot clip it.
                for a, b, rad, t0 in [[arm.shoulder, arm.elbow, uR + 0.010 * s, 0.28], [arm.elbow, arm.wrist,
                        fR + 0.012 * s, 0.12], [arm.wrist, arm.tip, 0.014 * s, 0]]:
                    for k in range(3 + 1):
                        t = lerp(t0, 1, div(k, 3))
                        px = lerp(a[0], b[0], t)
                        py = lerp(a[1], b[1], t)
                        pz = lerp(a[2], b[2], t)
                        surf = ar.topAt(pz)
                        if not nil(surf):
                            if abs_(px - ar.xAt(pz)) < (ar.width or 0.05) + 0.045 * s:
                                note(py - rad - surf, 3.0)
                        elif risesAboveArm:
                            dx = sol.minX - px if px < sol.minX else px - sol.maxX if px > sol.maxX else 0
                            dy = sol.minY - py if py < sol.minY else py - sol.maxY if py > sol.maxY else 0
                            dz = sol.minZ - pz if pz < sol.minZ else pz - sol.maxZ if pz > sol.maxZ else 0
                            note(hypot(dx, dy, dz) - rad if dx or dy or dz else -min_(px - sol.minX, sol.maxX - px,
                                py - sol.minY, sol.maxY - py, pz - sol.minZ, sol.maxZ - pz) - rad, 2.8)
                continue
            onArmTop = sp.on == "armrest" and abs_(sol.maxY - default(sp.armY, -9)) < 0.05
            for a, b, r, t0 in [[arm.shoulder, arm.elbow, uR + 0.015 * s, 0.08], [arm.elbow, arm.wrist, fR + 0.015 * s,
                    0], [arm.wrist, arm.tip, hR * 0.65 if onArmTop else hR, 0]]:
                for k in range(3 + 1):
                    t = lerp(t0, 1, div(k, 3))
                    px = lerp(a[0], b[0], t)
                    py = lerp(a[1], b[1], t)
                    pz = lerp(a[2], b[2], t)
                    dx = sol.minX - px if px < sol.minX else px - sol.maxX if px > sol.maxX else 0
                    dy = sol.minY - py if py < sol.minY else py - sol.maxY if py > sol.maxY else 0
                    dz = sol.minZ - pz if pz < sol.minZ else pz - sol.maxZ if pz > sol.maxZ else 0
                    note(hypot(dx, dy, dz) - r if dx or dy or dz else -min_(px - sol.minX, sol.maxX - px, py - sol.minY,
                        sol.maxY - py, pz - sol.minZ, sol.maxZ - pz) - r, 2.8)
        _v0.set(uax, uay, uaz).applyQuaternion(_q2.copy(arm.qThor).invert())
        outX = _v0.x * side
        abdDeg = asin(clamp(div(outX, max_(1e-5, _v0.length())), 0, 1)) / RAD
        spMaxAbd = max_(maxAbdDeg, 45) if sp.on == "armrest" and default(sp.armY, 0) > hy + 0.10 * s else maxAbdDeg
        if abdDeg > spMaxAbd:
            pen += 80 * ((abdDeg - spMaxAbd) * 0.01) ** 2
        if outX < -0.025 * s:
            pen += 16 * (-outX - 0.025 * s) ** 2
        elHigh = max_(0, arm.elbow[1] - (arm.shoulder[1] - 0.07 * s))
        return Obj(score=-pen * 800 - (sp.cost or 0) * 0.03 - elHigh * 1.4 - (max_(0,
            abdDeg - 5) * 0.04 if sp.free else abdDeg * 0.0028) - max_(0, arm.shoulder[2] - 0.11 * s - arm.elbow[2])
            * 0.08, worst=worst, abdDeg=abdDeg, spMaxAbd=spMaxAbd, arm=arm, sp=sp, sw=sw)

    best = None
    for si in range(len(spots)):
        # `clearPose()` opens the elbow as far as it must
        sp_2 = spots[si]
        list_ = [sp_2.swivel if relaxed else -0.8] if sp_2.free and not nil(sp_2.swivel) else [sp_2.swivel,
            *swList] if not nil(sp_2.swivel) else ([0.36, 0.24, 0.12, 0.0] if relaxed else [-0.52, -0.74,
            -0.96]) if sp_2.free else swList
        for wi in range(len(list_)):
            res = evalSpot(sp_2, list_[wi])
            if not best or res.score > best.score + 1e-5:
                best = res
            if best.worst >= 0.006 * s and best.abdDeg <= best.spMaxAbd and si == 0 and wi <= 1:
                break
        if best.worst >= 0.006 * s and best.abdDeg <= best.spMaxAbd and si == 0:
            break
    sp = best.sp
    pose.hands[i] = Obj(pos=_motions.rootPoint(pose.root, sp.pt[0], sp.pt[1], sp.pt[2]), quat=handQuat(pose.root.yaw,
        default(sp.pitch, 0.06), default(sp.localYaw, -side * 0.18), default(sp.roll, 0)), hold=1, swivel=best.sw,
        roll=0, floor=None, shape=HAND_PRESETS.rest_flat if nil(sp.shape) else sp.shape)
    return Obj(arm=best.arm, score=best.score, on=sp.on if truthy(sp.on) else "thigh", pos=slice_of(sp.pt))

def lapTop(legsM, fill, s, coat):
    """Height of the lap over `(x, z)` in place space: the thighs, and what spans the gap between them."""
    def fn(x=undefined, z=undefined, *_):
        y = -math.inf
        for L in legsM:
            # a coat lies across from thigh to thigh
            t = clamp(div(z - L.hip[2], max_(1e-3, L.knee[2] - L.hip[2])), 0, 1)
            r = _sitting_legs.legRadiusAt(t, fill) * s
            dx = min_(abs_(x - lerp(L.hip[0], L.knee[0], t)), (0.3 if coat else 0.75) * r)
            y = max_(y, lerp(L.hip[1], L.knee[1], t) + sqrt(r * r - dx * dx) * hypot(1, div(L.knee[1] - L.hip[1],
                max_(0.05, L.knee[2] - L.hip[2]))))
        return y
    return fn

def restSpots(rest, opts):
    """Where both hands lie in a rest; hand `a` lies below or nearer, the other over it. Never mirrored."""
    a, z, top, s, legsM, pad = opts.a, opts.z, opts.top, opts.s, opts.legsM, opts.pad
    b = 1 - a
    sa = 1 if a else -1
    sb = -sa
    out = []
    def axisX(i, pz):
        src = legsM[i]
        hip, knee = src.hip, src.knee
        return lerp(hip[0], knee[0], clamp(div(pz - hip[2], max_(1e-3, knee[2] - hip[2])), 0, 1))
    # middle of the lap; along one thigh
    x = 0.5 * (axisX(0, z) + axisX(1, z))
    def over(i=undefined, pz=undefined, off=undefined, *_):
        return div(axisX(i, pz) - x, s) + (off if i else -off)
    # The palm follows the slope of the lap under it, the wrist stands a little higher than the fingers.
    def spot(sd, px=undefined, pz=undefined, up=undefined, yaw=undefined, drop=undefined, shape=undefined,
            on=undefined):
        at = x + px * s
        e = math.atan(div(top(at, pz + 0.03 * s) - top(at, pz - 0.03 * s), 0.06 * s))
        return Obj(pt=[at, top(at, pz) + (up + pad) * s, pz], localYaw=-sd * yaw, pitch=drop - asin(sin(e) * cos(yaw)),
            roll=asin(sin(e) * sin(yaw)) * sd, on=on, shape=shape, free=True)
    if rest == "folded":
        put(out, a, spot(sa, sa * 0.055, z + 0.012 * s, 0.026, 1.12, 0.24, _seat_fit.HAND_SOFT, "lap"))
        put(out, b, spot(sb, sb * 0.030, z - 0.004 * s, 0.076, 0.92, 0.26, _seat_fit.HAND_SOFT, "hand"))
    elif rest == "wrist":
        put(out, a, spot(sa, sa * 0.015, z + 0.030 * s, 0.034, 0.95, 0.22, HAND_PRESETS.relaxed, "lap"))
        put(out, b, spot(sb, sa * 0.060, z - 0.020 * s, 0.112, 1.05, 0.14, HAND_PRESETS.relaxed, "hand"))
    elif rest == "one_in_lap":
        put(out, a, spot(sa, sa * 0.045, z, 0.028, 0.98, 0.26, HAND_PRESETS.relaxed, "lap"))
        put(out, b, spot(sb, over(b, z + 0.080 * s, 0.012), z + 0.080 * s, 0.024, 0.45, 0.16, _seat_fit.HAND_SOFT,
            "thigh"))
    elif rest == "thighs":
        put(out, a, spot(sa, over(a, z + 0.030 * s, 0.002), z + 0.030 * s, 0.024, 0.66, 0.20, _seat_fit.HAND_SOFT,
            "thigh"))
        put(out, b, spot(sb, over(b, z + 0.085 * s, 0.012), z + 0.085 * s, 0.024, 0.38, 0.16, HAND_PRESETS.relaxed,
            "thigh"))
    else:
        # Round the upper knee, or hanging between both: the wrists stay straight, the fingers close loosely.
        K = legsM[a].knee
        mid = div((legsM[0].knee[1] + legsM[1].knee[1]) / 2, s)
        kx = div(K[0] - x, s) if rest == "knee" else 0
        high = 0.076 if mid - div(0.5 * (legsM[0].hip[1] + legsM[1].hip[1]), s) > 0.04 else 0
        kzOff = z if rest == "knee" else -0.016 * s
        put(out, a, spot(sa, kx + sa * 0.038, K[2] + kzOff, 0.026, 0.80, 0.16, HAND_PRESETS.relaxed, "crossed_knee"))
        put(out, b, spot(sb, kx + sb * 0.020, K[2] + kzOff - 0.016 * s, 0.072, 0.95, 0.10, _seat_fit.HAND_SOFT, "hand"))
        if rest == "between":
            for i, sd, px, y, dz, yaw, pitch in [[a, sa, 0.034, 0.082, 0.150, 0.62, 0.52], [b, sb, 0.022, 0.116, 0.138,
                    0.80, 0.44]]:
                assign(out[i], Obj(pt=[x + sd * px * s, (mid + y + high) * s, z + dz * s], localYaw=-sd * yaw,
                    pitch=pitch, roll=sd * 0.12, swivel=0.72 if high else 0.5, on="between" if i == a else "hand"))
    return out

def buildSittingPose(figure, seat, solved, opts=undefined):
    form, lean, rest = fields(opts, form=None, lean=None, rest=None)
    s = figure.dims.scale
    r = seat.root
    way = _sitting_legs.LEG_WAYS[solved.wayName]
    sideSign = solved.sideSign
    sideIdx = 1 if sideSign > 0 else 0
    otherIdx = 1 - sideIdx
    fill = 0.94 + 0.06 * figure.build
    h = solved.hips
    hem = _sitting_legs.effectiveHemOf(figure)
    apron = _sitting_legs.hasApronOf(figure)

    pose = figure.restPose(seat.root, Obj(posture="seated", seatHeight=max_(0.05, seat.top)))
    pose.hips = Obj(dx=h.dx * s, dy=h.dy * s, dz=h.dz * s, pitch=h.pitch, yaw=h.yaw, roll=h.roll)

    spineDeg = way.spine if nil(lean) else lean
    if solved.wayName == "on_a_step" and form == "knees_turned":
        spineDeg = 6
    if solved.wayName == "on_a_step" and form == "arms_round_knees":
        spineDeg = 12
    if solved.wayName == "forearms" or solved.wayName == "on_a_step" and form == "forearms":
        kneeUp = 0.5 * (solved.legs[0].knee[1] + solved.legs[1].knee[1]) - h.dy
        pose.hips.pitch = 0
        spineDeg = 8 if kneeUp > 0.16 else 17 if kneeUp > 0.04 else 26
    spinePitch = spineDeg * RAD

    # Two states only: shoulder blades ON a reachable backrest, or upright/slightly forward (0..8 deg ahead).
    if way.leanBack and nil(lean):
        maxLean = 40 * RAD if solved.wayName == "slouched" or solved.wayName == "ankles_out" else max_(30 * RAD,
            default(get(seat.drawn, "fit", "lean"), 0) + 2 * RAD)
        backLean = _sitting_legs.leanToBack(figure, seat, pose.hips.dx, pose.hips.dz, pose.hips.dy, maxLean)
        if backLean is not None and not is_nan(backLean) and backLean > 0.01:
            pose.hips.pitch = -min_(0.4 * backLean, 5 * RAD)
            spinePitch = -backLean - pose.hips.pitch
        else:
            pose.hips.pitch = max_(0, pose.hips.pitch)
            spinePitch = 3 * RAD
    elif not seat.hasBack and solved.wayName != "kneeling":
        pose.hips.pitch = max_(0, pose.hips.pitch)
        spinePitch = max_(2 * RAD, spinePitch)

    spineYaw = -sideSign * 0.14 if solved.wayName == "arm_back" else -h.yaw * 0.72
    spineRoll = -sideSign * 0.04 if solved.wayName == "arm_back" else -h.roll * 0.88
    pose.spine = Obj(pitch=spinePitch, yaw=spineYaw, roll=spineRoll)
    pose.spineDistribution = makeSpineDist(spinePitch, spineYaw, spineRoll)
    lookAhead = solved.wayName == "forearms" or solved.wayName == "on_a_step" and form == "forearms"
    pose.head = Obj(pitch=clamp(-(pose.hips.pitch + spinePitch) * (0.88 if lookAhead else 0.72),
        -0.58 if lookAhead else -0.42, 0.42), yaw=-spineYaw * 0.75 if solved.wayName == "arm_back" else -spineYaw
        * 0.35, roll=-h.roll * 0.12)
    if seat.drawn:
        _seat_fit.rememberSeat(figure, seat.drawn.ctx)  # coat and trousers lie on the seat

    rootYawQ = _q0.setFromAxisAngle(T.Vector3(0, 1, 0), r.yaw)
    legsM = [None, None]
    cs = cos(r.yaw or 0)
    sn = sin(r.yaw or 0)
    rY = r.y if truthy(r.y) else 0
    def toLocal(p, *_):
        dx = p[0] - r.x
        dy = p[1] - rY
        dz = p[2] - r.z
        return [dx * cs - dz * sn, dy, dx * sn + dz * cs]
    for i in range(2):
        l = solved.legs[i]
        pose.feet[i] = Obj(pos=_motions.rootPoint(r, l.pos[0] * s, l.pos[1] * s, l.pos[2] * s), yaw=r.yaw + l.yaw,
            pitch=l.pitch, toeBend=l.toeBend, planted=True, rocker=2, anklePos=None,
            knee=[*l.ref]) if l.planted else Obj(pos=_motions.rootPoint(r, l.ankle[0] * s, max_(0,
            (l.ankle[1] - RIG.ankleY) * s), l.ankle[2] * s), anklePos=_motions.rootPoint(r, l.ankle[0] * s,
            l.ankle[1] * s, l.ankle[2] * s), yaw=r.yaw, pitch=0, toeBend=0, planted=False, rocker=0, knee=[*l.ref],
            quat=rootYawQ.clone().multiply(l.quat).toArray())
        lj = legJoints(figure, pose, i)
        put(legsM, i, Obj(hip=toLocal(lj.hip), knee=toLocal(lj.knee), ankle=toLocal(lj.ankle)))

    # Perpendicular thigh spot (curved palm ON cloth) & front-edge knee spot (fingers curving over kneecap).
    def onThigh(li, along, lat=undefined, lift=undefined, on="thigh", cost=undefined):
        if lat is undefined:
            lat = 0
        if lift is undefined:
            lift = 0.023
        if cost is undefined:
            cost = 0
        L = legsM[li]
        sd = 1 if li else -1
        dx = L.knee[0] - L.hip[0]
        dy = L.knee[1] - L.hip[1]
        dz = L.knee[2] - L.hip[2]
        len_ = hypot(dx, dy, dz) or 1
        ux = dx / len_
        uy = dy / len_
        uz = dz / len_
        nx = -ux * uy
        ny = 1 - uy * uy
        nz = -uz * uy
        nl = hypot(nx, ny, nz) or 1
        nx /= nl
        ny /= nl
        nz /= nl
        distHip = along * RIG.thigh
        clothLift = (0.024 if hem < -0.30 and distHip <= -hem + 0.08 else 0.016 if hem < -0.16 and distHip <= -hem
            + 0.08 else 0) + (0.035 if apron and distHip <= 0.48 else 0) + (0.005 if uy > 0.12 else 0)
        surf = _sitting_legs.legRadiusAt(along, fill) * s + (lift + clothLift) * s
        return Obj(pt=[L.hip[0] + dx * along + nx * surf + sd * lat * s, L.hip[1] + dy * along + ny * surf,
            L.hip[2] + dz * along + nz * surf], pitch=-asin(clamp(uy, -0.82, 0.82)) * 0.85 - 0.03, localYaw=atan2(dx,
            dz) * 0.58 - sd * 0.16, on=on, cost=cost, shape=HAND_REST)
    def onKneeEdge(li, dxOff, lift, dzOff, pitch, localYaw, on, cost, extra=None):
        K = legsM[li].knee
        kr = _sitting_legs.legRadiusAt(1.0, fill) * s
        return merge(Obj(pt=[K[0] + dxOff * s, K[1] + kr + (lift + (0.025 if apron else 0.006 if hem < -0.30 else 0))
            * s, K[2] + dzOff * s], pitch=pitch, localYaw=localYaw, on=on, cost=cost, shape=HAND_KNEE), extra)
    def armRestSpot(i, fracZ=0.88, cost=0.15, useInset=True, lift=0.025, swivel=None):
        ar = js_at(seat.armRests, i)
        if not ar or ar.y > pose.hips.dy + 0.34 * s or abs_(ar.x - pose.hips.dx) > 0.44 * s:
            return None
        sd = 1 if i else -1
        zMin = ar.z - (ar.depth or 0.24) * 0.45 if nil(ar.zMin) else ar.zMin
        zMax = ar.z + (ar.depth or 0.24) * 0.45 if nil(ar.zMax) else ar.zMax
        zSpan = max_(0.04, zMax - zMin)
        zTarget = clamp(zMin + zSpan * fracZ, zMin + 0.012, zMax - 0.006)
        surfY = ar.topAt(zTarget) if ar.topAt else ar.y
        if nil(surfY) or surfY > pose.hips.dy + 0.34 * s:
            return None
        surfX = ar.xAt(zTarget) if ar.xAt else ar.x
        slope = ar.slopeAt(zTarget) if ar.slopeAt else 0
        inset = clamp(abs_(surfX - pose.hips.dx) - 0.27 * s, 0, min_(0.030 * s, (ar.width or 0.05)
            * 0.42)) if useInset else 0
        # Follow the sampled armrest top curve directly (palm & forearm underside flush on the wood/upholstery, gap <= 4 mm).
        sp = Obj(pt=[surfX - sd * inset, surfY + lift * s, zTarget], pitch=clamp(-slope + 0.06, -0.24, 0.32),
            localYaw=-sd * 0.06, on="armrest", armY=surfY, cost=cost + abs_(fracZ - 0.88) * 0.25, shape=HAND_KNEE)
        if not nil(swivel):
            sp.swivel = swivel
        return sp
    def armRestFallbacks(i, baseCost=0.12):
        return [v for v in [armRestSpot(i, 0.92, baseCost, False, 0.024, 0.48), armRestSpot(i, 0.92, baseCost + 0.02,
            False, 0.026, 0.65), armRestSpot(i, 0.86, baseCost + 0.04, False, 0.028, 0.45), armRestSpot(i, 0.86,
            baseCost + 0.06, False, 0.032, 0.62), armRestSpot(i, 0.78, baseCost + 0.08, False, 0.032,
            0.42)] if truthy(v)]
    def thighMenu(i, baseAlong):
        spots = []
        narrowArm = (seat.armClearL if i else -seat.armClearR) < 0.30
        ar = armRestSpot(i, 0.88, 0.02 if narrowArm else 0.15, True, 0.030)
        arHi = armRestFallbacks(i, 0 if narrowArm else 0.18)
        if narrowArm:
            sd = 1 if i else -1  # between high sides the elbows go forward, the hands to the knees
            spots.extend([onKneeEdge(i, 0, 0.042, 0.05, 0.04, -sd * 0.08, "knee", 0, Obj(swivel=0.45)), onKneeEdge(i,
                sd * 0.01, 0.042, 0.04, 0.04, -sd * 0.08, "knee", 0.08, Obj(swivel=0.48)), *arHi,
                *([ar] if ar else [])])
        for da, lat, lift, c in [[0, 0.018, 0.023, 0], [0.10, 0.024, 0.024, 0.25], [0.18, 0.028, 0.025, 0.4], [-0.06,
                0.034, 0.025, 0.5], [0.06, -0.010, 0.026, 0.55], [0.16, -0.010, 0.027, 0.65], [0.22, 0.018, 0.028,
                0.8]]:
            spots.append(onThigh(i, clamp(baseAlong + da, 0.44, 0.92), lat, lift, "thigh", c + 0.3 if narrowArm else c))
        if not narrowArm:
            spots.extend([*([ar] if ar else []), *arHi])
        return spots

    wName = solved.wayName
    bExtra = max_(0, figure.build - 1) * 0.06 + (0.022 if apron else 0)
    spotLists = [None, None]
    if wName == "crossed_knee":
        pad = bExtra * 0.45
        put(spotLists, sideIdx, [onKneeEdge(sideIdx, sideSign * (0.074 + pad), 0.023, 0.048, 0.30, -sideSign * 0.06,
            "crossed_knee", 0, Obj(clasp=True)), onKneeEdge(sideIdx, sideSign * (0.080 + pad), 0.025, 0.052, 0.30,
            -sideSign * 0.04, "crossed_knee", 0.18, Obj(clasp=True)), merge(onThigh(sideIdx, 0.66, 0.062 + pad, 0.024,
            "crossed_thigh", 0.45), localYaw=sideSign * 0.16, pitch=-0.02), merge(onThigh(sideIdx, 0.78, 0.078 + bExtra,
            0.026, "crossed_thigh", 0.65), localYaw=sideSign * 0.18, pitch=-0.02)])
        put(spotLists, otherIdx, [onKneeEdge(sideIdx, -sideSign * (0.078 + pad), 0.025, 0.050, 0.30, sideSign * 0.06,
            "crossed_knee", 0, Obj(clasp=True)), onKneeEdge(sideIdx, -sideSign * (0.084 + pad), 0.027, 0.054, 0.30,
            sideSign * 0.04, "crossed_knee", 0.18, Obj(clasp=True)), onKneeEdge(sideIdx, -sideSign * (0.090 + pad),
            0.026, 0.044, 0.26, sideSign * 0.10, "crossed_knee", 0.38, Obj(clasp=True)), *([onKneeEdge(sideIdx,
            -sideSign * (0.088 + pad), 0.034, 0.054, 0.24, sideSign * 0.08, "crossed_knee", 0.55,
            Obj(clasp=True))] if apron else []), *([onThigh(otherIdx, 0.80, 0.035, 0.021, "thigh",
            0.5)] if seat.top <= 0.30 else [])])
        spotLists[sideIdx].extend(armRestFallbacks(sideIdx, 0.12))
        spotLists[otherIdx].extend(armRestFallbacks(otherIdx, 0.12))
    elif wName == "ankle_on_knee":
        L = legsM[sideIdx]
        shinR = _sitting_legs.legRadiusAt(1.65, fill) * s
        def onCrossShin(t, lift, dz, pitch, cost):
            return Obj(pt=[lerp(L.knee[0], L.ankle[0], t), lerp(L.knee[1], L.ankle[1], t) + shinR + lift * s,
                lerp(L.knee[2], L.ankle[2], t) + dz * s], pitch=pitch, localYaw=sideSign * 0.20, on="ankle", cost=cost,
                shape=HAND_KNEE)
        put(spotLists, sideIdx, [onKneeEdge(sideIdx, sideSign * 0.020, 0.031, 0.024, 0.18, sideSign * 0.14, "knee", 0),
            onKneeEdge(sideIdx, sideSign * 0.026, 0.034, 0.020, 0.16, sideSign * 0.18, "knee", 0.22), onThigh(sideIdx,
            0.76, 0.026, 0.024, "thigh", 0.45)])
        put(spotLists, otherIdx, [onCrossShin(0.72, 0.036, 0.038, 0.24, 0), onCrossShin(0.56, 0.036, 0.032, 0.22, 0.18),
            onCrossShin(0.66, 0.038, 0.042, 0.26, 0.28), onCrossShin(0.78, 0.040, 0.038, 0.22, 0.4), onThigh(otherIdx,
            0.70, 0.045, 0.025, "thigh", 0.65), onThigh(otherIdx, 0.80, 0.055, 0.026, "knee", 0.8)])
        spotLists[sideIdx].extend(armRestFallbacks(sideIdx, 0.12))
        spotLists[otherIdx].extend(armRestFallbacks(otherIdx, 0.12))
    elif wName == "forearms" or wName == "on_a_step" and form == "forearms":
        ky = 0.5 * (legsM[0].knee[1] + legsM[1].knee[1])
        kz = 0.5 * (legsM[0].knee[2] + legsM[1].knee[2])
        coatLift = ((0.028 if hem < -0.30 else 0) + (0.016 if apron else 0)) * s
        baseY = (0.134 if ky - pose.hips.dy > 0.04 * s else 0.114) * s + coatLift
        for i in range(2):
            sd = 1 if i else -1
            put(spotLists, i, [Obj(pt=[pose.hips.dx + sd * (0.075 + bExtra * 0.25) * s,
                ky + baseY + (0.014 if i == sideIdx else 0) * s, kz + (0.155 if i == sideIdx else 0.182) * s + bExtra
                * 0.25 * s], pitch=0.44 if i == sideIdx else 0.66, localYaw=-sd * (0.66 if i == sideIdx else 0.42),
                roll=sd * 0.15, swivel=0.58, on="forearm_on_thigh", cost=0, shape=HAND_HANG, clasp=True),
                Obj(pt=[pose.hips.dx + sd * (0.078 + bExtra * 0.25) * s, ky + baseY + 0.012 * s,
                kz + (0.185 + bExtra * 0.25) * s], pitch=0.56, localYaw=-sd * 0.46, roll=sd * 0.14, swivel=0.52,
                on="forearm_on_thigh", cost=0.14, shape=HAND_HANG, clasp=True), Obj(pt=[pose.hips.dx + sd * (0.082
                + bExtra * 0.30) * s, ky + baseY - 0.004 * s, kz + (0.168 + bExtra * 0.30) * s], pitch=0.62,
                localYaw=-sd * 0.44, roll=sd * 0.14, swivel=0.64, on="forearm_on_thigh", cost=0.26, shape=HAND_HANG,
                clasp=True), onThigh(i, 0.86, 0.024 + bExtra, 0.026, "knee", 0.65), onThigh(i, 0.92, 0.042 + bExtra,
                0.028, "knee", 0.80)])
    elif wName == "on_a_step" and form == "arms_round_knees":
        for i in range(2):
            sd = 1 if i else -1
            K = legsM[i].knee
            put(spotLists, i, [Obj(pt=[K[0] + sd * (0.035 + bExtra) * s, K[1] + 0.024 * s, K[2] + (0.11 + bExtra) * s],
                pitch=0.24, localYaw=-sd * 0.38, swivel=-0.04, on="shin", cost=0, shape=HAND_HANG),
                Obj(pt=[K[0] + sd * (0.045 + bExtra) * s, K[1] + 0.030 * s, K[2] + (0.13 + bExtra) * s], pitch=0.20,
                localYaw=-sd * 0.28, swivel=0.08, on="shin", cost=0.15, shape=HAND_HANG), onKneeEdge(i,
                sd * (0.025 + bExtra), 0.018, 0.025, 0.12, -sd * 0.16, "knee", 0.30), onThigh(i, 0.88, 0.030 + bExtra,
                0.022, "knee", 0.45)])
    elif wName == "on_a_step" and form == "knees_turned":
        for i in range(2):
            put(spotLists, i, [onThigh(i, 0.80, 0.032 + bExtra, 0.024, "thigh", 0), onThigh(i, 0.88, 0.040 + bExtra,
                0.026, "thigh", 0.25), onThigh(i, 0.70, 0.045 + bExtra, 0.026, "thigh", 0.5)])
    elif wName == "knee_up":
        K = legsM[sideIdx].knee
        put(spotLists, sideIdx, [Obj(pt=[K[0] - sideSign * (0.18 + bExtra * 0.2) * s, K[1] + 0.092 * s,
            K[2] + 0.120 * s], pitch=0.68, localYaw=-sideSign * 0.55, swivel=1.15, on="raised_knee", cost=0,
            shape=HAND_HANG), Obj(pt=[K[0] - sideSign * (0.16 + bExtra * 0.2) * s, K[1] + 0.108 * s, K[2] + 0.125 * s],
            pitch=0.62, localYaw=-sideSign * 0.48, swivel=1.05, on="raised_knee", cost=0.15, shape=HAND_HANG),
            Obj(pt=[K[0] - sideSign * (0.12 + bExtra * 0.2) * s, K[1] + 0.125 * s, K[2] + 0.130 * s], pitch=0.56,
            localYaw=-sideSign * 0.40, swivel=0.90, on="raised_knee", cost=0.30, shape=HAND_HANG)])
        Lo = legsM[otherIdx]
        yawKo = atan2(Lo.knee[0] - Lo.hip[0], Lo.knee[2] - Lo.hip[2])
        put(spotLists, otherIdx, [*([Obj(pt=[pose.hips.dx - sideSign * (0.30 + bExtra * 0.4) * s, seat.top + 0.017 * s,
            pose.hips.dz - 0.22 * s], pitch=0.06, localYaw=-sideSign * 0.22, swivel=-0.16, onFloor=True, on="floor",
            cost=0, shape=HAND_REST), Obj(pt=[pose.hips.dx - sideSign * (0.28 + bExtra * 0.4) * s, seat.top + 0.017 * s,
            pose.hips.dz - 0.26 * s], pitch=0.06, localYaw=-sideSign * 0.18, swivel=-0.16, onFloor=True, on="floor",
            cost=0.16, shape=HAND_REST)] if length(seat.solids) == 0 else []), merge(onThigh(otherIdx, 0.72, 0.014,
            0.023, "thigh", 0.28), localYaw=yawKo), onKneeEdge(otherIdx, -sideSign * 0.012, 0.028, 0.020, 0.20, yawKo,
            "knee", 0.45)])
    elif wName == "side_saddle":
        put(spotLists, sideIdx, [Obj(pt=[pose.hips.dx + sideSign * (0.32 + bExtra) * s, seat.top + 0.017 * s,
            pose.hips.dz + 0.04 * s], pitch=0.04, localYaw=sideSign * 0.32, swivel=0.06, onFloor=True, on="floor",
            cost=0, shape=HAND_REST), Obj(pt=[pose.hips.dx + sideSign * (0.37 + bExtra) * s, seat.top + 0.017 * s,
            pose.hips.dz + 0.08 * s], pitch=0.04, localYaw=sideSign * 0.32, swivel=0.16, onFloor=True, on="floor",
            cost=0.35, shape=HAND_REST)])
        put(spotLists, otherIdx, [onThigh(otherIdx, 0.72, 0.048 + bExtra, 0.022, "thigh", 0), onThigh(otherIdx, 0.82,
            0.056 + bExtra, 0.024, "knee", 0.25), onThigh(otherIdx, 0.62, 0.056 + bExtra, 0.025, "thigh", 0.5)])
    elif wName == "arm_back" and seat.backTop:
        bt = seat.backTop
        sh = torsoAndShoulder(figure, pose, sideIdx).shoulder
        drapeY = min_(sh[1] - 0.07 * s, bt.y + 0.026 * s)
        outX = clamp(min_(0.34 * s, bt.width * 0.5 - 0.02 * s - abs_(sh[0] - pose.hips.dx)), 0.16 * s,
            figure.dims.armReach * 0.72)
        hzMin = max_(bt.z + 0.08 * s, sh[2] + 0.015 * s)
        put(spotLists, sideIdx, [Obj(pt=[sh[0] + sideSign * outX, drapeY, hzMin], pitch=0.14, localYaw=sideSign * 1.12,
            swivel=0.26, on="backrest", cost=0, shape=HAND_PRESETS.relaxed), Obj(pt=[sh[0] + sideSign * (outX - 0.02
            * s), drapeY + 0.026 * s, hzMin + 0.04 * s], pitch=0.10, localYaw=sideSign * 1.05, swivel=0.20,
            on="backrest", cost=0.25, shape=HAND_PRESETS.relaxed), Obj(pt=[sh[0] + sideSign * (outX - 0.04 * s),
            drapeY + 0.052 * s, hzMin + 0.08 * s], pitch=0.08, localYaw=sideSign * 0.96, swivel=0.14, on="backrest",
            cost=0.5, shape=HAND_PRESETS.relaxed)])
        put(spotLists, otherIdx, [*[merge(sp, cost=sp.cost + 160) if sp.on == "armrest" else sp
            for sp in thighMenu(otherIdx, 0.76)]] if (seat.armClearL if otherIdx else -seat.armClearR) < 0.30
            else thighMenu(otherIdx, 0.72))
    elif wName == "cross_legged":
        # a coat spans between the open knees, higher than either thigh
        for i in range(2):
            sd = 1 if i else -1
            L_2 = legsM[i]
            yawK = atan2(L_2.knee[0] - L_2.hip[0], L_2.knee[2] - L_2.hip[2])
            put(spotLists, i, [*([onKneeEdge(i, sd * (0.038 + bExtra), 0.036, 0.026, 0.18, yawK, "knee", 0),
                merge(onThigh(i, 0.84, 0.042 + bExtra, 0.032, "thigh", 0.14), localYaw=yawK)] if apron else []),
                merge(onThigh(i, 0.84 if i == sideIdx else 0.70, 0.014, 0.023 + (0.020 if hem < -0.16 else 0), "thigh",
                0.28 if apron else 0), localYaw=yawK - sd * (0 if i == sideIdx else 0.25)), onKneeEdge(i, sd * 0.004,
                0.016, -0.002, 0.16, yawK, "knee", 0.38 if apron else 0.16), merge(onThigh(i, 0.66, 0.018, 0.025,
                "thigh", 0.42), localYaw=yawK)])
    elif wName == "kneeling":
        for i in range(2):
            put(spotLists, i, [onThigh(i, 0.62, 0.016, 0.023, "thigh", 0), onThigh(i, 0.74, 0.022, 0.024, "thigh", 0.2),
                onThigh(i, 0.54, 0.026, 0.026, "thigh", 0.45)])
    elif wName == "feet_hang":
        for i in range(2):
            put(spotLists, i, thighMenu(i, 0.64))
    elif wName == "knees_turned":
        for i in range(2):
            put(spotLists, i, thighMenu(i, 0.80) if (seat.armClearL if i else -seat.armClearR) < 0.30 else [onThigh(i,
                0.80, 0.022, 0.026, "thigh", 0), onThigh(i, 0.70, 0.042, 0.026, "thigh", 0.2), onThigh(i, 0.86, 0.046,
                0.028, "thigh", 0.35), *thighMenu(i, 0.78)])
    elif wName == "slouched":
        for i in range(2):
            put(spotLists, i, [onThigh(i, 0.84, 0.055 + bExtra, 0.026, "thigh", 0), onThigh(i, 0.78, 0.075 + bExtra,
                0.028, "thigh", 0.15), onThigh(i, 0.90, 0.065 + bExtra, 0.028, "knee", 0.25), *thighMenu(i,
                0.84)] if bExtra > 0.005 else thighMenu(i, 0.84))
    else:
        for i in range(2):
            put(spotLists, i, thighMenu(i, 0.72 if wName == "one_forward" and i == sideIdx else 0.66 if i == sideIdx
                else 0.62))

    # forearm that should rest
    def overThigh(arm, i):
        return sqrt(distSegmentSegmentSq(*arm.elbow, *arm.wrist, *legsM[i].hip,
            *legsM[i].knee)) - (_sitting_legs.legRadiusAt(0.9, fill) + 0.05) * s
    if rest:
        # Both hands belong together: the same place for both, tried a little nearer to and further from the belly.
        top = lapTop(legsM, fill, s, hem < -0.15)
        a = sideIdx if rest == "knee" else otherIdx
        order_2 = [a, 1 - a]
        best = None
        for z in [-0.016, 0.016] if rest == "knee" else [div(0.5 * (legsM[0].knee[2] + legsM[1].knee[2]),
                s) - div(pose.hips.dz, s)] if rest == "between" else [0.19, 0.22, 0.25, 0.28, 0.31, 0.34]:
            restPad = (0.010 if hem < -0.30
                else 0) if rest == "knee" else 0.018 if hem < -0.30 else 0.016 if hem < -0.15 else 0
            pair = restSpots(rest, Obj(a=a, z=z * s if rest == "knee" else pose.hips.dz + z * s, top=top, s=s,
                legsM=legsM, pad=restPad))
            placed = []
            hands = []
            for i in order_2:
                put(placed, i, placeGroundedHand(figure, pose, seat, legsM, i, [pair[i]], None, 20))
                put(hands, i, pose.hands[i])
            score = placed[0].score + placed[1].score
            if not best or score > best.score:
                best = Obj(score=score, placed=placed, hands=hands)
        pose.hands = best.hands
        return Obj(pose=pose, lifted=max([overThigh(p.arm, i) for i, p in enumerate(best.placed)],
            default=-math.inf) if rest == "between" else 0, hands=freeze_data([freeze_data(Obj(on=it.on,
            pos=freeze_data(it.pos))) for it in best.placed]))

    lifted = 0  # how far a forearm that should rest hangs over its thigh
    placedHands = [None, None]
    order = [sideIdx, otherIdx] if wName == "crossed_knee" else [0, 1]
    prev = None
    for oi in range(2):
        i = order[oi]
        maxAbd = 90 if wName == "arm_back" and i == sideIdx else 33 if wName == "cross_legged" or wName == "ankle_on_knee" else 22.8
        placed = placeGroundedHand(figure, pose, seat, legsM, i, spotLists[i], prev, maxAbd)
        put(placedHands, i, freeze_data(Obj(on=placed.on, pos=freeze_data(placed.pos))))
        prev = placed.arm
        if placed.on == "forearm_on_thigh":
            lifted = max_(lifted, overThigh(prev, i))
    return Obj(pose=pose, lifted=lifted, hands=freeze_data(placedHands))

# ── Occasions and rooms ──────────────────────────────────────────────────────
# What people do where, the usual first; judged from photographs, not counted.
SITTING_OCCASIONS = freeze_data(from_entries([[name, freeze_data(ways)] for name,
    ways in js_entries(Obj(waiting=["crossed_knee", "feet_down", "forearms", "ankles_out", "ankles_under",
    "knees_turned", "one_forward"], cafe=["crossed_knee", "ankles_under", "feet_down", "one_forward", "ankle_on_knee"],
    tea_house=["forearms", "feet_down", "crossed_knee", "one_forward", "ankle_on_knee"], home=["ankle_on_knee",
    "slouched", "crossed_knee", "ankles_out", "arm_back", "feet_down"], formal=["feet_down", "crossed_knee",
    "knees_turned", "ankles_under"], desk=["feet_down", "ankles_under", "one_forward"], tired=["slouched", "forearms",
    "ankles_out", "feet_down"], kerb=["on_a_step"], floor=["side_saddle", "kneeling"], high_stool=["foot_on_rung",
    "feet_hang"]))]))

def wayForOccasion(figure, norm, occasion, opts):
    """The fitting way that `taken` counts least, then the first of the occasion turned by `seed`; `not` is left out if another fits."""
    seed = opts.seed
    if seed is undefined:
        seed = 0
    side = opts.side
    taken = opts.taken
    if taken is undefined:
        taken = Map()
    not_ = opts["not"]
    if not_ is undefined:
        not_ = None
    form = opts.form
    if form is undefined:
        form = None
    if not has_own(SITTING_OCCASIONS, occasion):
        raise RangeError(f"planSitting: unknown occasion \"{text(occasion)}\" ({join(keys(SITTING_OCCASIONS), ", ")})")
    list_ = SITTING_OCCASIONS[occasion]
    from_ = rem(hashSeed(seed), len(list_))
    turned = sort([*slice_of(list_, from_), *slice_of(list_, 0, from_)], lambda a,
        b: got if truthy(got := (a == not_) - (b == not_)) else (taken.get(a) or 0) - (taken.get(b) or 0))
    def fits(way=undefined, *_):
        return checkWaySide(figure, norm, way, side, Obj(seed=seed, form=form)).fits
    return default(next((way for way in concat(js_at(NEAREST_ORDER, list_[0]), WAY_NAMES) if not BY_NAME.has(way)
        and fits(way)), undefined) if nil(got := find_with(turned, fits)) else got, None)

def seatRoom(people, opts=undefined):
    """Seats several people for one occasion, neighbours differently. `people` is `{ name: { figure, seat, placeIndex?, table?, way?, side? } }`
    in the order they sit; returns `{ name: plan }`.
    """
    occasion, seed, duration, loop, dwell, busy, speaking, holding, weightShifts = fields(opts, occasion="waiting",
        seed=0, duration=0, loop=False, dwell=None, busy=None, speaking=None, holding=None, weightShifts=None)
    plans = Obj()
    taken = Map()
    rests = []
    last = None
    entries = js_entries(people)
    for i, item in enumerate(entries):
        name, part = js_take(item, 2)
        figure = part.figure
        rest = omit(part, "figure")
        own = f"{text(seed)}/{text(name)}"
        side = ("left" if u32(hashSeed(own) + i) & 1 else "right") if nil(rest.side) else rest.side
        way = wayForOccasion(figure, _sitting_legs.normalizeSeat(figure, rest.seat, rest), occasion, Obj({"seed": own,
            "side": side, "taken": taken, "not": last})) if nil(rest.way) else rest.way
        # Stagger shift start slots across the room so neighbours move asynchronously rather than in lockstep.
        staggerSlot = rem(i * 2 + (1 if i >= math.ceil(len(entries) / 2) else 0),
            len(entries)) / len(entries) if len(entries) > 1 else 0
        # What the neighbour does with the hands counts most, then what others in the room do.
        plans[name] = planSitting(figure, merge(Obj(duration=duration, loop=loop, dwell=dwell, busy=busy,
            speaking=speaking, holding=holding, weightShifts=weightShifts), rest, occasion=default(rest.occasion,
            occasion), way=way, side=side, seed=own, stagger=default(rest.stagger, staggerSlot),
            feetDownSide="right" if rem(i, 2) == 0 else "left", avoidHands=[*rests, *rests[-1:], *rests[-1:]]))
        if plans[name].handRest:
            rests.append(plans[name].handRest)
        taken.set(way, (taken.get(way) or 0) + 1)
        last = way
    return plans

# ── Living Seated Posture Changes, Weight Shifts & Uncrossing ────────────────
# Natural unhurried timing defaults (seconds) for seated posture shifts.
SITTING_CHANGE_TIMING = freeze_data(Obj(cross=1.30, uncross=1.20, shift=1.25, hands=1.20, minSwitchPause=0.25,
    minChange=1.2))

_tq0 = T.Quaternion()
_tq1 = T.Quaternion()
_tq2 = T.Quaternion()
_tq3 = T.Quaternion()
_te0 = T.Euler(0, 0, 0, "YXZ")
_upAxis = T.Vector3(0, 1, 0)
_tv0 = T.Vector3()
_tv1 = T.Vector3()

def s5(x, *_):
    """Quintic C2 smootherstep (zero 1st and 2nd derivatives at 0 and 1)."""
    return 0 if x <= 0 else 1 if x >= 1 else x * x * x * (10 + x * (-15 + 6 * x))

def win5(u, a, b):
    return (1 if u >= a else 0) if b <= a else s5(div(u - a, b - a))

def bell5(u, a, peak, b):
    if u <= a or u >= b:
        return 0
    return s5(div(u - a, max_(1e-6, peak - a))) if u <= peak else 1 - s5(div(u - peak, max_(1e-6, b - peak)))

def aliasWayName(name, figure, norm, side, opts):
    if name != "crossed_ankle":
        return name
    if norm.open and checkWaySide(figure, norm, "ankles_under", side, opts).fits:
        return "ankles_under"
    return "ankles_out"

def makeLegsMeta(figure, norm, wayName, solved, base):
    hipQInv = _q0.setFromEuler(_e0.set(base.hips.pitch, base.hips.yaw, base.hips.roll, "YXZ")).invert()
    return freeze_data(Obj(least=solved.least, touchAt=freeze_data(slice_of(solved.touchAt)) if truthy(solved.touchAt)
        else None, rest=_sitting_legs.LEG_WAYS[wayName].rest,
        angles=freeze_data([freeze_data(_sitting_legs.legAnglesOf(solved.legs[0], hipQInv, -1)),
        freeze_data(_sitting_legs.legAnglesOf(solved.legs[1], hipQInv, 1))]),
        planted=freeze_data([solved.legs[0].planted, solved.legs[1].planted]), supportY=freeze_data([norm.root.y
        + (l.supportY or 0) * figure.dims.scale if l.planted else None for l in solved.legs]),
        seat=freeze_data(Obj(root=freeze_data(merge(norm.root)), top=norm.top, hipY=None if SITTING_WAYS[wayName].floor
        else base.hips.dy, front=norm.front, floorOnly=norm.floorOnly, railY=norm.root.y + norm.rail.y if norm.rail
        else None, armRests=freeze_data(slice_of(norm.armRests)) if truthy(norm.armRests) else freeze_data([None,
        None]), backTop=freeze_data(merge(norm.backTop)) if norm.backTop else None, piece=norm.piece or None))))

def buildState(figure, norm, wayName, side, opts=undefined):
    seed, form, hands, avoidHands = fields(opts, seed=0, form=None, hands=None, avoidHands=[])
    resolvedWay = aliasWayName(wayName, figure, norm, side, Obj(seed=seed, form=form))
    if not has_own(SITTING_WAYS, resolvedWay):
        return None
    check = checkWaySide(figure, norm, resolvedWay, side, Obj(seed=seed, form=form))
    if not check.fits:
        return None
    if hands and not includes(HAND_RESTS, hands):
        return None
    narrowSides = min_(norm.armClearL, -norm.armClearR) < 0.30
    allRests = js_at(RESTS_OF, resolvedWay) or []
    from_ = rem(hashSeed(seed), max_(1, len(allRests)))
    rotatedRests = sort([*slice_of(allRests, from_), *slice_of(allRests, 0, from_)], lambda a,
        b: len([x for x in avoidHands if x == a]) - len([x for x in avoidHands if x == b]))
    order = [hands] if hands else [None, *rotatedRests,
        *FALLBACK_RESTS(resolvedWay)] if narrowSides else [*rotatedRests, None, *FALLBACK_RESTS(resolvedWay)]
    restOf = None
    built = None
    for rCand in order:
        res = clearPose(figure, norm, check.solved, check.form, rCand)
        if res:
            restOf = rCand
            built = res
            break
    if hands and not built:
        return None
    if nil(built):
        built = buildSittingPose(figure, norm, check.solved, Obj(form=check.form))
    pose = clonePoseInto(clonePose(built.pose), built.pose)
    legsMeta = makeLegsMeta(figure, norm, resolvedWay, check.solved, pose)
    return Obj(way=resolvedWay, side=side, handRest=restOf, form=check.form or None, solved=check.solved, pose=pose,
        hands=built.hands, legs=legsMeta)

def normalizeBusyWindows(opts=undefined):
    busy, speaking, holding, activity = fields(opts, busy=None, speaking=None, holding=None, activity=None)
    raw = []
    def pushList(src):
        if not truthy(src):
            return
        if src is True:
            raw.append([0, math.inf])
            return
        if isinstance(src, str):
            if Regex("glass|drink|cup|mug|tea|coffee|wine|full|liquid|speak|talk", "i").test(src):
                raw.append([0, math.inf])
            return
        if isinstance(src, list):
            if len(src) == 2 and is_number(src[0]) and is_number(src[1]):
                if src[1] > src[0]:
                    raw.append([src[0], src[1]])
                return
            for item in src:
                if isinstance(item, list) and len(item) >= 2:
                    a = number(item[0])
                    b = number(item[1])
                    if is_finite(a) and b > a:
                        raw.append([a, b])
                elif truthy(item) and is_object(item):
                    a = number(default(get(item, "at") if nil(got := get(item, "from") if nil(get(item,
                        "start")) else get(item, "start")) else got, 0))
                    b = number((a + get(item, "take") if not nil(get(item, "take")) else math.nan)
                        if nil(got_2 := get(item, "to") if nil(get(item, "end")) else get(item, "end")) else got_2)
                    if is_finite(a) and b > a:
                        raw.append([a, b])
            return
        if is_object(src):
            if get(src, "full") or truthy(get(src, "active")) or get(src, "all"):
                raw.append([0, math.inf])
            if truthy(get(src, "windows")):
                pushList(get(src, "windows"))
            if not nil(get(src, "start")) or not nil(get(src, "from")):
                pushList([src])
    pushList(busy)
    pushList(speaking)
    pushList(holding)
    if isinstance(activity, str) and Regex("speak|talk|drink|full_glass|holding_glass|holding_drink",
            "i").test(activity):
        raw.append([0, math.inf])
    if not len(raw):
        return freeze_data([])
    raw.sort(key=lambda a: a[0])
    merged = [slice_of(raw[0])]
    for i in range(1, len(raw)):
        prev = merged[len(merged) - 1]
        if raw[i][0] <= prev[1] + 1e-6:
            prev[1] = max_(prev[1], raw[i][1])
        else:
            merged.append(slice_of(raw[i]))
    return freeze_data([freeze_data(w) for w in merged])

def overlapsBusy(t0, t1, windows, pad=0.12):
    for i in range(len(windows)):
        if t0 - pad < windows[i][1] and t1 + pad > windows[i][0]:
            return windows[i]
    return None

def isCrossedWay(w):
    return bool(get(js_at(SITTING_WAYS, w), "crossed"))

def involvesLegCross(wayA, wayB):
    return isCrossedWay(wayA) or isCrossedWay(wayB)

def defaultDurationFor(wayA, sideA, wayB, sideB):
    if wayA == wayB and sideA == sideB:
        return SITTING_CHANGE_TIMING.hands
    if not isCrossedWay(wayA) and isCrossedWay(wayB):
        return SITTING_CHANGE_TIMING.cross
    if isCrossedWay(wayA) and not isCrossedWay(wayB):
        return SITTING_CHANGE_TIMING.uncross
    return SITTING_CHANGE_TIMING.shift

def defaultChangeKind(wayA, sideA, wayB, sideB):
    if wayA == wayB and sideA == sideB:
        return "hands"
    if not isCrossedWay(wayA) and isCrossedWay(wayB):
        return "cross"
    if isCrossedWay(wayA) and not isCrossedWay(wayB):
        return "uncross"
    return "shift"

def placeLocalOf(r, pt):
    dx = pt[0] - r.x
    dy = pt[1] - (r.y if truthy(r.y) else 0)
    dz = pt[2] - r.z
    cs = cos(r.yaw or 0)
    sn = sin(r.yaw or 0)
    return [dx * cs - dz * sn, dy, dx * sn + dz * cs]

def evalRigHipsAt(figure, norm, seg, u):
    s = figure.dims.scale
    invS = div(1, s)
    pA = seg.stateA.pose.hips
    pB = seg.stateB.pose.hips
    hAdx = (pA.dx or 0) * invS
    hAdy = (pA.dy or 0) * invS
    hAdz = (pA.dz or 0) * invS
    hBdx = (pB.dx or 0) * invS
    hBdy = (pB.dy or 0) * invS
    hBdz = (pB.dz or 0) * invS
    wp = win5(u, 0.14, 0.86)
    dx = lerp(hAdx, hBdx, wp)
    dz = lerp(hAdz, hBdz, wp)
    roll = lerp(pA.roll or 0, pB.roll or 0, wp)
    pitch = lerp(pA.pitch or 0, pB.pitch or 0, wp)
    yaw = lerpAngle(pA.yaw or 0, pB.yaw or 0, wp)

    # Subtle counterweight lean toward the stance hip while the active leg lifts.
    if seg.activeIdx >= 0:
        activeSign = 1 if seg.activeIdx else -1
        cw = bell5(u, 0.08, 0.44, 0.90)
        dx -= activeSign * 0.007 * cw
        roll += activeSign * 0.016 * cw

    dy = lerp(hAdy, hBdy, wp)
    if not norm.floorOnly and not SITTING_WAYS[seg.stateA.way].floor and not SITTING_WAYS[seg.stateB.way].floor:
        rollLift = min_(0.0052, abs_(sin(roll)) * RIG.hipX * 0.72)
        baseY = _sitting_legs.seatHipYRig(figure, norm, dz)
        extraA = clamp(hAdy - _sitting_legs.seatHipYRig(figure, norm, hAdz), 0, 0.0056)
        extraB = clamp(hBdy - _sitting_legs.seatHipYRig(figure, norm, hBdz), 0, 0.0056)
        liftBump = 0.0032 * bell5(u, 0.12, 0.48, 0.88) if seg.activeIdx >= 0 else 0
        dy = baseY + clamp(max_(lerp(extraA, extraB, wp), rollLift) + liftBump, 0, 0.0056)
    maxDz = (norm.front
        - 0.054) * invS if not norm.floorOnly and not SITTING_WAYS[seg.stateA.way].floor and not SITTING_WAYS[seg.stateB.way].floor else 0.4
    return Obj(dx=dx, dy=dy, dz=min_(dz, maxDz), pitch=pitch, yaw=yaw, roll=roll)

def evalPlantedShiftLeg(hip, side, legA, legB, u, t0, t1, liftH, arcOpts=None):
    pA = legA.pos
    pB = legB.pos
    w = win5(u, t0, t1)
    wx = win5(u, lerp(t0, t1, arcOpts.xRange[0]), lerp(t0, t1, arcOpts.xRange[1])) if get(arcOpts, "xRange") else w
    wz = win5(u, lerp(t0, t1, arcOpts.zRange[0]), lerp(t0, t1, arcOpts.zRange[1])) if get(arcOpts, "zRange") else w
    bump = bell5(u, t0, 0.5 * (t0 + t1), t1)
    x = lerp(pA[0], pB[0], wx) + (get(arcOpts, "arcX") or 0) * bump
    y0 = lerp(pA[1], pB[1], w)
    z = lerp(pA[2], pB[2], wz) + (get(arcOpts, "arcZ") or 0) * bump
    basePitch = lerp(legA.pitch, legB.pitch, w)
    # Keep forefoot level with the ground via toeBend as the heel lifts/lowers so steep toe-ball poses
    # (e.g. ankles_under +32 deg) never dip the rigid shoe tip below y = 0.
    airPitch = basePitch * (1 - 0.82 * bump) if liftH > 1e-4 else basePitch
    lift = liftH * bump if liftH > 1e-4 else 0
    yawDeg = lerpAngle(legA.yaw, legB.yaw, w) / RAD
    kneeA = atan2(side * legA.ref[0], legA.ref[2]) / RAD if nil(legA.kneeDeg) else legA.kneeDeg
    kneeB = atan2(side * legB.ref[0], legB.ref[2]) / RAD if nil(legB.kneeDeg) else legB.kneeDeg
    kneeDeg = lerp(kneeA, kneeB, w)
    leg = _sitting_legs.buildFootLeg(hip, side, Obj(x=x, y=y0 + lift, z=z, yaw=yawDeg, lift=airPitch / RAD,
        knee=kneeDeg))
    if lift > 0.0006:
        leg.planted = False
        # Maintain toeBend >= airPitch near the ground so the forefoot stays strictly above y = 0.
        leg.toeBend = airPitch if airPitch > 0 else 0
    else:
        leg.planted = True
        leg.supportY = y0
        leg.onRail = bool(legA.onRail if w < 0.5 else legB.onRail)
    return leg

def evalRigLegsAt(figure, norm, seg, hips, u):
    legPlan, stateA, stateB = seg.legPlan, seg.stateA, seg.stateB
    legsA = stateA.solved.legs
    legsB = stateB.solved.legs
    out = [None, None]

    if legPlan.mode == "cross" or legPlan.mode == "uncross":
        act = legPlan.activeIdx
        st = 1 - act
        actSign = 1 if act else -1
        stSign = 1 if st else -1
        isCross = legPlan.mode == "cross"

        # 1) Stance leg: anchors early on knee-crossing, relaxes late on uncrossing;
        # when stretching far forward into/out of `ankles_out`, synchronize with pelvis slide (`hips.dz`)
        # so the stretched thigh never presses down into a deep sofa cushion edge.
        stHip = _sitting_legs.hipOf(hips, stSign)
        if legsA[st].planted and legsB[st].planted:
            stretchFwd = abs_(legsB[st].pos[2] - legsA[st].pos[2]) > 0.10
            st0, st1 = js_take(([0.14, 0.78] if isCross else [0.30, 0.86]) if stretchFwd else [0.06,
                0.36] if isCross else [0.56, 0.88], 2)
            put(out, st, evalPlantedShiftLeg(stHip, stSign, legsA[st], legsB[st], u, st0, st1, legPlan.stanceLift))
        else:
            w = win5(u, 0.14, 0.86)
            aA = legPlan.angA[st]
            aB = legPlan.angB[st]
            put(out, st, _sitting_legs.buildFreeLeg(stHip, stSign, Obj(out=lerp(aA.out, aB.out, w), up=lerp(aA.up,
                aB.up, w), bend=lerp(aA.bend, aB.bend, w), turn=lerp(aA.turn, aB.turn, w), point=23)))

        # 2) Active leg: lifts through the verified raised clearance key and settles with 20-25 deg droop.
        actHip = _sitting_legs.hipOf(hips, actSign)
        l0, l1 = js_take([0.16, 0.86] if isCross else [0.14, 0.84], 2)
        if u <= l0 and legsA[act].planted:
            pA = legsA[act].pos
            kA = atan2(actSign * legsA[act].ref[0],
                legsA[act].ref[2]) / RAD if nil(legsA[act].kneeDeg) else legsA[act].kneeDeg
            put(out, act, _sitting_legs.buildFootLeg(actHip, actSign, Obj(x=pA[0], y=pA[1], z=pA[2],
                yaw=legsA[act].yaw / RAD, lift=legsA[act].pitch / RAD, knee=kA)))
            out[act].supportY = legsA[act].supportY
        elif u >= l1 and legsB[act].planted:
            pB = legsB[act].pos
            kB = atan2(actSign * legsB[act].ref[0],
                legsB[act].ref[2]) / RAD if nil(legsB[act].kneeDeg) else legsB[act].kneeDeg
            put(out, act, _sitting_legs.buildFootLeg(actHip, actSign, Obj(x=pB[0], y=pB[1], z=pB[2],
                yaw=legsB[act].yaw / RAD, lift=legsB[act].pitch / RAD, knee=kB)))
            out[act].supportY = legsB[act].supportY
        else:
            aA = legPlan.angA[act]
            aB = legPlan.angB[act]
            v = clamp(div(u - l0, l1 - l0), 0, 1)
            # Crossing: lift high & adjust knee bend BEFORE sweeping horizontally, finish sweep BEFORE lowering.
            # Uncrossing: lift high FIRST, swing out while high, then lower & bend cleanly to floor.
            wUp = win5(v, 0.00, 0.48) if isCross else win5(v, 0.52, 1.00)
            wOut = win5(v, 0.22, 0.74) if isCross else win5(v, 0.24, 0.76)
            wBend = win5(v, 0.02, 0.70) if isCross else win5(v, 0.28, 0.96)
            wTurn = win5(v, 0.14, 0.80) if isCross else win5(v, 0.20, 0.86)
            bumpPeak = 0.48 if isCross else 0.42
            bump = bell5(v, 0.0, bumpPeak, 1.0)
            outBump = bell5(v, 0.0 if isCross else 0.08 if get(legPlan, "isAnkleWay") else 0.20,
                0.28 if isCross else 0.64, 0.68 if isCross else 1.0)

            isLongCoat = _sitting_legs.effectiveHemOf(figure) < -0.30 and not _sitting_legs.hasApronOf(figure)
            maxUpDeg = min_(34, max_(aA.up, aB.up) + 24) if get(legPlan, "isAnkleWay") else min_(27, max_(aA.up,
                aB.up) + 12) if get(norm.drawn, "profile", "soft") or isLongCoat else min_(34, max_(aA.up, aB.up) + 18)
            curOut = clamp(lerp(aA.out, aB.out, wOut) + legPlan.swingOut * outBump, -25, 54)
            curUp = clamp(lerp(aA.up, aB.up, wUp) + legPlan.liftUp * bump, -38, maxUpDeg)
            minBendDeg = 68 if isLongCoat and not get(legPlan, "isAnkleWay") else 8
            curBend = clamp(lerp(aA.bend, aB.bend, wBend) + legPlan.bendBump * bump, minBendDeg, 128)
            curTurn = clamp(lerp(aA.turn, aB.turn, wTurn), -84, 84)
            freeLeg = _sitting_legs.buildFreeLeg(actHip, actSign, Obj(out=curOut, up=curUp, bend=curBend, turn=curTurn,
                point=23))

            # Smooth foot orientation blending from exact start quat -> shin-aligned 23 deg droop -> exact end quat.
            # When landing onto the floor (`legsB[act].planted`), level the foot slightly earlier so toes clear the ground cleanly.
            wIn = win5(v, 0.0, 0.24)
            wOutQ = win5(v, 0.58, 0.94) if legsB[act].planted else win5(v, 0.74, 1.0)
            qStart = legPlan.qA[act]
            qEnd = legPlan.qB[act]
            _tq0.copy(qStart).slerp(freeLeg.quat, wIn)
            _tq0.slerp(qEnd, wOutQ)
            freeLeg.quat.copy(_tq0)
            freeLeg.planted = False
            put(out, act, freeLeg)
        return out

    # Non-crossed shift & ankles_under sequential foot tuck/untuck: stagger foot micro-steps cleanly.
    for i in range(2):
        side = 1 if i else -1
        hip = _sitting_legs.hipOf(hips, side)
        if legsA[i].planted and legsB[i].planted:
            t0, t1 = js_take(legPlan.footTimes[i], 2)
            put(out, i, evalPlantedShiftLeg(hip, side, legsA[i], legsB[i], u, t0, t1, legPlan.footLifts[i],
                get(legPlan.footArcs, i) or None))
        else:
            w = win5(u, 0.14, 0.86)
            aA = legPlan.angA[i]
            aB = legPlan.angB[i]
            lift = 6 * bell5(u, 0.14, 0.50, 0.86)
            freeLeg = _sitting_legs.buildFreeLeg(hip, side, Obj(out=lerp(aA.out, aB.out, w), up=lerp(aA.up, aB.up,
                w) + lift, bend=lerp(aA.bend, aB.bend, w), turn=lerp(aA.turn, aB.turn, w), point=23))
            _tq0.copy(legPlan.qA[i]).slerp(freeLeg.quat, win5(u, 0.14, 0.34))
            _tq0.slerp(legPlan.qB[i], win5(u, 0.66, 0.86))
            freeLeg.quat.copy(_tq0)
            put(out, i, freeLeg)
    return out

def planLegTrajectory(figure, norm, stateA, stateB):
    legsA = stateA.solved.legs
    legsB = stateB.solved.legs
    angA = [_sitting_legs.legAnglesOf(legsA[0], None, -1), _sitting_legs.legAnglesOf(legsA[1], None, 1)]
    angB = [_sitting_legs.legAnglesOf(legsB[0], None, -1), _sitting_legs.legAnglesOf(legsB[1], None, 1)]
    qA = [legsA[0].quat.clone(), legsA[1].quat.clone()]
    qB = [legsB[0].quat.clone(), legsB[1].quat.clone()]

    crossA = isCrossedWay(stateA.way)
    crossB = isCrossedWay(stateB.way)
    isAnklesUnder = stateA.way == "ankles_under" or stateB.way == "ankles_under"
    if crossA != crossB and isAnklesUnder and legsA[0].planted and legsA[1].planted and legsB[0].planted and legsB[1].planted:
        # Ankles under: search clean low-above-floor forward/lateral step arcs against both shins, shoes, and chair legs/rings.
        crossedState = stateB if crossB else stateA
        frontIdx = 1 if crossedState.side == "left" else 0
        rearIdx = 1 - frontIdx
        firstIdx = rearIdx if crossB else frontIdx
        footTimes_2 = ([[0.06, 0.45], [0.55, 0.94]] if firstIdx == 0 else [[0.55, 0.94], [0.06,
            0.45]]) if crossB else [[0.04, 0.66], [0.30, 0.94]] if firstIdx == 0 else [[0.30, 0.94], [0.04, 0.66]]
        frontSign = 1 if frontIdx else -1
        rearSign = 1 if rearIdx else -1
        cands = [Obj(fArcZ=0.09, rArcZ=0.04, fArcX=0, rArcX=rearSign * 0.060, fLift=0.024, rLift=0.018), Obj(fArcZ=0.13,
            rArcZ=0.05, fArcX=frontSign * 0.03, rArcX=rearSign * 0.070, fLift=0.026, rLift=0.020), Obj(fArcZ=0.16,
            rArcZ=0.06, fArcX=frontSign * 0.04, rArcX=rearSign * 0.080, fLift=0.030, rLift=0.022), Obj(fArcZ=0.11,
            rArcZ=0.04, fArcX=0, rArcX=rearSign * 0.055, fLift=0.034, rLift=0.024), Obj(fArcZ=0.18, rArcZ=0.08,
            fArcX=frontSign * 0.05, rArcX=rearSign * 0.090, fLift=0.032, rLift=0.020)]
        checkU_2 = [0.14, 0.24, 0.34, 0.44, 0.58, 0.68, 0.78, 0.88]
        bestPlan = None
        bestScore = math.inf
        for ci in range(len(cands)):
            c = cands[ci]
            footArcs = [None, None]
            footLifts_2 = [0, 0]
            put(footLifts_2, frontIdx, c.fLift)
            put(footLifts_2, rearIdx, c.rLift)
            if crossB:
                # feet_down -> ankles_under: low center-channel entry keeps rear shin under chair rings
                # while front foot stays forward (`z ~ 0.42`), then front foot tucks in front.
                put(footArcs, frontIdx, Obj(xRange=[0.00, 0.50], zRange=[0.46, 1.00], arcZ=c.fArcZ, arcX=c.fArcX))
                put(footArcs, rearIdx, Obj(xRange=[0.04, 0.88], zRange=[0.12, 0.96], arcZ=c.rArcZ * 0.3,
                    arcX=c.rArcX * 0.5))
            else:
                # ankles_under -> feet_down/one_forward: front foot lifts cleanly & steps straight FORWARD first (`z` early, `x` late)
                # clear of the rear foot's toe, then rear foot skims low & forward-outward clear of chair rings & front foot.
                put(footLifts_2, frontIdx, max_(c.fLift, 0.048))
                put(footArcs, frontIdx, Obj(zRange=[0.00, 0.42], xRange=[0.46, 1.00], arcZ=max_(c.fArcZ, 0.14),
                    arcX=c.fArcX))
                put(footArcs, rearIdx, Obj(xRange=[0.04, 0.84], zRange=[0.06, 0.88], arcZ=c.rArcZ, arcX=c.rArcX))
            legPlan = Obj(mode="shift", activeIdx=-1, angA=angA, angB=angB, qA=qA, qB=qB, footTimes=footTimes_2,
                footLifts=footLifts_2, footArcs=footArcs)
            probeSeg = Obj(stateA=stateA, stateB=stateB, activeIdx=-1, legPlan=legPlan)
            totalCost = ci * 0.05
            maxCost = 0
            for ui in range(len(checkU_2)):
                u = checkU_2[ui]
                hips = evalRigHipsAt(figure, norm, probeSeg, u)
                legs = evalRigLegsAt(figure, norm, probeSeg, hips, u)
                clr = _sitting_legs.evaluateTransitionClearance(figure, legs, hips, norm)
                totalCost += clr.cost
                if clr.cost > maxCost:
                    maxCost = clr.cost
            if totalCost < bestScore:
                bestScore = totalCost
                bestPlan = legPlan
            if maxCost < 1e-4:
                break
        return bestPlan
    if crossA != crossB:
        mode = "cross" if crossB else "uncross"
        crossedState = stateB if crossB else stateA
        activeIdx = 1 if crossedState.side == "left" else 0
        st = 1 - activeIdx
        stDist = hypot(legsA[st].pos[0] - legsB[st].pos[0], legsA[st].pos[2]
            - legsB[st].pos[2]) if legsA[st].planted and legsB[st].planted else 0
        stanceLift = min_(0.032, 0.012 + stDist * 0.22) if stDist > 0.008 else 0

        # Candidate raised clearance keys ordered from most natural/economical to highest clearance.
        isAnkleWay = crossedState.way == "ankles_out" or crossedState.way == "ankles_under"
        isFig4 = crossedState.way == "ankle_on_knee"
        longCoat = _sitting_legs.effectiveHemOf(figure) < -0.30 and not _sitting_legs.hasApronOf(figure)
        candidates = ([Obj(liftUp=10, swingOut=14, bendBump=-8), Obj(liftUp=12, swingOut=18, bendBump=-12),
            Obj(liftUp=14, swingOut=22, bendBump=-10), Obj(liftUp=16, swingOut=20, bendBump=-16), Obj(liftUp=18,
            swingOut=24, bendBump=-18)] if longCoat else [Obj(liftUp=12, swingOut=12, bendBump=-14), Obj(liftUp=16,
            swingOut=16, bendBump=-18), Obj(liftUp=20, swingOut=18, bendBump=-14), Obj(liftUp=24, swingOut=22,
            bendBump=-22), Obj(liftUp=18, swingOut=14, bendBump=-6)]) if isAnkleWay else [Obj(liftUp=8, swingOut=8,
            bendBump=-8), Obj(liftUp=11, swingOut=10, bendBump=-12), Obj(liftUp=14, swingOut=14, bendBump=-10),
            Obj(liftUp=16, swingOut=16, bendBump=-14), Obj(liftUp=12, swingOut=6,
            bendBump=4)] if isFig4 else [Obj(liftUp=10, swingOut=8, bendBump=2), Obj(liftUp=12, swingOut=10,
            bendBump=6), Obj(liftUp=14, swingOut=12, bendBump=0), Obj(liftUp=14, swingOut=10, bendBump=10),
            Obj(liftUp=16, swingOut=14, bendBump=-4)] if longCoat else [Obj(liftUp=12, swingOut=10, bendBump=-12),
            Obj(liftUp=16, swingOut=14, bendBump=-16), Obj(liftUp=20, swingOut=18, bendBump=-20), Obj(liftUp=18,
            swingOut=12, bendBump=-6), Obj(liftUp=24, swingOut=20, bendBump=-22), Obj(liftUp=26, swingOut=24,
            bendBump=-14)]

        checkU_2 = [0.22, 0.32, 0.42, 0.50, 0.58, 0.68, 0.76, 0.84, 0.90]
        bestPlan = None
        bestScore = math.inf
        s = figure.dims.scale
        invS = div(1, s)
        fill = 0.94 + 0.06 * figure.build
        legCut = get(figure.footwear, "legCut") or None
        for ci in range(len(candidates)):
            c = candidates[ci]
            legPlan = merge(Obj(mode=mode, activeIdx=activeIdx, stanceLift=stanceLift, isAnkleWay=isAnkleWay, angA=angA,
                angB=angB, qA=qA, qB=qB), c)
            probeSeg = Obj(stateA=stateA, stateB=stateB, activeIdx=activeIdx, legPlan=legPlan)
            totalCost = ci * 0.05
            maxCost = 0
            for ui in range(len(checkU_2)):
                u = checkU_2[ui]
                hips = evalRigHipsAt(figure, norm, probeSeg, u)
                legs = evalRigLegsAt(figure, norm, probeSeg, hips, u)
                clr = _sitting_legs.evaluateTransitionClearance(figure, legs, hips, norm)
                stepCost = clr.cost
                # Also ensure moving thigh stays above drawn soft cushions during lift.
                if norm.drawn:
                    for li in range(2):
                        L = legs[li]
                        level = max_(0.5, div(hypot(L.knee[0] - L.hip[0], L.knee[2] - L.hip[2]), RIG.thigh))
                        for t in [0.25, 0.55, 0.85]:
                            tx = lerp(L.hip[0], L.knee[0], t) * s
                            tz = lerp(L.hip[2], L.knee[2], t) * s
                            ty = lerp(L.hip[1], L.knee[1], t)
                            needY = (norm.drawn.profile.top(tx, tz)
                                - norm.drawn.giveAt(tz)) * invS + div(_sitting_legs.legRadiusAt(t, fill,
                                legCut) + 0.002, level)
                            if ty < needY:
                                stepCost += 12 * ((needY - ty) * 100) ** 2
                totalCost += stepCost
                if stepCost > maxCost:
                    maxCost = stepCost
            if totalCost < bestScore:
                bestScore = totalCost
                bestPlan = legPlan
            if maxCost < 1e-4:
                break
        return bestPlan

    # Non-crossed shift (or same way hand-rest shift): stagger foot micro-steps cleanly.
    # When both feet translate in the same lateral direction (e.g. knees_turned), the leading foot
    # moves FIRST to vacate space before the trailing foot follows.
    d0 = hypot(legsA[0].pos[0] - legsB[0].pos[0], legsA[0].pos[2]
        - legsB[0].pos[2]) if legsA[0].planted and legsB[0].planted else 0
    d1 = hypot(legsA[1].pos[0] - legsB[1].pos[0], legsA[1].pos[2]
        - legsB[1].pos[2]) if legsA[1].planted and legsB[1].planted else 0
    firstFoot = 0 if d0 >= d1 else 1
    if legsA[0].planted and legsB[0].planted and legsA[1].planted and legsB[1].planted:
        dx0 = legsB[0].pos[0] - legsA[0].pos[0]
        dx1 = legsB[1].pos[0] - legsA[1].pos[0]
        if dx0 + dx1 > 0.03:
            firstFoot = 1
        elif dx0 + dx1 < -0.03:
            firstFoot = 0
    footTimes = [[0.10, 0.48], [0.46, 0.86]] if firstFoot == 0 else [[0.46, 0.86], [0.10, 0.48]]
    footLifts = [min_(0.036, 0.012 + d0 * 0.24) if d0 > 0.008 else 0, min_(0.036,
        0.012 + d1 * 0.24) if d1 > 0.008 else 0]
    if d0 <= 0.02 and d1 <= 0.02:
        return Obj(mode="shift", activeIdx=-1, angA=angA, angB=angB, qA=qA, qB=qB, footTimes=footTimes,
            footLifts=footLifts, footArcs=[None, None])
    # Search forward/outward step clearance so moving feet clear flared chair legs (e.g. saber legs) and each other.
    shiftCands = [Obj(arcZ=0, arcOut=0), Obj(arcZ=0.06, arcOut=0), Obj(arcZ=0.11, arcOut=0), Obj(arcZ=0.15,
        arcOut=0.02), Obj(arcZ=0.08, arcOut=0.04)]
    checkU = [0.22, 0.34, 0.56, 0.70, 0.80]
    bestShift = None
    bestShiftScore = math.inf
    for ci in range(len(shiftCands)):
        c = shiftCands[ci]
        footArcs = [Obj(arcZ=c.arcZ, arcX=-c.arcOut) if d0 > 0.008 else None, Obj(arcZ=c.arcZ,
            arcX=c.arcOut) if d1 > 0.008 else None]
        legPlan = Obj(mode="shift", activeIdx=-1, angA=angA, angB=angB, qA=qA, qB=qB, footTimes=footTimes,
            footLifts=footLifts, footArcs=footArcs)
        probeSeg = Obj(stateA=stateA, stateB=stateB, activeIdx=-1, legPlan=legPlan)
        totalCost = ci * 0.05
        maxCost = 0
        for ui in range(len(checkU)):
            u = checkU[ui]
            hips = evalRigHipsAt(figure, norm, probeSeg, u)
            legs = evalRigLegsAt(figure, norm, probeSeg, hips, u)
            clr = _sitting_legs.evaluateTransitionClearance(figure, legs, hips, norm)
            totalCost += clr.cost
            if clr.cost > maxCost:
                maxCost = clr.cost
        if totalCost < bestShiftScore:
            bestShiftScore = totalCost
            bestShift = legPlan
        if maxCost < 1e-4:
            break
    return bestShift

def evalHandClearance(figure, pose, norm, legsSampled, i, pt, swivel, pitch, localYaw, roll, otherPt):
    s = figure.dims.scale
    side = 1 if i else -1
    fill = 0.94 + 0.06 * figure.build
    hem = _sitting_legs.effectiveHemOf(figure)
    apron = _sitting_legs.hasApronOf(figure)
    clothPad = ((0.022 if hem < -0.30 else 0.008 if hem < -0.16 else 0) + (0.026 if apron else 0)) * s
    uR = 0.058 * s
    fR = 0.054 * s
    hR = 0.042 * s
    thighR = 0.084 * fill * s + clothPad
    shinR = 0.072 * fill * s
    trunkCloth = ((0.036 if hem < -0.30 else 0.016 if hem < -0.15 else 0.008) + (0.018 if apron else 0)) * s
    rzRatio = 0.84 if figure.build > 1.05 or hem < -0.30 else 0.76
    arm = predictArm(figure, pose, i, pt, swivel, pitch, localYaw, roll)
    hx = pose.hips.dx or 0
    hy = pose.hips.dy or 0
    hz = pose.hips.dz or 0
    invLum = _q1.copy(arm.qLum).invert()
    invThor = _q2.copy(arm.qThor).invert()
    _v3.set(0, RIG.lumbarY * s, 0).applyQuaternion(arm.qLum)
    tx = hx + _v3.x
    ty = hy + _v3.y
    tz = hz + _v3.z

    pen = 0
    need = 0.012 * s
    def note(c, w=undefined, *_):
        nonlocal pen
        if w is undefined:
            w = 1
        if c < need:
            pen += w * (need - c) ** 2

    # Trunk & coat clearance
    for a, b, r, t0 in [[arm.shoulder, arm.elbow, uR, 0.38], [arm.elbow, arm.wrist, fR, 0], [arm.wrist, arm.tip, hR,
            0]]:
        for k in range(4 + 1):
            t = lerp(t0, 1, div(k, 4))
            px = lerp(a[0], b[0], t)
            py = lerp(a[1], b[1], t)
            pz = lerp(a[2], b[2], t)
            _v0.set(px - hx, py - hy, pz - hz).applyQuaternion(invLum)
            yRig = div(_v0.y, s)
            if yRig > RIG.lumbarY:
                _v0.set(px - tx, py - ty, pz - tz).applyQuaternion(invThor)
                yRig = RIG.lumbarY + div(_v0.y, s)
            if yRig < (-0.20 if hem < -0.30 else -0.10) or yRig > 0.48:
                continue
            rx = (lerp(0.182, 0.214, clamp((yRig - 0.24) / 0.22, 0, 1)) if yRig > 0.24
                else 0.178) * figure.build * s + trunkCloth
            note((hypot(div(_v0.x, rx), div(_v0.z, rx * rzRatio)) - 1) * rx * rzRatio - r, 4.0)
    # Clearance against all moving leg positions through the transition
    for li in range(len(legsSampled)):
        L = legsSampled[li]
        note(sqrt(distSegmentSegmentSq(*arm.elbow, *arm.wrist, *L.hip, *L.knee)) - (fR + thighR), 3.5)
        note(sqrt(distSegmentSegmentSq(*arm.elbow, *arm.wrist, *L.knee, *L.ankle)) - (fR + shinR), 3.5)
        note(sqrt(distSegmentSegmentSq(*arm.wrist, *arm.tip, *L.hip, *L.knee)) - (hR + thighR), 4.0)
        note(sqrt(distSegmentSegmentSq(*arm.wrist, *arm.tip, *L.knee, *L.ankle)) - (hR + shinR), 4.0)
    # Separation from other hand
    if truthy(otherPt):
        note(hypot(pt[0] - otherPt[0], pt[1] - otherPt[1], pt[2] - otherPt[2]) - 0.14 * s, 4.0)
    # Seat solids / armrests
    for si in range(length(norm.solids)):
        sol = norm.solids[si]
        for a, b, r, t0 in [[arm.shoulder, arm.elbow, uR + 0.012 * s, 0.1], [arm.elbow, arm.wrist, fR + 0.012 * s, 0],
                [arm.wrist, arm.tip, hR, 0]]:
            for k in range(3 + 1):
                t = lerp(t0, 1, div(k, 3))
                px = lerp(a[0], b[0], t)
                py = lerp(a[1], b[1], t)
                pz = lerp(a[2], b[2], t)
                dx = sol.minX - px if px < sol.minX else px - sol.maxX if px > sol.maxX else 0
                dy = sol.minY - py if py < sol.minY else py - sol.maxY if py > sol.maxY else 0
                dz = sol.minZ - pz if pz < sol.minZ else pz - sol.maxZ if pz > sol.maxZ else 0
                note(hypot(dx, dy, dz) - r if dx or dy or dz else -min_(px - sol.minX, sol.maxX - px, py - sol.minY,
                    sol.maxY - py, pz - sol.minZ, sol.maxZ - pz) - r, 3.5)
    # Arm posture limits: keep elbow natural, never winged out or inside-out
    uax = arm.elbow[0] - arm.shoulder[0]
    uay = arm.elbow[1] - arm.shoulder[1]
    uaz = arm.elbow[2] - arm.shoulder[2]
    _v0.set(uax, uay, uaz).applyQuaternion(_q2.copy(arm.qThor).invert())
    outX = _v0.x * side
    abdDeg = asin(clamp(div(outX, max_(1e-5, _v0.length())), 0, 1)) / RAD
    if abdDeg > 32:
        pen += 320 * ((abdDeg - 32) * 0.01) ** 2
    if outX < -0.02 * s:
        pen += 40 * (-outX - 0.02 * s) ** 2
    elHigh = max_(0, arm.elbow[1] - (arm.shoulder[1] - 0.08 * s))
    if elHigh > 0:
        pen += 80 * elHigh * elHigh
    return pen * 1000 + abdDeg * 0.008

def planHandWaypoints(figure, norm, seg):
    s = figure.dims.scale
    r = norm.root
    pA = seg.stateA.pose
    pB = seg.stateB.pose
    locA = [placeLocalOf(r, pA.hands[0].pos), placeLocalOf(r, pA.hands[1].pos)]
    locB = [placeLocalOf(r, pB.hands[0].pos), placeLocalOf(r, pB.hands[1].pos)]

    # Gather moving leg segments through mid-transition so hands stay cleanly above/outside rising knees.
    sampledLegs = []
    peakKneeY = -math.inf
    peakKneeZ = 0
    midHipsRig = evalRigHipsAt(figure, norm, seg, 0.5)
    midPose = clonePose(pA)
    midPose.hips = Obj(dx=midHipsRig.dx * s, dy=midHipsRig.dy * s, dz=midHipsRig.dz * s, pitch=midHipsRig.pitch,
        yaw=midHipsRig.yaw, roll=midHipsRig.roll)
    midPose.spine = Obj(pitch=lerp(pA.spine.pitch, pB.spine.pitch, 0.5), yaw=lerpAngle(pA.spine.yaw, pB.spine.yaw, 0.5),
        roll=lerp(pA.spine.roll, pB.spine.roll, 0.5))
    midPose.spineDistribution = makeSpineDist(midPose.spine.pitch, midPose.spine.yaw, midPose.spine.roll)

    for u in [0.22, 0.34, 0.46, 0.54, 0.66, 0.78]:
        h = evalRigHipsAt(figure, norm, seg, u)
        ls = evalRigLegsAt(figure, norm, seg, h, u)
        for li in range(2):
            L = ls[li]
            hip = [L.hip[0] * s, L.hip[1] * s, L.hip[2] * s]
            knee = [L.knee[0] * s, L.knee[1] * s, L.knee[2] * s]
            ankle = [L.ankle[0] * s, L.ankle[1] * s, L.ankle[2] * s]
            sampledLegs.append(Obj(hip=hip, knee=knee, ankle=ankle))
            if knee[1] > peakKneeY:
                peakKneeY = knee[1]
                peakKneeZ = knee[2]

    relaxed = not nil(figure.standingSwivel) and abs_(figure.standingSwivel + 0.08) < 0.05
    isCrossOrUncross = seg.legPlan.mode == "cross" or seg.legPlan.mode == "uncross"
    topA = 0 if seg.stateA.hands[0].on == "hand" else 1 if seg.stateA.hands[1].on == "hand" else -1
    topB = 0 if seg.stateB.hands[0].on == "hand" else 1 if seg.stateB.hands[1].on == "hand" else -1

    chosen = [None, None]
    for i in range(2):
        side = 1 if i else -1
        swA = default(pA.hands[i].swivel, 0)
        swB = default(pB.hands[i].swivel, 0)
        minSw = max_(0.16, min_(swA, swB)) if relaxed else -0.74
        swList = [max_(minSw, swA, swB), 0.24, 0.36, 0.48, 0.14] if relaxed else [-0.52, -0.32, -0.74, -0.14]
        avgX = 0.5 * (locA[i][0] + locB[i][0])
        avgY = 0.5 * (locA[i][1] + locB[i][1])
        avgZ = 0.5 * (locA[i][2] + locB[i][2])
        isLongCoat = _sitting_legs.effectiveHemOf(figure) < -0.30
        clearXMin = midPose.hips.dx + side * (0.16 + max_(0, figure.build - 1) * 0.045) * s
        baseOutX = max_(avgX, clearXMin) if side > 0 else min_(avgX, clearXMin)
        clearY = max_(avgY + (0.075 if isCrossOrUncross else 0.045) * s, peakKneeY + 0.095 * s if isCrossOrUncross
            else avgY + 0.045 * s)
        clearZ = max_(locA[i][2], locB[i][2], midPose.hips.dz + (0.34 if isLongCoat else 0.29) * s)

        pts = []
        # Prefer forward & upward clearance before lateral winging so elbow abduction stays natural (<= 40 deg).
        for dxOff, dyOff, dzOff, effort in [[0.01, 0.00, 0.03, 0], [0.02, 0.02, 0.06, 0.3], [0.04, 0.04, 0.08, 0.6],
                [0.06, 0.02, 0.09, 0.9], [0.04, 0.07, 0.11, 1.1], [0.08, 0.05, 0.11, 1.4], [0.10, 0.06, 0.12, 1.8],
                [0.12, 0.01, 0.02, 1.9]]:
            px = baseOutX + side * dxOff * s
            py = min_(midPose.hips.dy + 0.40 * s, clearY + dyOff * s)
            pz = min_(midPose.hips.dz + 0.46 * s, max_(clearZ + dzOff * s, peakKneeZ * 0.72 if isCrossOrUncross
                else clearZ))
            pts.append(Obj(pt=[px, py, pz], effort=effort))
        ar = js_at(norm.armRests, i)
        if ar and ar.y <= midPose.hips.dy + 0.34 * s and abs_(ar.x - midPose.hips.dx) <= 0.42 * s:
            pts.append(Obj(pt=[ar.x, ar.y + 0.075 * s, max_(midPose.hips.dz + 0.26 * s,
                ar.z + (ar.depth or 0.3) * 0.6)], effort=0.3))

        pitch = 0.12
        localYaw = -side * 0.24
        roll = 0
        best = None
        for pi in range(len(pts)):
            for wi in range(len(swList)):
                sc = evalHandClearance(figure, midPose, norm, sampledLegs, i, pts[pi].pt, swList[wi], pitch, localYaw,
                    roll, get(js_at(chosen, 0), "pt")) + pts[pi].effort * 0.02
                if not best or sc < best.sc:
                    best = Obj(sc=sc, pt=slice_of(pts[pi].pt), swivel=swList[wi], pitch=pitch, localYaw=localYaw,
                        roll=roll)
        # Stagger lift/settle cleanly when hands start or finish stacked on each other (`on === 'hand'`).
        closeA = topA >= 0 or hypot(locA[0][0] - locA[1][0], locA[0][1] - locA[1][1],
            locA[0][2] - locA[1][2]) < 0.16 * s
        closeB = topB >= 0 or hypot(locB[0][0] - locB[1][0], locB[0][1] - locB[1][1],
            locB[0][2] - locB[1][2]) < 0.16 * s
        leadLift = topA if topA >= 0 else 1 if locA[1][1] >= locA[0][1] else 0
        trailSettle = topB if topB >= 0 else 1 if locB[1][1] >= locB[0][1] else 0
        liftStart = (0.00 if leadLift == i else 0.12) if closeA else 0.00
        liftEnd = liftStart + 0.24 if isCrossOrUncross else liftStart + 0.30
        settleEnd = (1.00 if trailSettle == i else 0.88) if closeB else 1.00
        settleStart = settleEnd - 0.24 if isCrossOrUncross else settleEnd - 0.30

        put(chosen, i, Obj(pt=best.pt, quat=handQuat(r.yaw, best.pitch, best.localYaw, best.roll), swivel=best.swivel,
            liftStart=liftStart, liftEnd=liftEnd, settleStart=settleStart, settleEnd=settleEnd,
            liftArcY=0.048 * s if closeA and leadLift == i else 0.018 * s, settleArcY=0.048 * s if closeB
            and trailSettle == i else 0.018 * s))
    return chosen

def evalChangeSegment(figure, norm, seg, u, out):
    if u <= 0:
        return clonePoseInto(out, seg.stateA.pose)
    if u >= 1:
        return clonePoseInto(out, seg.stateB.pose)

    s = figure.dims.scale
    r = norm.root
    pA = seg.stateA.pose
    pB = seg.stateB.pose
    clonePoseInto(out, pA)

    hipsRig = evalRigHipsAt(figure, norm, seg, u)
    out.hips.dx = hipsRig.dx * s
    out.hips.dy = hipsRig.dy * s
    out.hips.dz = hipsRig.dz * s
    out.hips.pitch = hipsRig.pitch
    out.hips.yaw = hipsRig.yaw
    out.hips.roll = hipsRig.roll

    # Spine & gaze lead: eyes/head anticipate first, trunk follows smoothly with subtle counterbalance pitch.
    ws = win5(u, 0.16, 0.88)
    wh = win5(u, 0.00, 0.82)
    activeSign = (1 if seg.activeIdx else -1) if seg.activeIdx >= 0 else 0
    cw = bell5(u, 0.10, 0.46, 0.90) if seg.activeIdx >= 0 else 0
    spPitch = lerp(pA.spine.pitch, pB.spine.pitch, ws) + 0.032 * cw
    spYaw = lerpAngle(pA.spine.yaw, pB.spine.yaw, ws)
    spRoll = lerp(pA.spine.roll, pB.spine.roll, ws) - activeSign * 0.018 * cw
    out.spine.pitch = spPitch
    out.spine.yaw = spYaw
    out.spine.roll = spRoll
    sd = makeSpineDist(spPitch, spYaw, spRoll)
    if out.spineDistribution:
        out.spineDistribution.lumbar.pitch = sd.lumbar.pitch
        out.spineDistribution.lumbar.yaw = sd.lumbar.yaw
        out.spineDistribution.lumbar.roll = sd.lumbar.roll
        out.spineDistribution.thoracic.pitch = sd.thoracic.pitch
        out.spineDistribution.thoracic.yaw = sd.thoracic.yaw
        out.spineDistribution.thoracic.roll = sd.thoracic.roll
        out.spineDistribution.cervical.pitch = sd.cervical.pitch
        out.spineDistribution.cervical.yaw = sd.cervical.yaw
        out.spineDistribution.cervical.roll = sd.cervical.roll
    else:
        out.spineDistribution = sd

    gazeBump = bell5(u, 0.00, 0.26, 0.72) if seg.activeIdx >= 0 else bell5(u, 0.00, 0.28, 0.68) * 0.4
    out.head.pitch = lerp(pA.head.pitch, pB.head.pitch, wh) + 0.065 * gazeBump
    out.head.yaw = lerpAngle(pA.head.yaw, pB.head.yaw, wh) + activeSign * 0.045 * gazeBump
    out.head.roll = lerp(pA.head.roll, pB.head.roll, wh) - activeSign * 0.012 * cw

    # Legs: evaluated in rig space and converted cleanly to stage coordinates.
    rigLegs = evalRigLegsAt(figure, norm, seg, hipsRig, u)
    rootYawQ = _tq3.setFromAxisAngle(_upAxis, r.yaw or 0)
    for i in range(2):
        l = rigLegs[i]
        fOut = out.feet[i]
        if l.planted:
            rp = _motions.rootPoint(r, l.pos[0] * s, l.pos[1] * s, l.pos[2] * s)
            put(fOut.pos, 0, rp[0])
            put(fOut.pos, 1, rp[1])
            put(fOut.pos, 2, rp[2])
            fOut.yaw = (r.yaw or 0) + l.yaw
            fOut.pitch = l.pitch
            fOut.toeBend = l.toeBend
            fOut.planted = True
            fOut.rocker = 2
            fOut.anklePos = None
            fOut.quat = None
            fOut.knee = [l.ref[0], l.ref[1], l.ref[2]]
        else:
            rp = _motions.rootPoint(r, l.ankle[0] * s, max_(0, (l.ankle[1] - RIG.ankleY) * s), l.ankle[2] * s)
            ap = _motions.rootPoint(r, l.ankle[0] * s, l.ankle[1] * s, l.ankle[2] * s)
            put(fOut.pos, 0, rp[0])
            put(fOut.pos, 1, rp[1])
            put(fOut.pos, 2, rp[2])
            fOut.anklePos = ap
            fOut.yaw = r.yaw or 0
            fOut.pitch = 0
            fOut.toeBend = l.toeBend or 0
            fOut.planted = False
            fOut.rocker = 0
            fOut.knee = [l.ref[0], l.ref[1], l.ref[2]]
            fOut.quat = _tq2.copy(rootYawQ).multiply(l.quat).toArray()

    # Hands: lift off thigh/lap first, cruise cleanly through verified outer waypoint, settle last.
    for i in range(2):
        hA = pA.hands[i]
        hB = pB.hands[i]
        mw = seg.midHands[i]
        hOut = out.hands[i]
        w1 = win5(u, mw.liftStart, mw.liftEnd)
        w2 = win5(u, mw.settleStart, mw.settleEnd)
        midWorld = _motions.rootPoint(r, mw.pt[0], mw.pt[1], mw.pt[2])
        arcY = (mw.liftArcY or 0) * bell5(u, mw.liftStart, 0.5 * (mw.liftStart + mw.liftEnd),
            mw.liftEnd) + (mw.settleArcY or 0) * bell5(u, mw.settleStart, 0.5 * (mw.settleStart + mw.settleEnd),
            mw.settleEnd)
        for c in range(3):
            p1 = lerp(hA.pos[c], midWorld[c], w1)
            put(hOut.pos, c, lerp(p1, hB.pos[c], w2) + (arcY if c == 1 else 0))
        qA = _tq0.fromArray(hA.quat) if truthy(hA.quat) else _tq0.set(0, 0, 0, 1)
        qM = _tq1.fromArray(mw.quat)
        qB = _tq2.fromArray(hB.quat) if truthy(hB.quat) else _tq2.set(0, 0, 0, 1)
        qA.slerp(qM, w1)
        qA.slerp(qB, w2)
        hOut.quat = qA.toArray()
        hOut.hold = lerp(lerp(default(hA.hold, 1), 1, w1), default(hB.hold, 1), w2)
        hOut.swivel = lerp(lerp(default(hA.swivel, 0), mw.swivel, w1), default(hB.swivel, 0), w2)
        hOut.roll = lerpAngle(hA.roll or 0, hB.roll or 0, win5(u, 0.1, 0.9))
        hOut.floor = None
        sh1 = blendHandShape(hA.shape, HAND_PRESETS.relaxed, w1)
        hOut.shape = blendHandShape(sh1, hB.shape, w2)
    return out

def refineChangeSegment(figure, norm, seg):
    """Plan-time drawn-body verification & refinement for a transition segment.
    Nudges mid-transition hand waypoints (or leg lift) only when the dressed mesh (coats/aprons)
    shows contact on key mid-transition frames, restoring the figure afterwards.
    """
    if not figure.garments or figure.garments.resting or not figure.pose:
        return
    hidden = []
    for o in [figure.root, norm.piece]:
        up = o
        while up:
            if not up.visible:
                hidden.append(up)
                up.visible = True
            up = up.parent
    before = clonePose(figure.pose)
    probe = clonePose(seg.stateA.pose)
    alone = T.Object3D()
    alone.children = [figure.root]
    hasStackOrCoat = _sitting_legs.effectiveHemOf(figure) < -0.30 or any(h.on == "hand"
        for h in seg.stateA.hands) or any(h.on == "hand" for h in seg.stateB.hands)
    # Check the sleeve again as the hand descends from its clearance waypoint.
    sampleU = [0.06, 0.14, 0.22, 0.30, 0.38, 0.46, 0.50, 0.54, 0.62, 0.64, 0.70, 0.78, 0.86,
        0.94] if hasStackOrCoat else [0.22, 0.32, 0.44, 0.56, 0.62, 0.70, 0.82]
    frameIds = [idx for idx, _ in enumerate(sampleU)]
    r = norm.root
    cs = cos(r.yaw or 0)
    sn = sin(r.yaw or 0)
    s = figure.dims.scale

    for round in range(5):
        def evalFrame(idx, *_):
            evalChangeSegment(figure, norm, seg, sampleU[idx], probe)
            figure.applyPose(probe)
            figure.root.updateMatrixWorld(True)
        rep = auditBodies(Obj(root=alone, figures=[figure], evalFrame=evalFrame, frames=frameIds, stage="exact",
            things=False))
        if rep.ok:
            break
        adjusted = False
        for v in slice_of(rep.violations, 0, 4):
            pair = f"{text(v.partA)},{text(v.partB or "")}"
            # Leg-on-leg or foot-on-leg during crossing: boost raised clearance key!
            if seg.legPlan.mode != "shift" and Regex("(shin|foot|thigh)[LR],.*(shin|foot|thigh)[LR]").test(pair):
                seg.legPlan.liftUp = min_(18 if get(norm.drawn, "profile", "soft") and not get(seg.legPlan,
                    "isAnkleWay") else 30, seg.legPlan.liftUp + 4)
                seg.legPlan.swingOut = min_(30, seg.legPlan.swingOut + 3.5)
                seg.legPlan.bendBump = max_(-30, seg.legPlan.bendBump - 4)
                adjusted = True
                continue
            # Shin clipping overcoat skirt: lower thigh peak slightly and bend knee slightly more so shin stays under coat hem.
            if seg.legPlan.mode != "shift" and Regex("(shin[LR],trunk|trunk,shin[LR])").test(pair):
                seg.legPlan.liftUp = max_(6, seg.legPlan.liftUp - 3)
                seg.legPlan.bendBump = min_(20, seg.legPlan.bendBump + 8)
                adjusted = True
                continue
            # Hand/forearm/upperarm clipping trunk, legs, other hand, or seat: prefer forward/upward nudge to preserve elbow abduction <= 42 deg.
            mArm = Regex("(hand|palm|thumb|index|middle|ring|little|forearm|upperarm)([LR])").exec(pair)
            if truthy(mArm) and v.wayOut:
                hi = 1 if js_at(mArm, 2) == "L" else 0
                side = 1 if hi else -1
                partIsA = Regex(f"({text(mArm[1])}){text(mArm[2])}$").test(v.partA or "")
                sign = (1 if partIsA else -1) * 1.5
                wx = sign * v.wayOut[0]
                wy = sign * v.wayOut[1]
                wz = sign * v.wayOut[2]
                lx = wx * cs - wz * sn
                lz = wx * sn + wz * cs
                maxLat = 0.24 * s
                seg.midHands[hi].pt[0] = clamp(seg.midHands[hi].pt[0] + clamp(lx * 0.55, -0.025 * s, 0.025 * s),
                    -maxLat, maxLat)
                seg.midHands[hi].pt[1] += clamp(max_(0, wy) + 0.010 * s, 0, 0.050 * s)
                seg.midHands[hi].pt[2] += clamp(max_(0, lz) + 0.018 * s, 0, 0.055 * s)
                if Regex("upperarm|forearm|trunk").test(pair):
                    curAbd = readArmPosture(figure, hi).abduction
                    if curAbd < 36:
                        seg.midHands[hi].swivel += 0.06 if figure.standingSwivel > -0.5 else -0.06
                    elif curAbd > 42:
                        seg.midHands[hi].pt[0] -= side * 0.015 * s
                adjusted = True
        if not adjusted:
            break

    figure.applyPose(before)
    figure.root.updateMatrixWorld(True)
    for o in hidden:
        o.visible = False

def buildChangeSegment(figure, norm, stateA, stateB, at, take, kind):
    legPlan = planLegTrajectory(figure, norm, stateA, stateB)
    seg = Obj(at=at, take=take, kind=kind, stateA=stateA, stateB=stateB, activeIdx=legPlan.activeIdx, legPlan=legPlan,
        midHands=None)
    seg.midHands = planHandWaypoints(figure, norm, seg)
    refineChangeSegment(figure, norm, seg)
    return seg

def applySubtleWeightShift(figure, norm, baseState, pose, t, opts=undefined):
    """Applies smooth, loop-closing, seat-safe subtle weight shifts between major posture changes.
    Damps cleanly to zero during active posture changes so transitions stay crisp and uncontested.
    """
    seed, loopPeriod, calm = fields(opts, seed=0, loopPeriod=0, calm=1)
    if calm <= 1e-5:
        return pose
    s = figure.dims.scale
    h = hashSeed(f"{text(seed)}/wshift")
    ph1 = div(u32(h) & 255, 255) * math.pi * 2
    ph2 = div(u32(h) >> 8 & 255, 255) * math.pi * 2
    ph3 = div(u32(h) >> 16 & 255, 255) * math.pi * 2
    w1 = 2 * math.pi / loopPeriod if loopPeriod > 0 else 0.68
    w2 = 4 * math.pi / loopPeriod if loopPeriod > 0 else 1.13
    w3 = 2 * math.pi * max_(2, iround(loopPeriod / 3.6)) / loopPeriod if loopPeriod > 0 else 1.72

    lat = (0.65 * sin(w1 * t + ph1) + 0.35 * sin(w2 * t + ph2)) * calm
    breath = sin(w3 * t + ph3) * calm
    gaze = (0.7 * sin(w1 * t + ph2) + 0.3 * sin(w2 * t + ph1)) * calm

    prevDx = pose.hips.dx
    dxDelta = 0.0055 * s * lat
    pose.hips.dx += dxDelta
    pose.hips.roll += 0.0075 * lat
    pose.spine.roll -= 0.0065 * lat
    pose.spine.pitch += 0.006 * breath
    pose.head.roll -= 0.004 * lat
    pose.head.pitch -= 0.005 * breath
    pose.head.yaw += 0.026 * gaze
    pose.chestLift = (pose.chestLift or 0) + 0.0025 * s * breath
    if pose.spineDistribution:
        sd = makeSpineDist(pose.spine.pitch, pose.spine.yaw, pose.spine.roll)
        pose.spineDistribution.lumbar.pitch = sd.lumbar.pitch
        pose.spineDistribution.lumbar.yaw = sd.lumbar.yaw
        pose.spineDistribution.lumbar.roll = sd.lumbar.roll
        pose.spineDistribution.thoracic.pitch = sd.thoracic.pitch
        pose.spineDistribution.thoracic.yaw = sd.thoracic.yaw
        pose.spineDistribution.thoracic.roll = sd.thoracic.roll

    # Keep lap/thigh hands riding smoothly with subtle hip shift so hands never press into thighs or trunk.
    cs = cos(pose.root.yaw or 0)
    sn = sin(pose.root.yaw or 0)
    actualDx = pose.hips.dx - prevDx
    wx = actualDx * cs
    wz = -actualDx * sn
    for i in range(2):
        if Regex("lap|thigh|hand|crossed_knee|crossed_thigh|knee|between").test(get(js_at(baseState.hands, i),
                "on") or ""):
            pose.hands[i].pos[0] += wx * 0.55
            pose.hands[i].pos[2] += wz * 0.55
    return pose

def expandTransitionSteps(figure, norm, curState, req, opts):
    """Expands a requested transition from `curState` to `{ way, side, hands, take }` into one or two
    physical steps: switching which leg is on top ALWAYS lowers through `feet_down` with BOTH feet
    planted for at least 0.20 s (`SITTING_CHANGE_TIMING.minSwitchPause = 0.25 s`).
    """
    targetSide = curState.side if nil(req.side) else req.side
    targetWay = aliasWayName(curState.way if nil(req.way) else req.way, figure, norm, targetSide, opts)
    targetHands = default(req.hands, None)
    needsFeetDownMid = isCrossedWay(curState.way) and isCrossedWay(targetWay) and (curState.side != targetSide
        or not same(curState.way, targetWay))

    if needsFeetDownMid and not SITTING_WAYS[curState.way].floor and not SITTING_WAYS[targetWay].floor:
        midState = buildState(figure, norm, "feet_down", curState.side, merge(opts, hands=None))
        endState_2 = buildState(figure, norm, targetWay, targetSide, merge(opts, hands=targetHands))
        if not midState or not endState_2:
            return None
        pause = max_(0.20, SITTING_CHANGE_TIMING.minSwitchPause if nil(req.pause) else req.pause)
        take1 = max_(SITTING_CHANGE_TIMING.minChange, req.take
            * 0.45) if not nil(req.take) else SITTING_CHANGE_TIMING.uncross
        take2 = max_(SITTING_CHANGE_TIMING.minChange, req.take
            * 0.55) if not nil(req.take) else SITTING_CHANGE_TIMING.cross
        return [Obj(toState=midState, take=take1, kind="uncross", offset=0), Obj(toState=endState_2, take=take2,
            kind="cross", offset=take1 + pause)]

    endState = buildState(figure, norm, targetWay, targetSide, merge(opts, hands=targetHands))
    if not endState:
        return None
    if same(endState.way, curState.way) and endState.side == curState.side and endState.handRest == curState.handRest:
        return []
    take = defaultDurationFor(curState.way, curState.side, endState.way, endState.side) if nil(req.take) else req.take
    kind = defaultChangeKind(curState.way, curState.side, endState.way, endState.side)
    return [Obj(toState=endState, take=take, kind=kind, offset=0)]

def candidateNextStates(figure, norm, curState, occasion, seed, stepIdx, preferFdSide=None):
    out = []
    occList = SITTING_OCCASIONS[occasion] if occasion and js_at(SITTING_OCCASIONS, occasion) else ["feet_down",
        "crossed_knee", "ankle_on_knee", "ankles_under", "ankles_out", "one_forward", "knees_turned", "slouched"]
    otherSide = "left" if curState.side == "right" else "right"
    isFloor = SITTING_WAYS[curState.way].floor
    h = hashSeed(f"{text(seed)}/step/{text(stepIdx)}")

    if isFloor:
        for w in ["side_saddle", "kneeling"]:
            if not same(w, curState.way):
                out.append(Obj(way=w, side=curState.side))
        return out

    # Natural real-life progression: crossed <-> feet_down <-> opposite side or alternate way <-> hand-rest shift.
    fdSide = curState.side if nil(preferFdSide) else preferFdSide
    if isCrossedWay(curState.way):
        out.append(Obj(way="feet_down", side=fdSide))
        out.append(Obj(way=curState.way, side=otherSide))
        for w in occList:
            if not same(w, curState.way) and w != "feet_down" and not BY_NAME.has(w):
                out.append(Obj(way=w, side=otherSide))
    elif curState.way == "feet_down":
        longCoat = _sitting_legs.effectiveHemOf(figure) < -0.30 and not _sitting_legs.hasApronOf(figure)
        preferred = [w for w in occList if w != "feet_down" and not BY_NAME.has(w) and not (longCoat and get(norm.drawn,
            "profile", "soft") and w == "crossed_knee")]
        rotated = [*preferred[rem(h, len(preferred)):], *preferred[0:rem(h, len(preferred))]] if len(preferred) else []
        for w in rotated:
            out.append(Obj(way=w, side=otherSide if u32(h) & 1 else curState.side))
        for w in ["one_forward", "ankles_out", "crossed_knee", "ankles_under", "ankle_on_knee", "knees_turned",
                "slouched"]:
            if not includes(rotated, w):
                out.append(Obj(way=w, side=curState.side))
    else:
        preferred = [w for w in occList if not same(w, curState.way) and w != "feet_down" and not BY_NAME.has(w)]
        rotated = [*preferred[rem(h, len(preferred)):], *preferred[0:rem(h, len(preferred))]] if len(preferred) else []
        # Alternate between stepping into another fitting posture directly and settling to feet_down so a room stays varied.
        if u32(h) & 1:
            for w in rotated:
                out.append(Obj(way=w, side=otherSide))
            out.append(Obj(way="feet_down", side=fdSide))
        else:
            out.append(Obj(way="feet_down", side=fdSide))
            for w in rotated:
                out.append(Obj(way=w, side=otherSide))

    # Fallback: hand-rest shift on the same way if leg choices are constrained (e.g., narrow seat or busy window).
    rests = [] if min_(norm.armClearL, -norm.armClearR) < 0.30 else js_at(RESTS_OF, curState.way) or []
    for hr in rests:
        if hr != curState.handRest:
            out.append(Obj(way=curState.way, side=curState.side, hands=hr))
    return out

def buildLivingPlan(figure, norm, initialState, segments, opts=undefined):
    duration, loopPeriod, seed, busyWindows, weightShifts, warnings, activity, occasion, form = fields(opts, duration=0,
        loopPeriod=0, seed=0, busyWindows=[], weightShifts=False, warnings=[], activity=None, occasion=None, form=None)
    base = initialState.pose
    publicChanges = freeze_data([freeze_data(Obj({"at": number(fixed(seg.at, 4)), "take": number(fixed(seg.take, 4)),
        "kind": seg.kind, "from": freeze_data(Obj(way=seg.stateA.way, side=seg.stateA.side, hands=seg.stateA.handRest)),
        "to": freeze_data(Obj(way=seg.stateB.way, side=seg.stateB.side, hands=seg.stateB.handRest)),
        "legs": seg.stateB.legs})) for seg in segments])

    def wrapTime(t):
        tv = t if is_finite(t) else 0
        if not loopPeriod > 0:
            return tv
        if abs_(tv - loopPeriod) < 1e-9 or abs_(tv) < 1e-9:
            return 0
        m = rem(rem(tv, loopPeriod) + loopPeriod, loopPeriod)
        return 0 if abs_(m - loopPeriod) < 1e-9 else m

    def stateAt(t=undefined, *_):
        if t is undefined:
            t = 0
        tv = wrapTime(t)
        cur = initialState
        changing = False
        for i in range(len(segments)):
            seg = segments[i]
            if tv > seg.at + 1e-7 and tv < seg.at + seg.take - 1e-7:
                changing = True
                return Obj(way=seg.stateB.way, side=seg.stateB.side, handRest=seg.stateB.handRest, changing=True,
                    legs=seg.stateB.legs, hands=seg.stateB.hands, segment=seg)
            if tv >= seg.at + seg.take - 1e-7:
                cur = seg.stateB
        return Obj(way=cur.way, side=cur.side, handRest=cur.handRest, changing=changing, legs=cur.legs, hands=cur.hands,
            segment=None)

    def changeActivityAt(tv):
        act = 0
        for i in range(len(segments)):
            seg = segments[i]
            pad = 0.25
            if tv >= seg.at - pad and tv <= seg.at + seg.take + pad:
                up = win5(tv, seg.at - pad, seg.at)
                dn = 1 - win5(tv, seg.at + seg.take, seg.at + seg.take + pad)
                act = max_(act, min_(up, dn))
        return act

    def evalPose(t=undefined, out=None, *_):
        if t is undefined:
            t = 0
        dst = out or clonePose(base)
        tv = wrapTime(t)

        # Check if inside an active posture change segment.
        activeSeg = None
        settled = initialState
        for i in range(len(segments)):
            seg = segments[i]
            if tv >= seg.at and tv <= seg.at + seg.take:
                activeSeg = seg
                break
            if tv > seg.at + seg.take:
                settled = seg.stateB

        if activeSeg:
            u = clamp((tv - activeSeg.at) / activeSeg.take, 0, 1) if activeSeg.take > 1e-9 else 1
            evalChangeSegment(figure, norm, activeSeg, u, dst)
        else:
            clonePoseInto(dst, settled.pose)
            if weightShifts:
                calm = 1 - changeActivityAt(tv)
                applySubtleWeightShift(figure, norm, settled, dst, tv, Obj(seed=seed, loopPeriod=loopPeriod, calm=calm))
        return dst

    plan = Obj(way=initialState.way, side=initialState.side, handRest=initialState.handRest, base=base, pose=evalPose,
        stateAt=stateAt, changes=publicChanges, duration=duration, loop=loopPeriod if loopPeriod > 0 else False,
        busy=busyWindows, legs=initialState.legs, hands=initialState.hands, does=doesForWay(initialState.way),
        warnings=freeze_data(slice_of(warnings)))
    define_property(plan, "_meta", Obj(enumerable=False, value=Obj(figure=figure, norm=norm, initialState=initialState,
        segments=segments, duration=duration, loopPeriod=loopPeriod, seed=seed, busyWindows=busyWindows,
        weightShifts=weightShifts, activity=activity, occasion=occasion, form=form)))
    return freeze_data(plan)

def uncross(plan, t=undefined, opts=undefined):
    """Smoothly transitions any seated posture plan (crossed legs, figure-four, ankles out/under,
    slouched, forearms, knees turned, arm back, or mid-change) back to grounded `feet_down`
    ready to stand (`~1.5 s` natural timing).

    Returns a new seek-safe sitting plan matching `plan.pose(time)` before `t`, uncrossing
    cleanly over `[t, t + take]`, and holding grounded `feet_down` for `time >= t + take`.
    """
    if t is undefined:
        t = 0
    if opts is undefined:
        opts = Obj()
    if not get(plan, "_meta"):
        raise JsTypeError("uncross: expected a sitting plan from planSitting()")
    startAt = number(t)
    if not is_finite(startAt) or startAt < 0:
        raise RangeError(f"uncross: t must be a finite non-negative number (got {text(t)})")

    meta = plan._meta
    figure, norm, seed, form = meta.figure, meta.norm, meta.seed, meta.form
    take = SITTING_CHANGE_TIMING.uncross if nil(got := opts.duration if nil(opts.take) else opts.take) else got
    if not is_finite(take) or take < 0:
        raise RangeError(f"uncross: take must be non-negative (got {text(take)})")

    # Target grounded feet_down (or feet_hang on a high stool where feet cannot reach the ground).
    targetWay = ("feet_down" if checkWaySide(figure, norm, "feet_down", plan.side, Obj(seed=seed,
        form=form)).fits else "feet_hang") if nil(opts.way) else opts.way
    targetSide = plan.side if nil(opts.side) else opts.side
    targetState = buildState(figure, norm, targetWay, targetSide, Obj(seed=seed, form=form, hands=default(opts.hands,
        None)))
    if not targetState:
        raise RangeError(f"uncross: cannot reach grounded \"{text(targetWay)}\" on this seat.")

    # Keep any prior completed changes strictly before startAt.
    kept = []
    stateAtStart = meta.initialState
    midSeg = None
    for i in range(length(meta.segments)):
        seg_2 = meta.segments[i]
        if seg_2.at + seg_2.take <= startAt + 1e-6:
            kept.append(seg_2)
            stateAtStart = seg_2.stateB
        elif seg_2.at < startAt - 1e-6:
            midSeg = seg_2
            break
        else:
            break

    # Already cleanly settled in grounded feet_down with matching hands and no active change: ready immediately.
    alreadyReady = not midSeg and same(stateAtStart.way, targetState.way) and (not truthy(opts.hands)
        or stateAtStart.handRest == targetState.handRest) and not opts.force
    if alreadyReady and not meta.weightShifts:
        res = buildLivingPlan(figure, norm, meta.initialState, kept, Obj(duration=max_(meta.duration, startAt),
            loopPeriod=0, seed=seed, busyWindows=meta.busyWindows, weightShifts=False, warnings=plan.warnings,
            activity=meta.activity, occasion=meta.occasion, form=form))
        return freeze_data(merge(res, Obj({"at": startAt, "take": 0, "readyAt": startAt, "endAt": startAt,
            "endPose": targetState.pose, "from": freeze_data(Obj(way=stateAtStart.way, side=stateAtStart.side,
            hands=stateAtStart.handRest)), "to": freeze_data(Obj(way=targetState.way, side=targetState.side,
            hands=targetState.handRest)), "_meta": res._meta})))

    # Capture exact starting state at `startAt` (even if called mid-transition or during a weight shift).
    fromState = stateAtStart
    if midSeg or meta.weightShifts:
        snapPose = plan.pose(startAt)
        s = figure.dims.scale
        invS = div(1, s)
        h = snapPose.hips
        hipsRig = Obj(dx=h.dx * invS, dy=h.dy * invS, dz=h.dz * invS, pitch=h.pitch, yaw=h.yaw, roll=h.roll)
        def fn(i):
            f = snapPose.feet[i]
            side = 1 if i else -1
            hip = _sitting_legs.hipOf(hipsRig, side)
            if f.planted and not truthy(f.anklePos):
                loc = placeLocalOf(norm.root, f.pos)
                leg = _sitting_legs.buildFootLeg(hip, side, Obj(x=loc[0] * invS, y=loc[1] * invS, z=loc[2] * invS,
                    yaw=(f.yaw - (norm.root.yaw or 0)) / RAD, lift=(f.pitch or 0) / RAD, knee=6))
                leg.supportY = loc[1] * invS
                return leg
            lj = legJoints(figure, snapPose, i)
            locLeg = Obj(hip=[v * invS for v in placeLocalOf(norm.root, lj.hip)],
                knee=[v * invS for v in placeLocalOf(norm.root, lj.knee)], ankle=[v * invS
                for v in placeLocalOf(norm.root, lj.ankle)])
            ang = _sitting_legs.legAnglesOf(locLeg, None, side)
            freeLeg = _sitting_legs.buildFreeLeg(hip, side, merge(ang, point=23))
            if truthy(f.quat):
                freeLeg.quat.fromArray(f.quat).premultiply(_tq0.setFromAxisAngle(_upAxis,
                    -(norm.root.yaw or 0))).normalize()
            return freeLeg
        snapLegs = [fn(v) for v in [0, 1]]
        refWay = (midSeg.stateA.way if isCrossedWay(midSeg.stateA.way)
            else midSeg.stateB.way) if midSeg else stateAtStart.way
        refSide = (midSeg.stateA.side if isCrossedWay(midSeg.stateA.way)
            else midSeg.stateB.side) if midSeg else stateAtStart.side
        fromState = merge(stateAtStart, way=refWay, side=refSide, pose=snapPose, solved=merge(stateAtStart.solved,
            hips=hipsRig, legs=snapLegs))

    uncrossTake = max_(SITTING_CHANGE_TIMING.minChange, default(opts.take, 1.2)) if alreadyReady else take
    seg = buildChangeSegment(figure, norm, fromState, targetState, startAt, uncrossTake, "uncross")
    allSegs = [*kept, seg]
    readyAt = startAt + uncrossTake

    built = buildLivingPlan(figure, norm, meta.initialState, allSegs, Obj(duration=max_(meta.duration, readyAt),
        loopPeriod=0, seed=seed, busyWindows=meta.busyWindows, weightShifts=False, warnings=plan.warnings,
        activity=meta.activity, occasion=meta.occasion, form=form))

    # Preserve exact pre-startAt poses (including any prior weight shift or partial segment before startAt).
    basePoseFn = built.pose
    def combinedPose(time=undefined, out=undefined, *_):
        if time is undefined:
            time = 0
        if out is undefined:
            out = None
        tv = time if is_finite(time) else 0
        if tv < startAt - 1e-9:
            return plan.pose(tv, out)
        return basePoseFn(tv, out)

    outPlan = merge(built, Obj({"pose": combinedPose, "at": startAt, "take": uncrossTake, "readyAt": readyAt,
        "endAt": readyAt, "endPose": targetState.pose, "from": freeze_data(Obj(way=fromState.way, side=fromState.side,
        hands=fromState.handRest)), "to": freeze_data(Obj(way=targetState.way, side=targetState.side,
        hands=targetState.handRest))}))
    define_property(outPlan, "_meta", Obj(enumerable=False, value=built._meta))
    return freeze_data(outPlan)

# ── Public Planner (`planSitting`) ───────────────────────────────────────────
def doesForWay(wayName):
    list_ = ["shift_weight", "adjust_collar"]
    if wayName == "feet_down" or wayName == "one_forward":
        list_.append("stretch_legs")
    if get(js_at(SITTING_WAYS, wayName), "crossed"):
        list_.extend(["rub_knee", "tap_knee"])
    return freeze_data(list_)

def planSitting(figure, opts=undefined):
    seat, way, occasion, side, seed, form, hands, avoidHands, table, placeIndex, activity, duration, loop, changes, dwell, busy, speaking, holding, weightShifts, staggerOpt, feetDownSide = fields(opts,
        seat=None, way=None, occasion=None, side=None, seed=0, form=None, hands=None, avoidHands=[], table=None,
        placeIndex=0, activity=None, duration=0, loop=False, changes=None, dwell=None, busy=None, speaking=None,
        holding=None, weightShifts=None, stagger=None, feetDownSide=None)
    if not get(figure, "root") or not isinstance(figure.legs, list):
        raise JsTypeError("planSitting: expected a figure from createFigure()")
    if not nil(side) and not includes(SIDES, side):
        raise RangeError(f"planSitting: side must be 'right' or 'left' (got \"{text(side)}\")")
    norm = _sitting_legs.normalizeSeat(figure, seat, Obj(placeIndex=placeIndex, table=table))
    want = Obj(seed=seed, form=form)
    first = default(side, "right")
    rawWay = default((wayForOccasion(figure, norm, occasion, merge(want, side=first)) if occasion else None) if nil(way)
        else way, "feet_down")
    chosenWay = aliasWayName(rawWay, figure, norm, first, want)
    if not has_own(SITTING_WAYS, chosenWay):
        raise RangeError(f"planSitting: unknown way \"{text(rawWay)}\"")

    check = checkWaySide(figure, norm, chosenWay, first, want)
    lead = first
    if not check.fits and not side:
        other = checkWaySide(figure, norm, chosenWay, "left", want)
        if other.fits:
            check = other
            lead = "left"
    if not check.fits:
        nearest = next((w for w in NEAREST_ORDER[chosenWay] if checkWaySide(figure, norm, w, first,
            Obj(seed=seed)).fits), undefined) or None
        raise RangeError(f"planSitting(\"{text(chosenWay)}\", \"{text(lead)}\"): {text(check.why)}{f" Nearest way that fits: {text(nearest)}." if nearest else ""}")

    if hands and not includes(HAND_RESTS, hands):
        raise RangeError(f"planSitting: unknown rest of the hands \"{text(hands)}\" ({join(HAND_RESTS, ", ")})")
    narrowSides = min_(norm.armClearL, -norm.armClearR) < 0.30
    allRests = js_at(RESTS_OF, chosenWay) or []
    from_ = rem(hashSeed(seed), max_(1, len(allRests)))
    rotatedRests = sort([*slice_of(allRests, from_), *slice_of(allRests, 0, from_)], lambda a,
        b: len([x for x in avoidHands if x == a]) - len([x for x in avoidHands if x == b]))
    order = [hands] if hands else [None, *rotatedRests, *FALLBACK_RESTS(chosenWay)] if narrowSides else [*rotatedRests,
        None, *FALLBACK_RESTS(chosenWay)]
    restOf = None
    built = None
    for rCand in order:
        res = clearPose(figure, norm, check.solved, check.form, rCand)
        if res:
            restOf = rCand
            built = res
            break
    if hands and not built:
        raise RangeError(f"planSitting(\"{text(chosenWay)}\"): hands \"{text(hands)}\" find no clear place.")
    if nil(built):
        built = buildSittingPose(figure, norm, check.solved, Obj(form=check.form))
    base = clonePoseInto(clonePose(built.pose), built.pose)
    warnings = []
    if activity == "writing" and (chosenWay == "ankle_on_knee" or chosenWay == "ankles_out" or chosenWay == "slouched"):
        warnings.append(f"{text(chosenWay)} does not suit writing at a table.")

    initialState = Obj(way=chosenWay, side=lead, handRest=restOf, form=check.form or None, solved=check.solved,
        pose=base, hands=built.hands, legs=makeLegsMeta(figure, norm, chosenWay, check.solved, base))

    loopPeriod = loop if is_number(loop) and loop > 0 else duration if loop is True and duration > 0 else 0
    effectiveDuration = max_(got if truthy(got := number(duration)) else 0, loopPeriod)
    busyWindows = normalizeBusyWindows(Obj(busy=busy, speaking=speaking, holding=holding, activity=activity))
    hasExplicitChanges = isinstance(changes, list) and len(changes) > 0
    restTime = max_(1.2, number(dwell)) if not nil(dwell) else 3.8 + rem(hashSeed(f"{text(seed)}/dwell"), 15) * 0.1

    segments = []
    curState = initialState
    cursor = 0

    if hasExplicitChanges:
        # Process explicit user-specified changes in chronological order, expanding side switches through feet_down
        # and respecting busy/speaking/holding-drink quiet windows.
        sorted_ = sort(slice_of(changes), lambda a, b: default(a.at, 0) - default(b.at, 0))
        for i in range(len(sorted_)):
            ch = sorted_[i]
            toObj = Obj(way=get(ch, "to")) if isinstance(get(ch, "to"), str) else get(ch, "to") if truthy(get(ch,
                "to")) else Obj()
            req = Obj(way=curState.way if nil(got_2 := get(ch, "way") if nil(toObj.way) else toObj.way) else got_2,
                side=curState.side if nil(got_3 := get(ch, "side") if nil(toObj.side) else toObj.side) else got_3,
                hands=default(get(ch, "hands") if nil(toObj.hands) else toObj.hands, None), take=get(ch, "take"),
                pause=get(ch, "pause"))
            steps = expandTransitionSteps(figure, norm, curState, req, Obj(seed=f"{text(seed)}/ex/{i}", form=form))
            if not truthy(steps):
                warnings.append(f"Skipped sitting change to \"{text(req.way)}\" ({text(req.side)}): does not fit on this seat.")
                continue
            if not len(steps):
                continue

            startAt = max_(cursor + 0.05, got_4 if truthy(got_4 := number(get(ch, "at"))) else 0)
            totalSpan = steps[len(steps) - 1].offset + steps[len(steps) - 1].take
            legCross = any(involvesLegCross(curState.way if idx == 0 else js_at(steps, idx - 1).toState.way,
                st.toState.way) for idx, st in enumerate(steps))
            if legCross and len(busyWindows):
                hit = overlapsBusy(startAt, startAt + totalSpan, busyWindows)
                while truthy(hit):
                    if not is_finite(hit[1]):
                        startAt = math.inf
                        break
                    startAt = hit[1] + 0.20
                    hit = overlapsBusy(startAt, startAt + totalSpan, busyWindows)
                if not is_finite(startAt) or effectiveDuration > 0 and startAt + totalSpan > effectiveDuration - 0.15:
                    warnings.append(f"Suppressed leg change to \"{text(req.way)}\" during busy/speaking/drinking window.")
                    continue
            for si in range(len(steps)):
                st = steps[si]
                segAt = startAt + st.offset
                seg = buildChangeSegment(figure, norm, curState, st.toState, segAt, st.take, st.kind)
                segments.append(seg)
                curState = st.toState
                cursor = segAt + st.take
    elif effectiveDuration > restTime and changes is not False:
        # Automatic unhurried posture changes for clips longer than this person's dwell/rest time.
        isShortLoop = loopPeriod > 0 and effectiveDuration <= 11
        minHold = 1.15 if isShortLoop else min_(restTime, max_(2.2, restTime * 0.72))
        stagger = clamp(number(staggerOpt), 0, 1) if not nil(staggerOpt) else rem(hashSeed(f"{text(seed)}/stagger"),
            100) / 100
        tNow = 0.75 + stagger * 3.4 if isShortLoop else min_(restTime * (0.72 + 0.35 * stagger), max_(1.6,
            effectiveDuration * 0.28))
        endBuffer = 0.45 if loopPeriod > 0 else 0.80
        stepIdx = 0

        while stepIdx < 8:
            returnNeeded = loopPeriod > 0 and (not same(curState.way, initialState.way)
                or curState.side != initialState.side or curState.handRest != initialState.handRest)
            returnTimeEst = (SITTING_CHANGE_TIMING.uncross + SITTING_CHANGE_TIMING.minSwitchPause
                + SITTING_CHANGE_TIMING.cross if isCrossedWay(curState.way) and isCrossedWay(initialState.way)
                and (curState.side != initialState.side or not same(curState.way, initialState.way))
                else defaultDurationFor(curState.way, curState.side, initialState.way,
                initialState.side)) if returnNeeded else 0

            # Reserve enough time to close back to initialState if looping.
            maxStartForNew = effectiveDuration - endBuffer - SITTING_CHANGE_TIMING.cross - minHold - SITTING_CHANGE_TIMING.cross if loopPeriod > 0 else effectiveDuration - endBuffer - SITTING_CHANGE_TIMING.cross

            if tNow > maxStartForNew and not (loopPeriod > 0 and stepIdx == 0 and effectiveDuration - endBuffer
                    - tNow >= 3.4):
                break

            cands = candidateNextStates(figure, norm, curState, occasion, seed, stepIdx, feetDownSide)
            placed = False
            for ci in range(len(cands)):
                cand = cands[ci]
                steps_2 = expandTransitionSteps(figure, norm, curState, cand,
                    Obj(seed=f"{text(seed)}/auto/{stepIdx}/{ci}", form=form))
                if not truthy(steps_2) or not len(steps_2):
                    continue
                span = steps_2[len(steps_2) - 1].offset + steps_2[len(steps_2) - 1].take
                endState = steps_2[len(steps_2) - 1].toState

                # Estimate time needed to return from endState to initialState if looping.
                retStepsEst = (SITTING_CHANGE_TIMING.uncross + SITTING_CHANGE_TIMING.minSwitchPause
                    + SITTING_CHANGE_TIMING.cross if isCrossedWay(endState.way) and isCrossedWay(initialState.way)
                    and (endState.side != initialState.side or not same(endState.way, initialState.way))
                    else defaultDurationFor(endState.way, endState.side, initialState.way,
                    initialState.side)) if loopPeriod > 0 and (not same(endState.way, initialState.way)
                    or endState.side != initialState.side or endState.handRest != initialState.handRest) else 0
                needEnd = span + (minHold + retStepsEst + endBuffer if loopPeriod > 0 else endBuffer)

                legCross = any(involvesLegCross(curState.way if idx == 0 else js_at(steps_2, idx - 1).toState.way,
                    st.toState.way) for idx, st in enumerate(steps_2))
                startAt = tNow
                if legCross and len(busyWindows):
                    hit = overlapsBusy(startAt, startAt + span, busyWindows)
                    while truthy(hit):
                        if not is_finite(hit[1]):
                            startAt = math.inf
                            break
                        startAt = hit[1] + 0.25
                        hit = overlapsBusy(startAt, startAt + span, busyWindows)
                if not is_finite(startAt) or startAt + needEnd > effectiveDuration + 1e-6:
                    continue

                # If looping, verify that returning to initialState won't be blocked by a busy window either.
                if loopPeriod > 0 and retStepsEst > 0 and involvesLegCross(endState.way,
                        initialState.way) and len(busyWindows):
                    retStart = startAt + span + minHold
                    rAt = retStart
                    rHit = overlapsBusy(rAt, rAt + retStepsEst, busyWindows)
                    while truthy(rHit):
                        if not is_finite(rHit[1]):
                            rAt = math.inf
                            break
                        rAt = rHit[1] + 0.25
                        rHit = overlapsBusy(rAt, rAt + retStepsEst, busyWindows)
                    if not is_finite(rAt) or rAt + retStepsEst + endBuffer > effectiveDuration + 1e-6:
                        continue

                for si in range(len(steps_2)):
                    st = steps_2[si]
                    segAt = startAt + st.offset
                    segments.append(buildChangeSegment(figure, norm, curState, st.toState, segAt, st.take, st.kind))
                    curState = st.toState
                    cursor = segAt + st.take
                placed = True
                stepIdx += 1
                nextHold = minHold if isShortLoop else restTime * (0.78 + 0.32
                    * (rem(hashSeed(f"{text(seed)}/h/{stepIdx}"), 100) / 100))
                tNow = cursor + nextHold
                break
            if not placed:
                returnTimeEst
                break

    # Seamless loop closure: return smoothly to exact initialState before loopPeriod.
    if loopPeriod > 0 and (not same(curState.way, initialState.way) or curState.side != initialState.side
            or curState.handRest != initialState.handRest):
        needsMid = isCrossedWay(curState.way) and isCrossedWay(initialState.way) and (curState.side != initialState.side
            or not same(curState.way, initialState.way))
        steps_3 = []
        if needsMid and not SITTING_WAYS[curState.way].floor and not SITTING_WAYS[initialState.way].floor:
            midState = buildState(figure, norm, "feet_down", curState.side, Obj(seed=f"{text(seed)}/loopmid",
                form=form))
            if midState:
                pause = SITTING_CHANGE_TIMING.minSwitchPause
                steps_3.append(Obj(toState=midState, take=SITTING_CHANGE_TIMING.uncross, kind="uncross", offset=0))
                steps_3.append(Obj(toState=initialState, take=SITTING_CHANGE_TIMING.cross, kind="cross",
                    offset=SITTING_CHANGE_TIMING.uncross + pause))
        if not len(steps_3):
            steps_3.append(Obj(toState=initialState, take=defaultDurationFor(curState.way, curState.side,
                initialState.way, initialState.side), kind=defaultChangeKind(curState.way, curState.side,
                initialState.way, initialState.side), offset=0))
        span = steps_3[len(steps_3) - 1].offset + steps_3[len(steps_3) - 1].take
        retAt = max_(cursor + 0.50, loopPeriod - span - 0.55)
        legCross = any(involvesLegCross(curState.way if idx == 0 else js_at(steps_3, idx - 1).toState.way,
            st.toState.way) for idx, st in enumerate(steps_3))
        if legCross and len(busyWindows):
            hit = overlapsBusy(retAt, retAt + span, busyWindows)
            while truthy(hit):
                if not is_finite(hit[1]):
                    retAt = math.inf
                    break
                retAt = hit[1] + 0.20
                hit = overlapsBusy(retAt, retAt + span, busyWindows)
        if is_finite(retAt) and retAt + span <= loopPeriod - 0.05:
            for si in range(len(steps_3)):
                st = steps_3[si]
                segAt = retAt + st.offset
                segments.append(buildChangeSegment(figure, norm, curState, st.toState, segAt, st.take, st.kind))
                curState = st.toState
                cursor = segAt + st.take

    useWeightShifts = bool(weightShifts) if not nil(weightShifts) else effectiveDuration > 0 or len(segments) > 0
    return buildLivingPlan(figure, norm, initialState, segments, Obj(duration=effectiveDuration, loopPeriod=loopPeriod,
        seed=seed, busyWindows=busyWindows, weightShifts=useWeightShifts, warnings=warnings, activity=activity,
        occasion=occasion, form=check.form or None))

