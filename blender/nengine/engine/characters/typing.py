# SPDX-License-Identifier: MIT
# Translated from src/characters/typing.js. Do not edit.
"""NEngine Typing Choreography Controller

Drives keyboards from the media catalog (`createKeyboard`, `createLaptop`, and
`createPortableTypewriter`) at their real key pitch (18.1-19.05 mm) and real key travel
(1.0-13.0 mm), depressing individual keys synchronously with articulated finger strikes
via `createFingerPress` from `hand_motion.js`.

Key properties:
- Natural real-world typing rhythm (~45-75 WPM touch typing, or ~28 WPM hunt-and-peck)
  with log-normal inter-key variability, cross-hand rollover, and brief burst pauses
  (Dhakal et al. 2018; Feit et al. 2016)—never metronomic flicker.
- Fingers hover cleanly over home row (`A S D F` / `J K L ;`) with realistic reach and
  return, zero palm/thumb/key clipping, and clean degradation for default mitt figures.
- Full mechanical typewriter carriage advance per keystroke + left-hand carriage-return
  lever sweep (reach -> press lever -> push carriage across -> return to home row).
"""
import math
from ..js import (Error, Obj, RangeError, at, div, fields, freeze_data, get, i32, irange, length, nil, put, set_item,
    truthy, undefined)
from ..core import three as T
from ..core.math import clamp, hash01, lerp
from ..library.anchors import anchorsOf
from ..library.devices import touchTypingFinger
from .figures import HAND_PRESETS
from .hand_poses import HAND_POSES
from .hand_motion import createFingerPress, planHandTransition
from .hand_model import createHandShapeBuffer
from .activity_kit import (ACTIVITY_HAND_POSES, minJerk, minJerkWindow, smoothBell, isArticulated, cloneBasePose,
    deskElbowFloor, setHandPos, setHandQuat, worldToStage, createStageFrame, anchorStageFrame, handQuatFromAxes,
    shapePadOffsetStage, applyGazeToward, applyReachLean, applyDeskBreath)

DEFAULT_TEXT = "the quiet room holds steady light across the desk while each key answers under the hand\n" + "lines advance at a measured human pace with brief pauses between thoughts and words\n" + "every strike meets the cap at real pitch and travel before the finger lifts cleanly away"

_kbFrame = createStageFrame()
_leverFrame = createStageFrame()
_screenFrame = createStageFrame()
_vKey = T.Vector3()
_vHomeL = T.Vector3()
_vHomeR = T.Vector3()
_vPad = T.Vector3()
_vTarget = T.Vector3()
_vNext = T.Vector3()
_vPrev = T.Vector3()
_vLever = T.Vector3()
_vGaze = T.Vector3()
_hx = T.Vector3()
_hy = T.Vector3()
_hz = T.Vector3()
_qHand = [T.Quaternion(), T.Quaternion()]
_qLever = T.Quaternion()
_qBlend = T.Quaternion()
_vTmp = T.Vector3()
_vDownPad = T.Vector3()
_homes = [_vHomeR, _vHomeL]
_breathDesk = Obj(rateHz=0.20, wristLock=True)
_gazeOpts = Obj(weight=0.9, maxYaw=0.45, maxPitch=0.55, thoraxShare=0.14)

# Builds per-digit `createFingerPress` primitives and pre-samples each digit's bottom-of-stroke
# shape (zero per-frame work) so key strikes align directly to the depressed fingertip pad.
def buildPressSet(pressTravel):
    safeTravel = clamp(pressTravel, 0.002, 0.0085)
    def fn(d):
        press = createFingerPress(ACTIVITY_HAND_POSES.typingHome, d, Obj(travel=safeTravel, down=0.34, hold=0.28,
            enslave=0.20))
        bottom = press.sample(0.48, createHandShapeBuffer())
        return Obj(press=press, bottom=bottom)
    return [fn(v) for v in [0, 1, 2, 3, 4]]

