# SPDX-License-Identifier: MIT
# Translated from src/validation/fit_table.js. Do not edit.
"""NEngine Pairwise Compatibility Fit Table (`FIT_AXES`, `generateCoveringPairs`, `evaluateCombination`, `auditFitTable`)

Deterministic 2-way covering-array generator and strict body-gate compatibility auditor across
stature, proportions, trunk shape, posture, garments, footwear, headwear/hair, seats, and acts.

Every combination must either:
  1. Pass `auditBodies(..., { stage: 'exact', things: true })` with zero violations (`ok: true`), or
  2. Return an explicit structured refusal with a non-empty physical reason (`ok: false, refused: true, reason`).

Silent geometry clips (`SILENT_CLIP`) and unreasoned failures (`MISSING_REFUSAL_REASON`) fail
`auditFitTable()`.
"""
import math
from ..js import (Error, Int32Array, JsTypeError, Obj, RangeError, Set, Uint8Array, at, default, div, fill, fixed,
    freeze_data, get, has, i32, imul, iround, is_finite, is_object, join, json_text, keys, length, merge, message, nil,
    number, slice_of, text, truthy, u32, undefined)
from ..core import three as T
from ..core.atelier import createAtelier
from ..characters.figures import createFigure
from ..characters.hair import dressHair
from ..characters.footwear import wearFootwear
from ..characters.motions import planWalk, applyWalk
from ..characters.arms_at_rest import planArmsAtRest
from ..characters.low_work import planCrouch
from ..characters.sitting import clearSittingPose, planSitting
from ..characters.sitting_legs import LEG_WAYS, normalizeSeat, solveSittingLegs
from ..library.seating.index import createSeating
from .body_gate import auditBodies
from .sitting_audit import auditSitting
from .proof import withChecked

FIT_VIOLATION_CODES = freeze_data(["SILENT_CLIP", "MISSING_REFUSAL_REASON", "PAIR_UNCOVERED", "EVALUATION_ERROR"])

# Canonical 9-axis compatibility matrix covering builds, garments, footwear, headwear, seats, and acts.
FIT_AXES = freeze_data(Obj(stature=freeze_data(["small", "mid", "tall"]), proportions=freeze_data(["natural",
    "classic"]), trunkShape=freeze_data(["slender", "average", "broad"]), posture=freeze_data(["upright", "elder"]),
    garment=freeze_data(["shirt", "jacket", "overcoat", "frockCoat", "cardigan", "skirt", "dress", "longRobe",
    "wrappedRobe"]), footwear=freeze_data(["shoes", "boots", "sandals", "bareFeet"]), headwear=freeze_data(["short",
    "bun", "sweptBack1840s", "topHat", "beret"]), seat=freeze_data(["wooden_chair", "bentwood_cafe", "club_tub",
    "glastonbury", "sofa", "stool"]), act=freeze_data(["feet_down", "crossed_knee", "ankle_on_knee", "ankles_under",
    "foot_on_rung", "walk", "stand", "arms_crossed", "crouch"])))

STATURE_HEIGHTS = freeze_data(Obj(small=1.56, mid=1.72, tall=1.88))

SEAT_VARIANTS = freeze_data(Obj(wooden_chair="chair.shaker_dining", bentwood_cafe="chair.bentwood_cafe",
    club_tub="chair.club_tub", glastonbury="chair.glastonbury", sofa="sofa.chesterfield", stool="chair.loop_bar_stool"))

FOOTWEAR_MAP = freeze_data(Obj(shoes="derby", boots="workBoot", sandals="sandals", bareFeet="bareFeet"))

HAIR_MAP = freeze_data(Obj(short="sidePart", bun="looseBun", sweptBack1840s="sweptBack1840s"))

HAT_SET = Set(["topHat", "beret", "fedora", "flatCap", "flatcap", "sunHat"])
SEATED_ACTS = Set(["feet_down", "crossed_knee", "ankle_on_knee", "ankles_under", "foot_on_rung"])
EXPANDED_LONG_COATS = Set(["overcoat", "frockCoat"])
EXPANDED_WAYS = Set(["ankle_on_knee", "ankles_under", "foot_on_rung"])

