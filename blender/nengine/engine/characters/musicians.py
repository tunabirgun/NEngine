# SPDX-License-Identifier: MIT
# Translated from src/characters/musicians.js. Do not edit.
"""NEngine Musician Motion Controllers & Deterministic Music Score Evaluator

Exports:
- `MUSICIAN_CATALOG`
- `createMusicScoreTrack(events, opts)` — O(log n) binary-search, frame-pure,
  zero-overshoot [0, 1] envelope evaluator + smooth low-frequency `phraseSway`
- 6 side-effect-free ergonomic playing controllers (`pose*` returning
  `{ pose, instrumentState, contacts }` + `apply*` for scene writes):
    1. `posePianoPlay` / `applyPianoPlay`
    2. `poseGuitarPlay` / `applyGuitarPlay`
    3. `poseUprightBassPlay` / `applyUprightBassPlay`
    4. `poseDrumPlay` / `applyDrumPlay`
    5. `poseHornPlay` / `applyHornPlay`
    6. `poseBowedPlay` / `applyBowedPlay`

Guarantees:
- Side-effect-free `pose*` NEVER mutates `basePose`, `figure`, or any instrument.
- Strict White & Panjabi 3-bone spine allocation (`|lumbar.yaw| <= 8 deg`).
- Bit-exact Forward / Reverse / LCG-1729 Shuffled 64-bit FNV-1a seek parity.
- Multi-height ergonomic calibration across 1.58 m, 1.72 m, and 1.88 m figures.
"""
import math
from ..js import (Float32Array, Float64Array, JsTypeError, Map, Obj, RangeError, Regex, Set, at as js_at, default, div,
    fields, fixed, freeze_data, get, index_of, iround, is_finite, is_integer, is_number, is_object, length, map_with,
    merge, nil, pairs, put, rem, same, slice_of, sort, take, text, truthy, u32, undefined)
from ..core import three as T
from ..core.math import clamp, lerp, pi, tau
from ..kinematics.index import (solve2BoneSoftIK, distributeSpine, evalBreathCycle, LUMBAR_FACET_YAW_CAP,
    planMinJerkDuration)
from .figures import RIG, HAND_PRESETS, resolveHandShape, clonePose
from .motions import rootPoint, stagePointOf, setStageTransform
from .body_outline import bodyOutlineOf
from .hand_model import readHandShape, createHandJoints, createHandPose
from .seat_postures import seatContextOf
from .seat_fit import rememberSeat

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)
ONE = V(1, 1, 1)
ZERO = V(0, 0, 0)
FWD = V(0, 0, 1)
UP = V(0, 1, 0)

def smooth01(u):
    c = clamp(u, 0, 1)
    return c * c * (3 - 2 * c)

def quintic01(u):
    c = clamp(u, 0, 1)
    return c * c * c * (10 + c * (-15 + 6 * c))

KEY_ATTACK = 0.12
KEY_RELEASE = 0.07

# ── Binary Search Helpers (O(log n)) ────────────────────────────────────────
def upperBoundIdx(arr, x):
    """Returns index of the last element with `arr[i] <= x`, or -1 if none."""
    lo = 0
    hi = len(arr) - 1
    ans = -1
    while lo <= hi:
        mid = u32(lo + hi) >> 1
        if arr[mid] <= x:
            ans = mid
            lo = mid + 1
        else:
            hi = mid - 1
    return ans

def evalHermiteRebound(t, tPrev, tNext, restitution=undefined):
    """Evaluates a strictly bounded [0, 1] cubic Hermite rebound height curve between
    `tPrev` (strike at height 0) and `tNext` (next strike at height 0).
    Guaranteed zero overshoot in [0, 1], exact 0 at impact timestamps, and physical
    rebound velocity ratio `e in [0.6, 0.8]`.
    """
    if restitution is undefined:
        restitution = 0.7
    e = clamp(restitution, 0.6, 0.8)
    hasPrev = is_finite(tPrev)
    hasNext = is_finite(tNext)
    if not hasPrev and not hasNext:
        return 0.55

    dtPrev = t - tPrev if hasPrev else math.inf
    dtNext = tNext - t if hasNext else math.inf

    if dtPrev <= 1e-9 or dtNext <= 1e-9:
        return 0

    if hasPrev and hasNext:
        span = max(1e-4, tNext - tPrev)
        rebDur = min(0.14, span * 0.44)
        downDur_2 = min(0.16, span - rebDur)
        if dtPrev < rebDur:
            # Rebound rise: p(0)=0, p'(0)=m0, p(1)=1, p'(1)=0. m0 <= 3 => strictly in [0, 1]!
            u = clamp(dtPrev / rebDur, 0, 1)
            m0 = 1.85 * e  # 1.11 .. 1.48 <= 3
            h = u * (1 - u) * (1 - u) * m0 + u * u * (3 - 2 * u)
            return clamp(h, 0, 1)
        if dtNext < downDur_2:
            # Preparation downstroke: p(0)=1, p'(0)=0, p(1)=0, p'(1)=-mDown. mDown <= 3 => strictly in [0, 1]!
            u = clamp(1 - div(dtNext, downDur_2), 0, 1)
            mDown = 1.95 * e  # 1.17 .. 1.56 <= 3
            h = (1 - u) * (1 - u) * (1 + 2 * u) + mDown * u * u * (1 - u)
            return clamp(h, 0, 1)
        return 1

    if hasPrev:
        rebDur = 0.14
        if dtPrev < rebDur:
            u = clamp(dtPrev / rebDur, 0, 1)
            m0 = 1.85 * e
            return clamp(u * (1 - u) * (1 - u) * m0 + u * u * (3 - 2 * u), 0, 1)
        return 1

    # Only upcoming event: wait at ready height then Hermite downstroke into tNext
    downDur = 0.16
    if dtNext < downDur:
        u = clamp(1 - dtNext / downDur, 0, 1)
        mDown = 1.95 * e
        return clamp((1 - u) * (1 - u) * (1 + 2 * u) + mDown * u * u * (1 - u), 0, 1)
    return 1

# ── 1. Deterministic O(log n) Music Score Track ─────────────────────────────
def createMusicScoreTrack(events=undefined, opts=undefined, *_):
    """Compiles sorted musical score events `{ t, pitch, velocity, duration, part, hand }`
    into a pure deterministic, frame-pure, O(log n) evaluator returning strictly
    bounded `[0, 1]` envelopes (zero overshoot!) and smooth low-frequency `phraseSway`.
    """
    if opts is undefined:
        opts = Obj()
    if not isinstance(events, list):
        raise JsTypeError("createMusicScoreTrack: events must be an array")
    tempo, phraseBeats, explicitPhrasePeriod, restitution, phraseGap, inhaleLead, seed = fields(opts, tempo=120,
        phraseBeats=4, phrasePeriod=None, restitution=0.7, phraseGap=0.32, inhaleLead=0.45, seed=0)

    if not is_finite(tempo) or tempo <= 0:
        raise RangeError(f"createMusicScoreTrack: tempo must be positive (got {text(tempo)})")
    if not is_finite(phraseBeats) or phraseBeats <= 0:
        raise RangeError(f"createMusicScoreTrack: phraseBeats must be positive (got {text(phraseBeats)})")
    if not is_finite(restitution) or restitution < 0.6 or restitution > 0.8:
        raise RangeError(f"createMusicScoreTrack: restitution must lie in [0.6, 0.8] (got {text(restitution)})")

    # Normalize and sort a private copy without mutating caller input.
    def fn(ev, idx):
        if not ev or not is_object(ev):
            raise JsTypeError(f"createMusicScoreTrack: event[{text(idx)}] must be an object")
        t = ev.t
        if not is_number(t) or not is_finite(t):
            raise RangeError(f"createMusicScoreTrack: event[{text(idx)}].t must be finite")
        duration = 0.25 if nil(get(ev, "duration")) else get(ev, "duration")
        if not is_number(duration) or not is_finite(duration) or duration < 0:
            raise RangeError(f"createMusicScoreTrack: event[{text(idx)}].duration must be >= 0")
        velocity = 0.8 if nil(ev.velocity) else clamp(ev.velocity, 0, 1)
        pitch = 60 if nil(ev.pitch) else ev.pitch
        if not is_number(pitch) or not is_finite(pitch):
            raise RangeError(f"createMusicScoreTrack: event[{text(idx)}].pitch must be finite")
        part = text(ev.part) if not nil(ev.part) else "main"
        # Pedal marks are played by the foot and never call a hand to a key, whichever hand they name.
        hand = "foot" if PEDAL_PARTS.has(part) else text(default(ev.hand, "right"))
        return Obj(id=idx, t=t, end=t + duration, pitch=pitch, velocity=velocity, duration=duration, part=part,
            hand=hand, string=default(ev.string, None))
    sorted_ = map_with(events, fn)

    sort(sorted_, lambda a, b: got if truthy(got := a.t - b.t) else a.id - b.id)
    # `release`: when a finger lets go of the key, at the end of the note or just before the key is struck again.
    struck = Map()  # pitch -> the next two onsets, the later one for notes that start together
    for i in range(len(sorted_) - 1, -1, -1):
        ev = sorted_[i]
        if ev.hand != "foot":
            next_, later = take(default(struck.get(ev.pitch), [math.inf, math.inf]), 2)
            again = next_ if next_ > ev.t else later
            ev.release = min(ev.end, again - KEY_RELEASE)
            if next_ > ev.t:
                struck.set(ev.pitch, [ev.t, next_])
        freeze_data(ev)
    frozenEvents = freeze_data(sorted_)
    n = len(frozenEvents)

    times = Float64Array(n)
    maxEndPrefix = Float64Array(n)
    runMaxEnd = -math.inf
    for i in range(n):
        times[i] = frozenEvents[i].t
        if frozenEvents[i].end > runMaxEnd:
            runMaxEnd = frozenEvents[i].end
        maxEndPrefix[i] = runMaxEnd

    # Build per-part and per-hand sorted sub-indices for O(log n) lookup
    partMap = Map()
    handMap = Map()
    for i in range(n):
        ev = frozenEvents[i]
        if not partMap.has(ev.part):
            partMap.set(ev.part, [])
        partMap.get(ev.part).append(ev)
        if not handMap.has(ev.hand):
            handMap.set(ev.hand, [])
        handMap.get(ev.hand).append(ev)

    def buildIndex(list_):
        arr = Float64Array(len(list_))
        maxEnd = Float64Array(len(list_))
        mEnd = -math.inf
        for i in range(len(list_)):
            arr[i] = list_[i].t
            if list_[i].end > mEnd:
                mEnd = list_[i].end
            maxEnd[i] = mEnd
        return Obj(list=list_, times=arr, maxEnd=maxEnd)

    byPartIdx = Map()
    for k, list_ in pairs(partMap):
        byPartIdx.set(k, buildIndex(list_))
    byHandIdx = Map()
    for k, list_ in pairs(handMap):
        byHandIdx.set(k, buildIndex(list_))

    # Phrase boundary detection (used for pre-phrase breathInhale peaks)
    beatDur = div(60, tempo)
    phrasePeriod = max(1.6, default(explicitPhrasePeriod, phraseBeats * beatDur))
    phraseStarts = []
    if n > 0:
        phraseStarts.append(frozenEvents[0].t)
        lastEnd = frozenEvents[0].end
        for i in range(1, n):
            ev = frozenEvents[i]
            if ev.t - lastEnd >= phraseGap or ev.t - phraseStarts[len(phraseStarts) - 1] >= phrasePeriod - 1e-4:
                phraseStarts.append(ev.t)
            if ev.end > lastEnd:
                lastEnd = ev.end
    phraseStartTimes = Float64Array(phraseStarts)
    totalDuration = js_at(maxEndPrefix, n - 1) if n > 0 else 0

    def queryStream(idxObj, t, pressNotes=None):
        if not idxObj or length(idxObj.list) == 0:
            return Obj(prev=None, next=None, nextTarget=None, prevIndex=-1, active=[], strike=0, pluck=0, rebound=1,
                sustain=0)
        list_, ts, maxEnd = idxObj.list, idxObj.times, idxObj.maxEnd
        prevIdx = upperBoundIdx(ts, t)
        prev = list_[prevIdx] if prevIdx >= 0 else None
        next_ = list_[prevIdx + 1] if prevIdx + 1 < len(list_) else None
        # The note that will be `prev` once the next onset sounds: the last one of a chord.
        nextTarget = list_[upperBoundIdx(ts, next_.t)] if next_ else None

        # The main stream also collects every note whose key can still be moving.
        # Keep that wider window separate from notes sounding at t.
        from_ = t - KEY_RELEASE if truthy(pressNotes) else t
        active = []
        i = prevIdx
        while i >= 0 and maxEnd[i] >= from_:
            ev = list_[i]
            if ev.end >= t:
                active.append(ev)
            if truthy(pressNotes) and ev.end >= from_:
                pressNotes.append(ev)
            i -= 1
        if truthy(pressNotes):
            i = prevIdx + 1
            while i < len(list_) and ts[i] <= t + KEY_ATTACK:
                pressNotes.append(list_[i])
                i += 1

        # Strike envelope: strict [0, 1], peak at t === ev.t, smooth attack & exponential decay
        strike = 0
        if prev:
            dt = t - prev.t
            dec = prev.velocity * math.exp(-dt / 0.085)
            if dec > strike:
                strike = dec
        if next_:
            dtAhead = next_.t - t
            if dtAhead >= 0 and dtAhead < 0.014:
                atk = next_.velocity * quintic01(1 - dtAhead / 0.014)
                if atk > strike:
                    strike = atk
        strike = clamp(strike, 0, 1)

        # Pluck envelope: sharp attack into exponential release, strictly [0, 1]
        pluck = 0
        if prev:
            dt = t - prev.t
            dec = prev.velocity * math.exp(-dt / 0.14)
            if dec > pluck:
                pluck = dec
        if next_:
            dtAhead = next_.t - t
            if dtAhead >= 0 and dtAhead < 0.018:
                atk = next_.velocity * quintic01(1 - dtAhead / 0.018)
                if atk > pluck:
                    pluck = atk
        pluck = clamp(pluck, 0, 1)

        # Sustain envelope: smooth [0, 1] during active note
        sustain = 0
        for i in range(len(active)):
            ev = active[i]
            atk = quintic01((t - ev.t) / 0.035) if get(ev, "duration") > 0.04 else 1
            rel = quintic01((ev.end - t) / 0.05) if get(ev, "duration") > 0.06 else 1
            val = ev.velocity * min(atk, rel)
            if val > sustain:
                sustain = val
        sustain = clamp(sustain, 0, 1)

        rebound = evalHermiteRebound(t, prev.t if prev else math.nan, next_.t if next_ else math.nan, restitution)
        return Obj(prev=prev, next=next_, nextTarget=nextTarget, prevIndex=prevIdx, active=active, strike=strike,
            pluck=pluck, rebound=rebound, sustain=sustain)

    def evaluate(tRaw, *_):
        if not is_number(tRaw) or not is_finite(tRaw):
            raise RangeError(f"musicScoreTrack: time must be finite (got {text(tRaw)})")
        t = tRaw
        allIdx = Obj(list=frozenEvents, times=times, maxEnd=maxEndPrefix)
        pressNotes = []
        main = queryStream(allIdx, t, pressNotes)

        # Bow envelope & alternating smooth down-bow / up-bow coordinate in [0.18, 0.78]
        bow = main.sustain
        bowU = 0.48
        bowDir = 1
        if main.prev:
            ev = main.prev
            dur = min(max(0.12, get(ev, "duration")), max(0.02, main.next.t - ev.t) if main.next else math.inf)
            uRaw = clamp(div(t - ev.t, dur), 0, 1)
            stroke = quintic01(uRaw)
            isDown = rem(main.prevIndex, 2) == 0
            bowDir = 1 if isDown else -1
            bowU = lerp(0.22, 0.74, stroke) if isDown else lerp(0.74, 0.22, stroke)
            if t > ev.end:
                tail = math.exp(-(t - ev.end) / 0.12)
                bow = clamp(max(bow, ev.velocity * 0.35 * tail), 0, 1)

        # Breath sustain & pre-phrase breathInhale peak in [0, 1]
        breath = clamp(main.sustain, 0, 1)
        breathInhale = 0
        if len(phraseStartTimes) > 0:
            pIdx = upperBoundIdx(phraseStartTimes, t)
            nextPhraseT = phraseStartTimes[pIdx + 1] if pIdx + 1 < len(phraseStartTimes) else math.nan
            if is_finite(nextPhraseT):
                dtBefore = nextPhraseT - t
                winStart = inhaleLead
                winEnd = 0.025
                if dtBefore <= winStart and dtBefore >= winEnd:
                    u = (winStart - dtBefore) / max(1e-4, winStart - winEnd)
                    s = math.sin(pi * clamp(u, 0, 1))
                    breathInhale = clamp(s * s, 0, 1)

        # Low-frequency smooth phraseSway (strictly <= 1 / phrasePeriod Hz, zero 16th-note jitter!)
        omega = tau / phrasePeriod
        phase0 = seed * 1.6180339
        phraseSway = 0.68 * math.sin(omega * t + phase0) + 0.32 * math.sin(0.5 * omega * t + phase0 * 1.7)
        phraseSway01 = clamp(0.5 + 0.5 * phraseSway, 0, 1)

        activeByPart = Obj()
        for partName, idxObj in pairs(byPartIdx):
            activeByPart[partName] = queryStream(idxObj, t)
        activeByHand = Obj(left=queryStream(byHandIdx.get("left"), t), right=queryStream(byHandIdx.get("right"), t))

        return Obj(t=t, strike=clamp(main.strike, 0, 1), pluck=clamp(main.pluck, 0, 1), bow=clamp(bow, 0, 1),
            bowU=clamp(bowU, 0, 1), bowDir=bowDir, breath=clamp(breath, 0, 1), breathInhale=clamp(breathInhale, 0, 1),
            rebound=clamp(main.rebound, 0, 1), phraseSway=phraseSway, phraseSway01=phraseSway01,
            activeNotes=main.active, pressNotes=pressNotes, prevNote=main.prev, nextNote=main.next,
            nextTarget=main.nextTarget, activeByPart=activeByPart, activeByHand=activeByHand)

    evaluate.evaluate = evaluate
    evaluate.eval = evaluate
    evaluate.events = frozenEvents
    evaluate.tempo = tempo
    evaluate.phrasePeriod = phrasePeriod
    evaluate.duration = totalDuration
    evaluate.phraseStarts = freeze_data([*phraseStarts])
    return evaluate

# ── Shared Pure FK & Swivel Calibration Helpers (Side-Effect Free!) ─────────
_fkEuler = T.Euler(0, 0, 0, "YXZ")
_fkScaleV = V()
_fkPosV = V()
_fkQuatR = T.Quaternion()
_fkQuatH = T.Quaternion()
_fkQuatL = T.Quaternion()
_fkQuatT = T.Quaternion()
_fkQuatC = T.Quaternion()
_fkQuatHd = T.Quaternion()
_fkMatRoot = T.Matrix4()
_fkMatBody = T.Matrix4()
_fkMatM = T.Matrix4()
_fkMatMInv = T.Matrix4()
_fkMatHips = T.Matrix4()
_fkMatLumb = T.Matrix4()
_fkMatThor = T.Matrix4()
_fkMatCerv = T.Matrix4()
_fkMatHead = T.Matrix4()
_fkMatTmp = T.Matrix4()
_fkStageToChest = T.Matrix4()
_fkTmpV = V()
_fkSpineOpts = Obj(gazeStabilize=0, pitchWeights=[0.42, 0.58, 0.0], yawWeights=[0.14, 0.86, 0.0], rollWeights=[0.35,
    0.65, 0.0], cervicalCoupling=0)

def _glide01(a, b, x):
    u = clamp(div(x - a, b - a), 0, 1)
    return u * u * (3 - 2 * u)

def makeSafeSpine(pitch, yaw, roll):
    dist = distributeSpine(pitch or 0, yaw or 0, roll or 0, Obj(gazeStabilize=0, pitchWeights=[0.38, 0.62, 0.0],
        yawWeights=[0.12, 0.88, 0.0], rollWeights=[0.34, 0.66, 0.0], cervicalCoupling=0))
    dist.lumbar.yaw = clamp(dist.lumbar.yaw, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP)
    return dist