def computeHomeForHand(plan, figure, stage, kbY, hand, keyA, keyB, target):
    rcA = resolveKey(plan.api, keyA)
    rcB = resolveKey(plan.api, keyB)
    plan.api.keyPoint(rcA[0], rcA[1], _vPrev)
    plan.api.keyPoint(rcB[0], rcB[1], _vNext)
    _vKey.addVectors(_vPrev, _vNext).multiplyScalar(0.5)
    worldToStage(stage, _vKey, _vKey)
    _vKey.addScaledVector(kbY, plan.hover)
    if isArticulated(figure):
        shapePadOffsetStage(ACTIVITY_HAND_POSES.typingHome, 2, _qHand[hand], figure, hand, _vPrev)
        shapePadOffsetStage(ACTIVITY_HAND_POSES.typingHome, 3, _qHand[hand], figure, hand, _vNext)
        _vPad.addVectors(_vPrev, _vNext).multiplyScalar(0.5)
        target.copy(_vKey).sub(_vPad)
    else:
        target.copy(_vKey)
    return target

def resolveKey(api, ch=undefined, *_):
    """Resolves a character to `[row, col]` on `keyboard`, falling back cleanly for unavailable
    characters (e.g. punctuation absent from a vintage typewriter bank).
    """
    try:
        return api.keyOf(ch)
    except Error:
        try:
            return api.keyOf(" ")
        except Error:
            return [2, 3]