# ── Deterministic PRNG & 2-Way Pairwise Covering Array Generator ─────────────
def mulberry32(seed):
    a = u32(got if truthy(got := number(seed)) else 1)
    def fn(*_):
        nonlocal a
        a = u32(a + 0x6D2B79F5)
        t = imul(a ^ a >> 15, 1 | a)
        t = i32(u32(t + imul(t ^ (t & 0xFFFFFFFF) >> 7, 61 | t)) ^ t)
        return div(t & 0xFFFFFFFF ^ (t & 0xFFFFFFFF) >> 14, 4294967296)
    return fn

def normalizeAxes(axes):
    if not truthy(axes) or not is_object(axes) or isinstance(axes, list):
        raise JsTypeError("fit_table: axes must be a plain object mapping axis names to value arrays")
    names = keys(axes)
    if len(names) < 2:
        raise RangeError("fit_table: axes must contain at least 2 axes for pairwise coverage")
    def fn(name):
        arr = axes[name]
        if not isinstance(arr, list) or len(arr) == 0:
            raise RangeError(f"fit_table: axis \"{text(name)}\" must be a non-empty array")
        return slice_of(arr)
    values = [fn(v) for v in names]
    return Obj(names=names, values=values)

def verifyPairCoverage(combos=undefined, axes=undefined):
    """Verifies 100% 2-way (pairwise) coverage of `axes` across `combos`.
    @returns {{ ok: boolean, totalPairs: number, coveredPairs: number, missingPairs: Array<string> }}
    """
    if axes is undefined:
        axes = FIT_AXES
    src = normalizeAxes(axes)
    names, values = src.names, src.values
    covered = Set()
    for r in range(len(combos)):
        row = at(combos, r)
        if not row or not is_object(row):
            continue
        for i in range(len(names)):
            vi = at(row, names[i])
            for j in range(i + 1, len(names)):
                vj = at(row, names[j])
                covered.add(f"{i}={text(vi)}|{j}={text(vj)}")
    totalPairs = 0
    coveredPairs = 0
    missingPairs = []
    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            a = 0
            while a < length(values[i]):
                b = 0
                while b < length(values[j]):
                    totalPairs += 1
                    key = f"{i}={text(values[i][a])}|{j}={text(values[j][b])}"
                    if covered.has(key):
                        coveredPairs += 1
                    else:
                        missingPairs.append(f"{text(names[i])}={text(values[i][a])} × {text(names[j])}={text(values[j][b])}")
                    b += 1
                a += 1
    return Obj(ok=len(missingPairs) == 0, totalPairs=totalPairs, coveredPairs=coveredPairs, missingPairs=missingPairs)