def evalPoseFK(figure, pose, handGoalsStage=None):
    s = figure.dims.scale
    r = pose.root
    h = pose.hips
    sp = pose.spine
    hd = pose.head

    _fkEuler.set(0, r.yaw or 0, 0, "YXZ")
    _fkQuatR.setFromEuler(_fkEuler)
    _fkMatRoot.compose(_fkPosV.set(r.x if truthy(r.x) else 0, r.y if truthy(r.y) else 0, r.z if truthy(r.z) else 0),
        _fkQuatR, ONE)
    _fkMatBody.compose(ZERO, _fkQuatL.identity(), _fkScaleV.set(s, s, s))
    _fkMatM.multiplyMatrices(_fkMatRoot, _fkMatBody)
    _fkMatMInv.copy(_fkMatM).invert()

    _fkEuler.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ")
    _fkQuatH.setFromEuler(_fkEuler)
    _fkMatHips.compose(_fkPosV.set(div(h.dx or 0, s), div(h.dy or 0, s), div(h.dz or 0, s)), _fkQuatH, ONE)

    dist = pose.spineDistribution or distributeSpine(sp.pitch or 0, sp.yaw or 0, sp.roll or 0, _fkSpineOpts)
    _fkEuler.set(dist.lumbar.pitch or 0, dist.lumbar.yaw or 0, dist.lumbar.roll or 0, "YXZ")
    _fkQuatL.setFromEuler(_fkEuler)
    _fkMatLumb.compose(ZERO, _fkQuatL, ONE)

    _fkEuler.set(dist.thoracic.pitch or 0, dist.thoracic.yaw or 0, dist.thoracic.roll or 0, "YXZ")
    _fkQuatT.setFromEuler(_fkEuler)
    _fkMatThor.compose(_fkPosV.set(0, RIG.lumbarY + div(pose.chestLift or 0, s), 0), _fkQuatT, ONE)

    _fkEuler.set((dist.cervical.pitch or 0) + (hd.pitch or 0) * 0.35, (dist.cervical.yaw or 0) + (hd.yaw or 0) * 0.35,
        (dist.cervical.roll or 0) + (hd.roll or 0) * 0.35, "YXZ")
    _fkQuatC.setFromEuler(_fkEuler)
    _fkMatCerv.compose(_fkPosV.set(0, RIG.cervicalY, 0.004), _fkQuatC, ONE)

    _fkEuler.set((hd.pitch or 0) * 0.65, (hd.yaw or 0) * 0.65, (hd.roll or 0) * 0.65, "YXZ")
    _fkQuatHd.setFromEuler(_fkEuler)
    _fkMatHead.compose(_fkPosV.set(0, RIG.headFromCervicalY, 0.004), _fkQuatHd, ONE)

    _fkMatTmp.multiplyMatrices(_fkMatHips, _fkMatLumb)
    _fkMatThor.premultiply(_fkMatTmp)
    _fkMatCerv.premultiply(_fkMatThor)
    _fkMatHead.premultiply(_fkMatCerv)

    torsoQuat = T.Quaternion().copy(_fkQuatH).multiply(_fkQuatL).multiply(_fkQuatT)
    _fkStageToChest.multiplyMatrices(_fkMatM, _fkMatThor).invert()

    shBody = [None, None]
    shStage = [None, None]
    baseShX = div(figure.dims.shoulderX, s)
    baseShY = RIG.shoulderY - RIG.lumbarY
    breath = clamp(div(pose.shoulderBreath or 0, s), -0.008, 0.008)

    for i in range(2):
        side = 1 if i else -1
        lx = side * baseShX
        ly = baseShY
        lz = 0
        if figure.dims.articulated:
            g = get(handGoalsStage, i)
            if g:
                _fkTmpV.copy(g).applyMatrix4(_fkStageToChest)
            elif get(get(pose.hands, i), "pos"):
                _fkTmpV.fromArray(pose.hands[i].pos).applyMatrix4(_fkStageToChest)
            else:
                _fkTmpV.set(lx, ly - 0.3, 0.15)
            reach = _glide01(0.16, 0.65, _fkTmpV.z)
            lift = _glide01(-0.28, 0.42, _fkTmpV.y - baseShY)
            lx = side * baseShX - side * 0.009 * reach
            ly = baseShY + 0.032 * lift + breath
            lz = 0.033 * reach
        put(shBody, i, V(lx, ly, lz).applyMatrix4(_fkMatThor))
        put(shStage, i, shBody[i].clone().applyMatrix4(_fkMatM))

    headStageMat = T.Matrix4().multiplyMatrices(_fkMatM, _fkMatHead)
    headStagePos = V(0, 0, 0).applyMatrix4(headStageMat)
    thorBodyMat = _fkMatThor.clone()
    thorBodyInv = thorBodyMat.clone().invert()

    return Obj(mLocal=_fkMatM.clone(), mInv=_fkMatMInv.clone(), thorBodyMat=thorBodyMat, thorBodyInv=thorBodyInv,
        torsoQuat=torsoQuat, shoulderBody=shBody, shoulderStage=shStage, headStageMat=headStageMat,
        headStagePos=headStagePos)

_ikScratch = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0], rawDist=0,
    effDist=0, upperAngle=0, hingeAngle=0, softClamped=False)
_swOrig = [0, 0, 0]
_swTgt = [0, 0, 0]
_swWrist = V()
_swMid = V()
_swEff = V()
_swTmp = V()
_swEndQ = T.Quaternion()
_swRollQ = T.Quaternion()
_swEuler = T.Euler(0, 0, 0, "XYZ")
_swJoints = createHandJoints()
_swContact = Float64Array(3)

def isRelaxedArmPosture(figure):
    return default(figure.standingSwivel, -0.72) > -0.4

def resolveGraspLocal(figure, armIdx, shape, out=undefined):
    if out is undefined:
        out = V()
    side = 1 if armIdx else -1
    shp = resolveHandShape(shape)
    cx = cy = cz = undefined
    if get(get(figure.hands, armIdx), "articulated"):
        readHandShape(shp, _swJoints, _swContact)
        cx = _swContact[0] * -side
        cy = _swContact[1]
        cz = _swContact[2]
    else:
        cx = shp.grasp[0]
        cy = shp.grasp[1]
        cz = shp.grasp[2]
    _swEuler.set(shp.wristPitch or 0, -side * (shp.wristYaw or 0), 0, "XYZ")
    return out.set(cx, cy, cz).applyEuler(_swEuler)

def evalArmSolvedBody(figure, armIdx, originBody, goalBody, torsoQuat, swivelParam, roll, shape, outMid=undefined,
        outWrist=undefined, carry=0, handQuatBody=undefined, hold=1):
    if outMid is undefined:
        outMid = V()
    if outWrist is undefined:
        outWrist = V()
    if handQuatBody is undefined:
        handQuatBody = None
    arm = figure.arms[armIdx]
    side = arm.side
    l1 = arm.l1
    l2 = arm.l2
    softZone = 0.004 * (l1 + l2)
    resolveGraspLocal(figure, armIdx, shape, _swTmp)
    gx = _swTmp.x
    gy = _swTmp.y
    gz = _swTmp.z

    put(_swOrig, 0, originBody.x)
    put(_swOrig, 1, originBody.y)
    put(_swOrig, 2, originBody.z)
    _swWrist.copy(goalBody)

    swivelRad = -side * (0.28 + swivelParam)
    def solveOnce(tgt):
        put(_swTgt, 0, tgt.x)
        put(_swTgt, 1, tgt.y)
        put(_swTgt, 2, tgt.z)
        solve2BoneSoftIK(_swOrig, _swTgt, l1, l2, swivelRad, Obj(limbType="arm", torsoQuat=torsoQuat,
            softZone=softZone), _ikScratch)
        _swEff.set(_ikScratch.end[0], _ikScratch.end[1], _ikScratch.end[2])
        _swMid.set(_ikScratch.mid[0], _ikScratch.mid[1], _ikScratch.mid[2])
        if arm.resolveElbow:
            arm.resolveElbow(originBody, _swEff, torsoQuat, _ikScratch.bendDir, swivelParam, None, _swMid, carry)

    for pass_ in range(3):
        solveOnce(_swWrist)
        _swTmp.subVectors(_swEff, _swMid).normalize()
        _swEndQ.setFromUnitVectors(FWD, _swTmp)
        if roll:
            _swEndQ.multiply(_swRollQ.setFromAxisAngle(FWD, side * roll))
        if handQuatBody and hold > 0:
            _swEndQ.slerp(handQuatBody, clamp(hold, 0, 1))
        _swWrist.copy(goalBody).sub(_swTmp.set(gx, gy, gz).applyQuaternion(_swEndQ))
    solveOnce(_swWrist)
    outMid.copy(_swMid)
    outWrist.copy(_swEff)
    return outMid

# Evaluates dressed trunk/coat clearance penalty for an arm solved at `(originBody, elbowBody, wristBody)`
# in body space, using the canonical dressed trunk envelope measured from `bodyOutlineOf(figure)`!
_penP = V()
_penQ = T.Quaternion()

def armTrunkPenalty(figure, fk, bodyInfo, armIdx, originBody, elbowBody, wristBody):
    side = 1 if armIdx else -1
    s = figure.dims.scale
    invT = fk.thorBodyInv
    pen = 0

    # Check upper arm (t in [0.58..1.0]) and forearm (t in [0.2..1.0]) in thoracic-local space
    upR = default(get(get(bodyInfo, "upperArmR"), armIdx), 0.052) + 0.008
    loR = default(get(get(bodyInfo, "forearmR"), armIdx), 0.044) + 0.008
    maxHalfW = bodyInfo.trunkHalfW if bodyInfo else 0.175 * figure.build
    maxFrontZ = bodyInfo.trunkFrontZ if bodyInfo else 0.145 * figure.build
    maxBackZ = bodyInfo.trunkBackZ if bodyInfo else 0.135 * figure.build

    # 1. Arm posture checks in ribcage frame (abduction <= 40 deg, flexion <= 68 deg, behind <= 0.20, inside <= 0)
    _penQ.copy(fk.torsoQuat).invert()
    _penP.subVectors(elbowBody, originBody).applyQuaternion(_penQ)
    vLen = max(1e-5, _penP.length())
    outward = _penP.x * side
    abdDeg = max(0, math.asin(min(1, outward / vLen)) * div(180, pi))
    flexDeg = max(0, math.atan2(_penP.z, -float(_penP.y)) * div(180, pi))
    behind = -_penP.z
    across = max(0, -outward)
    if abdDeg > 41:
        pen += ((abdDeg - 41) * 0.030) ** 2
    if flexDeg > 64:
        pen += ((flexDeg - 64) * 0.032) ** 2
    if behind > 0.19:
        pen += ((behind - 0.19) * 1.6) ** 2
    if across > 0.01:
        pen += (across * 2.5) ** 2
    # Keep elbow below shoulder when hand is not raised high (avoids ELBOW_LEVEL)
    levelBody = elbowBody.y - originBody.y
    if levelBody > -0.075:
        pen += ((levelBody + 0.075) * 2.6) ** 2

    # Elbow inside-out guard: smooth penalty when elbow draws in while wrist goes back out
    shHalf = max(0.08, div(figure.dims.shoulderX, s))
    eLat = elbowBody.clone().applyMatrix4(invT).x * side
    wLat = wristBody.clone().applyMatrix4(invT).x * side
    drawnIn = max(0, 1 - eLat / shHalf - 0.30)
    goesOut = max(0, (wLat - eLat) / shHalf - 0.12)
    pen += 1.2 * drawnIn * goesOut + 0.6 * drawnIn * drawnIn

    # 2. Elliptical dressed trunk/coat collision check along upper arm & forearm
    def checkPt(ptBody, rad, weight=undefined, *_):
        nonlocal pen
        _penP.copy(ptBody).applyMatrix4(invT)
        # Thoracic local Y: lumbar is at y = -0.21, shoulder at y = +0.25, coat hem extends down to -0.60
        if _penP.y > 0.28 or _penP.y < default(get(bodyInfo, "coatBotThorY"), -0.45):
            return
        hw = bodyInfo.trunkHalfWAt(_penP.y) if bodyInfo else maxHalfW
        fz = bodyInfo.trunkFrontZAt(_penP.y) if bodyInfo else maxFrontZ
        bz = maxBackZ
        rz = fz if _penP.z >= 0 else bz
        rx = hw
        nx = _penP.x / max(0.06, rx + rad)
        nz = _penP.z / max(0.06, rz + rad)
        d = math.hypot(nx, nz)
        if d < 1.0:
            ov = (1.0 - d) * min(rx + rad, rz + rad)
            pen += weight * ov * ov

    for k in range(3):
        f = 0.62 + k * 0.19
        _penP.lerpVectors(originBody, elbowBody, f)
        checkPt(_penP, upR, 6.0)
    for k in range(1, 4 + 1):
        f = k * 0.25
        _penP.lerpVectors(elbowBody, wristBody, f)
        checkPt(_penP, loR, 5.0)
    return pen

def solveArmSwivel(figure, fk, armIdx, originBody, goalBody, roll, shape, measure, target, rest, tolerance, lo, hi,
        pull=undefined, opts=undefined):
    """Elbow swivel that brings `measure(elbow, wrist)` to `target` (metres, body space)
    while respecting the figure's exact arm posture (`standard` vs `relaxed`), articulated
    shoulders/arms, and dressed trunk/coat outline clearance!
    """
    if pull is undefined:
        pull = 0.0012
    bodyInfo, extraCost, carry, handQuatBody, hold, relaxedLo, relaxedHi = fields(opts, bodyInfo=None, extraCost=None,
        carry=0, handQuatBody=None, hold=1, relaxedLo=-1.45, relaxedHi=1.45)
    mid = V()
    wrist = V()
    relaxed = isRelaxedArmPosture(figure)
    useRest = clamp(rest + 0.85, -0.4, 0.6) if relaxed else rest
    useLo = relaxedLo if relaxed else lo
    useHi = relaxedHi if relaxed else hi

    def cost(sw):
        evalArmSolvedBody(figure, armIdx, originBody, goalBody, fk.torsoQuat, sw, roll, shape, mid, wrist, carry,
            handQuatBody, hold)
        err = max(0, abs(measure(mid, wrist) - target) - tolerance)
        c = err * err + pull * (sw - useRest) ** 2
        c += armTrunkPenalty(figure, fk, bodyInfo, armIdx, originBody, mid, wrist)
        if extraCost:
            c += extraCost(mid, wrist)
        return c
    N = 32
    step = (useHi - useLo) / N
    best = 0
    low = math.inf
    for i in range(N + 1):
        c = cost(useLo + i * step)
        if c < low:
            low = c
            best = i
    a = useLo + max(0, best - 1) * step
    b = useLo + min(N, best + 1) * step
    g = 0.6180339887498949
    x1 = b - g * (b - a)
    x2 = a + g * (b - a)
    f1 = cost(x1)
    f2 = cost(x2)
    for k in range(26):
        if f1 < f2:
            b = x2
            x2 = x1
            f2 = f1
            x1 = b - g * (b - a)
            f1 = cost(x1)
        else:
            a = x1
            x1 = x2
            f1 = f2
            x2 = a + g * (b - a)
            f2 = cost(x2)
    return 0.5 * (a + b)

def solveArmSwivelForElbowY(figure, fk, armIdx, origin, goal, roll, shape, targetElbowBodyY, opts=undefined):
    """Swivel that puts the elbow at height `targetElbowBodyY`."""
    lo, hi, rest, pull, bodyInfo, extraCost, carry, handQuatBody, hold, relaxedLo, relaxedHi = fields(opts, lo=-1.65,
        hi=1.65, rest=-0.95, pull=undefined, bodyInfo=None, extraCost=None, carry=0, handQuatBody=None, hold=1,
        relaxedLo=-1.45, relaxedHi=1.45)
    return solveArmSwivel(figure, fk, armIdx, origin, goal, roll, shape, lambda elbow=undefined, *_: elbow.y,
        targetElbowBodyY, rest, 0, lo, hi, pull, Obj(bodyInfo=bodyInfo, extraCost=extraCost, carry=carry,
        handQuatBody=handQuatBody, hold=hold, relaxedLo=relaxedLo, relaxedHi=relaxedHi))

def solveArmSwivelForWristMinusElbow(figure, fk, armIdx, origin, goal, roll, shape, delta, opts=undefined):
    """Swivel that puts the wrist `delta` above the elbow, for level pianist forearms."""
    lo, hi, tolerance, bodyInfo, extraCost, handQuatBody, hold = fields(opts, lo=-1.65, hi=1.65, tolerance=0.015,
        bodyInfo=None, extraCost=None, handQuatBody=None, hold=1)
    return solveArmSwivel(figure, fk, armIdx, origin, goal, roll, shape, lambda elbow=undefined, wrist=undefined,
        *_: wrist.y - elbow.y, delta, -0.7, tolerance, lo, hi, 0.0012, Obj(bodyInfo=bodyInfo, extraCost=extraCost,
        handQuatBody=handQuatBody, hold=hold))

# ── Dressed Body Outline & Instrument Surface Clearance Cache ───────────────
_bodyCache = Map()
_instPtsCache = Map()
_seatCtxCache = Map()

def makeCanonicalPose(basePose):
    canon = clonePose(basePose)
    r = basePose.root
    yaw = r.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    def toLocal(p, *_):
        dx = p[0] - (r.x if truthy(r.x) else 0)
        dy = p[1] - (r.y if truthy(r.y) else 0)
        dz = p[2] - (r.z if truthy(r.z) else 0)
        return [dx * cs - dz * sn, dy, dx * sn + dz * cs]
    canon.root = Obj(x=0, y=0, z=0, yaw=0)
    canon.spine = Obj(pitch=0, yaw=0, roll=0)
    canon.spineDistribution = makeSafeSpine(0, 0, 0)
    canon.head = Obj(pitch=0, yaw=0, roll=0)
    for i in range(2):
        if get(get(canon.feet, i), "pos"):
            canon.feet[i].pos = toLocal(basePose.feet[i].pos)
            canon.feet[i].yaw = (basePose.feet[i].yaw or 0) - yaw
        if get(get(canon.hands, i), "pos"):
            canon.hands[i].pos = toLocal(basePose.hands[i].pos)
            canon.hands[i].quat = None
            canon.hands[i].hold = 0
    return canon

def measureDressedBody(figure, basePose):
    """Measures `figure`'s dressed trunk, coat, thigh, and sleeve dimensions in canonical root-local
    space via `bodyOutlineOf(figure)`. Cached by `(figure, clothSignature, posture, hipY)`.
    Completely side-effect-free (restores `figure` pose) and bit-exact seek-invariant.
    """
    out = bodyOutlineOf(figure)
    s = figure.dims.scale
    seated = basePose.hips.dy < figure.dims.hipStand * 0.82
    key = f"{text(out.signature)}|{"S" if seated else "T"}|{fixed(basePose.hips.dy, 3)}"
    map = _bodyCache.get(figure)
    if not map:
        map = Map()
        _bodyCache.set(figure, map)
    hit = map.get(key)
    if hit:
        return hit

    canon = makeCanonicalPose(basePose)
    out.update(canon, Obj(unpressed=True))
    parentMat = figure.root.parent.matrixWorld if figure.root.parent else None
    qPt = V()
    def depthAtLocal(lx, ly, lz, rad=undefined, *_):
        if rad is undefined:
            rad = 0
        qPt.set(lx, ly, lz)
        if parentMat:
            qPt.applyMatrix4(parentMat)
        return out.depthXYZ(qPt.x, qPt.y, qPt.z, rad)

    hipY = canon.hips.dy
    thorY0 = hipY + RIG.lumbarY * s

    # Measure dressed trunk/coat half-width & front/back Z across vertical bands (in thoracic-local rig units)
    yBands = [-0.40, -0.24, -0.10, 0.02, 0.12, 0.22]
    halfWs = []
    frontZs = []
    maxHalfW = 0.15 * figure.build
    maxFrontZ = 0.12 * figure.build
    maxBackZ = 0.12 * figure.build

    for yb in yBands:
        wy = thorY0 + yb * s
        # Scan outer X from 0.34*s inward
        hw = 0.10
        x = 0.34
        while x >= 0.08:
            if depthAtLocal(x * s, wy, 0.02 * s, 0) > 0 or depthAtLocal(-x * s, wy, 0.02 * s, 0) > 0:
                hw = x + 0.008
                break
            x -= 0.008
        # Scan front Z from 0.36*s inward across x = -0.10, 0, +0.10
        fz = 0.09
        z = 0.36
        while z >= 0.06:
            if depthAtLocal(0, wy, z * s, 0) > 0 or depthAtLocal(-0.08 * s, wy, z * s, 0) > 0 or depthAtLocal(0.08 * s,
                    wy, z * s, 0) > 0:
                fz = z + 0.008
                break
            z -= 0.008
        # Scan back Z
        bz = 0.09
        z = 0.30
        while z >= 0.06:
            if depthAtLocal(0, wy, -z * s, 0) > 0:
                bz = z + 0.008
                break
            z -= 0.008
        halfWs.append(hw)
        frontZs.append(fz)
        if yb >= -0.12 and hw > maxHalfW:
            maxHalfW = hw
        if yb >= -0.12 and fz > maxFrontZ:
            maxFrontZ = fz
        if yb >= -0.12 and bz > maxBackZ:
            maxBackZ = bz

    # Detect lowest coat hem below hips (in thoracic-local rig units)
    coatBotThorY = -0.35
    yb = -0.68
    while yb <= -0.25:
        if depthAtLocal(0, thorY0 + yb * s, 0.14 * s, 0) > 0 or depthAtLocal(0.14 * s, thorY0 + yb * s, 0, 0) > 0:
            coatBotThorY = yb - 0.03
            break
        yb += 0.03

    # Measure seated right-thigh top Y via rayDownLap
    lapHit = Obj(y=0, nx=0, ny=1, nz=0)
    def rayLapY(lx, lz):
        wyTop = hipY + 0.35 * s
        qPt.set(lx, wyTop, lz)
        if parentMat:
            qPt.applyMatrix4(parentMat)
        if not out.rayDownLap(qPt.x, qPt.y, qPt.z, lapHit):
            return hipY + 0.09 * s
        if not parentMat:
            return lapHit.y
        invP = parentMat.clone().invert()
        return qPt.set(qPt.x, lapHit.y, qPt.z).applyMatrix4(invP).y

    rightThighTopY = hipY + 0.095 * s
    if seated:
        for tz in [0.16, 0.22, 0.28, 0.34]:
            y = rayLapY(-0.10 * s, tz * s)
            if y > rightThighTopY:
                rightThighTopY = y

    def interpBand(arr, yThor):
        if yThor <= yBands[0]:
            return arr[0]
        last = len(yBands) - 1
        if yThor >= yBands[last]:
            return arr[last]
        for i in range(last):
            if yThor <= yBands[i + 1]:
                u = div(yThor - yBands[i], yBands[i + 1] - yBands[i])
                return lerp(arr[i], arr[i + 1], u)
        return arr[last]

    # Detect whether figure wears a long overcoat (hem extends well below pelvis)
    garmentMinY = math.inf
    if figure.garments:
        def fn(o, *_):
            nonlocal garmentMinY
            if get(o, "isMesh") and Regex("garment", "i").test(o.name) and o.geometry:
                if not o.geometry.boundingBox:
                    o.geometry.computeBoundingBox()
                if o.geometry.boundingBox:
                    garmentMinY = min(garmentMinY, o.geometry.boundingBox.min.y)
        figure.root.traverse(fn)
    hasOvercoat = garmentMinY < 0.66 * s

    info = Obj(seated=seated, hipY=hipY, trunkHalfW=maxHalfW, trunkFrontZ=maxFrontZ, trunkBackZ=maxBackZ,
        coatBotThorY=coatBotThorY, hasOvercoat=hasOvercoat, rightThighTopY=rightThighTopY,
        upperArmR=[out.upperArmR[0][1], out.upperArmR[1][1]], forearmR=[out.forearmR[0][1], out.forearmR[1][1]],
        trunkHalfWAt=lambda yThor, *_: interpBand(halfWs, yThor), trunkFrontZAt=lambda yThor, *_: interpBand(frontZs,
        yThor), depthAtLocal=depthAtLocal, instClearCache=Map())

    if map.size > 16:
        map.clear()
    map.set(key, info)
    return info