def planTyping(opts=undefined, *_):
    """Plans a deterministic, seek-safe typing session on a catalog keyboard, laptop, or
    portable typewriter.

    Options:
    - `keyboard`: object from `createKeyboard`, `createLaptop`, or `createPortableTypewriter`
    - `screen`: optional external display to gaze at and advance `setTyped` on
    - `text`: string to type (newlines trigger carriage return on a typewriter)
    - `wpm`: target words per minute (default 58 for touch, 28 for peck; realistic 45-75 range)
    - `skill`: `'touch'` (default, 10-finger home row) or `'peck'` (index fingers)
    - `lineColumns`: wrap column for typewriter carriage return (default 38)
    - `seed`: deterministic variability seed
    """
    keyboard, screen, text, wpm, skill, lineColumns, seed = fields(opts, keyboard=undefined, screen=None,
        text=DEFAULT_TEXT, wpm=None, skill="touch", lineColumns=38, seed="type")
    if not keyboard:
        raise RangeError("planTyping: keyboard is required")
    if skill != "touch" and skill != "peck":
        raise RangeError(f"planTyping: unknown skill \"{skill}\"")
    keyPlane = get(anchorsOf(keyboard), "keyPlane")
    api = get(keyboard.userData, "api")
    kbInfo = get(get(keyboard.userData, "info"), "keyboard")
    if not keyPlane or not api or not kbInfo:
        raise RangeError("planTyping: keyboard must expose a keyPlane contract anchor and key API")

    targetWpm = (28 if skill == "peck" else 58) if nil(wpm) else wpm
    if not (targetWpm >= 15 and targetWpm <= 105):
        raise RangeError("planTyping: wpm must lie in [15, 105]")

    isTypewriter = callable(get(api, "setCarriage")) and callable(get(api, "setReturnLever"))
    leverAnchor = get(get(anchorsOf(keyboard), "handle"), 0) or None if isTypewriter else None
    travel = keyPlane.travel
    hover = 0.004  # 4 mm finger clearance above caps at rest
    pressTravel = min(0.0075, travel + hover)
    extraDip = max(0, travel + hover - pressTravel)
    presses = buildPressSet(pressTravel)
    minPressDur = max([p.press.minimum("everyday") for p in presses], default=-math.inf) * 1.25
    # Real key hold is ~116 ms (Dhakal 2018); full press-hold-release cycle >= 0.26 s stays well
    # inside everyday finger joint rates while delivering authentic 55-70 WPM with cross-hand rollover.
    baseStrokeDur = max(0.26, minPressDur)

    leverTransition = planHandTransition(ACTIVITY_HAND_POSES.typingHome, HAND_POSES.flat_rest, Obj(tier="everyday",
        duration=0.42)) if isTypewriter else None

    # Mean inter-key interval: 60 / (wpm * 5) = 12 / wpm seconds.
    meanIki = div(12, targetWpm)
    events = []
    handEvents = [[], []]
    returns = []
    glanceWindows = []

    clock = 0.25  # Brief calm settle on home row before the first strike.
    lastHandEnd = [0, 0]
    prevHand = -1
    wordsInBurst = 0
    colOnLine = 0
    lineIndex = 0
    totalTyped = 0
    maxCols = min(lineColumns, keyboard.userData.info.columns or 60) if isTypewriter else math.inf

    def scheduleReturn(fromCol):
        nonlocal clock, colOnLine, lineIndex
        # Wait until the left hand has finished returning smoothly to home row (`retDur = 0.34 s`
        # after `tRelease`, i.e. ~0.25 s after `tEnd`) before lifting to the carriage return lever.
        start = max(clock + 0.20, lastHandEnd[1] + 0.28, lastHandEnd[0] + 0.08)
        dur = 1.95 if skill == "peck" else 1.65  # Matches trained/casual carriage return (0.9-2.2 s).
        ret = Obj(kind="return", hand=1, fromCol=max(1, fromCol), toCol=0, lineBefore=lineIndex, typedBefore=totalTyped,
            tStart=start, tReach=start + dur * 0.30, tLever=start + dur * 0.42, tSweepEnd=start + dur * 0.72,
            tEnd=start + dur)
        returns.append(ret)
        events.append(ret)
        # Reserve clean settling time after returning to home row before next left-hand strike.
        put(lastHandEnd, 1, ret.tEnd + 0.26)
        clock = ret.tEnd + 0.28
        colOnLine = 0
        lineIndex += 1

    for i in range(len(text)):
        raw = text[i]
        if raw == "\r":
            continue
        if raw == "\n":
            if isTypewriter:
                scheduleReturn(colOnLine)
                continue

        ch = "\n" if raw == "\n" else raw.lower()
        rc = resolveKey(api, ch)
        assign = touchTypingFinger(ch)
        hand = assign.hand
        finger = (0 if ch == " " else 1) if skill == "peck" else assign.finger

        # Realistic non-metronomic IKI with log-normal-like spread (CV ~ 0.32), faster on
        # alternating hands and slightly longer on spaces or same-hand sequences.
        r1 = hash01(f"{seed}.iki", i)
        r2 = hash01(f"{seed}.iki2", i)
        # Box-Muller-like symmetric spread centered at 1.0, skewed slightly right.
        spread = math.exp(0.30 * ((r1 + r2 - 1) * 1.45))
        iki = meanIki * spread
        if hand == prevHand:
            iki *= 1.18
        else:
            iki *= 0.90
        if ch == " " or ch == "\n":
            iki *= 1.24
        iki = clamp(iki, 0.11, 0.65)

        # Natural brief thinking pauses every 6-10 words (never mechanical nonstop stream).
        if ch == " ":
            wordsInBurst += 1
            burstLimit = 6 + math.floor(4 * hash01(f"{seed}.burst", i))
            if wordsInBurst >= burstLimit:
                iki += 0.45 + 0.45 * hash01(f"{seed}.pause", i)
                wordsInBurst = 0

        # Ensure non-overlapping press cycles on the SAME hand (guarantees C1 finger continuity)
        # while preserving authentic cross-hand rollover between left and right hands.
        strokeDur = clamp(baseStrokeDur * (0.94 + 0.18 * hash01(f"{seed}.dur", i)), minPressDur, 0.36)
        tStart = max(clock, lastHandEnd[hand] + 0.015)
        ev = Obj(kind="key", index=totalTyped, char=ch, row=rc[0], col=rc[1], hand=hand, finger=finger, tStart=tStart,
            tDown=tStart + strokeDur * 0.34, tRelease=tStart + strokeDur * 0.62, tEnd=tStart + strokeDur,
            strokeDur=strokeDur, line=lineIndex, colOnLine=colOnLine)
        events.append(ev)
        handEvents[hand].append(ev)
        put(lastHandEnd, hand, ev.tEnd)
        prevHand = hand
        clock = tStart + iki
        totalTyped += 1
        colOnLine += 1

        # Periodic brief glances down to the keys (~20% touch typist, ~50% hunt-and-peck).
        glanceChance = 0.55 if skill == "peck" else 0.14
        if i > 2 and hash01(f"{seed}.glance", i) < glanceChance:
            prevG = at(glanceWindows, len(glanceWindows) - 1)
            if not prevG or tStart > prevG.tEnd + 1.2:
                glanceWindows.append(Obj(tStart=tStart - 0.12, tEnd=tStart + (1.15 if skill == "peck" else 0.65),
                    row=rc[0], col=rc[1]))

        if isTypewriter and colOnLine >= maxCols and i + 1 < len(text):
            scheduleReturn(colOnLine)

    duration = max(lastHandEnd[0], lastHandEnd[1], clock) + 0.35

    return Obj(keyboard=keyboard, screen=screen, keyPlane=keyPlane, api=api, kbInfo=kbInfo, isTypewriter=isTypewriter,
        leverAnchor=leverAnchor, skill=skill, targetWpm=targetWpm, travel=travel, hover=hover, pressTravel=pressTravel,
        extraDip=extraDip, presses=presses, leverTransition=leverTransition, events=events, handEvents=handEvents,
        returns=returns, glanceWindows=glanceWindows, totalTyped=totalTyped, duration=duration,
        shapeBufs=[createHandShapeBuffer(), createHandShapeBuffer()], seed=seed)