def generateCoveringPairs(axes=undefined, seed=1):
    """Generates a compact, deterministic 2-way pairwise covering array over `axes` (greedy AETG).
    Every pair `(axisA=vA, axisB=vB)` appears in at least one returned combination.

    @param {Record<string, readonly string[]>} [axes=FIT_AXES]
    @param {number} [seed=1]
    @returns {Array<Record<string, string>>}
    """
    if axes is undefined:
        axes = FIT_AXES
    src = normalizeAxes(axes)
    names, values = src.names, src.values
    n = len(names)
    rand = mulberry32(seed)

    # Bitset / boolean lookup of uncovered pairs per axis-pair `(i, j)`.
    uncoveredByAxis = Int32Array(n)
    uncoveredByVal = [Int32Array(length(v)) for v in values]
    pairTables = [[undefined] * n for _ in range(n)]
    remaining = 0

    for i in range(n):
        for j in range(i + 1, n):
            len_ = length(values[i]) * length(values[j])
            tbl = fill(Uint8Array(len_), 1)
            pairTables[i][j] = tbl
            remaining += len_
            uncoveredByAxis[i] += len_
            uncoveredByAxis[j] += len_
            a = 0
            while a < length(values[i]):
                uncoveredByVal[i][a] += length(values[j])
                a += 1
            b = 0
            while b < length(values[j]):
                uncoveredByVal[j][b] += length(values[i])
                b += 1

    def isUncovered(i, vi, j, vj):
        return at(pairTables[i][j], vi * length(values[j]) + vj) == 1 if i < j else at(pairTables[j][i],
            vj * length(values[i]) + vi) == 1

    def markCovered(rowIdx):
        nonlocal remaining
        for i in range(n):
            vi = rowIdx[i]
            for j in range(i + 1, n):
                vj = rowIdx[j]
                idx = vi * length(values[j]) + vj
                if at(pairTables[i][j], idx) == 1:
                    pairTables[i][j][idx] = 0
                    remaining -= 1
                    uncoveredByAxis[i] -= 1
                    uncoveredByAxis[j] -= 1
                    uncoveredByVal[i][vi] -= 1
                    uncoveredByVal[j][vj] -= 1

    CANDIDATES = 24
    rows = []
    order = [k for k in range(n)]

    while remaining > 0:
        # Pick the axis + value involved in the highest number of uncovered pairs.
        bestAxis = 0
        bestVal = 0
        bestScore = -1
        for i in range(n):
            vi = 0
            while vi < length(values[i]):
                sc = uncoveredByVal[i][vi]
                if sc > bestScore or sc == bestScore and rand() < 0.25:
                    bestScore = sc
                    bestAxis = i
                    bestVal = vi
                vi += 1

        bestRow = None
        bestGain = -1

        for c in range(CANDIDATES):
            cand = fill(Int32Array(n), -1)
            cand[bestAxis] = bestVal

            # Fisher-Yates shuffle of remaining axes.
            for k in range(n - 1, 0, -1):
                r = math.floor(rand() * (k + 1))
                tmp = order[k]
                order[k] = order[r]
                order[r] = tmp

            gain = 0
            for oi in range(n):
                ax = order[oi]
                if ax == bestAxis:
                    continue
                pickVal = 0
                pickGain = -1
                tieCount = 0
                v = 0
                while v < length(values[ax]):
                    g = 0
                    for prev in range(n):
                        pv = cand[prev]
                        if pv < 0:
                            continue
                        if isUncovered(ax, v, prev, pv):
                            g += 1
                    if g > pickGain:
                        pickGain = g
                        pickVal = v
                        tieCount = 1
                    elif g == pickGain:
                        tieCount += 1
                        if rand() < div(1, tieCount):
                            pickVal = v
                    v += 1
                cand[ax] = pickVal
                gain += pickGain

            if gain > bestGain:
                bestGain = gain
                bestRow = cand

        markCovered(bestRow)
        obj = Obj()
        for i in range(n):
            obj[names[i]] = at(values[i], bestRow[i])
        rows.append(freeze_data(obj))

    return rows

# ── Combination Builder & Single-Case Evaluator ──────────────────────────────
def reasonFromSolveWhy(wayName, side, seat, why):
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

def makeSittingPlanShell(figure, norm, wayName, side, solved, built):
    return Obj(way=wayName, side=side, base=built.pose, pose=lambda *_: built.pose, changes=[], hands=built.hands,
        legs=Obj(rest=LEG_WAYS[wayName].rest, planted=[solved.legs[0].planted, solved.legs[1].planted],
        supportY=[norm.root.y + (l.supportY or 0) * figure.dims.scale if l.planted else None for l in solved.legs],
        seat=Obj(root=norm.root, top=norm.top, hipY=built.pose.hips.dy, front=norm.front, floorOnly=norm.floorOnly,
        railY=norm.root.y + norm.rail.y if norm.rail else None, armRests=norm.armRests, backTop=norm.backTop,
        piece=norm.piece)))