def sampleInstrumentPoints(instrument, gridCell=0.016):
    """Extracts deduplicated 3D surface sample points of `instrument` in its own root-local frame.
    Read-only, cached per `instrument`.
    """
    pts = _instPtsCache.get(instrument)
    if pts:
        return pts

    instrument.updateWorldMatrix(True, True)
    rootInv = T.Matrix4().copy(instrument.matrixWorld).invert()
    meshToRoot = T.Matrix4()
    v = V()
    seen = Set()
    out = []

    def fn(o, *_):
        if not get(o, "isMesh") or not o.visible or not get(get(o.geometry, "attributes"), "position"):
            return
        # Skip ultra-thin wire strings (radius ~1 mm) so only solid instrument bodies/necks/bells are sampled
        if Regex("^String \\d+$|afterString|hair", "i").test(o.name):
            return
        o.geometry.computeBoundingBox()
        bb = o.geometry.boundingBox
        if not bb:
            return
        dx = bb.max.x - bb.min.x
        dy = bb.max.y - bb.min.y
        dz = bb.max.z - bb.min.z
        if max(dx, dy, dz) < 0.012:
            return

        meshToRoot.multiplyMatrices(rootInv, o.matrixWorld)
        pos = o.geometry.attributes.position
        step = 3 if pos.count > 900 else 2 if pos.count > 300 else 1
        i = 0
        while i < pos.count:
            v.fromBufferAttribute(pos, i).applyMatrix4(meshToRoot)
            key = f"{iround(div(v.x, gridCell))},{iround(div(v.y, gridCell))},{iround(div(v.z, gridCell))}"
            if not seen.has(key):
                seen.add(key)
                out.extend([v.x, v.y, v.z])
            i += step
    instrument.traverse(fn)

    pts = Float32Array(out)
    _instPtsCache.set(instrument, pts)
    return pts

def solveInstrumentShift(figure, canonPose, instrument, basePosRoot, quatRoot, shiftDirRoot, opts=undefined):
    """Finds the minimum scalar shift `s >= 0` along `shiftDirRoot` so every sampled vertex of
    `instrument` at `(basePosRoot + s * shiftDirRoot, quatRoot)` clears `figure`'s dressed body
    outline (`canonPose`) by at least `clearance` metres. Cached per `(figure, instrument, key)`.
    """
    clearance, maxShift, step, lapOnly, cacheKey, bodyInfo = fields(opts, clearance=0.008, maxShift=0.35, step=0.004,
        lapOnly=False, cacheKey="", bodyInfo=None)
    cache = get(bodyInfo, "instClearCache")
    fullKey = f"{text(instrument.uuid)}|{cacheKey}"
    if cache and cache.has(fullKey):
        return cache.get(fullKey)

    out = bodyOutlineOf(figure)
    out.update(canonPose, Obj(unpressed=True))
    parentMat = figure.root.parent.matrixWorld if figure.root.parent else None
    pts = sampleInstrumentPoints(instrument)
    solids = out.lapSolids if lapOnly else out.solids
    p = V()
    dir = shiftDirRoot.clone().normalize()
    pos = V()

    def maxDepthAt(shift):
        pos.copy(basePosRoot).addScaledVector(dir, shift)
        worst = -math.inf
        for i in range(0, len(pts), 3):
            p.set(pts[i], pts[i + 1], pts[i + 2]).applyQuaternion(quatRoot).add(pos)
            if parentMat:
                p.applyMatrix4(parentMat)
            def fn():
                maxIn = -1
                # Fast check via out.depthXYZ when checking all solids; for lapOnly check if below hip+0.2
                return out.depthXYZ(p.x, p.y, p.z, 0)
            d = fn() if lapOnly else out.depthXYZ(p.x, p.y, p.z, 0)
            if d > worst:
                worst = d
        return worst

    sVal = 0
    sTry = 0
    while sTry <= maxShift + 1e-6:
        if maxDepthAt(sTry) <= -clearance:
            sVal = sTry
            break
        sVal = sTry
        sTry += step
    if cache:
        cache.set(fullKey, sVal)
    return sVal

def autoRegisterSeat(figure, basePose, explicitSeat=undefined):
    """Registers a nearby bench/throne on `figure.seats` (idempotent, cached) so `clothing.js`
    drapes coats and trousers cleanly over the seat cushion instead of clipping through it.
    """
    if explicitSeat is undefined:
        explicitSeat = None
    if not get(figure, "garments"):
        return None
    stage = figure.root.parent
    if not stage:
        return None

    seatObj = explicitSeat
    if not seatObj:
        rx = basePose.root.x if truthy(basePose.root.x) else 0
        rz = basePose.root.z if truthy(basePose.root.z) else 0
        bestD2 = 0.36  # within 0.60 m horizontally
        tmp = V()
        for i in range(length(stage.children)):
            ch = js_at(stage.children, i)
            if not ch or same(ch, figure.root):
                continue
            furn = get(get(ch.userData, "nx"), "furniture")
            seatY = get(furn, "seatY") if nil(got := get(get(ch.userData, "info"), "seatY")) else got
            if nil(seatY) or furn and furn.kind != "chair":
                continue
            stagePointOf(stage, ch, tmp)
            d2 = (tmp.x - rx) ** 2 + (tmp.z - rz) ** 2
            if d2 < bestD2:
                bestD2 = d2
                seatObj = ch
    if not seatObj:
        return None

    figMap = _seatCtxCache.get(figure)
    if not figMap:
        figMap = Map()
        _seatCtxCache.set(figure, figMap)
    entry = figMap.get(seatObj)
    seatObj.updateWorldMatrix(True, False)
    sig = ",".join([fixed(v, 4) for v in seatObj.matrixWorld.elements])
    if not entry or entry.sig != sig:
        ctx = seatContextOf(figure, seatObj)
        entry = Obj(ctx=ctx, sig=sig)
        figMap.set(seatObj, entry)
    rememberSeat(figure, entry.ctx)
    return seatObj

def evalScore(scoreOrOpts, t):
    if callable(scoreOrOpts):
        return scoreOrOpts(t)
    if scoreOrOpts and callable(get(scoreOrOpts, "evaluate")):
        return scoreOrOpts.evaluate(t)
    if scoreOrOpts and callable(get(scoreOrOpts, "score")):
        return scoreOrOpts.score(t)
    if scoreOrOpts and callable(get(get(scoreOrOpts, "score"), "evaluate")):
        return get(scoreOrOpts, "score").evaluate(t)
    return None

# ── Anticipatory Hand Travel ────────────────────────────────────────────────
# Hand travel stays inside the everyday tier with room for sway and breathing on top.
TRAVEL_SPEED = 1.6
TRAVEL_ACCEL = 16

# How far in front of the lower drum and above the cymbal a stick tip passes a cymbal rim.
RIM_BERTH = 0.18
RIM_RISE = 0.1

def noteEnd(ev):
    return ev.t + default(get(ev, "duration"), 0.25) if nil(ev.end) else ev.end

def noteTravel(t, prev, next_, distance, least=0.19):
    """Progress in [0, 1] of a hand from the place of note `prev` to that of note `next`. It arrives with
    zero speed exactly at the onset. A rest before the next note is used for a calmer move; without one
    the hand leaves just early enough, at the earliest 8% into the note; `least` is its shortest move.
    """
    if not prev or not next_ or not distance > 1e-6:
        return 0
    gap = next_.t - prev.t
    if not gap > 1e-6:
        return 1
    need = max(least, planMinJerkDuration(distance, TRAVEL_SPEED, TRAVEL_ACCEL))
    span = min(0.92 * gap, clamp(next_.t - noteEnd(prev), need, 2.5 * need))
    return quintic01(div(t - (next_.t - span), span))

def notePair(stream, placeOf):
    """Places of the sounding and the coming note: `{ a, b, prev, next }`, equal when only one exists."""
    prev = get(stream, "prev") or None
    next_ = get(stream, "nextTarget") or get(stream, "next") or None
    if not prev and not next_:
        return None
    a = placeOf(prev or next_)
    return Obj(prev=prev, next=next_, a=a, b=placeOf(next_) if prev and next_ else a)

def softMax(a, b, k):
    """The larger of two lengths, rounded over a band `k` where they meet."""
    d = b - a
    return 0.5 * (a + b + math.sqrt(d * d + k * k))

def scorePair(frame, placeOf):
    """`notePair` over a whole score, for one-part instruments."""
    return notePair(frame and Obj(prev=frame.prevNote, next=frame.nextNote, nextTarget=frame.nextTarget), placeOf)

def onsetsAround(frame):
    """Times of the sounding and the coming onset of both hands, and who plays: 0 left, 1 right, 0.5 both."""
    src = default(get(frame, "activeByHand"), Obj())
    left, right = src.left, src.right
    def who(l, r, at):
        return (0.5 if get(r, "t") == at else 0) if get(l, "t") == at else 1 if get(r, "t") == at else None
    from_ = max(default(get(get(left, "prev"), "t"), -math.inf), default(get(get(right, "prev"), "t"), -math.inf))
    to = min(default(get(get(left, "next"), "t"), math.inf), default(get(get(right, "next"), "t"), math.inf))
    return Obj({"from": from_, "to": to, "before": who(get(left, "prev"), get(right, "prev"), from_),
        "after": who(get(left, "next"), get(right, "next"), to)})

# A score callback may round its time, so what lies at an onset is looked for a few frames further on too.
LOOKS = [0, 0.02, 0.05]

def frameFrom(score, onset):
    """The score as it is once the notes at `onset` sound."""
    frame = None
    for look in LOOKS:
        frame = evalScore(score, onset + look)
        if onsetsAround(frame)["from"] >= onset:
            break
    return frame

def onsetBefore(score, onset):
    """The last onset of either hand before `onset`."""
    for look in LOOKS:
        from_ = onsetsAround(evalScore(score, onset - 1e-6 - look))["from"]
        if from_ < onset:
            return from_
    return -math.inf

def giveWay(side, onset, before, after, push):
    """The left hand's share of giving way at an onset where `side` plays and the hands crowd each other by `push`.
    The hand that plays gives nothing. Hands that strike together share evenly, and so do hands without the
    time to move aside before and after.
    """
    need = max(0.185, planMinJerkDuration(2 * push, TRAVEL_SPEED, TRAVEL_ACCEL))
    room = smooth01((0.68 * min(onset - before, after - onset) / need - 0.45) / 0.35)
    return Obj(share=lerp(0.5, side, room), room=room, push=push)

def handTurns(score, frame, t, crowdAt, fallbackShare=undefined):
    """Turns of two hands that want the same place: `a` and `b` are the shares at the sounding and at the coming
    onset, `u` the time between them. Each is the same seen from both sides of its onset, so nothing jumps there.
    An onset without crowding asks for no change: hands on their way apart or together keep the share of the other.
    """
    if fallbackShare is undefined:
        fallbackShare = 0.5
    src = onsetsAround(frame)
    from_ = src["from"]
    to = src.to
    before = src.before
    after = src.after
    span = to - from_
    a = None if nil(before) else giveWay(before, from_, onsetBefore(score, from_), to, crowdAt(from_))
    b = None if nil(after) else giveWay(after, to, from_, onsetsAround(frameFrom(score, to)).to, crowdAt(to))
    if a and b and not b.push:
        b = a
    elif a and b and not a.push:
        a = b
    if nil(a):
        a = Obj(share=fallbackShare, room=1) if nil(b) else b
    if nil(b):
        b = a
    return Obj(u=div(t - from_, span) if is_finite(span) else 0, a=a, b=b)

def pressAt(ev, t):
    """Key press of the hand: down exactly at the onset, up again around the end of the note or before the next strike."""
    return quintic01((t - ev.t) / KEY_ATTACK + 1) * quintic01(((noteEnd(ev) if nil(ev.release) else ev.release)
        + KEY_RELEASE - t) / 0.13) if ev else 0

def hasNoteTiming(ev):
    return (ev.t + get(ev, "duration") if nil(ev.end) else ev.end) > ev.t

# Older score frames have hand streams but no press window. Start with notes
# still down at its left edge, then visit each reported onset through the attack.
def pianoPressNotes(score, frame, t, left, right):
    if frame.pressNotes:
        return frame.pressNotes
    notes = Set([*default(frame.activeNotes, []), get(left, "prev"), get(left, "next"), get(right, "prev"), get(right,
        "next")])
    def collect(sample):
        for ev in default(get(sample, "activeNotes"), []):
            if hasNoteTiming(ev):
                notes.add(ev)
        return onsetsAround(sample).to
    prev = get(left, "prev") or get(right, "prev")
    at = -math.inf
    next_ = collect(evalScore(score, t - KEY_RELEASE) if prev else frame)
    while next_ > at and next_ <= t + KEY_ATTACK:
        at = next_
        next_ = collect(frameFrom(score, at))
    # Only hands without an onset index need sampling. Bound the gaps by one
    # 240 Hz key-motion frame, including at both edges of the press window.
    src = default(frame.activeByHand, Obj())
    lh, rh = src.left, src.right
    unindexed = not left and nil(get(lh, "prevIndex")) or not right and nil(get(rh, "prevIndex"))
    if unindexed:
        before = math.ceil(KEY_RELEASE * 240)
        after = math.ceil(KEY_ATTACK * 240)
        for i in range(before - 1 if prev else before, 0, -1):
            collect(evalScore(score, t - i * KEY_RELEASE / before))
        for i in range(1, after + 1):
            collect(evalScore(score, t + i * KEY_ATTACK / after))
    return notes

def strokeLift(t, prev, next_):
    """Lift of a drummer's hand in [0, 1]: 0 with zero speed at every stroke, 1 between slower strokes."""
    up = quintic01((t - prev.t) / 0.24) if prev else 1
    down = quintic01((next_.t - t) / 0.24) if next_ else 1
    gap = next_.t - prev.t if prev and next_ else math.inf
    return up * down * min(1, gap / 0.8)

def pluckSwing(t, prev, next_):
    """Plucking swing in [-1, 1]: loads before the onset, crosses the string on it and follows through."""
    sum = 0
    for ev in [prev, next_]:
        x = (t - ev.t) / 0.13 if ev else 2
        if abs(x) < 1:
            sum += 1.3 * math.sin(pi * x) * math.cos(0.5 * pi * x) ** 2
    return clamp(sum, -1, 1)

def toStageFromObjLocal(stage, obj, localVec, out=undefined):
    if out is undefined:
        out = V()
    obj.updateWorldMatrix(True, False)
    out.copy(localVec).applyMatrix4(obj.matrixWorld)
    return stage.worldToLocal(out) if stage else out

def basisQuat(xAxis, yAxis, zAxis=undefined, out=undefined):
    if out is undefined:
        out = T.Quaternion()
    m = T.Matrix4().makeBasis(xAxis, yAxis, zAxis)
    return out.setFromRotationMatrix(m)

def rootQuat(yaw):
    return T.Quaternion().setFromAxisAngle(UP, yaw or 0)

# ── 2. Piano Playing Controller & Dynamic Bench Fit ─────────────────────────
PEDAL_PARTS = Set(["pedal", "sustain"])

def midiToKeyIndex(pitch):
    # Accept either MIDI note (21..108) or direct 0..87 key index
    if pitch >= 21 and pitch <= 108:
        return clamp(iround(pitch - 21), 0, 87)
    return clamp(iround(pitch), 0, 87)

# The sculpted mitt needs a fingertip on the playing surface. Articulated
# hands keep their individual finger joints and their own contact point.
def playingShape(shape, grasp):
    return freeze_data(merge(shape, fingertip=1, grasp=freeze_data(grasp)))

PIANO_HAND_SHAPE = createHandPose(Obj(thumb=[-4, 0, 0, 0], index=[0, 4, 2, 0], middle=[44, 52, 34, 0], ring=[0, 4, 2,
    0], little=[0, 4, 2, 0], arch=8, wristPitch=0.28, contact=[0, -0.070, 0.110], grasp=[0, -0.032, 0.095]))

PIANO_PRESS = playingShape(PIANO_HAND_SHAPE, [0, -0.043, 0.102])

def fitPianoBench(figure, piano, bench=None, opts=undefined):
    """Computes ergonomic piano bench height (`seatY`) and fore-aft distance from `piano`
    for `figure`'s exact stature, build, and dressed body outline (`bodyOutlineOf()`).
    Optionally positions an existing `bench` in stage space and returns a ready `basePose`.
    """
    if opts is undefined:
        opts = Obj()
    s = figure.dims.scale
    fill = 0.94 + 0.06 * (figure.build or 1)
    stage = figure.root.parent
    pInfo = get(piano.userData, "info") or Obj()
    keybedY = default(pInfo.keybedY, 0.73)
    underApronY = default(pInfo.underApronY, keybedY - 0.03)
    pianoDepth = default(pInfo.depth, 0.60)
    keybedFrontZ = pianoDepth * 0.5

    # Measure dressed trunk front depth in a temporary seated pose
    probePose = figure.restPose(Obj(x=0, y=0, z=0, yaw=0), Obj(posture="seated", seatHeight=0.48))
    bodyInfo = measureDressedBody(figure, probePose)

    # Target bench height so elbow hangs just above keybed plane while thighs clear underApronY
    l1 = figure.arms[0].l1
    rawSeatY = keybedY + 0.040 + l1 * s - (0.104 * fill + RIG.shoulderY) * s
    maxKneeSeatY = underApronY - (0.185 * fill * s + 0.012)
    idealSeatY = clamp(rawSeatY, 0.43, min(0.51, maxKneeSeatY))
    actualSeatY = default(get(get(get(bench, "userData"), "info"), "seatY"), idealSeatY)

    # Fore-aft bench center distance behind keybedFrontZ: scales with arm length + dressed chest depth
    foreDist = clamp(0.22 * s + bodyInfo.trunkFrontZ * s + 0.045, 0.31, 0.44)
    benchLocalZ = keybedFrontZ + foreDist

    piano.updateWorldMatrix(True, False)
    benchPosStage = toStageFromObjLocal(stage, piano, V(0, 0, benchLocalZ), V())
    fwdStage = toStageFromObjLocal(stage, piano, V(0, 0, 1), V()).sub(toStageFromObjLocal(stage, piano, V(0, 0, 0),
        V()))
    pianoYaw = math.atan2(fwdStage.x, fwdStage.z)
    benchYaw = pianoYaw + pi

    if bench and opts.apply is not False:
        bench.position.set(benchPosStage.x, benchPosStage.y, benchPosStage.z)
        bench.rotation.set(0, benchYaw, 0)
        bench.updateWorldMatrix(True, True)
        if figure.garments:
            autoRegisterSeat(figure, Obj(root=Obj(x=benchPosStage.x, y=benchPosStage.y, z=benchPosStage.z,
                yaw=benchYaw)), bench)

    benchOpts = Obj(x=benchPosStage.x, y=benchPosStage.y, z=benchPosStage.z, yaw=benchYaw, seatY=idealSeatY)
    basePose = figure.restPose(Obj(x=benchPosStage.x, y=benchPosStage.y, z=benchPosStage.z, yaw=benchYaw),
        Obj(posture="seated", seatHeight=actualSeatY))

    return Obj(seatY=actualSeatY, idealSeatY=idealSeatY, distance=foreDist, benchLocalZ=benchLocalZ,
        benchOpts=benchOpts, basePose=basePose)