# Finds the active keystroke (if any) AND the enclosing plateau-to-plateau travel pair
# `[fromEv, toEv]` whose plateaus span `[ev.tDown, ev.tRelease]`. Interpolating hand position
# across `[prev.tRelease, next.tDown]` gives a full >= 0.18 s smooth glide between keys!
_winOut = Obj(active=None, holdEv=None, fromEv=None, toEv=None)

def findHandWindow(list_, t):
    _winOut.active = None
    _winOut.holdEv = None
    _winOut.fromEv = None
    _winOut.toEv = None
    n = len(list_)
    if not n:
        return _winOut
    # Binary search for last event with tStart <= t.
    lo = 0
    hi = n - 1
    while lo < hi:
        mid = i32(lo + hi + 1) >> 1
        if list_[mid].tStart <= t:
            lo = mid
        else:
            hi = mid - 1
    cur = list_[lo]
    if t >= cur.tStart and t <= cur.tEnd:
        _winOut.active = cur

    # Locate position segment relative to `[tDown, tRelease]` plateaus.
    # Check cur, cur-1, cur+1 (since tDown/tRelease are strictly ordered with tStart).
    pIdx = lo
    if t < cur.tDown:
        pIdx = lo - 1
    if pIdx < 0:
        _winOut.toEv = list_[0]
        return _winOut
    pEv = list_[pIdx]
    if t <= pEv.tRelease:
        _winOut.holdEv = pEv
        return _winOut
    _winOut.fromEv = pEv
    _winOut.toEv = list_[pIdx + 1] if pIdx + 1 < n else None
    return _winOut