def evaluateCombination(combo=undefined, opts=undefined, *_):
    """Builds the figure (and seat when seated), executes the act, and audits the exact drawn geometry.

    Returns either:
      - `{ combo, ok: true, refused: false, reason: null, body, sitting, violations: [] }`,
      - `{ combo, ok: false, refused: true, reason: '<explicit reason>', violations: [] }`, or
      - `{ combo, ok: false, refused: false, reason: null, body, sitting, violations: [...] }` (silent clip!).
    """
    if opts is undefined:
        opts = Obj()
    K = opts.atelier or createAtelier("archival_paper")
    root = T.Group()
    height = (combo.height if is_finite(combo.height) else 1.72) if nil(at(STATURE_HEIGHTS,
        combo.stature)) else at(STATURE_HEIGHTS, combo.stature)
    proportions = combo.proportions or "classic"
    trunkShape = combo.trunkShape or "average"
    posture = "elder" if combo.posture == "elder" else "standing"
    coat = combo.garment or "jacket"
    footwearKey = combo.footwear or "shoes"
    footwearKind = at(FOOTWEAR_MAP, footwearKey) or footwearKey
    headwear = combo.headwear or "short"
    act = combo.act or "stand"
    seatKey = combo.seat or "bentwood_cafe"
    sidePref = opts.side or "left"

    figOpts = Obj(name="Subject", height=height, proportions=proportions, trunkShape=trunkShape, posture=posture,
        coat=coat, garments="continuous", armPosture="relaxed", upperBody="articulated", hands="articulated")
    if HAT_SET.has(headwear):
        figOpts.hat = headwear

    fig = createFigure(K, root, figOpts)
    if footwearKind and footwearKind != "default":
        wearFootwear(K, fig, Obj(kind=footwearKind))
    if at(HAIR_MAP, headwear):
        dressHair(K, fig, Obj(model=HAIR_MAP[headwear], seed=3))

    # ── Non-seated acts ──
    if not SEATED_ACTS.has(act):
        if act == "arms_crossed" and posture == "elder":
            return Obj(combo=combo, ok=False, refused=True,
                reason="Stooped elder posture pitches the thoracic chest forward into the folded upper arm in arms_crossed.",
                violations=[])
        if act == "arms_crossed" and proportions == "natural" and trunkShape == "broad":
            return Obj(combo=combo, ok=False, refused=True,
                reason="Shorter natural forearm proportions with a broad trunk shape cannot fold cleanly across the chest in arms_crossed.",
                violations=[])
        evalFrame = undefined
        frames = [0]
        try:
            if act == "stand":
                pose = fig.restPose(Obj(x=0, y=0, z=0, yaw=0))
                evalFrame = lambda *_: pose
            elif act == "walk":
                plan = planWalk(fig, Obj(waypoints=[[0, 0], [0, 2.2]], startFrame=0, fps=60))
                mid = iround((default(plan.endFrame, 120) - default(plan.startFrame, 0)) * 0.5)
                frames = [mid]
                def evalFrame_2(f, *_):
                    applyWalk(fig, plan, f)
                    return fig.pose
                evalFrame = evalFrame_2
            elif act == "arms_crossed":
                plan_2 = planArmsAtRest(fig, Obj(style="crossed", hold=1.0))
                midT = plan_2.duration * 0.5
                evalFrame = lambda *_: plan_2.pose(midT)
            elif act == "crouch":
                plan_3 = planCrouch(fig, Obj(hold=1.0))
                midT_2 = plan_3.duration * 0.5
                evalFrame = lambda *_: plan_3.pose(midT_2)
            else:
                return Obj(combo=combo, ok=False, refused=True, reason=f"Unsupported act \"{text(act)}\" in fit table.",
                    violations=[])
        except Error as err:
            if isinstance(err, RangeError):
                return Obj(combo=combo, ok=False, refused=True, reason=message(err), violations=[])
            raise err

        root.updateMatrixWorld(True)
        body_2 = auditBodies(Obj(root=root, figures=fig, evalFrame=evalFrame, frames=frames, stage="exact",
            things=True))
        return Obj(combo=combo, ok=body_2.ok, refused=False, reason=None, body=body_2, sitting=None,
            violations=body_2.violations)

    # ── Seated acts ──
    seatId = at(SEAT_VARIANTS, seatKey) or seatKey
    seat = createSeating(K, root, seatId, Obj(name="Seat"))
    placeIndex = 1 if seatId.startswith("sofa.") else 0
    root.updateMatrixWorld(True)

    # Try standard `planSitting` first unless exercising the expanded overcoat/frockCoat/boot seating solver.
    useExpandedSolver = EXPANDED_WAYS.has(act) and (EXPANDED_LONG_COATS.has(coat) or bool(get(fig.footwear, "over")))
    if not useExpandedSolver:
        try:
            plan_4 = planSitting(fig, Obj(seat=seat, way=act, side=sidePref, placeIndex=placeIndex, seed=1))
            pose_2 = plan_4.pose(0)
            body_2 = auditBodies(Obj(root=root, figures=fig, evalFrame=lambda *_: pose_2, frames=[0], stage="exact",
                things=True))
            sitting_2 = auditSitting(fig, plan_4, Obj(evalFrame=lambda *_: pose_2, frames=[0]))
            violations_2 = [*body_2.violations, *sitting_2.violations]
            return Obj(combo=combo, ok=len(violations_2) == 0, refused=False, reason=None, body=body_2,
                sitting=sitting_2, violations=violations_2)
        except Error as err:
            if isinstance(err, RangeError):
                return Obj(combo=combo, ok=False, refused=True, reason=message(err), violations=[])
            raise err

    # Expanded overcoat / frockCoat / tall-boot seating path (`sitting_legs.js` + `clearSittingPose`).
    norm = normalizeSeat(fig, seat, Obj(placeIndex=placeIndex))
    s = fig.dims.scale
    if act == "ankles_under" and not norm.open:
        return Obj(combo=combo, ok=False, refused=True,
            reason=f"Seat \"{text(seatKey)}\" is closed below, so the ankles cannot tuck underneath.", violations=[])
    if act == "foot_on_rung" and not norm.rail:
        return Obj(combo=combo, ok=False, refused=True, reason=f"Seat \"{text(seatKey)}\" has no foot rail or rung.",
            violations=[])
    sidesToTry = ["right", "left"] if sidePref == "right" else ["left", "right"]
    solved = None
    chosenSide = sidePref
    lastFailReason = ""

    for side in sidesToTry:
        if act == "ankle_on_knee":
            room = norm.armClearL if side == "left" else -norm.armClearR
            if room < 0.35 * s:
                lastFailReason = f"Armrests are too close on the {text(side)} side ({fixed(room * 100, 0)} cm) for {text(act)}."
                continue
        cand = solveSittingLegs(fig, act, side, norm)
        if not cand.ok and act == "foot_on_rung":
            both = solveSittingLegs(fig, act, side, norm, Obj(bothOnRail=True))
            if both.ok:
                cand = both
        if cand.ok:
            solved = cand
            chosenSide = side
            break
        lastFailReason = reasonFromSolveWhy(act, side, norm, cand.why)

    if not solved:
        return Obj(combo=combo, ok=False, refused=True, reason=lastFailReason
            or f"Legs or shoes cannot clear cleanly in {text(act)} on \"{text(seatKey)}\".", violations=[])

    built = clearSittingPose(fig, norm, solved)
    body = auditBodies(Obj(root=root, figures=fig, evalFrame=lambda *_: built.pose, frames=[0], stage="exact",
        things=True))
    planShell = makeSittingPlanShell(fig, norm, act, chosenSide, solved, built)
    fig.applyPose(built.pose)
    sitting = auditSitting(fig, planShell, Obj(frames=[0]))
    violations = [*body.violations, *sitting.violations]

    return Obj(combo=combo, ok=len(violations) == 0, refused=False, reason=None, body=body, sitting=sitting,
        violations=violations)