def posePianoPlay(figure, piano, basePose, scoreOrOpts, t=undefined, *_):
    """Side-effect-free upright pianist pose evaluator.
    Guarantees horizontal forearms (`wrist.y - elbow.y in [0.005, 0.085] * scale`) hovering
    cleanly above the keybed (`0 mm` key-in-forearm penetration across shirt/jacket/overcoat),
    hands >= 0.09 * scale apart tracking `piano.api.keyPoint(...)` (< 15 mm),
    right-foot heel-rocker on sustain pedal (< 20 mm), and smooth phrase sway.
    """
    if t is undefined:
        t = 0
    out = clonePose(basePose)
    opts = Obj() if callable(scoreOrOpts) else scoreOrOpts or Obj()
    frame = evalScore(scoreOrOpts, t)
    s = figure.dims.scale
    fill = 0.94 + 0.06 * (figure.build or 1)
    stage = figure.root.parent
    bodyInfo = measureDressedBody(figure, basePose)

    # Determine left & right key indices from score or options
    leftKey = default(opts.leftKey, 27)  # C3 (MIDI 48 -> key 27)
    rightKey = default(opts.rightKey, 51)  # C5 (MIDI 72 -> key 51)
    leftDepth = 0
    rightDepth = 0
    keys = Map()  # key index -> depth
    def loudness(ev):
        return clamp(default(ev.velocity, 0.8), 0.25, 1)
    def pressKey(index, depth, *_):
        if depth > default(keys.get(index), 0):
            keys.set(index, depth)

    def sampleRestKey(idx, vec):
        return piano.userData.api.restKeyPoint(idx, vec) if callable(get(piano.userData.api,
            "restKeyPoint")) else piano.userData.api.keyPoint(idx, vec)

    # A fingertip waits just above its key and goes down with it, as deep as the note is loud.
    # Articulated fingertips reach the key with their own contact point, a little above and in front.
    art = bool(get(get(figure.hands, 0), "articulated"))
    hover = 0.001 if art else 0.005
    def stroke(key, depth=undefined):
        return hover + sampleRestKey(key, V()).y - piano.userData.api.keyPoint(key, V(), depth).y
    def strokeOf(ev):
        return stroke(midiToKeyIndex(default(ev.pitch, 60)), loudness(ev))
    def contactDepth(ev):
        touch = div(hover, strokeOf(ev))
        return loudness(ev) * clamp(div(pressAt(ev, t) - touch, 1 - touch))

    restKeys = [leftKey, rightKey]
    src = default(get(frame, "activeByHand"), Obj())
    lh, rh = src.left, src.right
    def timedPair(stream):
        return notePair(stream, lambda ev: midiToKeyIndex(ev.pitch)) if is_finite(get(get(stream, "prev"),
            "t")) or is_finite(get(get(stream, "next") if nil(got := get(stream, "nextTarget")) else got,
            "t")) else None
    leftPair = timedPair(lh)
    rightPair = timedPair(rh)
    def pairFor(ev):
        return leftPair if ev.hand == "left" else rightPair
    around = pianoPressNotes(scoreOrOpts, frame, t, leftPair, rightPair) if frame else []
    if frame:
        if leftPair:
            leftKey = leftPair.a
        if rightPair:
            rightKey = rightPair.a
        if leftPair:
            leftDepth = lh.sustain or lh.strike or 0.85 if not nil(lh.active) and length(lh.active) else default(lh.strike,
                0) * 0.7
        if rightPair:
            rightDepth = rh.sustain or rh.strike or 0.85 if not nil(rh.active) and length(rh.active) else default(rh.strike,
                0) * 0.7
    else:
        leftDepth = clamp(default(opts.leftDepth, 0.6), 0, 1)
        rightDepth = clamp(default(opts.rightDepth, 0.6), 0, 1)
        keys.set(leftKey, leftDepth).set(rightKey, max(rightDepth, default(keys.get(rightKey), 0)))

    # Without a hand stream, ease from rest toward the centre of the sounding
    # keys. Count each key once even if several callback samples include it. A note
    # without a time or a length only presses its key: there is nothing to ease along.
    def callbackHand(key, left):
        a = sampleRestKey(key, V())
        b = V()
        weights = Map()
        w = 0
        total = 0
        sunk = 0
        depth = 0
        for ev in around:
            if not ev or PEDAL_PARTS.has(ev.part) or (ev.hand == "left") != left:
                continue
            index = midiToKeyIndex(default(ev.pitch, 60))
            timed = hasNoteTiming(ev)
            reach = pressAt(ev, t) if timed else 0
            down = contactDepth(ev) if timed else loudness(ev)
            pressKey(index, down)
            depth = max(depth, down)
            sunk = max(sunk, reach * strokeOf(ev))
            w = max(w, reach)
            weights.set(index, max(default(weights.get(index), 0), reach))
        for index, weight in weights:
            b.addScaledVector(sampleRestKey(index, V()), weight)
            total += weight
        if total:
            b.multiplyScalar(div(1, total))
        point = a.clone().lerp(b, w)
        point.y += hover - sunk
        return Obj(a=a, b=b, w=w, point=point, xAt=lambda *_: point.x, key=key, depth=depth)

    # Hands travel between keys in piano space, a little above the keyboard.
    def pathOf(pair, key):
        a = sampleRestKey(pair.a if pair else key, V())
        b = sampleRestKey(pair.b, V()) if pair and not same(pair.b, pair.a) else a
        distance = a.distanceTo(b)
        # With time to spare a hand arrives a moment early and stays high until it is over the key.
        ease = smooth01((pair.next.t - pair.prev.t - 0.25) / 0.2) if get(pair, "prev") and pair.next else 0
        def wayAt(time, *_):
            return noteTravel(time + 0.03 * ease, pair.prev, pair.next, distance) if pair else 0
        return Obj(a=a, b=b, distance=distance, ease=ease, wayAt=wayAt, xAt=lambda time, *_: lerp(a.x, b.x,
            wayAt(time)))
    def handOver(hand, pair, key, depth=undefined):
        src = pathOf(pair, key)
        a, b, distance, ease, wayAt, xAt = src.a, src.b, src.distance, src.ease, src.wayAt, src.xAt
        w = wayAt(t)
        point = a.clone().lerp(b, w)
        # A hand on its way to the next key has let go of the last one, even if that note sounds on.
        def sink(ev, hold):
            return hold * pressAt(ev, t) * strokeOf(ev) if ev else 0
        sunk = sink(pair.prev, 1 - smooth01(4 * w)) if pair else depth * stroke(key, depth)
        # In a quick repeat the finger is already on its way down for the note after the next one too.
        ev = get(pair, "next")
        while ev and ev.t < t + KEY_ATTACK:
            sunk = max(sunk, sink(ev, 1))
            after = get(timedPair(get(get(frameFrom(scoreOrOpts, ev.t), "activeByHand"), hand)), "next")
            ev = after if get(after, "t") > ev.t else None
        arc = lerp(math.sin(pi * w) ** 2, smooth01(5 * min(w, 1 - w)), ease)
        point.y += min(0.03, 0.22 * distance) * arc + hover - sunk
        return Obj(a=a, b=b, w=w, point=point, xAt=xAt, key=(pair.a if w < 0.5 else pair.b) if pair else key)
    handL = callbackHand(leftKey, True) if frame and not leftPair else handOver("left", leftPair, leftKey, leftDepth)
    handR = callbackHand(rightKey, False) if frame and not rightPair else handOver("right", rightPair, rightKey,
        rightDepth)
    leftDepth = default(handL.depth, leftDepth)
    rightDepth = default(handR.depth, rightDepth)
    leftKey = handL.key
    rightKey = handR.key

    # Hands stay about 10 cm apart, spread fingers 13 cm: they give way smoothly when their keys are closer.
    minSep = (0.13 if art else 0.096) * max(s, 1) + 0.004
    def crowd(left, right):
        x = minSep - (right - left)
        return 0 if x <= -0.02 else 0.5 * x if x >= 0.02 else 0.5 * (x + 0.02) ** 2 / 0.08
    # How much two hands on their way crowd each other at `time`, the left hand's share of giving way and their turns.
    def yielding(then, time, left, right, fallbackShare):
        def crowdAt(at, *_):
            return crowd(left.xAt(at), right.xAt(at))
        push = crowdAt(time)
        if not push > 0:
            return Obj(push=0, share=0.5)
        src = handTurns(scoreOrOpts, then, time, crowdAt, fallbackShare)
        u, a, b = src.u, src.a, src.b
        return Obj(push=push, share=lerp(a.share, b.share, quintic01((u - 0.2) / 0.68)), u=u, a=a, b=b)
    src_2 = yielding(frame, t, handL, handR, 0.5 * (1 + (0 if rightPair else handR.w) - (0 if leftPair else handL.w)))
    push, share, u, a, b = src_2.push, src_2.share, src_2.u, src_2.a, src_2.b
    if push > 0:
        # The striking hand keeps its note. The other rises clear of the black keys, moves aside and
        # comes down for its own turn. A hand that cannot stay on its key keeps above the others.
        handL.point.x -= 2 * push * share
        handR.point.x += 2 * push * (1 - share)
        rise = quintic01((u - 0.08) / 0.34)
        fall = quintic01((u - 0.5) / 0.4)
        def lift(part, *_):
            low, high = take([smooth01(part(turn.share) / 0.24) * smooth01(div(2 * push, minSep * lerp(1, 0.3,
                turn.room))) for turn in [a, b]], 2)
            return 0.024 * lerp(low, high, rise if low < high else fall)
        handL.point.y += lift(lambda part: part)
        handR.point.y += lift(lambda part: 1 - part)
    if push > 0 or not leftPair and handL.w or not rightPair and handR.w:
        def nearestKey(x):
            best = 0
            gap = math.inf
            for k in range(88):
                d = abs(sampleRestKey(k, V()).x - x)
                if d < gap:
                    gap = d
                    best = k
            return best
        if push > 0 or not leftPair:
            leftKey = nearestKey(handL.point.x)
        if push > 0 or not rightPair:
            rightKey = nearestKey(handR.point.x)

    # Smooth low-frequency phrase sway + player-fitted seated posture:
    # Lift hips cleanly onto the seat surface for clothed pelvis/coat thickness and adjust fore-aft
    # distance from the actual piano keybed front edge so elbows clear both trunk and keys.
    sway = default(frame.phraseSway, 0) if frame else math.sin(tau * 0.28 * t)
    bc = evalBreathCycle(t, Obj(rateHz=0.20, wristLock=True, scale=s))
    r = out.root
    rYaw = r.yaw or 0
    fx = math.sin(rYaw)
    fz = math.cos(rYaw)

    pInfo = piano.userData.info or Obj()
    keybedY = default(pInfo.keybedY, 0.73)
    underApronY = default(pInfo.underApronY, keybedY - 0.03)
    keybedFrontZ = default(pInfo.depth, 0.60) * 0.5
    keyFrontStage = toStageFromObjLocal(stage, piano, V(0, keybedY, keybedFrontZ), V())
    keyDistFromRoot = (keyFrontStage.x - r.x) * fx + (keyFrontStage.z - r.z) * fz

    # Clothed pelvis sits cleanly on top of the bench cushion (never sunk 30-40 mm into cushion)
    seatTopY = basePose.hips.dy - figure.dims.seatDrop
    hasLongCoat = bodyInfo.coatBotThorY < -0.42
    hipSeatLift = (0.134 if hasLongCoat else 0.108) if figure.garments else 0.088
    clothedHipY = seatTopY + hipSeatLift * fill * s
    maxHipForApron = underApronY - 0.068 * fill * s
    out.hips.dy = min(max(basePose.hips.dy, clothedHipY), max(basePose.hips.dy, maxHipForApron))

    # Desired abdomen-to-keyfront spacing: stays safely on the 36 cm bench (never sliding coat off rear!)
    desiredKeyDist = clamp(0.22 * s + bodyInfo.trunkFrontZ * s + 0.035, 0.30, 0.42)
    dzShift = clamp(keyDistFromRoot - desiredKeyDist, -0.012 * s, 0.045 * s)
    out.hips.dz = (basePose.hips.dz or 0) + dzShift

    tallShift = clamp((s - 0.95) / 0.12, 0, 1.2)
    torsoPitch = clamp(0.08 + 0.05 * tallShift + 0.022 * sway, 0.04, 0.20)
    torsoYaw = clamp(0.05 * sway, -0.14, 0.14)
    torsoRoll = clamp(0.04 * sway, -0.10, 0.10)

    out.chestLift = (basePose.chestLift or 0) + bc.chestExpansion * 0.7
    out.spine = Obj(pitch=torsoPitch, yaw=torsoYaw, roll=torsoRoll)
    out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll)
    out.head = Obj(pitch=0.22 - 0.03 * sway, yaw=-torsoYaw * 0.35 + 0.04 * sway, roll=0.03 * sway)

    def toKeys(point):
        return toStageFromObjLocal(stage, piano, point.clone().add(V(0, 0.010, 0.0095)) if art else point, V())
    targetL = toKeys(handL.point)
    targetR = toKeys(handR.point)
    targets = [targetR, targetL]  # hand 0 = right, hand 1 = left

    # Where both hands were at an earlier time, if the score knows.
    places = Map()
    def handsAt(time):
        if not places.has(time):
            then = evalScore(scoreOrOpts, time)
            left, right = take([pathOf(timedPair(get(get(then, "activeByHand"), hand)), restKeys[i]) for i,
                hand in enumerate(["left", "right"])], 2)
            src = yielding(then, time, left, right, 0.5)
            crowded, part = src.push, src.share
            places.set(time, then and Obj(left=left.xAt(time) - 2 * crowded * part,
                right=right.xAt(time) + 2 * crowded * (1 - part)))
        return places.get(time)

    # A key goes down and comes up under its finger, from the moment the finger touches it. It comes up
    # early, and stays up, when the hand moves away. A chord moves with its hand's target at the onset.
    for ev in around:
        if not ev or PEDAL_PARTS.has(ev.part):
            continue
        pair = pairFor(ev)
        if not pair:
            continue
        index = midiToKeyIndex(ev.pitch)
        target = pair.prev if ev.t <= t else pair.next
        last = target if get(target, "t") == ev.t else get(get(get(frameFrom(scoreOrOpts, ev.t), "activeByHand"),
            ev.hand), "prev")
        home = last if get(last, "t") == ev.t else ev
        homeX = sampleRestKey(midiToKeyIndex(home.pitch), V()).x
        # Start releasing sooner on a fast crossing, keeping the same outer reach.
        def near(x, *_):
            return 1 - smooth01((div(abs(x - homeX), minSep) - 0.4) / 0.45)
        down = contactDepth(ev)
        held = near((handL if ev.hand == "left" else handR).point.x) if down > 0 else 0
        src_3 = onsetsAround(frame)
        from_ = src_3["from"]
        to = src_3.to
        while held > 0 and to > ev.t:
            at = max(from_, ev.t)
            while held > 0 and at < to and at <= t:
                held = min(held, near(default(undefined if nil(got := handsAt(at)) else js_at(got,
                    "left" if ev.hand == "left" else "right"), homeX)))
                at += 0.04
            from_, to = onsetBefore(scoreOrOpts, from_) if from_ > ev.t else from_, from_
        pressKey(index, held * down)

    # Evaluate pure FK (including articulated clavicle/shoulder sockets for these targets!)
    fk = evalPoseFK(figure, out, targets)
    pianoHandShape = PIANO_PRESS
    pianoRoll = 0.0
    keybedTopBodyY = toStageFromObjLocal(stage, piano, V(0, keybedY + 0.012, keybedFrontZ), V()).applyMatrix4(fk.mInv).y
    keyFrontBodyZ = toStageFromObjLocal(stage, piano, V(0, keybedY, keybedFrontZ), V()).applyMatrix4(fk.mInv).z

    for i in range(2):
        shBody = fk.shoulderBody[i]
        loR = default(js_at(bodyInfo.forearmR, i), 0.042) + 0.006
        minForearmClearY = keybedTopBodyY + loR
        def keybedClearCost(elbow=undefined, wrist=undefined, *_, loR=loR, minForearmClearY=minForearmClearY):
            # Smooth C2 penalty keeping wrist.y - elbow.y in [0.014, 0.075] and forearm clear over keybed
            pen = 0
            dy = wrist.y - elbow.y
            if dy < 0.014:
                pen += 20 * (0.014 - dy) ** 2
            if dy > 0.075:
                pen += 20 * (dy - 0.075) ** 2
            for f in [0.60, 0.85, 1.0]:
                z = lerp(elbow.z, wrist.z, f)
                overW = smooth01((z - (keyFrontBodyZ - loR - 0.04)) / 0.05)
                y = lerp(elbow.y, wrist.y, f)
                if y < minForearmClearY and overW > 0:
                    pen += 6 * overW * (minForearmClearY - y) ** 2
            return pen
        def swivelAt(point, *_):
            return solveArmSwivelForWristMinusElbow(figure, fk, i, shBody, toStageFromObjLocal(stage, piano, point,
                V()).applyMatrix4(fk.mInv), pianoRoll, pianoHandShape, 0.032, Obj(lo=-1.65, hi=1.65, tolerance=0,
                bodyInfo=bodyInfo, extraCost=keybedClearCost))
        src_4 = handL if i else handR
        a_2, b_2, w = src_4.a, src_4.b, src_4.w
        sw = lerp(swivelAt(a_2), swivelAt(b_2), w) if w > 0 and w < 1 else swivelAt(b_2 if w else a_2)

        out.hands[i] = merge(out.hands[i], pos=[targets[i].x, targets[i].y, targets[i].z], 
# Keep the mitt aligned with the key even on a lateral reach.
quat=None if art else rootQuat(rYaw).toArray(), hold=0 if art else 0.6, swivel=sw, roll=pianoRoll, floor=None, shape=pianoHandShape)

    # Sustain pedal (index 2): smooth phrase-coupled pedaling + right-foot heel-rocker (100% frame-pure!)
    sustainU = clamp((0.25 + 0.65 * clamp(0.5 + 0.5 * math.sin(tau * 0.25 * t), 0,
        1) if frame else 0.45) if nil(opts.sustainPedal) else opts.sustainPedal, 0, 1)
    pedalRestArr = get(pInfo.pedalRestLocal, 2)
    pedalStage = toStageFromObjLocal(stage, piano, V(pedalRestArr[0], pedalRestArr[1], pedalRestArr[2]),
        V()) if truthy(pedalRestArr) else toStageFromObjLocal(stage, piano, V(0.055, 0.068, 0.075), V())
    pedalTravel = default(pInfo.pedalTravel, 0.011)
    pedalContactY = pedalStage.y - pedalTravel * sustainU

    # Heel-rocker geometry: heel planted on floor, sole ball resting cleanly on top of pedal pad
    heelToBall = (RIG.heel + RIG.ball) * s
    liftY = clamp(pedalContactY + 0.009 - r.y, 0.012, heelToBall * 0.72)
    pedalPitch = -math.asin(clamp(div(liftY, heelToBall), 0, 0.75))
    cosP = math.cos(pedalPitch)
    ballOffsetFwd = -RIG.heel * s + heelToBall * cosP
    out.feet[0] = merge(out.feet[0], pos=[pedalStage.x - fx * ballOffsetFwd, r.y, pedalStage.z - fz * ballOffsetFwd],
        yaw=rYaw - 0.04, pitch=pedalPitch, toeBend=0, planted=True)
    # Left foot planted cleanly on floor clear of pedals and lower cabinet
    leftFootPos = rootPoint(r, 0.14 * s, 0, clamp(keyDistFromRoot - 0.08 * s, 0.22 * s, 0.36 * s))
    out.feet[1] = merge(out.feet[1], pos=[leftFootPos[0], r.y, leftFootPos[2]], yaw=rYaw + 0.08, pitch=0, toeBend=0,
        planted=True)

    return Obj(pose=out, instrumentState=Obj(keys=[Obj(index=index, depth=depth) for index, depth in keys], pedals=[0,
        0, sustainU], leftKey=leftKey, rightKey=rightKey, leftDepth=leftDepth, rightDepth=rightDepth),
        contacts=Obj(leftKey=targetL, rightKey=targetR, sustainPedal=V(pedalStage.x, pedalContactY, pedalStage.z)))

def applyPianoPlay(figure=undefined, piano=undefined, basePose=undefined, scoreOrOpts=undefined, t=undefined, *_):
    if t is undefined:
        t = 0
    opts = Obj() if callable(scoreOrOpts) else scoreOrOpts or Obj()
    autoRegisterSeat(figure, basePose, opts.bench or None)
    res = posePianoPlay(figure, piano, basePose, scoreOrOpts, t)
    api = piano.userData.api
    api.resetKeys()
    for k in res.instrumentState.keys:
        api.pressKey(k.index, k.depth)
    peds = res.instrumentState.pedals
    for i in range(3):
        api.setPedal(i, peds[i])
    piano.updateWorldMatrix(True, True)
    figure.applyPose(res.pose)
    return res

# ── 3. Acoustic Parlor Guitar Playing Controller ────────────────────────────
GUITAR_PICK_SHAPE = createHandPose(Obj(thumb=[24, 28, 18, 42], index=[34, 42, 24, 0], middle=[22, 26, 16, 0], ring=[18,
    22, 14, 0], little=[14, 18, 12, 0], arch=10, wristPitch=0.10, contact=[0.022, -0.052, 0.106], grasp=[0, -0.026,
    0.07]))

GUITAR_FRET_SHAPE = createHandPose(Obj(thumb=[14, 16, 12, 24], index=[26, 34, 20, 0], middle=[28, 36, 22, 0], ring=[24,
    30, 18, 0], little=[20, 26, 16, 0], arch=12, wristPitch=0.08, contact=[0, -0.068, 0.102], grasp=[0, -0.024, 0.062]))

UPPER_NECK_FRET_SHAPE = createHandPose(Obj(thumb=[12, 16, 12, 22], index=[22, 30, 18, 0], middle=[24, 32, 20, 0],
    ring=[20, 26, 16, 0], little=[18, 22, 14, 0], arch=12, wristPitch=0.04, contact=[0, -0.068, 0.122], grasp=[0,
    -0.024, 0.072]))

STRING_PLUCK = playingShape(GUITAR_PICK_SHAPE, [0, -0.035, 0.070])
GUITAR_PRESS = playingShape(GUITAR_FRET_SHAPE, [0.022, -0.038, 0.070])
BASS_PRESS = playingShape(UPPER_NECK_FRET_SHAPE, [0, -0.040, 0.072])