# Computes exact stage contact target so the bottom-of-stroke pad of `digit` lands dead-centre
# on key `[row, col]` at depth `travel`, while hovering cleanly at `+hover` above the cap at rest.
def keyContactTarget(plan, figure, hand, row, col, digit, handQuat, homePos, out):
    stage = figure.root.parent
    plan.api.keyPoint(row, col, _vKey)
    worldToStage(stage, _vKey, _vKey)
    if isArticulated(figure):
        # Align exact bottom-of-stroke pad directly onto `keyTop - travel` (accounting for both
        # finger flexion arc and `extraDip`), so the fingertip meets the depressed cap dead-centre!
        shapePadOffsetStage(plan.presses[digit].bottom, digit, handQuat, figure, hand, _vDownPad)
        out.copy(_vKey).sub(_vDownPad).addScaledVector(_kbFrame.y, plan.extraDip - plan.travel)
    else:
        out.copy(_vKey).addScaledVector(_kbFrame.y, plan.hover)
    if plan.skill == "touch":
        dx = out.x - homePos.x
        dz = out.z - homePos.z
        dist = math.hypot(dx, dz)
        maxShift = 0.075
        if dist > maxShift:
            k = maxShift / dist
            out.x = homePos.x + dx * k
            out.z = homePos.z + dz * k
    return out