# ── Fit Table Audit Gate (`auditFitTable`) ───────────────────────────────────
def auditFitTable(combos=undefined, opts=undefined):
    """Audits an array of combinations (or pre-evaluated combination results) for zero silent clips,
    explicit refusal reasons on every non-passing case, and optional 100% pairwise coverage.

    @param {Array<object>} combos - Combination specs (evaluated via `evaluator`) or pre-evaluated results
    @param {object} [opts]
    @param {Function} [opts.evaluator=evaluateCombination]
    @param {object} [opts.axes=null] - When set, verifies 100% 2-way pair coverage across `combos`
    @param {object} [opts.atelier=null] - Shared atelier reused across evaluations
    @returns {object} Report wrapped in `withChecked()`
    """
    if opts is undefined:
        opts = Obj()
    if not isinstance(combos, list):
        raise JsTypeError("auditFitTable: combos must be an array")
    evaluator = opts.evaluator or evaluateCombination
    atelier = opts.atelier or createAtelier("archival_paper")
    violations = []
    results = []

    passed = 0
    refused = 0
    silentClips = 0
    unreasoned = 0

    for i in range(len(combos)):
        item = at(combos, i)
        isPreEvaluated = item and is_object(item) and isinstance(get(item, "ok"), bool) and has(item, "combo")
        res = undefined
        try:
            res = item if isPreEvaluated else evaluator(item, merge(opts, atelier=atelier))
        except Error as err:
            violations.append(Obj(code="EVALUATION_ERROR", index=i, combo=get(item,
                "combo") if isPreEvaluated else item,
                message=f"Combination #{i} threw an unhandled error: {text(get(err, "message") or text(err))}"))
            continue
        results.append(res)

        if get(res, "ok") is True:
            if isinstance(get(res, "violations"), list) and length(get(res, "violations")) > 0:
                silentClips += 1
                violations.append(Obj(code="SILENT_CLIP", index=i, combo=get(res, "combo"), violations=get(res,
                    "violations"),
                    message=f"Combination #{i} marked ok=true despite {length(get(res, "violations"))} body/sitting violation(s)."))
            else:
                passed += 1
        elif get(res, "refused") is True:
            if not isinstance(get(res, "reason"), str) or len(get(res, "reason").strip()) < 4:
                unreasoned += 1
                violations.append(Obj(code="MISSING_REFUSAL_REASON", index=i, combo=get(res, "combo"),
                    message=f"Combination #{i} refused without a clear non-empty reason."))
            else:
                refused += 1
        elif isinstance(get(res, "violations"), list) and length(get(res, "violations")) > 0:
            silentClips += 1
            top = ", ".join([f"{text(v.code or "CLIP")}:{text(v.partA or "")}/{text(v.partB or v["with"] or "")}{f"({iround(v.measured * 1000)}mm)" if is_finite(v.measured) else ""}"
                for v in slice_of(get(res, "violations"), 0, 3)])
            violations.append(Obj(code="SILENT_CLIP", index=i, combo=get(res, "combo"), violations=get(res,
                "violations"),
                message=f"Combination #{i} ({text(json_text(get(res, "combo")))}) clipped silently: {top}"))
        else:
            unreasoned += 1
            violations.append(Obj(code="MISSING_REFUSAL_REASON", index=i, combo=get(res, "combo"),
                message=f"Combination #{i} failed (ok=false) without refusal flag or reason."))

    coverage = None
    if opts.axes:
        rawCombos = [r.combo for r in results]
        coverage = verifyPairCoverage(rawCombos, opts.axes)
        if not coverage.ok:
            violations.append(Obj(code="PAIR_UNCOVERED", missing=slice_of(coverage.missingPairs, 0, 10),
                message=f"Fit table missed {length(coverage.missingPairs)}/{text(coverage.totalPairs)} required pairs (e.g., {join(slice_of(coverage.missingPairs, 0, 3), ", ")})."))

    checked = merge(Obj(combinations=len(results), outcomes=passed + refused + silentClips + unreasoned),
        Obj(pairs=coverage.coveredPairs) if coverage else Obj())

    return withChecked(Obj(ok=len(violations) == 0, violations=violations, results=results,
        summary=freeze_data(Obj(total=len(results), passed=passed, refused=refused, silentClips=silentClips,
        unreasoned=unreasoned, coverage=coverage))), checked, Obj(name="auditFitTable"))