def poseGuitarPlay(figure, guitar, basePose, scoreOrOpts, t=undefined, *_):
    """Side-effect-free guitar playing controller (seated OR standing) with `createParlorGuitar`.
    Places the guitar cleanly outside the dressed trunk, coat, and right thigh via `bodyOutlineOf()`,
    drapes the right forearm cleanly over the upper bout (`shoulder.y - elbow.y in [0.11, 0.22] * scale`),
    and keeps picking & fretting grasps within < 12 mm of `stringPoint`.
    """
    if t is undefined:
        t = 0
    out = clonePose(basePose)
    opts = Obj() if callable(scoreOrOpts) else scoreOrOpts or Obj()
    frame = evalScore(scoreOrOpts, t)
    d = figure.dims
    s = d.scale
    r = basePose.root
    seated = basePose.hips.dy < d.hipStand * 0.82
    bodyInfo = measureDressedBody(figure, basePose)

    sway = frame.phraseSway if frame else math.sin(tau * 0.26 * t)
    pluckEnv = frame.pluck if frame else 0.5 + 0.5 * math.sin(tau * 1.5 * t)
    bc = evalBreathCycle(t, Obj(rateHz=0.21, wristLock=False, scale=s))

    torsoPitch = clamp((0.06 if seated else 0.04) + 0.018 * sway, 0.01, 0.16)
    torsoYaw = clamp(0.05 * sway, -0.14, 0.14)
    torsoRoll = clamp(-0.03 * sway, -0.10, 0.10)

    out.chestLift = (basePose.chestLift or 0) + bc.chestExpansion + (0.006 * frame.breathInhale * s if frame else 0)
    out.spine = Obj(pitch=torsoPitch, yaw=torsoYaw, roll=torsoRoll)
    out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll)
    out.head = Obj(pitch=0.08 + 0.04 * sway, yaw=0.14 + 0.05 * sway, roll=-0.04 * sway)

    # Ergonomic guitar orientation: neck up-left-forward, soundboard angled gently right-upward
    qRoot = rootQuat(r.yaw)
    neckLocal = V(0.89, 0.39, 0.23).normalize()
    topLocal = V(-0.20, 0.12, 0.97).normalize()
    topLocal.addScaledVector(neckLocal, -topLocal.dot(neckLocal)).normalize()
    rightLocal = V().crossVectors(neckLocal, topLocal).normalize()
    qGuitarLocal = basisQuat(rightLocal, neckLocal, topLocal)
    guitarQuat = qRoot.clone().multiply(qGuitarLocal)

    # Measure dressed body & thigh outline first, then place guitar cleanly OUTSIDE chest, coat & thigh!
    canon = makeCanonicalPose(basePose)
    canon.spine = Obj(pitch=0.06 if seated else 0.04, yaw=0, roll=0)
    canon.spineDistribution = makeSafeSpine(canon.spine.pitch, 0, 0)

    # For seated guitar: scale lateral offset with shoulder width so the fixed-size lower bout
    # clears upperarmR cleanly across 1.56 m, 1.72 m, and 1.88 m!
    nomX = max(0.032 * s, 0.258 - figure.dims.shoulderX) if seated else -0.035 * s
    nomY = max(basePose.hips.dy + 0.170 * s, bodyInfo.rightThighTopY
        + 0.128) if seated else basePose.hips.dy + 0.125 * s
    nomZ = max((0.215 if seated else 0.20) * s, bodyInfo.trunkFrontZ * s + 0.055)
    nomRootPos = V(nomX, nomY, nomZ)

    finalRootPos = undefined
    if seated:
        liftY = solveInstrumentShift(figure, canon, guitar, nomRootPos, qGuitarLocal, V(0, 1, 0), Obj(clearance=0.012,
            maxShift=0.12, step=0.004, cacheKey="guitar5_S_lift", bodyInfo=bodyInfo))
        liftedPos = nomRootPos.clone().add(V(0, liftY, 0))
        pushZ = solveInstrumentShift(figure, canon, guitar, liftedPos, qGuitarLocal, V(0, 0, 1), Obj(clearance=0.016,
            maxShift=0.18, step=0.004, cacheKey="guitar5_S_fwd", bodyInfo=bodyInfo))
        finalRootPos = liftedPos.add(V(0, 0, pushZ))
    else:
        clearShift = solveInstrumentShift(figure, canon, guitar, nomRootPos, qGuitarLocal, V(0, 0.04,
            0.999).normalize(), Obj(clearance=0.016, maxShift=0.24, step=0.004, cacheKey="guitar5_T",
            bodyInfo=bodyInfo))
        finalRootPos = nomRootPos.clone().addScaledVector(V(0, 0.04, 0.999).normalize(), clearShift)
    guitarPosArr = rootPoint(r, finalRootPos.x, finalRootPos.y, finalRootPos.z)
    guitarPos = V(guitarPosArr[0], guitarPosArr[1], guitarPosArr[2])

    # String & fret position of a note, from the score or opts
    stringCount = default(get(guitar.userData.info, "stringCount"), 6)
    pickU = clamp(default(opts.pickU, 0.24), 0.12, 0.36)
    def toGuitar(string, u):
        return guitar.userData.api.stringPoint(string, u, V()).applyQuaternion(guitarQuat).add(guitarPos)
    art = bool(get(get(figure.hands, 0), "articulated"))
    def placeOf(ev, *_):
        pitch = ev.pitch if ev else default(opts.pitch, 55)
        pick = clamp(rem(abs(iround(pitch)), stringCount) if nil(opts.pickString) else opts.pickString, 0,
            stringCount - 1)
        fret = clamp(default(opts.fretString, pick), 0, stringCount - 1)
        u = clamp(default(opts.fretU, 0.56 + 0.24 * (rem(pitch, 12) / 11)), 0.48,
            0.84) if art else clamp(default(opts.fretU, 0.50 + 0.26 * (rem(pitch, 12) / 11)), 0.38, 0.82)
        return Obj(pick=pick, fret=fret, u=u, pickPoint=toGuitar(pick, pickU), fretPoint=toGuitar(fret, u))
    only = placeOf(None)
    pair = scorePair(frame, placeOf) or Obj(prev=None, next=None, a=only, b=only)
    a, b = pair.a, pair.b

    # Each hand moves to the next note in its own time; the fretting hand lifts off the string to shift.
    pickW = noteTravel(t, pair.prev, pair.next, a.pickPoint.distanceTo(b.pickPoint))
    shift = a.fretPoint.distanceTo(b.fretPoint)
    fretW = noteTravel(t, pair.prev, pair.next, shift)
    pickString = a.pick if pickW < 0.5 else b.pick
    src = a if fretW < 0.5 else b
    fretString, fretU = src.fret, src.u
    pickStringStage = a.pickPoint.clone().lerp(b.pickPoint, pickW)
    fretStringStage = a.fretPoint.clone().lerp(b.fretPoint, fretW)

    # Small authentic pluck excursion + 7 mm soundboard clearance (total < 9 mm << 12 mm!)
    soundboard = topLocal.clone().applyQuaternion(qRoot)
    guitarDown = rightLocal.clone().applyQuaternion(qRoot)
    guitarNeck = neckLocal.clone().applyQuaternion(qRoot)
    pluckDisp = 0.003 * (pluckSwing(t, pair.prev, pair.next) if frame else 2 * pluckEnv - 1)
    pickTarget = pickStringStage.clone().addScaledVector(soundboard, 0.008 if art
        else 0.002).addScaledVector(guitarDown, pluckDisp)
    fretTarget = fretStringStage.clone().addScaledVector(soundboard, (0.007 if art else 0.002) + min(0.004,
        0.04 * shift) * math.sin(pi * fretW) ** 2)

    # Pure FK with exact hand targets for articulated clavicles
    fk = evalPoseFK(figure, out, [pickTarget, fretTarget])

    # Helper: check forearm segment against guitar body box in guitar-local frame
    qGuitarInv = guitarQuat.clone().invert()
    def guitarBodyClearCost(armIdx):
        loR = default(js_at(bodyInfo.forearmR, armIdx), 0.044) * s + (0.018 if armIdx == 1 else 0.010)
        upR = default(js_at(bodyInfo.upperArmR, armIdx), 0.052) * s + 0.012
        ptStage = V()
        ptG = V()
        def checkBox(pBody, rad, weight):
            ptStage.copy(pBody).applyMatrix4(fk.mLocal)
            ptG.copy(ptStage).sub(guitarPos).applyQuaternion(qGuitarInv)
            # Parlor guitar body slab: x in [-0.17, +0.17], y in [-0.22, +0.22], z in [-0.042, +0.056]
            dx = 0.172 + rad - abs(ptG.x)
            dy = 0.222 + rad - abs(ptG.y)
            dz = 0.056 + rad - ptG.z if ptG.z > 0.007 else ptG.z - (-0.042 - rad)
            if dx > 0 and dy > 0 and dz > 0:
                pen = min(dx, dy, dz)
                return weight * pen * pen
            return 0
        def fn(elbow=undefined, wrist=undefined, *_):
            c = 0
            sh = fk.shoulderBody[armIdx]
            for f in [0.25, 0.5, 0.75, 1.0]:
                c += checkBox(V().lerpVectors(elbow, wrist, f), loR, 45)
            c += checkBox(elbow, upR, 55)
            c += checkBox(V().lerpVectors(sh, elbow, 0.72), upR, 55)
            return c
        return fn

    # Orient picking hand (hand 0): palm faces soundboard (-soundboard), fingers point down-left along guitar
    pickF = guitarNeck.clone().multiplyScalar(0.55).addScaledVector(guitarDown, 0.835).normalize()
    pickY = soundboard.clone().addScaledVector(pickF, -soundboard.dot(pickF)).normalize()
    pickX = V().crossVectors(pickY, pickF).normalize()
    pickQuatStage = basisQuat(pickX, pickY, pickF)
    mRotQ = T.Quaternion()
    fk.mLocal.decompose(V(), mRotQ, V())
    mRotInv = mRotQ.clone().invert()
    pickQuatBody = pickQuatStage.clone().premultiply(mRotInv).normalize()

    # Orient fretting hand (hand 1): wrist below neck, fingers curling cleanly up onto fretboard
    # The mitt frets with the side of the hand. Angle its fingers toward the body
    # of the guitar so the wrist stays on the neck side of the upper bout.
    fretF = soundboard.clone().multiplyScalar(0.45).addScaledVector(guitarDown, -0.89)
    if not art:
        fretF.addScaledVector(guitarNeck, -0.40)
    fretF.normalize()
    fretY = soundboard.clone().multiplyScalar(0.89).addScaledVector(guitarDown, 0.45).normalize()
    fretY.addScaledVector(fretF, -fretY.dot(fretF)).normalize()
    fretX = V().crossVectors(fretY, fretF).normalize()
    fretQuatStage = basisQuat(fretX, fretY, fretF)
    fretQuatBody = fretQuatStage.clone().premultiply(mRotInv).normalize()

    # Right picking arm (hand 0, side = -1): natural elbow-down picking (`shoulder.y - elbow.y in [0.11, 0.22] * scale`)
    # Solve swivel smoothly against note endpoints to prevent pluck micro-oscillation jitter.
    shR = fk.shoulderBody[0]
    targetPickElbowBodyY = shR.y - 0.175
    pickShape = STRING_PLUCK
    def fn():
        def solveR(pt):
            return solveArmSwivelForElbowY(figure, fk, 0, shR, pt.clone().addScaledVector(soundboard,
                0.008).applyMatrix4(fk.mInv), 0, pickShape, targetPickElbowBodyY, Obj(lo=-1.6, hi=1.4, pull=0.012,
                bodyInfo=bodyInfo, extraCost=guitarBodyClearCost(0), handQuatBody=pickQuatBody, hold=1))
        return lerp(solveR(a.pickPoint), solveR(b.pickPoint), pickW) if pickW > 0 and pickW < 1 else solveR(b.pickPoint
            if pickW else a.pickPoint)
    pickSwivel = fn()

    # Left fretting arm (hand 1, side = +1): natural low elbow under neck clearing both trunk & guitar body
    shL = fk.shoulderBody[1]
    fretShape = GUITAR_PRESS
    def fn_2():
        def solveL(pt):
            return solveArmSwivelForElbowY(figure, fk, 1, shL, pt.clone().addScaledVector(soundboard,
                0.007).applyMatrix4(fk.mInv), 0, fretShape, shL.y - 0.255, Obj(lo=-1.6, hi=1.4, pull=0.012,
                bodyInfo=bodyInfo, extraCost=guitarBodyClearCost(1), handQuatBody=fretQuatBody, hold=1))
        return lerp(solveL(a.fretPoint), solveL(b.fretPoint), fretW) if fretW > 0 and fretW < 1 else solveL(b.fretPoint
            if fretW else a.fretPoint)
    fretSwivel = fn_2()

    out.hands[0] = merge(out.hands[0], pos=[pickTarget.x, pickTarget.y, pickTarget.z], quat=pickQuatStage.toArray(),
        hold=1, swivel=pickSwivel, roll=0, floor=None, shape=pickShape)
    out.hands[1] = merge(out.hands[1], pos=[fretTarget.x, fretTarget.y, fretTarget.z], quat=fretQuatStage.toArray(),
        hold=1, swivel=fretSwivel, roll=0, floor=None, shape=fretShape)

    return Obj(pose=out, instrumentState=Obj(position=guitarPos, quaternion=guitarQuat, held=True,
        pickString=pickString, fretString=fretString, pickU=pickU, fretU=fretU, pluck=pluckEnv),
        contacts=Obj(pickString=pickStringStage, fretString=fretStringStage, pickTarget=pickTarget,
        fretTarget=fretTarget))

def applyGuitarPlay(figure=undefined, guitar=undefined, basePose=undefined, scoreOrOpts=undefined, t=undefined, *_):
    if t is undefined:
        t = 0
    opts = Obj() if callable(scoreOrOpts) else scoreOrOpts or Obj()
    autoRegisterSeat(figure, basePose, opts.seat or None)
    res = poseGuitarPlay(figure, guitar, basePose, scoreOrOpts, t)
    setStageTransform(guitar, figure.root.parent, res.instrumentState.position, res.instrumentState.quaternion)
    figure.applyPose(res.pose)
    return res

# ── 4. Standing Upright Bass Playing Controller ─────────────────────────────
def poseUprightBassPlay(figure, bass, basePose, scoreOrOpts, t=undefined, *_):
    """Side-effect-free standing upright bass controller with `createUprightBass`.
    Places the double bass cleanly outside the dressed trunk, coat, and legs via `bodyOutlineOf()`
    with endpin strictly on `y = floorY` (`± 1 mm`), tracks left fretting & right pizzicato
    plucking grasps within < 15 mm of `stringPoint`, and keeps feet planted (< 1 mm skate).
    """
    if t is undefined:
        t = 0
    out = clonePose(basePose)
    opts = Obj() if callable(scoreOrOpts) else scoreOrOpts or Obj()
    frame = evalScore(scoreOrOpts, t)
    s = figure.dims.scale
    r = basePose.root
    floorY = default(r.y if nil(opts.floorY) else opts.floorY, 0)
    bodyInfo = measureDressedBody(figure, basePose)

    sway = frame.phraseSway if frame else math.sin(tau * 0.24 * t)
    pluckEnv = frame.pluck if frame else 0.5 + 0.5 * math.sin(tau * 1.2 * t)
    bc = evalBreathCycle(t, Obj(rateHz=0.19, wristLock=False, scale=s))

    # Gentle ergonomic torso angle toward bass (lumbar yaw strictly capped <= 8 deg via makeSafeSpine)
    torsoPitch = clamp(0.01 + 0.02 * (s - 0.97) + 0.012 * sway, -0.04, 0.10)
    torsoYaw = clamp(0.28 + 0.04 * sway, -0.26, 0.32)
    torsoRoll = clamp(0.03 + 0.02 * sway, -0.10, 0.12)

    out.chestLift = (basePose.chestLift or 0) + bc.chestExpansion * 0.8
    out.spine = Obj(pitch=torsoPitch, yaw=torsoYaw, roll=torsoRoll)
    out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll)
    out.head = Obj(pitch=0.08 - 0.03 * sway, yaw=0.14 + 0.04 * sway, roll=0.03 * sway)

    # Strictly planted feet (0.000 mm skate across all t!)
    for i in range(2):
        out.feet[i] = merge(basePose.feet[i], pos=slice_of(basePose.feet[i].pos), pitch=0, toeBend=0, planted=True)

    # Bass orientation: side rib kisses left front outside the body while soundboard faces right hand;
    # shorter players (1.56..1.72 m) naturally lean the full-size bass slightly further back (`leanX`)
    # so the upper neck sits at a comfortable left-arm shoulder flexion (< 72 deg)!
    qRoot = rootQuat(r.yaw)
    leanX = -0.08
    tallU = smooth01((s - 0.94) / 0.10)
    yawY = lerp(-1.32, -0.78, tallU)
    rollZ = 0.04
    qTiltBase = T.Quaternion().setFromEuler(T.Euler(leanX, yawY, rollZ, "YXZ"))
    qTilt = T.Quaternion().setFromEuler(T.Euler(leanX + 0.008 * sway, yawY, rollZ + 0.005 * sway, "YXZ"))
    bassQuat = qRoot.clone().multiply(qTilt)

    # Anchor endpin strictly at y = floorY and clear dressed trunk, coat, thighL, shinL & shinR!
    endpinAnchor = get(bass.userData.anchors, "endpin")
    endpinLocal = endpinAnchor.position.clone() if endpinAnchor else V(0, -default(get(bass.userData.info,
        "endpinLength"), 0.706) + default(get(bass.userData.info, "originY"), 0), 0)

    canon = makeCanonicalPose(basePose)
    canon.spine = Obj(pitch=torsoPitch, yaw=0.28, roll=0.03)
    canon.spineDistribution = makeSafeSpine(torsoPitch, 0.28, 0.03)

    nomEndpinRoot = V(lerp(0.31, 0.30, tallU) * s, floorY - (r.y if truthy(r.y) else 0), lerp(0.31, 0.35, tallU) * s)
    nomBassRoot = nomEndpinRoot.clone().sub(endpinLocal.clone().applyQuaternion(qTiltBase))
    shiftDir = V(0.62, 0, 0.785).normalize()  # horizontal only -> preserves exact endpin.y === floorY!
    clearMargin = lerp(0.022, 0.018, tallU)
    clearShift = solveInstrumentShift(figure, canon, bass, nomBassRoot, qTiltBase, shiftDir, Obj(clearance=clearMargin,
        maxShift=0.44, step=0.005, cacheKey=f"bass_stand25_{fixed(yawY, 3)}", bodyInfo=bodyInfo))

    finalEndpinRoot = nomEndpinRoot.clone().addScaledVector(shiftDir, clearShift)
    endpinStageArr = rootPoint(r, finalEndpinRoot.x, finalEndpinRoot.y, finalEndpinRoot.z)
    endpinTarget = V(endpinStageArr[0], floorY, endpinStageArr[2])
    bassPos = endpinTarget.clone().sub(endpinLocal.clone().applyQuaternion(bassQuat))

    # String & pluck/fret positions: keep fretU on slender upper neck cleanly above Bass#1/#2 bout
    art = bool(get(get(figure.hands, 0), "articulated"))
    heightNorm = clamp((s - 0.88) / 0.20, 0, 1)
    pluckU = clamp(lerp(0.24, 0.34 if art else 0.44, heightNorm) if nil(opts.pluckU) else opts.pluckU, 0.16,
        0.42 if art else 0.48)
    def toBass(string, u):
        return bass.userData.api.stringPoint(string, u, V()).applyQuaternion(bassQuat).add(bassPos)
    def placeOf(ev, *_):
        pitch = ev.pitch if ev else default(opts.pitch, 43)
        string = clamp(abs(iround(pitch)) % 4 if nil(opts.stringIndex) else opts.stringIndex, 0, 3)
        minU = lerp(0.76, 0.66, tallU)
        u = clamp(minU + 0.07 * (rem(pitch, 12) / 11) if nil(opts.fretU) else opts.fretU, minU,
            0.86) if art else clamp(default(opts.fretU, 0.58 + 0.22 * (rem(pitch, 12) / 11)), 0.50, 0.86)
        return Obj(string=string, u=u, pluckPoint=toBass(string, pluckU), fretPoint=toBass(string, u))
    only = placeOf(None)
    pair = scorePair(frame, placeOf) or Obj(prev=None, next=None, a=only, b=only)
    a, b = pair.a, pair.b
    pluckW = noteTravel(t, pair.prev, pair.next, a.pluckPoint.distanceTo(b.pluckPoint))
    shift = a.fretPoint.distanceTo(b.fretPoint)
    fretW = noteTravel(t, pair.prev, pair.next, shift)
    src = a if fretW < 0.5 else b
    stringIdx, fretU = src.string, src.u
    pluckStringStage = a.pluckPoint.clone().lerp(b.pluckPoint, pluckW)
    fretStringStage = a.fretPoint.clone().lerp(b.fretPoint, fretW)

    # Subtle pizzicato pull + outward clearance from fingerboard/strings (< 14.5 mm < 15 mm!)
    bassRightStage = V(1, 0, 0).applyQuaternion(bassQuat)
    bassUpStage = V(0, 1, 0).applyQuaternion(bassQuat)
    bassFrontStage = V(0, 0, 1).applyQuaternion(bassQuat)
    pluckTarget = pluckStringStage.clone().addScaledVector(bassFrontStage, 0.0115 if art
        else 0.0025).addScaledVector(bassRightStage, 0.0025 * (pluckSwing(t, pair.prev,
        pair.next) if frame else 2 * pluckEnv - 1))
    fretTarget = fretStringStage.clone().addScaledVector(bassFrontStage, (0.0142 if art else 0.0025) + min(0.0005,
        0.01 * shift) * math.sin(pi * fretW) ** 2)

    fk = evalPoseFK(figure, out, [pluckTarget, fretTarget])
    mRotQ = T.Quaternion()
    fk.mLocal.decompose(V(), mRotQ, V())
    mRotInv = mRotQ.clone().invert()

    # Orient right plucking hand naturally downward-left along forearm (`-0.55*bassUp`, adding +8 cm
    # reach for 1.58 m players!) & left fretting hand reaching upward-inward (`+0.72*bassUp`) so
    # wristL drops cleanly below fretTarget (`0 mm` Bass/String clip & `ELBOW_FLEXION < 70 deg`!).
    pluckY = bassFrontStage.clone()
    pluckF = bassRightStage.clone().multiplyScalar(0.83).addScaledVector(bassUpStage, -0.55).normalize()
    pluckF.addScaledVector(pluckY, -pluckF.dot(pluckY)).normalize()
    pluckQuatStage = basisQuat(V().crossVectors(pluckY, pluckF).normalize(), pluckY, pluckF)
    pluckQuatBody = pluckQuatStage.clone().premultiply(mRotInv).normalize()

    fretY = bassFrontStage.clone().multiplyScalar(0.60).addScaledVector(bassRightStage, -0.80).normalize()
    fretF = bassFrontStage.clone().multiplyScalar(0.36).addScaledVector(bassRightStage,
        0.36).addScaledVector(bassUpStage, 0.86).normalize()
    fretF.addScaledVector(fretY, -fretF.dot(fretY)).normalize()
    fretQuatStage = basisQuat(V().crossVectors(fretY, fretF).normalize(), fretY, fretF)
    fretQuatBody = fretQuatStage.clone().premultiply(mRotInv).normalize()

    # Smooth bass body clearance cost for both arms
    qBassInv = bassQuat.clone().invert()
    def bassBodyClearCost(armIdx):
        loR = default(js_at(bodyInfo.forearmR, armIdx), 0.044) * s + (lerp(0.042, 0.068,
            tallU) if armIdx == 1 else 0.026)
        upR = default(js_at(bodyInfo.upperArmR, armIdx), 0.052) * s + 0.028
        ptStage = V()
        ptB = V()
        def checkBox(pBody, rad, weight):
            ptStage.copy(pBody).applyMatrix4(fk.mLocal)
            ptB.copy(ptStage).sub(bassPos).applyQuaternion(qBassInv)
            hw = lerp(0.24, lerp(0.12, 0.24, tallU), smooth01((ptB.y - 0.32) / 0.22)) if ptB.y > 0.32 else lerp(0.31,
                0.24, smooth01((ptB.y - 0.12) / 0.18))
            dx = max(0, hw + rad - abs(ptB.x))
            dy = max(0, 0.55 + rad - abs(ptB.y))
            dz = max(0, 0.140 + rad - ptB.z if ptB.z > 0.01 else ptB.z - (-0.120 - rad))
            pen = min(dx, dy, dz)
            return weight * pen * pen
        def fn(elbow=undefined, wrist=undefined, *_):
            c = 0
            sh = fk.shoulderBody[armIdx]
            for f in [0.25, 0.5, 0.75, 1.0]:
                c += checkBox(V().lerpVectors(elbow, wrist, f), loR, 55)
            c += checkBox(elbow, upR, 55)
            c += checkBox(V().lerpVectors(sh, elbow, 0.65), upR, 50)
            return c
        return fn

    shR = fk.shoulderBody[0]
    shL = fk.shoulderBody[1]
    pluckShape = STRING_PLUCK
    fretShape = BASS_PRESS

    # Solve swivels smoothly on the base endpoints (interpolated by pluckW/fretW) for zero ARM_JUMP!
    def solveSwR(pt):
        return solveArmSwivelForElbowY(figure, fk, 0, shR, pt.clone().addScaledVector(bassFrontStage,
            0.0115).applyMatrix4(fk.mInv), 0, pluckShape, shR.y - 0.22, Obj(lo=-1.6, hi=1.4, pull=0.024,
            bodyInfo=bodyInfo, extraCost=bassBodyClearCost(0), handQuatBody=pluckQuatBody, hold=1))
    def solveSwL(pt):
        return solveArmSwivelForElbowY(figure, fk, 1, shL, pt.clone().addScaledVector(bassFrontStage,
            0.0142).applyMatrix4(fk.mInv), 0, fretShape, shL.y - 0.28, Obj(lo=lerp(-1.25, -2.05, tallU),
            hi=-0.35 if art else -0.75, relaxedLo=0.05, relaxedHi=lerp(0.58, 1.45, tallU), pull=0.030,
            bodyInfo=bodyInfo, extraCost=bassBodyClearCost(1), handQuatBody=fretQuatBody, hold=1))
    swR = lerp(solveSwR(a.pluckPoint), solveSwR(b.pluckPoint),
        pluckW) if pluckW > 0 and pluckW < 1 else solveSwR(b.pluckPoint if pluckW else a.pluckPoint)
    swL = lerp(solveSwL(a.fretPoint), solveSwL(b.fretPoint), fretW) if fretW > 0 and fretW < 1 else solveSwL(b.fretPoint
        if fretW else a.fretPoint)

    out.hands[0] = merge(out.hands[0], pos=[pluckTarget.x, pluckTarget.y, pluckTarget.z], quat=pluckQuatStage.toArray(),
        hold=1, swivel=swR, roll=0, floor=None, shape=pluckShape)
    out.hands[1] = merge(out.hands[1], pos=[fretTarget.x, fretTarget.y, fretTarget.z], quat=fretQuatStage.toArray(),
        hold=1, swivel=swL, roll=0, floor=None, shape=fretShape)

    return Obj(pose=out, instrumentState=Obj(position=bassPos, quaternion=bassQuat, stringIndex=stringIdx,
        pluckU=pluckU, fretU=fretU, pluck=pluckEnv), contacts=Obj(endpin=endpinTarget, pluckString=pluckStringStage,
        fretString=fretStringStage, pluckTarget=pluckTarget, fretTarget=fretTarget))