def poseTyping(figure, base, opts=undefined, *_):
    """Evaluates a frame-pure typing pose at time `t` (seconds) along `plan`.

    Resets keys via `releaseKeys()`, depresses every active key synchronously with its
    striking fingertip (`pressKey`), advances typed text (`setTyped`), drives typewriter
    carriage & return lever during carriage-return sweeps, and tracks gaze naturally.
    """
    plan, t, deskTopY, drive, gazeWeight, out = fields(opts, plan=undefined, t=0, deskTopY=None, drive=True,
        gazeWeight=0.85, out=None)
    if not plan:
        raise RangeError("poseTyping: plan from planTyping is required")
    pose = cloneBasePose(base, out)
    stage = figure.root.parent
    s = figure.dims.scale
    tc = clamp(t, 0, plan.duration)

    # Always start frame-pure with all keys at rest so keyPoint reads exact rest cap height.
    if drive:
        plan.api.releaseKeys()

    # Extract keyboard plane frame in stage space.
    anchorStageFrame(plan.keyPlane, stage, _kbFrame)
    kbX, kbY, kbZ = _kbFrame.x, _kbFrame.y, _kbFrame.z

    # Hand bases aligned cleanly to the key plane (slight 6 deg natural toe-in).
    for h in range(2):
        side = 1 if h == 0 else -1
        ang = side * 0.11
        ca = math.cos(ang)
        sa = math.sin(ang)
        # +Z_hand points away from typist (-kbZ); +Y_hand is key normal (+kbY); +X_hand is -kbX.
        _hz.copy(kbZ).multiplyScalar(-ca).addScaledVector(kbX, -sa).normalize()
        _hy.copy(kbY).normalize()
        _hx.crossVectors(_hy, _hz).normalize()
        handQuatFromAxes(_hx, _hy, _hz, _qHand[h])

    # Exact home-row hand positions derived directly from actual `s/d` and `k/l` key caps.
    computeHomeForHand(plan, figure, stage, kbY, 0, "k", "l", _vHomeR)
    computeHomeForHand(plan, figure, stage, kbY, 1, "s", "d", _vHomeL)
    homes = _homes

    # Check if a typewriter carriage return is active at `tc`.
    activeReturn = None
    for i in irange(length(plan.returns)):
        r = plan.returns[i]
        if tc >= r.tStart and tc <= r.tEnd:
            activeReturn = r
            break

    # Count typed characters (and typewriter line/column) strictly from `tc`.
    typedCount = 0
    currentLine = 0
    currentCol = 0
    for i in range(length(plan.events)):
        ev = plan.events[i]
        if ev.kind == "key":
            if tc >= ev.tDown:
                typedCount = ev.index + 1
                currentLine = ev.line
                currentCol = ev.colOnLine + 1
            else:
                break
        elif ev.kind == "return":
            if tc >= ev.tSweepEnd:
                currentLine = ev.lineBefore + 1
                currentCol = 0
            elif tc >= ev.tStart:
                break

    # Drive typewriter carriage & lever first so `leverAnchor` is at its exact live position!
    leverU = 0
    if drive and get(plan, "isTypewriter"):
        cols = plan.keyboard.userData.info.columns or 60
        if activeReturn:
            r = activeReturn
            plan.api.setTyped(r.lineBefore * cols + r.fromCol)
            if tc < r.tReach:
                plan.api.setCarriage(r.fromCol)
                leverU = 0
            elif tc < r.tLever:
                u = minJerk((tc - r.tReach) / max(1e-9, r.tLever - r.tReach))
                plan.api.setCarriage(r.fromCol)
                leverU = u
            elif tc < r.tSweepEnd:
                u = minJerk((tc - r.tLever) / max(1e-9, r.tSweepEnd - r.tLever))
                plan.api.setCarriage(lerp(r.fromCol, 0, u))
                leverU = 1
            else:
                u = minJerk((tc - r.tSweepEnd) / max(1e-9, r.tEnd - r.tSweepEnd))
                plan.api.setTyped((r.lineBefore + 1) * cols)
                plan.api.setCarriage(0)
                leverU = 1 - u
            plan.api.setReturnLever(leverU)
        else:
            plan.api.setReturnLever(0)
            plan.api.setTyped(currentLine * cols + currentCol)
    elif drive:
        if callable(get(plan.api, "setTyped")):
            plan.api.setTyped(typedCount)
        if callable(get(get(get(plan.screen, "userData"), "api"), "setTyped")):
            plan.screen.userData.api.setTyped(typedCount)
        if callable(get(plan.api, "setTime")):
            plan.api.setTime(tc)
        if callable(get(get(get(plan.screen, "userData"), "api"), "setTime")):
            plan.screen.userData.api.setTime(tc)

    # Surface floor for elbows.
    surfaceY = _kbFrame.origin.y - 0.035 if nil(deskTopY) else deskTopY
    floor = deskElbowFloor(surfaceY, s)

    activeKeys = 0
    for h in range(2):
        handState = pose.hands[h]
        homePos = homes[h]
        shapeBuf = plan.shapeBufs[h]

        # Left-hand mechanical typewriter carriage return sweep.
        if h == 1 and activeReturn and plan.leverAnchor:
            r = activeReturn
            anchorStageFrame(plan.leverAnchor, stage, _leverFrame)
            _vLever.copy(_leverFrame.origin).addScaledVector(kbY, 0.012 * s)
            # Gentle ~24 deg supination tilt so the radial edge of the left hand sweeps the lever
            # cleanly across without large forearm twist rate spikes.
            _hy.copy(kbY).multiplyScalar(0.91).addScaledVector(kbX, -0.41).normalize()
            _hz.copy(kbZ).multiplyScalar(-0.92).addScaledVector(kbX, 0.39)
            _hz.addScaledVector(_hy, -_hz.dot(_hy)).normalize()
            _hx.crossVectors(_hy, _hz).normalize()
            handQuatFromAxes(_hx, _hy, _hz, _qLever)

            if tc < r.tReach:
                u = clamp((tc - r.tStart) / max(1e-9, r.tReach - r.tStart), 0, 1)
                k = minJerk(u)
                _vTarget.lerpVectors(homePos, _vLever, k).addScaledVector(kbY, smoothBell(u) * 0.042)
                _qBlend.slerpQuaternions(_qHand[1], _qLever, k)
                # Pass linear `u` (not double-eased `k`) into `planHandTransition`!
                if isArticulated(figure) and plan.leverTransition:
                    plan.leverTransition.sample(u * plan.leverTransition.duration, shapeBuf)
                    handState.shape = shapeBuf
                else:
                    handState.shape = HAND_PRESETS.rest_flat
            elif tc <= r.tSweepEnd:
                _vTarget.copy(_vLever)
                _qBlend.copy(_qLever)
                handState.shape = HAND_POSES.flat_rest if isArticulated(figure) else HAND_PRESETS.rest_flat
            else:
                u = clamp((tc - r.tSweepEnd) / max(1e-9, r.tEnd - r.tSweepEnd), 0, 1)
                k = minJerk(u)
                _vTarget.lerpVectors(_vLever, homePos, k).addScaledVector(kbY, smoothBell(u) * 0.042)
                _qBlend.slerpQuaternions(_qLever, _qHand[1], k)
                if isArticulated(figure) and plan.leverTransition:
                    plan.leverTransition.sample((1 - u) * plan.leverTransition.duration, shapeBuf)
                    handState.shape = shapeBuf
                else:
                    handState.shape = HAND_PRESETS.type_hover
            setHandPos(handState, _vTarget.x, _vTarget.y, _vTarget.z)
            setHandQuat(handState, _qBlend, 1)
            handState.floor = floor
            handState.swivel = -0.54
            handState.roll = 0
            continue

        win = findHandWindow(plan.handEvents[h], tc)

        # 1. Horizontal & hover position: smooth C2 glide across plateau-to-plateau windows
        # `[fromEv.tRelease, toEv.tDown]` (always >= 0.18 s, zero single-frame jumps!).
        if win.holdEv:
            ev = win.holdEv
            keyContactTarget(plan, figure, h, ev.row, ev.col, ev.finger, _qHand[h], homePos, _vTarget)
        elif win.fromEv and win.toEv:
            fromEv = win.fromEv
            toEv = win.toEv
            gap = toEv.tDown - fromEv.tRelease
            keyContactTarget(plan, figure, h, fromEv.row, fromEv.col, fromEv.finger, _qHand[h], homePos, _vPrev)
            keyContactTarget(plan, figure, h, toEv.row, toEv.col, toEv.finger, _qHand[h], homePos, _vNext)
            if gap <= 0.85:
                u = clamp((tc - fromEv.tRelease) / max(1e-9, gap), 0, 1)
                k = minJerk(u)
                _vTarget.lerpVectors(_vPrev, _vNext, k).addScaledVector(kbY, smoothBell(u) * 0.004)
            else:
                retDur = 0.34
                leadDur = 0.30
                if tc < fromEv.tRelease + retDur:
                    k = minJerk((tc - fromEv.tRelease) / retDur)
                    _vTarget.lerpVectors(_vPrev, homePos, k)
                elif tc > toEv.tDown - leadDur:
                    k = minJerk((tc - (toEv.tDown - leadDur)) / leadDur)
                    _vTarget.lerpVectors(homePos, _vNext, k)
                else:
                    _vTarget.copy(homePos)
        elif win.toEv:
            toEv = win.toEv
            leadDur = min(0.30, max(0.16, toEv.tDown))
            if tc > toEv.tDown - leadDur:
                keyContactTarget(plan, figure, h, toEv.row, toEv.col, toEv.finger, _qHand[h], homePos, _vNext)
                k = minJerk((tc - (toEv.tDown - leadDur)) / leadDur)
                _vTarget.lerpVectors(homePos, _vNext, k)
            else:
                _vTarget.copy(homePos)
        elif win.fromEv:
            fromEv = win.fromEv
            retDur = 0.34
            if tc < fromEv.tRelease + retDur:
                keyContactTarget(plan, figure, h, fromEv.row, fromEv.col, fromEv.finger, _qHand[h], homePos, _vPrev)
                k = minJerk((tc - fromEv.tRelease) / retDur)
                _vTarget.lerpVectors(_vPrev, homePos, k)
            else:
                _vTarget.copy(homePos)
        else:
            _vTarget.copy(homePos)

        # 2. Finger strike & synchronous key depression via `createFingerPress`.
        if truthy(win.active):
            ev = win.active
            u = clamp((tc - ev.tStart) / max(1e-9, ev.strokeDur), 0, 1)
            press = plan.presses[ev.finger].press
            depthShare = press.depth(u)
            totalDescent = depthShare * (plan.pressTravel + plan.extraDip)
            keyDepth = clamp(totalDescent - plan.hover, 0, plan.travel)
            if drive and keyDepth > 1e-6:
                plan.api.pressKey(ev.row, ev.col, keyDepth)
                activeKeys += 1

            dipOffset = depthShare * plan.extraDip if isArticulated(figure) else depthShare * min(0.011,
                plan.travel + plan.hover)
            _vTarget.addScaledVector(kbY, -dipOffset)

            if isArticulated(figure):
                press.sample(u, shapeBuf)
                handState.shape = shapeBuf
            else:
                handState.shape = HAND_PRESETS.type_hover
        else:
            handState.shape = ACTIVITY_HAND_POSES.typingHome if isArticulated(figure) else HAND_PRESETS.type_hover

        setHandPos(handState, _vTarget.x, _vTarget.y, _vTarget.z)
        setHandQuat(handState, _qHand[h], 1)
        handState.floor = floor
        handState.swivel = -0.54
        handState.roll = 0

    # Gaze: primarily on the display (laptop screen, external monitor, or typewriter typeLine),
    # with occasional brief glances down to the keys.
    screenAnchor = get(anchorsOf(plan.screen), "screen") or get(anchorsOf(plan.keyboard), "screen") or None
    if screenAnchor:
        anchorStageFrame(screenAnchor, stage, _screenFrame)
        _vGaze.copy(_screenFrame.origin)
    elif get(plan.keyboard.userData.anchors, "typeLine"):
        plan.keyboard.userData.anchors.typeLine.getWorldPosition(_vGaze)
        worldToStage(stage, _vGaze, _vGaze)
    else:
        # No monitor passed: look slightly ahead and above the keyboard where a display sits.
        _vGaze.copy(_kbFrame.origin).addScaledVector(kbZ, -0.26).addScaledVector(kbY, 0.26)

    glanceW = 0
    for i in irange(length(plan.glanceWindows)):
        gw = plan.glanceWindows[i]
        if tc >= gw.tStart and tc <= gw.tEnd:
            u = (tc - gw.tStart) / max(1e-9, gw.tEnd - gw.tStart)
            glanceW = minJerkWindow(u, 0, 0.28, 0.72, 1)
            plan.api.keyPoint(gw.row, gw.col, _vTmp)
            worldToStage(stage, _vTmp, _vTmp)
            _vGaze.lerp(_vTmp, glanceW * 0.75)
            break
    if activeReturn and plan.leverAnchor:
        ru = (tc - activeReturn.tStart) / max(1e-9, activeReturn.tEnd - activeReturn.tStart)
        rw = minJerkWindow(ru, 0, 0.22, 0.75, 1)
        _vGaze.lerp(_leverFrame.origin, rw * 0.45)

    pose.spine.pitch = (pose.spine.pitch or 0) + 0.08
    applyReachLean(figure, pose, 0, _vHomeR, 1, 0.24)
    applyReachLean(figure, pose, 1, _vHomeL, 1, 0.24)
    applyDeskBreath(figure, pose, tc, _breathDesk)
    _gazeOpts.weight = gazeWeight
    applyGazeToward(figure, pose, _vGaze, _gazeOpts)

    pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="typing", phase="type", typedCount=0,
        activeKeys=0, carriageReturn=False, glanceWeight=0))
    pose.activity.kind = "typing"
    pose.activity.phase = "carriage_return" if activeReturn else "type"
    pose.activity.typedCount = typedCount
    pose.activity.activeKeys = activeKeys
    pose.activity.carriageReturn = bool(activeReturn)
    pose.activity.glanceWeight = glanceW
    return pose

def applyTyping(figure=undefined, base=undefined, opts=undefined, *_):
    """Evaluates and applies a typing pose directly to `figure`."""
    return figure.applyPose(poseTyping(figure, base, opts))

TYPING_ACTIVITY_CATALOG = freeze_data(Obj(planTyping=planTyping, poseTyping=poseTyping, applyTyping=applyTyping))