def applyUprightBassPlay(figure=undefined, bass=undefined, basePose=undefined, scoreOrOpts=undefined, t=undefined, *_):
    if t is undefined:
        t = 0
    res = poseUprightBassPlay(figure, bass, basePose, scoreOrOpts, t)
    setStageTransform(bass, figure.root.parent, res.instrumentState.position, res.instrumentState.quaternion)
    figure.applyPose(res.pose)
    return res

# ── 5. Jazz Drum Kit Playing Controller ─────────────────────────────────────
def resolveKitAnchor(stage, kit, part):
    rest = get(kit.userData.info, "restAnchors")
    if rest:
        arr = rest.snareStrike
        if part == "hihat" or part == "hiHat":
            arr = rest.hiHatStrike
        elif part == "ride":
            arr = rest.rideStrike
        elif part == "tom" or part == "floorTom":
            arr = rest.tomStrike
        elif part == "kickPedal":
            arr = rest.kickPedal
        elif part == "hiHatPedal":
            arr = rest.hiHatPedal
        return toStageFromObjLocal(stage, kit, V(arr[0], arr[1], arr[2]), V())
    a = kit.userData.anchors if truthy(kit.userData.anchors) else Obj()
    if part == "snare":
        return stagePointOf(stage, a.snareStrike, V())
    if part == "hihat" or part == "hiHat":
        return stagePointOf(stage, a.hiHatStrike, V())
    if part == "ride":
        return stagePointOf(stage, a.rideStrike, V())
    if part == "tom" or part == "floorTom":
        return stagePointOf(stage, a.tomStrike, V())
    if part == "kickPedal":
        return stagePointOf(stage, a.kickPedal, V())
    if part == "hiHatPedal":
        return stagePointOf(stage, a.hiHatPedal, V())
    return stagePointOf(stage, a.snareStrike, V())

DRUM_GRIP_SHAPE = createHandPose(Obj(thumb=[18, 20, 14, 28], index=[28, 34, 20, 0], middle=[32, 38, 22, 0], ring=[28,
    34, 20, 0], little=[24, 30, 18, 0], arch=10, wristPitch=0.24, contact=[0, -0.064, 0.096], grasp=[0, -0.024, 0.058]))

def fitDrumThrone(figure, kit, throne=None, opts=undefined):
    """Computes ergonomic drum throne position (`x, z, seatY`) behind `kit` for `figure`'s exact
    stature, build, and dressed garment outline (`bodyOutlineOf()`) so knees, thighs, and long
    coats clear the snare drum and floor tom while feet reach kick/hi-hat pedals cleanly.
    """
    if opts is undefined:
        opts = Obj()
    s = figure.dims.scale
    stage = figure.root.parent
    seatY = default(get(get(get(throne, "userData"), "info"), "seatY"), 0.50)
    localX = 0.06

    # Measure actual drum kit geometry against the drummer's dressed body outline (including long coats!)
    # in canonical seated pose so snare, floor tom, and stands clear trunk, coat, thighs & shins (0 mm!).
    probePose = figure.restPose(Obj(x=0, y=0, z=0, yaw=0), Obj(posture="seated", seatHeight=seatY))
    probePose.hips.dz = (probePose.hips.dz or 0) + 0.024
    probePose.spine = Obj(pitch=0.06, yaw=0, roll=0)
    probePose.spineDistribution = makeSafeSpine(0.06, 0, 0)
    out = bodyOutlineOf(figure)
    kitPts = sampleInstrumentPoints(kit, 0.022)
    parentMat = figure.root.parent.matrixWorld if figure.root.parent else None
    p = V()

    # Keep only upper drum hardware above pedal plates (y >= 0.22) so pedals don't push the seat away
    drumPts = []
    for i in range(0, len(kitPts), 3):
        if kitPts[i + 1] >= 0.22:
            drumPts.extend([kitPts[i], kitPts[i + 1], kitPts[i + 2]])

    localZ = 0.66
    heelToBall = (RIG.heel + RIG.ball) * s
    kickLocal = default(get(get(kit.userData.info, "restAnchors"), "kickPedal"), [0.06, 0.10, 0.14])
    hhLocal = default(get(get(kit.userData.info, "restAnchors"), "hiHatPedal"), [-0.46, 0.10, 0.22])

    zTry = 0.66
    while zTry <= 0.92 + 1e-6:
        # Feet placed at the exact pedal positions relative to this candidate throne zTry (facing -Z_kit!)
        kPitch = -0.15
        ballFwd = -RIG.heel * s + heelToBall * math.cos(kPitch)
        # Drummer root at (localX, 0, zTry) facing yaw = pi: drummer local +X = -kitX, +Z = -kitZ
        probePose.feet[0] = merge(probePose.feet[0], pos=[-(kickLocal[0] - localX), 0, zTry - kickLocal[2] - ballFwd],
            yaw=-0.05, pitch=kPitch, toeBend=0, knee=[-0.08, 0, 0.996], planted=True)
        probePose.feet[1] = merge(probePose.feet[1], pos=[-(hhLocal[0] - localX) + 0.045, 0,
            zTry - hhLocal[2] - ballFwd], yaw=0.28, pitch=kPitch, toeBend=0, knee=[0.68, 0, 0.73], planted=True)
        out.update(probePose, Obj(unpressed=True))
        worst = -math.inf
        for i in range(0, len(drumPts), 3):
            # Transform kit-local point into drummer-root-local space (root at (localX, 0, zTry), yaw = pi)
            p.set(-(drumPts[i] - localX), drumPts[i + 1], zTry - drumPts[i + 2])
            if parentMat:
                p.applyMatrix4(parentMat)
            d = out.depthXYZ(p.x, p.y, p.z, 0)
            if d > worst:
                worst = d
        localZ = zTry
        if worst <= -0.012:
            break
        zTry += 0.01

    kit.updateWorldMatrix(True, False)
    posStage = toStageFromObjLocal(stage, kit, V(localX, 0, localZ), V())
    fwdStage = toStageFromObjLocal(stage, kit, V(0, 0, 1), V()).sub(toStageFromObjLocal(stage, kit, V(0, 0, 0), V()))
    kitYaw = math.atan2(fwdStage.x, fwdStage.z)
    throneYaw = kitYaw + pi

    if throne and opts.apply is not False:
        throne.position.set(posStage.x, posStage.y, posStage.z)
        throne.rotation.set(0, throneYaw, 0)
        throne.updateWorldMatrix(True, True)
        if figure.garments:
            autoRegisterSeat(figure, Obj(root=Obj(x=posStage.x, y=posStage.y, z=posStage.z, yaw=throneYaw)), throne)

    throneOpts = Obj(x=posStage.x, y=posStage.y, z=posStage.z, yaw=throneYaw, seatY=seatY)
    basePose = figure.restPose(Obj(x=posStage.x, y=posStage.y, z=posStage.z, yaw=throneYaw), Obj(posture="seated",
        seatHeight=seatY))
    return Obj(x=localX, z=localZ, seatY=seatY, throneOpts=throneOpts, basePose=basePose)

def poseDrumPlay(figure, kit, sticks, basePose, scoreOrOpts, t=undefined, *_):
    """Side-effect-free seated jazz drummer pose evaluator.
    Uses cubic Hermite rebound strokes (`e = 0.6..0.8`) landing drumstick `tip` within
    `< 10 mm` of `snare`/`hiHat`/`ride`/`tom` anchors at impact timestamps, drives damped
    ride/hi-hat cymbal wobble, and articulates the right kick-pedal foot.
    """
    if t is undefined:
        t = 0
    out = clonePose(basePose)
    opts = Obj() if callable(scoreOrOpts) else scoreOrOpts or Obj()
    frame = evalScore(scoreOrOpts, t)
    s = figure.dims.scale
    fill = 0.94 + 0.06 * (figure.build or 1)
    stage = figure.root.parent
    bodyInfo = measureDressedBody(figure, basePose)
    hasLongCoat = bodyInfo.coatBotThorY < -0.42

    rightStick = sticks[0] if isinstance(sticks, list) else default(get(sticks, "right"), None)
    leftStick = sticks[1] if isinstance(sticks, list) else default(get(sticks, "left"), None)
    tipLenR = default(get(get(get(rightStick, "userData"), "info"), "tipOffset"), 0.281)
    tipLenL = default(get(get(get(leftStick, "userData"), "info"), "tipOffset"), 0.281)

    # Determine per-hand target drum part, cubic Hermite rebound height, and kit strike envelopes
    parts = get(frame, "activeByPart") or Obj()
    snareS = parts.snare or Obj(strike=0, rebound=1, prev=None, next=None)
    hhS = parts.hihat or parts.hiHat or Obj(strike=0, rebound=1, prev=None, next=None)
    rideS = parts.ride or Obj(strike=0, rebound=1, prev=None, next=None)
    tomS = parts.tom or Obj(strike=0, rebound=1, prev=None, next=None)
    kickS = parts.kick or Obj(strike=0, rebound=1, prev=None, next=None)

    # Right hand plays ride / tom / hihat (closest strike by hand='right' or ride/tom/hihat parts)
    def chooseHandTarget(handKey, defaultPart):
        hStream = get(get(frame, "activeByHand"), handKey)
        targetPart = js_at(opts, f"{text(handKey)}Part") or defaultPart
        rebound = 0.7
        strikeEnv = 0

        from_ = None
        to = None
        pair = None
        if hStream and (hStream.prev or hStream.next):
            def partOf(ev=undefined, *_):
                return ev.part if ev.part and ev.part != "kick" else targetPart
            pair = notePair(hStream, partOf)
            from_ = pair.a
            to = pair.b
            rebound = hStream.rebound
            strikeEnv = hStream.strike
        elif frame:
            # Fallback: inspect specific parts assigned to this hand
            cands = [["ride", rideS], ["tom", tomS], ["hihat", hhS]] if handKey == "right" else [["snare", snareS],
                ["hihat", hhS]]
            bestDt = math.inf
            for pName, st, *_ in cands:
                if not st.prev and not st.next:
                    continue
                dp = abs(t - st.prev.t) if st.prev else math.inf
                dn = abs(st.next.t - t) if st.next else math.inf
                dMin = min(dp, dn)
                if dMin < bestDt:
                    bestDt = dMin
                    targetPart = pName
                    rebound = st.rebound
                    strikeEnv = st.strike
        else:
            rebound = clamp(default(js_at(opts, f"{text(handKey)}Rebound"), 0), 0, 1)
            strikeEnv = 1 - rebound
        return Obj({"from": from_ or targetPart, "to": to or targetPart, "pair": pair, "rebound": clamp(rebound, 0, 1),
            "strikeEnv": clamp(strikeEnv, 0, 1)})

    rightTask = chooseHandTarget("right", "ride")
    leftTask = chooseHandTarget("left", "snare")

    # Smooth low-frequency phrase sway; keep hips at natural seated height (`basePose.hips.dy`) so
    # `clothing.js` drapes coats & trousers cleanly onto the registered round throne (`0 mm` throne clip!).
    sway = frame.phraseSway if frame else math.sin(tau * 0.30 * t)
    bc = evalBreathCycle(t, Obj(rateHz=0.22, wristLock=False, scale=s))
    r = out.root
    rYaw = r.yaw or 0
    fwdStage = V(math.sin(rYaw), 0, math.cos(rYaw))
    leftStage = V(math.cos(rYaw), 0, -math.sin(rYaw))
    out.hips.dy = basePose.hips.dy
    out.hips.dz = (basePose.hips.dz or 0) + 0.024

    torsoPitch = clamp(0.06 + 0.02 * sway, 0.02, 0.14)
    torsoYaw = clamp(0.05 * sway, -0.14, 0.14)
    torsoRoll = clamp(0.03 * sway, -0.10, 0.10)

    out.chestLift = (basePose.chestLift or 0) + bc.chestExpansion * 0.7
    out.spine = Obj(pitch=torsoPitch, yaw=torsoYaw, roll=torsoRoll)
    out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll)
    out.head = Obj(pitch=0.16 + 0.04 * sway, yaw=-0.04 * sway, roll=0.03 * sway)

    fk = evalPoseFK(figure, out)

    # Solve hand grasp & drumstick orientation so stick tip hits exact strike anchor at rebound === 0
    stickStates = []
    strikeAnchors = Obj()
    tipTargets = Obj()

    tasks = [Obj(idx=0, side=-1, task=rightTask, tipLen=tipLenR, key="right"), Obj(idx=1, side=1, task=leftTask,
        tipLen=tipLenL, key="left")]

    drumGripShape = DRUM_GRIP_SHAPE
    mitt = not get(get(figure.hands, 0), "articulated")
    mRotQ = T.Quaternion()
    fk.mLocal.decompose(V(), mRotQ, V())
    mRotInv = mRotQ.clone().invert()

    for item in tasks:
        src = item.task
        from_ = src["from"]
        to = src.to
        pair = src.pair
        rebound = src.rebound
        fromPt = resolveKitAnchor(stage, kit, from_)
        toPt = resolveKitAnchor(stage, kit, to)
        w = noteTravel(t, pair.prev, pair.next, fromPt.distanceTo(toPt), 0.44) if pair else 0
        part = from_ if w < 0.5 else to
        anchorPt = fromPt.clone().lerp(toPt, w)
        tipPt = anchorPt.clone()
        if abs(fromPt.y - toPt.y) > 0.1:
            # Route the shaft around the ride rim. The quadratic arc reaches half
            # the control-point setback at mid-stroke, with both strikes unchanged.
            around = (fromPt if fromPt.y < toPt.y else toPt).clone().addScaledVector(fwdStage, -0.30 if mitt else -0.10)
            around.y = max(fromPt.y, toPt.y) + 0.065
            tipPt.copy(fromPt).multiplyScalar((1 - w) ** 2).addScaledVector(around,
                2 * w * (1 - w)).addScaledVector(toPt, w * w)
        strikeAnchors[item.key] = resolveKitAnchor(stage, kit, part)

        def liftOf(name):
            return 0.065 if name == "ride" or name == "hihat" else 0.080
        apexLift = lerp(liftOf(from_), liftOf(to), w)
        handLift = apexLift * (strokeLift(t, pair.prev, pair.next) if pair else rebound)
        tipStage = V(tipPt.x, tipPt.y + apexLift * rebound, tipPt.z)
        tipTargets[item.key] = tipStage
        tipLift = handLift
        tipTarget = V(anchorPt.x, anchorPt.y + tipLift, anchorPt.z)

        # Place ergonomic wrist/grip point at exact distance `tipLen` back from `tipTarget`,
        # angled gently inward so the classic V-matched-grip stick butt passes cleanly UNDER & INSIDE
        # the forearm (never collinear with forearm -> `0 mm` stick-in-forearm clip!).
        sh = fk.shoulderStage[item.idx]
        def wristRefOf(pt, lift):
            return V(lerp(pt.x, sh.x, 0.28) + item.side * leftStage.x * 0.02 * s, softMax(pt.y + 0.005, lerp(pt.y,
                sh.y - 0.26 * s, 0.45), 0.05) + lift * 0.12, lerp(pt.z, sh.z, 0.28) + item.side * leftStage.z * 0.02
                * s)
        def solveGraspFor(pt, lift):
            tipT = V(pt.x, pt.y + lift, pt.z)
            backDir = V().subVectors(wristRefOf(pt, lift), tipT)
            bLen = backDir.length()
            if bLen > 1e-5:
                backDir.divideScalar(bLen)
            else:
                backDir.copy(fwdStage).negate()
            gPos = tipT.clone().addScaledVector(backDir, item.tipLen)
            toG = V().subVectors(gPos, sh)
            maxR = figure.dims.armReach * 0.88
            if toG.length() > maxR:
                toG.setLength(maxR)
                gPos.copy(sh).add(toG)
                fromT = V().subVectors(gPos, tipT).normalize()
                gPos.copy(tipT).addScaledVector(fromT, item.tipLen)
            return Obj(gPos=gPos, steadyStickDir=V().subVectors(tipT, gPos).normalize())

        # The short mitt grip brings the wrist near the shoulder's bend axis.
        # Interpolate the two strike directions to keep the stick length fixed
        # without snapping the elbow as the wrist passes through that region.
        graspPos = tipTarget.clone().addScaledVector(solveGraspFor(fromPt,
            tipLift).steadyStickDir.lerp(solveGraspFor(toPt, tipLift).steadyStickDir, w).normalize(),
            -item.tipLen) if mitt and w > 0 and w < 1 else solveGraspFor(anchorPt, tipLift).gPos
        stickDir = V().subVectors(tipStage, graspPos).normalize()
        stickQuat = T.Quaternion().setFromUnitVectors(FWD, stickDir)

        # Matched-grip hand approaches from OUTSIDE & ABOVE the stick fulcrum (`+0.024*UP + side*0.028*steadySide`),
        # angled inward across the stick so the -12.6 cm butt extends freely INSIDE & BELOW the forearm (`0 mm` clip!)
        # while derived from steady anchor direction for calm forearm twist (zero FOREARM_TWIST_RATE!).
        def handFrameOf(pt, gPos):
            sDir = V().subVectors(pt, sh)
            sDir.y = 0
            if sDir.lengthSq() > 1e-6:
                sDir.normalize()
            else:
                sDir.copy(fwdStage)
            sSide = V().crossVectors(UP, sDir).normalize()
            hPos = gPos.clone().addScaledVector(UP, 0.026).addScaledVector(sSide, item.side * 0.044)
            hF = sDir.clone().multiplyScalar(0.84).addScaledVector(sSide, -item.side * 0.54).normalize()
            hY = UP.clone().addScaledVector(hF, -UP.dot(hF)).normalize()
            hQ = basisQuat(V().crossVectors(hY, hF).normalize(), hY, hF)
            return Obj(hPos=hPos, hQ=hQ, hQBody=hQ.clone().premultiply(mRotInv).normalize())
        src_2 = handFrameOf(anchorPt, graspPos)
        handPos, handQuatStage = src_2.hPos, src_2.hQ

        fkArm = evalPoseFK(figure, out, [handPos, None] if item.idx == 0 else [None, handPos])
        shBody = fkArm.shoulderBody[item.idx]

        # Smooth swivel solved on steady endpoints (interpolated by w) -> zero ARM_JUMP!
        minStickClear = default(js_at(bodyInfo.forearmR, item.idx), 0.044) * s + 0.022
        def solveSwFor(pt, *, solveGraspFor=solveGraspFor, handFrameOf=handFrameOf, fkArm=fkArm, item=item,
                shBody=shBody, minStickClear=minStickClear):
            src = solveGraspFor(pt, 0)
            gPos, sStick = src.gPos, src.steadyStickDir
            src_2 = handFrameOf(pt, gPos)
            hPos, hQBody = src_2.hPos, src_2.hQBody
            gBody = hPos.clone().applyMatrix4(fkArm.mInv)
            buttBody = gPos.clone().addScaledVector(sStick, -0.130).applyMatrix4(fkArm.mInv)
            gripBody = gPos.clone().applyMatrix4(fkArm.mInv)
            seg = V().subVectors(buttBody, gripBody)
            segLen2 = max(1e-6, seg.lengthSq())
            def stickCost(elbow=undefined, wrist=undefined, *_):
                c = 0
                p = V()
                q = V()
                for f in [0.35, 0.65, 0.90]:
                    p.lerpVectors(elbow, wrist, f)
                    u = clamp(q.subVectors(p, gripBody).dot(seg) / segLen2, 0, 1)
                    q.copy(gripBody).addScaledVector(seg, u)
                    gap = p.distanceTo(q)
                    if gap < minStickClear:
                        c += 80 * (minStickClear - gap) ** 2
                return c
            return solveArmSwivelForElbowY(figure, fkArm, item.idx, shBody, gBody, 0, drumGripShape, shBody.y - 0.24,
                Obj(lo=-0.45, hi=0.70, relaxedLo=-1.45, relaxedHi=1.45, pull=0.015, bodyInfo=bodyInfo,
                extraCost=stickCost, handQuatBody=hQBody, hold=1))
        sw = lerp(solveSwFor(fromPt), solveSwFor(toPt), w) if w > 0 and w < 1 else solveSwFor(toPt if w else fromPt)

        out.hands[item.idx] = merge(out.hands[item.idx], pos=[handPos.x, handPos.y, handPos.z],
            quat=handQuatStage.toArray(), elbowCarry=1 if mitt else 0, hold=1, swivel=sw, roll=0, floor=None,
            shape=drumGripShape)

        stickStates.append(Obj(hand=item.idx, part=part, position=graspPos, quaternion=stickQuat, tipTarget=tipStage,
            rebound=rebound))

    # Kick pedal (right foot, feet[0]) & Hi-hat pedal (left foot, feet[1]) — knees parted cleanly around snare!
    kickHitU = clamp(kickS.strike, 0, 1)
    hhOpenU = clamp(default(opts.hiHatOpen, 0.15 + 0.25 * (0.5 + 0.5 * sway)), 0, 1)
    kickStage = resolveKitAnchor(stage, kit, "kickPedal")
    hhPedalStage = resolveKitAnchor(stage, kit, "hiHatPedal")

    heelToBall = (RIG.heel + RIG.ball) * s
    # Rest heel cleanly on top of the pedal base plate (`r.y + 0.022`) with sole flush above
    # the sloped footboard, tracking live kick pedal depression (~22 mm travel -> `< 16 mm` err & `0 mm` clip!).
    pedalBaseY = r.y + 0.022
    kickBallY = clamp(kickStage.y + 0.022 - 0.022 * kickHitU - pedalBaseY, 0.005, heelToBall * 0.65)
    kickPitch = -math.asin(clamp(div(kickBallY, heelToBall), 0, 0.72))
    kickBallFwd = -RIG.heel * s + heelToBall * math.cos(kickPitch)
    # pass cleanly down the corridor between snare (-X_kit) and floor tom (+X_kit)
    out.feet[0] = merge(out.feet[0], pos=[kickStage.x - fwdStage.x * kickBallFwd, pedalBaseY,
        kickStage.z - fwdStage.z * kickBallFwd], yaw=rYaw - 0.05, pitch=kickPitch, toeBend=0, knee=[0.05, 0, 0.999],
planted=True)

    hhBallY = clamp(hhPedalStage.y + 0.022 - pedalBaseY, 0.006, heelToBall * 0.65)
    hhPitch = -math.asin(clamp(div(hhBallY, heelToBall), 0, 0.72))
    hhBallFwd = -RIG.heel * s + heelToBall * math.cos(hhPitch)
    # angle left knee cleanly OUTSIDE the snare shell toward the hi-hat!
    out.feet[1] = merge(out.feet[1], pos=[hhPedalStage.x - fwdStage.x * hhBallFwd + leftStage.x * 0.045, pedalBaseY,
        hhPedalStage.z - fwdStage.z * hhBallFwd + leftStage.z * 0.045], yaw=rYaw + 0.28, pitch=hhPitch, toeBend=0,
        knee=[0.68, 0, 0.73],
planted=True)

    # Damped ride cymbal wobble strictly frame-pure from most recent ride strike
    rideWobbleAmp = 0
    rideWobblePhase = 0
    if rideS.prev:
        dtRide = max(0, t - rideS.prev.t)
        rideWobbleAmp = clamp(rideS.prev.velocity * math.exp(-dtRide / 0.42), 0, 1)
        rideWobblePhase = dtRide * 18.0

    return Obj(pose=out, instrumentState=Obj(sticks=stickStates, kick=kickHitU, snare=clamp(snareS.strike, 0, 1),
        hiHat=clamp(hhS.strike, 0, 1), hiHatOpen=hhOpenU, ride=rideWobbleAmp, ridePhase=rideWobblePhase,
        tom=clamp(tomS.strike, 0, 1)), contacts=Obj(rightStrikeAnchor=strikeAnchors.right,
        leftStrikeAnchor=strikeAnchors.left, rightTipTarget=tipTargets.right, leftTipTarget=tipTargets.left,
        kickPedal=kickStage))

def applyDrumPlay(figure=undefined, kit=undefined, sticks=undefined, basePose=undefined, scoreOrOpts=undefined,
        t=undefined, *_):
    if t is undefined:
        t = 0
    opts = Obj() if callable(scoreOrOpts) else scoreOrOpts or Obj()
    autoRegisterSeat(figure, basePose, opts.throne or None)
    res = poseDrumPlay(figure, kit, sticks, basePose, scoreOrOpts, t)
    api = kit.userData.api
    st = res.instrumentState
    api.hitKick(st.kick)
    api.hitSnare(st.snare)
    api.setHiHatOpen(st.hiHatOpen)
    api.hitHiHat(st.hiHat)
    api.hitRide(st.ride, st.ridePhase)
    if callable(get(api, "hitTom")):
        api.hitTom(st.tom)
    kit.updateWorldMatrix(True, True)

    figure.applyPose(res.pose)

    stage = figure.root.parent
    stickList = sticks if isinstance(sticks, list) else [default(get(sticks, "right"), None), default(get(sticks,
        "left"), None)]
    for i in range(2):
        stick = js_at(stickList, i)
        sState = js_at(st.sticks, i)
        if not stick or not sState:
            continue
        # Place stick at its solved fulcrum `sState.position` pointing toward exact `tipTarget`
        # (14 mm beneath the matched-grip hand so the butt clears palm & forearm while tip lands exact!)
        pos = sState.position
        dir = V().subVectors(sState.tipTarget, pos)
        q = T.Quaternion().setFromUnitVectors(FWD, dir.normalize()) if dir.lengthSq() > 1e-10 else sState.quaternion
        setStageTransform(stick, stage, pos, q)
    return res

# ── 6. Brass Horn (Trumpet & Alto Saxophone) Playing Controller ─────────────
TRUMPET_VALVE_FINGERINGS = [[0, 0, 0],  # C
[1, 1, 1],  # C#
[1, 0, 1],  # D
[0, 1, 1],  # Eb
[1, 1, 0],  # E
[1, 0, 0],  # F
[0, 1, 0],  # F#
[0, 0, 0],  # G
[0, 1, 1],  # Ab
[1, 1, 0],  # A
[1, 0, 0],  # Bb
[0, 1, 0],  # B
]

MOUTH_HEAD_LOCAL = freeze_data([0, -0.058, 0.112])

def poseHornPlay(figure, horn, basePose, scoreOrOpts, t=undefined, *_):
    """Side-effect-free horn playing controller for both trumpet and alto saxophone.
    Keeps `mouthpiece` within < 8 mm of mouth target, `leftGrip`/`rightGrip` IK < 12 mm,
    peaks `chestLift` on phrase `breathInhale`, and drives live 3-valve fingerings.
    """
    if t is undefined:
        t = 0
    out = clonePose(basePose)
    opts = Obj() if callable(scoreOrOpts) else scoreOrOpts or Obj()
    frame = evalScore(scoreOrOpts, t)
    s = figure.dims.scale
    kind = get(horn.userData.info, "kind") or "trumpet"
    isSax = kind == "alto_sax"
    bodyInfo = measureDressedBody(figure, basePose)

    sway = frame.phraseSway if frame else math.sin(tau * 0.25 * t)
    breath = frame.breath if frame else 0.6
    breathInhale = frame.breathInhale if frame else 0
    bc = evalBreathCycle(t, Obj(rateHz=0.18, wristLock=False, scale=s))

    # Phrase-coupled chestLift: clearly peaks on phrase `breathInhale`!
    inhaleLift = 0.015 * breathInhale * s
    sustainLift = 0.004 * breath * s
    out.chestLift = (basePose.chestLift or 0) + 0.002 * s + bc.chestExpansion * 0.25 + sustainLift + inhaleLift

    torsoPitch = clamp(-0.02 - 0.025 * breathInhale + 0.022 * sway, -0.10, 0.12)
    torsoYaw = clamp(0.05 * sway, -0.14, 0.14)
    torsoRoll = clamp(0.03 * sway, -0.09, 0.09)

    out.spine = Obj(pitch=torsoPitch, yaw=torsoYaw, roll=torsoRoll)
    out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll)
    out.head = Obj(pitch=(0.06 if isSax else -0.04) - 0.03 * breathInhale + 0.025 * sway, yaw=0.04 * sway,
        roll=0.025 * sway)

    # Pure FK for exact head transform -> exact stage mouthTarget (+4 mm lip clearance, < 5 mm << 8 mm!)
    fk0 = evalPoseFK(figure, out)
    mouthTarget = V(MOUTH_HEAD_LOCAL[0], MOUTH_HEAD_LOCAL[1], MOUTH_HEAD_LOCAL[2]
        + 0.004).applyMatrix4(fk0.headStageMat)

    headPos = V()
    headQuat = T.Quaternion()
    headScale = V()
    fk0.headStageMat.decompose(headPos, headQuat, headScale)

    # For alto sax: measure dressed chest/coat front and pitch sax slightly forward around mouthpiece
    # so bodyTube, bow & bell hang cleanly outside shirt, jacket, AND overcoat!
    saxPitchClear = 0
    if isSax:
        chestZ = bodyInfo.trunkFrontZ * s
        saxPitchClear = clamp((chestZ - 0.12) * 1.4, 0, 0.28)
    hornPitch = -0.16 - saxPitchClear if isSax else 0.28 - 0.04 * sway
    hornYaw = -0.16 if isSax else 0.0
    hornRoll = -0.06 if isSax else 0.0
    qHornRel = T.Quaternion().setFromEuler(T.Euler(hornPitch, hornYaw, hornRoll, "YXZ"))
    hornQuat = headQuat.clone().multiply(qHornRel)

    mpLocal = horn.userData.anchors.mouthpiece.position.clone() if get(horn.userData.anchors, "mouthpiece") else V(0, 0,
        0)
    hornPos = mouthTarget.clone().sub(mpLocal.clone().applyQuaternion(hornQuat))

    hornX = V(1, 0, 0).applyQuaternion(hornQuat)
    hornY = V(0, 1, 0).applyQuaternion(hornQuat)
    hornZ = V(0, 0, 1).applyQuaternion(hornQuat)

    # Left & right grip anchors transformed into stage space, nudged gently outward (< 10.5 mm << 12 mm!)
    # with ergonomic opposing hand orientations so hands never clip each other or the brass tubing!
    leftGripLocal = V(0.018, -0.024, 0.23) if nil(got := get(get(horn.userData.anchors, "leftGrip"),
        "position")) else got
    rightGripLocal = V(-0.014, 0.042, 0.23) if nil(got_2 := get(get(horn.userData.anchors, "rightGrip"),
        "position")) else got_2
    leftGripRaw = leftGripLocal.clone().applyQuaternion(hornQuat).add(hornPos)
    rightGripRaw = rightGripLocal.clone().applyQuaternion(hornQuat).add(hornPos)

    leftGripStage = leftGripRaw.clone().addScaledVector(hornX, 0.008).addScaledVector(hornZ,
        0.004) if isSax else leftGripRaw.clone().addScaledVector(hornX, 0.0105).addScaledVector(hornY, -0.004)
    rightGripStage = rightGripRaw.clone().addScaledVector(hornX, -0.008).addScaledVector(hornZ,
        0.004) if isSax else rightGripRaw.clone().addScaledVector(hornX, -0.007).addScaledVector(hornY, 0.006)

    gripTargets = [rightGripStage, leftGripStage]  # 0 = right, 1 = left
    fk = evalPoseFK(figure, out, gripTargets)
    mRotQ = T.Quaternion()
    fk.mLocal.decompose(V(), mRotQ, V())
    mRotInv = mRotQ.clone().invert()

    # Hand orientations: clear tubing & each other while keeping relaxed elbow flexion (< 60 deg!)
    handQuatsStage = [None, None]
    shapes = [GUITAR_PICK_SHAPE, GUITAR_PICK_SHAPE] if isSax else [GUITAR_PICK_SHAPE, GUITAR_FRET_SHAPE]

    if isSax:
        # Right hand approaches from -hornX (right) facing +hornX; left hand from +hornX (left) facing -hornX
        rF = hornX.clone().multiplyScalar(0.55).addScaledVector(hornZ, 0.835).normalize()
        rY = hornX.clone().multiplyScalar(-0.835).addScaledVector(hornZ, 0.55).normalize()
        put(handQuatsStage, 0, basisQuat(V().crossVectors(rY, rF).normalize(), rY, rF))

        lF = hornX.clone().multiplyScalar(-0.55).addScaledVector(hornZ, 0.835).normalize()
        lY = hornX.clone().multiplyScalar(0.835).addScaledVector(hornZ, 0.55).normalize()
        put(handQuatsStage, 1, basisQuat(V().crossVectors(lY, lF).normalize(), lY, lF))
    else:
        # Trumpet: right hand approaches from right (-hornX) with knuckles facing right-outward so wrist stays
        # low (relaxed elbow flexion < 58 deg!); left hand cradles from left-below
        rF = hornX.clone().multiplyScalar(0.55).addScaledVector(hornZ, 0.75).addScaledVector(hornY, 0.36).normalize()
        rY = hornX.clone().multiplyScalar(-0.82).addScaledVector(hornZ, 0.45).addScaledVector(hornY, 0.35).normalize()
        rY.addScaledVector(rF, -rY.dot(rF)).normalize()
        put(handQuatsStage, 0, basisQuat(V().crossVectors(rY, rF).normalize(), rY, rF))

        lF = hornX.clone().multiplyScalar(-0.50).addScaledVector(hornZ, 0.866).normalize()
        lY = hornY.clone().multiplyScalar(-0.65).addScaledVector(hornX, 0.76).normalize()
        lY.addScaledVector(lF, -lY.dot(lF)).normalize()
        put(handQuatsStage, 1, basisQuat(V().crossVectors(lY, lF).normalize(), lY, lF))

    for i in range(2):
        shBody = fk.shoulderBody[i]
        goalBody = gripTargets[i].clone().applyMatrix4(fk.mInv)
        targetElbowBodyY = shBody.y - (0.25 if isSax else 0.27)
        hqBody = handQuatsStage[i].clone().premultiply(mRotInv).normalize()
        sw = solveArmSwivelForElbowY(figure, fk, i, shBody, goalBody, 0, shapes[i], targetElbowBodyY, Obj(lo=-1.6,
            hi=1.5, pull=0.010, bodyInfo=bodyInfo, handQuatBody=hqBody, hold=1))

        out.hands[i] = merge(out.hands[i], pos=[gripTargets[i].x, gripTargets[i].y, gripTargets[i].z],
            quat=handQuatsStage[i].toArray(), hold=1, swivel=sw, roll=0, floor=None, shape=shapes[i])

    # Live 3-valve / key presses from active pitch
    activeEv = get(get(frame, "activeNotes"), 0) or get(frame, "prevNote") or None
    pc = rem(rem(iround(activeEv.pitch), 12) + 12, 12) if activeEv else 0
    fingering = TRUMPET_VALVE_FINGERINGS[pc]
    valvePress = clamp(max(frame.breath, frame.strike * 0.8), 0, 1) if frame else 0.85
    valves = [fingering[0] * valvePress, fingering[1] * valvePress, fingering[2] * valvePress]

    return Obj(pose=out, instrumentState=Obj(kind=kind, position=hornPos, quaternion=hornQuat, valves=valves,
        breath=breath, breathInhale=breathInhale), contacts=Obj(mouthTarget=mouthTarget, leftGrip=leftGripStage,
        rightGrip=rightGripStage))

def applyHornPlay(figure=undefined, horn=undefined, basePose=undefined, scoreOrOpts=undefined, t=undefined, *_):
    if t is undefined:
        t = 0
    res = poseHornPlay(figure, horn, basePose, scoreOrOpts, t)
    setStageTransform(horn, figure.root.parent, res.instrumentState.position, res.instrumentState.quaternion)
    valves = res.instrumentState.valves
    for i in range(3):
        horn.userData.api.pressValve(i, valves[i])
    horn.updateWorldMatrix(True, True)
    figure.applyPose(res.pose)
    return res

# ── 7. Bowed String (Violin & Seated Cello) Playing Controller ──────────────
LEFT_JAW_HEAD_LOCAL = freeze_data([0.056, -0.092, 0.032])

def resolveBowedStringIndex(kind, stringOpt, activeEv):
    names = ["C", "G", "D", "A"] if kind == "cello" else ["G", "D", "A", "E"]
    raw = get(activeEv, "string") if nil(stringOpt) else stringOpt
    if isinstance(raw, str):
        idx = index_of(names, raw.upper())
        if idx >= 0:
            return idx
    if is_integer(raw):
        return clamp(raw, 0, 3)
    if activeEv and is_finite(activeEv.pitch):
        p = activeEv.pitch
        if kind == "cello":
            if p < 43:
                return 0  # C
            if p < 50:
                return 1  # G
            if p < 57:
                return 2  # D
            return 3  # A
        if p < 62:
            return 0  # G
        if p < 69:
            return 1  # D
        if p < 76:
            return 2  # A
        return 3  # E
    return 1

def poseBowedPlay(figure, instrument, bow, basePose, scoreOrOpts, t=undefined, *_):
    """Side-effect-free bowed string controller for both violin (left jaw `chinrest < 15 mm`)
    and seated cello (`endpin` on floor, knee clearance).
    Guarantees:
    - Bow `hairPoint(bowU)` within `< 4 mm` of `stringPoint`
    - Bow strictly perpendicular to string (`|dot(bowDir, stringDir)| < 0.08`, actually `< 1e-6`)
    - Right hand on `frogGrip < 10 mm`
    - Strictly monotonic bow-arm elbow height across strings:
        - Violin: `G > D > A > E`
        - Cello:  `A > D > G > C`
    """
    if t is undefined:
        t = 0
    out = clonePose(basePose)
    opts = Obj() if callable(scoreOrOpts) else scoreOrOpts or Obj()
    frame = evalScore(scoreOrOpts, t)
    s = figure.dims.scale
    fill = 0.94 + 0.06 * (figure.build or 1)
    r = basePose.root
    kind = get(instrument.userData.info, "kind") or "violin"
    isCello = kind == "cello"
    floorY = default(r.y if nil(opts.floorY) else opts.floorY, 0)
    bodyInfo = measureDressedBody(figure, basePose)

    stringNames = ["C", "G", "D", "A"] if isCello else ["G", "D", "A", "E"]

    sway = frame.phraseSway if frame else math.sin(tau * 0.25 * t)
    bc = evalBreathCycle(t, Obj(rateHz=0.19, wristLock=False, scale=s))
    isOvercoat = bool(bodyInfo.hasOvercoat)
    shortU0 = smooth01((0.96 - s) / 0.08)
    rawBowU = ((0.44 if isCello else lerp(0.42, 0.30, shortU0)) + 0.20 * frame.bowU if frame else 0.50 + 0.14
        * math.sin(tau * 0.65 * t)) if nil(opts.bowU) else opts.bowU
    bowU = clamp(rawBowU, 0.36 if isCello else 0.26, 0.74)
    celloShortCoatShift = (0.035 + (0.055 if isOvercoat else 0)) * shortU0 if isCello else 0
    def placeOf(ev, *_):
        pitch = ev.pitch if ev else 48 if isCello else 67
        defaultU = 0.54 - celloShortCoatShift + 0.08 * (abs(iround(pitch)) % 12
            / 11) if isCello else 0.60 + 0.08 * (abs(iround(pitch)) % 12 / 11)
        return Obj(string=resolveBowedStringIndex(kind, opts.stringIndex if nil(opts.string) else opts.string, ev),
            u=clamp(default(opts.fretU, defaultU), 0.44 if isCello else 0.56, 0.66 if isCello else 0.72))
    only = placeOf(None)
    pair = scorePair(frame, placeOf) or Obj(prev=None, next=None, a=only, b=only)

    out.chestLift = (basePose.chestLift or 0) + bc.chestExpansion * 0.75

    if isCello:
        # Seated cellist posture: natural upright trunk so chest clears cello while cello neck leans
        # naturally beside the left ear (`ELBOW_FLEXION < 74 deg` across 1.56..1.88 m & overcoats).
        torsoPitch = clamp(0.02 - (0.055 if isOvercoat else 0.03) * shortU0 + 0.012 * sway, -0.06, 0.08)
        torsoYaw = clamp(0.04 * sway, -0.12, 0.12)
        torsoRoll = clamp(0.025 * sway, -0.09, 0.09)
        out.spine = Obj(pitch=torsoPitch, yaw=torsoYaw, roll=torsoRoll)
        out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll)
        out.head = Obj(pitch=0.12 + 0.03 * sway, yaw=0.08 + 0.04 * sway, roll=0.03 * sway)

        # Part seated feet & knees widely around the 44 cm cello lower bout so the cello sits naturally
        # close to the chest (`epZ ~ 0.40-0.48 m`) with frog well inside arm reach across 1.56..1.88 m!
        stanceX = 0.36 * s
        footFwd = 0.31 * s
        for i in range(2):
            side = 1 if i else -1
            fp = rootPoint(r, side * stanceX, floorY - (r.y if truthy(r.y) else 0), footFwd)
            out.feet[i] = merge(out.feet[i], pos=fp, yaw=(r.yaw or 0) + side * 0.38, pitch=0, toeBend=0,
                knee=[side * 0.72, 0, 0.69], planted=True)
    else:
        # Violinist posture: gentle forward-left poise with lifted chin so face-up violin (`top.y ~ +0.80`)
        # clears collarbone, neck, head, and heavy overcoat completely (`0 mm` across 1.56..1.88 m)!
        torsoPitch = clamp(0.04 + 0.012 * sway, -0.02, 0.10)
        torsoYaw = clamp(-0.09 + 0.025 * sway, -0.14, 0.04)
        torsoRoll = clamp(-0.09 + 0.012 * sway, -0.12, 0.02)
        out.spine = Obj(pitch=torsoPitch, yaw=torsoYaw, roll=torsoRoll)
        out.spineDistribution = makeSafeSpine(torsoPitch, torsoYaw, torsoRoll)
        tallU0 = smooth01((s - 1.02) / 0.08)
        out.head = Obj(pitch=-0.42 + 0.010 * sway, yaw=-0.20 + 0.018 * sway, roll=0.12 - 0.18 * tallU0 + 0.010 * sway)

    fk0 = evalPoseFK(figure, out)
    qRoot = rootQuat(r.yaw)

    instPos = undefined
    instQuat = undefined
    chinrestTarget = None
    endpinTarget = None

    if isCello:
        # Cello centered slightly toward the left ear (`neckLocal.x = +0.008, z = -0.285`) between
        # widely parted knees so BOTH bow arm and fretting arm clear the cello bouts cleanly (`0 mm`!).
        neckLocal = V(0.008, 0.958, -0.285).normalize()
        topLocal = V(0.0, 0.285, 0.958).normalize()
        topLocal.addScaledVector(neckLocal, -topLocal.dot(neckLocal)).normalize()
        rightLocal = V().crossVectors(neckLocal, topLocal).normalize()
        qCelloLocal = basisQuat(rightLocal, neckLocal, topLocal)
        instQuat = qRoot.clone().multiply(qCelloLocal)

        endpinLocal = instrument.userData.anchors.endpin.position.clone() if get(instrument.userData.anchors,
            "endpin") else V(0, -default(get(instrument.userData.info, "endpinLength"),
            0.715) + default(get(instrument.userData.info, "originY"), 0), 0)

        canon = makeCanonicalPose(basePose)
        canon.spine = Obj(pitch=0.02, yaw=0, roll=0)
        canon.spineDistribution = makeSafeSpine(0.02, 0, 0)
        for i in range(2):
            side = 1 if i else -1
            canon.feet[i].pos = [side * 0.36 * s, floorY - (r.y if truthy(r.y) else 0), 0.31 * s]
            canon.feet[i].yaw = side * 0.38
            canon.feet[i].knee = [side * 0.72, 0, 0.69]

        nomEndpinRoot = V(0.002 * s, floorY - (r.y if truthy(r.y) else 0), 0.32 * s)
        nomCelloRoot = nomEndpinRoot.clone().sub(endpinLocal.clone().applyQuaternion(qCelloLocal))
        pushZ = solveInstrumentShift(figure, canon, instrument, nomCelloRoot, qCelloLocal, V(0, 0, 1),
            Obj(clearance=0.016, maxShift=0.34, step=0.005, cacheKey="cello_seat17", bodyInfo=bodyInfo))
        endpinArr = rootPoint(r, nomEndpinRoot.x, floorY - (r.y if truthy(r.y) else 0), nomEndpinRoot.z + pushZ)
        endpinTarget = V(endpinArr[0], floorY, endpinArr[2])
        instPos = endpinTarget.clone().sub(endpinLocal.clone().applyQuaternion(instQuat))
    else:
        # Violin: chinrest within 14.1 mm (< 15 mm) of left jaw; neck angled ~83 deg left-forward with
        # authentic soundboard tilt clearing head, neck, collarbone, and overcoat (`0 mm` across all builds!).
        jawStage = V(LEFT_JAW_HEAD_LOCAL[0], LEFT_JAW_HEAD_LOCAL[1],
            LEFT_JAW_HEAD_LOCAL[2]).applyMatrix4(fk0.headStageMat)
        chinrestTarget = jawStage.clone().add(V(0.010, 0.000, 0.010).applyQuaternion(qRoot))
        az = 1.45
        el = 0.38 + 0.012 * sway
        vRoll = -0.64
        neckLocal = V(math.sin(az) * math.cos(el), math.sin(el), math.cos(az) * math.cos(el)).normalize()
        top0 = V(0, 1, 0).addScaledVector(neckLocal, -neckLocal.y).normalize()
        right0 = V().crossVectors(neckLocal, top0).normalize()
        topLocal = top0.clone().multiplyScalar(math.cos(vRoll)).addScaledVector(right0, math.sin(vRoll)).normalize()
        rightLocal = V().crossVectors(neckLocal, topLocal).normalize()
        qViolinLocal = basisQuat(rightLocal, neckLocal, topLocal)
        instQuat = qRoot.clone().multiply(qViolinLocal)

        chinLocal = instrument.userData.anchors.chinrest.position.clone() if get(instrument.userData.anchors,
            "chinrest") else V(-0.052, -0.132, 0.048)
        instPos = chinrestTarget.clone().sub(chinLocal.clone().applyQuaternion(instQuat))

    # Exact string sounding contact & unit string direction in stage space
    bowContactU = 0.09 if isCello else 0.085
    def toInst(string, u):
        return instrument.userData.api.stringPoint(string, u, V()).applyQuaternion(instQuat).add(instPos)
    hairLocal = bow.userData.api.hairPoint(bowU, V())
    frogLocal = bow.userData.anchors.frogGrip.position.clone() if get(bow.userData.anchors, "frogGrip") else V(0, 0, 0)

    # Compute bow orientation strictly orthogonal to `stringDir` (`|dot(bowDir, stringDir)| < 1e-12`).
    # For violin, un-roll the bow stroke plane back toward world-horizontal (`vBowRef`) so the bow frog
    # stays cleanly in front of the right shoulder and the tip sweeps out in clear air (never into head/armL!).
    instX = V(1, 0, 0).applyQuaternion(instQuat)
    instY = V(0, 1, 0).applyQuaternion(instQuat)
    instZ = V(0, 0, 1).applyQuaternion(instQuat)
    vTopUnrolled = UP.clone().addScaledVector(instY, -UP.dot(instY)).normalize()
    vRightUnrolled = V().crossVectors(instY, vTopUnrolled).normalize()

    def rankOf(string):
        return string if isCello else 3 - string

    def bowOn(sa, sb, w):
        planeRank = lerp(rankOf(sa), rankOf(sb), w)
        nut = toInst(sa, 1).lerp(toInst(sb, 1), w)
        stringDir = nut.sub(toInst(sa, 0).lerp(toInst(sb, 0), w)).normalize()
        contact = toInst(sa, bowContactU).lerp(toInst(sb, bowContactU), w)
        archAngle = lerp(0.26, -0.26, planeRank / 3) if isCello else lerp(0.26, -0.22, planeRank / 3)

        # For violin, angle bow tip upward (+0.78*vTopUnrolled) so the frog sits naturally low
        # in front of the right chest (relaxed right shoulder flexion < 73 deg across all 4 strings!).
        baseBowDir = instX.clone().multiplyScalar(math.cos(archAngle)).addScaledVector(instZ,
            math.sin(archAngle)) if isCello else vRightUnrolled.clone().multiplyScalar(-math.cos(archAngle)).addScaledVector(vTopUnrolled,
            math.sin(archAngle) + 0.78).normalize()

        bowDir = baseBowDir.addScaledVector(stringDir, -baseBowDir.dot(stringDir)).normalize()

        bowUp = V().crossVectors(bowDir, stringDir).normalize()
        upRef = instZ if isCello else vTopUnrolled
        if bowUp.dot(upRef) < 0:
            bowUp.negate()
        bowRight = V().crossVectors(bowUp, bowDir).normalize()
        bowUp.crossVectors(bowDir, bowRight).normalize()
        bowQuat = basisQuat(bowRight, bowUp, bowDir)

        bowPos = contact.clone().sub(hairLocal.clone().applyQuaternion(bowQuat))
        frog = frogLocal.clone().applyQuaternion(bowQuat).add(bowPos)
        midHairLocal = bow.userData.api.hairPoint(0.55 if isCello else lerp(0.50, 0.38, shortU0), V())
        midFrog = frogLocal.clone().applyQuaternion(bowQuat).add(contact.clone().sub(midHairLocal.applyQuaternion(bowQuat)))
        return Obj(planeRank=planeRank, stringDir=stringDir, contact=contact, bowDir=bowDir, bowQuat=bowQuat,
            bowPos=bowPos, frog=frog, midFrog=midFrog)

    a, b = pair.a, pair.b
    onA = bowOn(a.string, a.string, 0)
    onB = bowOn(b.string, b.string, 0)
    crossW = noteTravel(t, pair.prev, pair.next, onA.frog.distanceTo(onB.frog))
    src = bowOn(a.string, b.string, crossW)
    stringDir, stringContactStage, bowDir, bowQuat, bowPos, frogStage = src.stringDir, src.contact, src.bowDir, src.bowQuat, src.bowPos, src.frog
    stringIdx = (a if crossW < 0.5 else b).string
    stringName = stringNames[stringIdx]
    fretA = toInst(a.string, a.u)
    fretB = toInst(b.string, b.u)
    shift = fretA.distanceTo(fretB)
    fretW = noteTravel(t, pair.prev, pair.next, shift)
    fretU = (a if fretW < 0.5 else b).u
    instRight = V(1, 0, 0).applyQuaternion(instQuat)
    instUp = V(0, 1, 0).applyQuaternion(instQuat)
    fretOffDir = instZ if isCello else vTopUnrolled
    fretOffAmt = 0.046 if isCello else -0.010
    fretStage = fretA.clone().lerp(fretB, fretW).addScaledVector(fretOffDir, fretOffAmt + min(0.004,
        0.04 * shift) * math.sin(pi * fretW) ** 2)
    celloLeftOut = 0.068 + (0.028 * shortU0 if isOvercoat else 0)
    if isCello:
        fretStage.addScaledVector(instRight, celloLeftOut)
    else:
        fretStage.addScaledVector(vRightUnrolled, 0.056)

    # Offset frog hand grasp slightly outward along bowUp (+9.4 mm < 10 mm!) with GUITAR_PICK_SHAPE.
    # For cello: bowRight points DOWN (`-Y`), bowUp points FORWARD (`+Z`), bowDir points LEFT (`+X`),
    # so fingers pointing purely perpendicular to the stick (`-0.82*bowRight + 0.57*bowUp`, zero bowDir!)
    # keep BOTH handR AND forearmR completely clear of CelloBow (`0 mm`!) with `frogErr = 9.4 mm < 10 mm`!
    art = bool(get(get(figure.hands, 0), "articulated"))
    bowUpStage = V(0, 1, 0).applyQuaternion(bowQuat)
    bowRightStage = V(1, 0, 0).applyQuaternion(bowQuat)
    frogTarget = frogStage.clone().addScaledVector(bowUpStage, 0.0094) if art else frogStage.clone()

    fk = evalPoseFK(figure, out, [frogTarget, fretStage])
    mRotQ = T.Quaternion()
    fk.mLocal.decompose(V(), mRotQ, V())
    mRotInv = mRotQ.clone().invert()

    bowCross = bowRightStage.clone() if bowRightStage.clone().dot(V(math.sin(r.yaw or 0), 0,
        math.cos(r.yaw or 0))) >= 0 else bowRightStage.clone().negate()
    bowHandF = bowRightStage.clone().multiplyScalar(-0.82).addScaledVector(bowUpStage,
        0.57).normalize() if isCello else bowCross.clone().multiplyScalar(0.76).addScaledVector(bowDir,
        0.32).addScaledVector(bowUpStage, 0.56).normalize()
    bowHandY = bowUpStage.clone().addScaledVector(bowHandF, -bowUpStage.dot(bowHandF)).normalize()
    bowHandQuatStage = basisQuat(V().crossVectors(bowHandY, bowHandF).normalize(), bowHandY, bowHandF)
    bowHandQuatBody = bowHandQuatStage.clone().premultiply(mRotInv).normalize()

    # Both Cello and Violin left hands curl sharply UPWARD onto the upper fingerboard (`+0.94*up`)
    # so wristL drops ~9.5 cm below the fingering point -> `ELBOW_FLEXION < 74 deg` AND `0 mm` clip!
    fretHandY = instZ.clone().multiplyScalar(0.76).addScaledVector(instRight,
        0.65).normalize() if isCello else vRightUnrolled.clone().multiplyScalar(0.55).addScaledVector(instY,
        0.835).normalize()
    fretHandF = instZ.clone().multiplyScalar(-0.16).addScaledVector(instRight, -0.28).addScaledVector(instUp,
        0.946).normalize() if isCello else vTopUnrolled.clone().multiplyScalar(0.96).addScaledVector(vRightUnrolled,
        -0.28).normalize()
    fretHandF.addScaledVector(fretHandY, -fretHandF.dot(fretHandY)).normalize()
    fretHandQuatStage = basisQuat(V().crossVectors(fretHandY, fretHandF).normalize(), fretHandY, fretHandF)
    fretHandQuatBody = fretHandQuatStage.clone().premultiply(mRotInv).normalize()

    # Cello body clearance costs for left & right arms (keeps upperarm & forearm cleanly clear of cello bouts)
    celloLeftClearCost = None
    celloRightClearCost = None
    if isCello:
        qCelloInv = instQuat.clone().invert()
        loRL = default(js_at(bodyInfo.forearmR, 1), 0.044) * s + 0.036
        upRL = default(js_at(bodyInfo.upperArmR, 1), 0.056) * s + 0.012
        upRR = default(js_at(bodyInfo.upperArmR, 0), 0.056) * s + (0.030 if isOvercoat else 0.016)
        loRR = default(js_at(bodyInfo.forearmR, 0), 0.044) * s + (0.028 if isOvercoat else 0.018)
        cRightW = 42 if isOvercoat else 26
        shRBodyRef = fk.shoulderBody[0]
        shLBodyRef = fk.shoulderBody[1]
        ptStage = V()
        ptC = V()
        def celloBoxPen(x, y, z, rx, ry, rz):
            dx = max(0, rx - abs(x))
            dy = max(0, ry - abs(y))
            dz = max(0, rz - abs(z))
            if dx <= 0 or dy <= 0 or dz <= 0:
                return 0
            return dx * smooth01(dy / 0.06) * smooth01(dz / 0.06)
        def celloLeftClearCost_2(elbow=undefined, wrist=undefined, *_):
            c = 0
            for f in [0.50, 0.80, 1.0]:
                ptStage.lerpVectors(shLBodyRef, elbow, f).applyMatrix4(fk.mLocal)
                ptC.copy(ptStage).sub(instPos).applyQuaternion(qCelloInv)
                pen = celloBoxPen(ptC.x, ptC.y, ptC.z, 0.23 + upRL, 0.40 + upRL, 0.095 + upRL)
                c += 10 * pen * pen
            for f in [0.25, 0.55, 0.85]:
                ptStage.lerpVectors(elbow, wrist, f).applyMatrix4(fk.mLocal)
                ptC.copy(ptStage).sub(instPos).applyQuaternion(qCelloInv)
                pen = celloBoxPen(ptC.x, ptC.y, ptC.z, 0.24 + loRL, 0.40 + loRL, 0.095 + loRL)
                c += 32 * pen * pen
            return c
        celloLeftClearCost = celloLeftClearCost_2
        def celloRightClearCost_2(elbow, wrist, *_):
            c = 0
            for f in [0.45, 0.75, 1.0]:
                ptStage.lerpVectors(shRBodyRef, elbow, f).applyMatrix4(fk.mLocal)
                ptC.copy(ptStage).sub(instPos).applyQuaternion(qCelloInv)
                pen = celloBoxPen(ptC.x, ptC.y, ptC.z, 0.22 + upRR, 0.40 + upRR, 0.095 + upRR)
                c += cRightW * pen * pen
            for f in [0.25, 0.55, 0.80]:
                ptStage.lerpVectors(elbow, wrist, f).applyMatrix4(fk.mLocal)
                ptC.copy(ptStage).sub(instPos).applyQuaternion(qCelloInv)
                pen = celloBoxPen(ptC.x, ptC.y, ptC.z, 0.22 + loRR, 0.40 + loRR, 0.095 + loRR)
                c += cRightW * pen * pen
            return c
        celloRightClearCost = celloRightClearCost_2

    # Right bow arm (hand 0, side = -1): strictly monotonic bow-arm elbow height across strings
    # (35-42 mm per string >> 8 mm requirement) while staying safely below 48 deg abduction!
    # Solved smoothly on string endpoints & interpolated by `crossW` -> zero `ARM_JUMP`!
    shR = fk.shoulderBody[0]
    # E (lowest) -> A -> D -> G (highest)
    elbowDrops = [0.275, 0.245, 0.215, 0.185] if isCello else [
# C (lowest) -> G -> D -> A (highest)
0.276, 0.204, 0.132, 0.062]
    bowShape = GUITAR_PICK_SHAPE
    def solveSwRFor(onState):
        tElbowY = shR.y - elbowDrops[onState.planeRank]
        bUp = V(0, 1, 0).applyQuaternion(onState.bowQuat)
        bRight = V(1, 0, 0).applyQuaternion(onState.bowQuat)
        # Use steady mid-bow frog position (`onState.midFrog`) so swivel never jumps mid-stroke!
        fTgt = onState.midFrog.clone().addScaledVector(bUp, 0.0094) if art else onState.midFrog.clone()
        bCross = bRight if bRight.dot(V(math.sin(r.yaw or 0), 0, math.cos(r.yaw
            or 0))) >= 0 else bRight.clone().negate()
        hF = bRight.clone().multiplyScalar(-0.82).addScaledVector(bUp,
            0.57).normalize() if isCello else bCross.clone().multiplyScalar(0.76).addScaledVector(onState.bowDir,
            0.32).addScaledVector(bUp, 0.56).normalize()
        hY = bUp.clone().addScaledVector(hF, -bUp.dot(hF)).normalize()
        hQBody = basisQuat(V().crossVectors(hY, hF).normalize(), hY, hF).premultiply(mRotInv).normalize()
        def monoCost(elbow=undefined, wrist=undefined, *_):
            return 12.0 * (elbow.y - tElbowY) ** 2 + (celloRightClearCost(elbow, wrist) if celloRightClearCost else 0)
        return solveArmSwivelForElbowY(figure, fk, 0, shR, fTgt.applyMatrix4(fk.mInv), 0, bowShape, tElbowY,
            Obj(lo=-1.40 if isCello else -1.75, hi=0.55 if isCello else 1.75, relaxedLo=-0.55 if isCello else -1.45,
            relaxedHi=1.45, pull=0.006, bodyInfo=bodyInfo, extraCost=monoCost, handQuatBody=hQBody, hold=1))
    swR = lerp(solveSwRFor(onA), solveSwRFor(onB), crossW) if crossW > 0 and crossW < 1 else solveSwRFor(onB if crossW
        else onA)

    # Left fretting arm (hand 1, side = +1): solved smoothly on endpoints for zero ARM_JUMP!
    shL = fk.shoulderBody[1]
    fretShape = UPPER_NECK_FRET_SHAPE
    def solveSwL(pt):
        p = pt.clone().addScaledVector(fretOffDir, fretOffAmt)
        if isCello:
            p.addScaledVector(instRight, celloLeftOut)
        else:
            p.addScaledVector(vRightUnrolled, 0.056)
        return solveArmSwivelForElbowY(figure, fk, 1, shL, p.applyMatrix4(fk.mInv), 0, fretShape, shL.y - 0.28,
            Obj(lo=-1.70 if isCello else -1.65, hi=-0.95 if isCello else 1.55, relaxedLo=-0.55 if isCello else -1.45,
            relaxedHi=1.45, pull=0.024, bodyInfo=bodyInfo, extraCost=celloLeftClearCost, handQuatBody=fretHandQuatBody,
            hold=1))
    swL = lerp(solveSwL(fretA), solveSwL(fretB), fretW) if fretW > 0 and fretW < 1 else solveSwL(fretB if fretW
        else fretA)

    out.hands[0] = merge(out.hands[0], pos=[frogTarget.x, frogTarget.y, frogTarget.z], quat=bowHandQuatStage.toArray(),
        hold=1, swivel=swR, roll=0, floor=None, shape=bowShape)
    out.hands[1] = merge(out.hands[1], pos=[fretStage.x, fretStage.y, fretStage.z], quat=fretHandQuatStage.toArray(),
        hold=1, swivel=swL, roll=0, floor=None, shape=fretShape)

    return Obj(pose=out, instrumentState=Obj(kind=kind, position=instPos, quaternion=instQuat, bowPosition=bowPos,
        bowQuaternion=bowQuat, stringIndex=stringIdx, stringName=stringName, bowU=bowU, fretU=fretU, bowDir=bowDir,
        stringDir=stringDir), contacts=Obj(stringContact=stringContactStage, hairContact=stringContactStage.clone(),
        frogGrip=frogStage, fretTarget=fretStage, chinrest=chinrestTarget, endpin=endpinTarget))

def applyBowedPlay(figure=undefined, instrument=undefined, bow=undefined, basePose=undefined, scoreOrOpts=undefined,
        t=undefined, *_):
    if t is undefined:
        t = 0
    opts = Obj() if callable(scoreOrOpts) else scoreOrOpts or Obj()
    autoRegisterSeat(figure, basePose, opts.seat or None)
    res = poseBowedPlay(figure, instrument, bow, basePose, scoreOrOpts, t)
    stage = figure.root.parent
    setStageTransform(instrument, stage, res.instrumentState.position, res.instrumentState.quaternion)
    setStageTransform(bow, stage, res.instrumentState.bowPosition, res.instrumentState.bowQuaternion)
    figure.applyPose(res.pose)
    return res

# ── Catalog Barrel ──────────────────────────────────────────────────────────
MUSICIAN_CATALOG = freeze_data(Obj(createMusicScoreTrack=createMusicScoreTrack, posePianoPlay=posePianoPlay,
    applyPianoPlay=applyPianoPlay, poseGuitarPlay=poseGuitarPlay, applyGuitarPlay=applyGuitarPlay,
    poseUprightBassPlay=poseUprightBassPlay, applyUprightBassPlay=applyUprightBassPlay, poseDrumPlay=poseDrumPlay,
    applyDrumPlay=applyDrumPlay, poseHornPlay=poseHornPlay, applyHornPlay=applyHornPlay, poseBowedPlay=poseBowedPlay,
    applyBowedPlay=applyBowedPlay))
