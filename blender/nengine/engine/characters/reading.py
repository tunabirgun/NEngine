# SPDX-License-Identifier: MIT
# Translated from src/characters/reading.js. Do not edit.
"""NEngine Reading Choreography Controller

Drives seated (desk-rested or handheld) and standing (handheld) reading across the full
written-media catalog:
- Books, codices, paperbacks, bound/coil notebooks, and sheaves (`createCodex`,
  `createCoilNotebook`, `createSheaf`): two-handed cover hold or desk-rested margin hold,
  subtle Proudlock-calibrated line-by-line head/gaze scanning, and the full 5-stage page turn
  (reach -> separate -> stiffness-scaled conical sweep following `getLeafCornerWorld(u)` ->
  smooth -> return).
- Horizontal scrolls (`createScroll`: `papyrus_roll`, `parchment_scroll`): two-handed live
  roll grips tracking both `rollLeft`/`rollRight` positions and changing `rollRadius` as
  `setScroll(start, span)` unrolls and rolls columns smoothly while preserving sheet length.
- Broadsheet newspaper (`createNewspaper`): two-handed abducted outer-edge hold tracking the
  moving spread edges through `setUnfold(u)` with wide-sheet head scanning.
"""
import math
from ..js import (Float64Array, Map, Obj, RangeError, at, default, div, fields, freeze_data, get, irange, length, nil,
    put, set_item, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, hash01, lerp
from ..library.anchors import anchorsOf
from .figures import HAND_PRESETS
from .hand_poses import HAND_POSES
from .hand_grasp import fitPinchGrasp, placeGrasp
from .hand_motion import createGripDrift, planHandTransition
from .hand_model import createHandShapeBuffer
from .activity_kit import (PI, HALF_PI, ACTIVITY_HAND_POSES, minJerk, minJerkWindow, smoothBell, isArticulated,
    cloneBasePose, setPropHeld, deskElbowFloor, setHandPos, setHandQuat, worldToStage, createStageFrame,
    anchorStageFrame, nodeStageFrame, setPropStageTransform, handQuatFromAxes, handQuatFromDorsalAndFingers,
    applyGazeToward, applyReachLean, applyDeskBreath, applyStandingSway, figureBasis)

# Reusable scratch objects (zero per-call heap allocations in hot loops).
_fwd = T.Vector3()
_right = T.Vector3()
_up = T.Vector3(0, 1, 0)
_bX = T.Vector3()
_bY = T.Vector3()
_bZ = T.Vector3()
_hX = T.Vector3()
_hY = T.Vector3()
_hZ = T.Vector3()
_vBookPos = T.Vector3()
_vHead = T.Vector3()
_vL = T.Vector3()
_vR = T.Vector3()
_vCorner = T.Vector3()
_vCorner0 = T.Vector3()
_vCorner1 = T.Vector3()
_vSmooth0 = T.Vector3()
_vSmooth1 = T.Vector3()
_vGaze = T.Vector3()
_vA = T.Vector3()
_vB = T.Vector3()
_qBook = T.Quaternion()
_qL = T.Quaternion()
_qR = T.Quaternion()
_qTurn = T.Quaternion()
_qSmooth = T.Quaternion()
_qBlend = T.Quaternion()
_mBasis = T.Matrix4()
_pfRight = createStageFrame()
_pfLeft = createStageFrame()
_rfLeft = createStageFrame()
_rfRight = createStageFrame()
_mInvTmp = T.Matrix4()
_scanUV = [0, 0]
_swayOpts = Obj(amp=0.55)
_breathDesk = Obj(rateHz=0.18, wristLock=True)
_breathHeld = Obj(rateHz=0.18, wristLock=False)
_gazeOpts = Obj(weight=0.9, maxYaw=0.36, maxPitch=0.62, thoraxShare=0.14)

CORNER_LUT_N = 64

def buildCornerLUT(media, openAngle, isHeld):
    api = get(get(media, "userData"), "api")
    node = get(get(get(media, "userData"), "anchors"), "turningLeaf")
    if not api or not callable(get(api, "getLeafCornerWorld")) or not node:
        return None
    if callable(get(api, "setHeld")):
        api.setHeld(1 if isHeld else 0)
    if callable(get(api, "setOpen")):
        api.setOpen(openAngle)
    media.updateWorldMatrix(True, True)
    _mInvTmp.copy(node.matrixWorld).invert()
    lut = Float64Array((CORNER_LUT_N + 1) * 3)
    for i in range(CORNER_LUT_N + 1):
        api.getLeafCornerWorld(div(i, CORNER_LUT_N), _vA)
        _vA.applyMatrix4(_mInvTmp)
        lut[i * 3] = _vA.x
        lut[i * 3 + 1] = _vA.y
        lut[i * 3 + 2] = _vA.z
    return lut

def queryLeafCornerStage(plan, stage, pf, pageW, pageH, u, outV):
    lut = plan.cornerLUT
    node = get(plan.media.userData.anchors, "turningLeaf")
    if truthy(lut) and node:
        x = clamp(u, 0, 1) * CORNER_LUT_N
        i = min(CORNER_LUT_N - 1, math.floor(x))
        f = x - i
        o0 = i * 3
        o1 = o0 + 3
        outV.set(lerp(lut[o0], lut[o1], f), lerp(lut[o0 + 1], lut[o1 + 1], f), lerp(lut[o0 + 2], lut[o1 + 2], f))
        node.updateWorldMatrix(True, False)
        outV.applyMatrix4(node.matrixWorld)
        return worldToStage(stage, outV, outV)
    a = u * PI
    return outV.copy(pf.origin).addScaledVector(pf.x, math.cos(a) * pageW * 0.9).addScaledVector(pf.y,
        math.sin(a) * pageW * 0.55 + 0.004).addScaledVector(pf.z, pageH * 0.36)

def detectReadingKind(media):
    api = get(get(media, "userData"), "api") or Obj()
    anchors = get(get(media, "userData"), "anchors") or Obj()
    if callable(get(api, "setScroll")) and anchors.rollLeft and anchors.rollRight:
        return "scroll"
    if callable(get(api, "setUnfold")):
        return "newspaper"
    if callable(get(api, "setPageTurn")) or callable(get(api, "setReading")):
        return "book"
    raise RangeError("planReading: media must be a book/codex/notebook/sheaf, scroll, or newspaper")

# Computes the held stage pose for a book, scroll, or newspaper facing the reader's eyes.
def evalHeldMediaPose(figure, base, viewDist, standing, tiltBoost, outPos, outQuat):
    s = figure.dims.scale
    figureBasis(base, _fwd, _right)
    headY = (base.root.y if truthy(base.root.y) else 0) + (base.hips.dy or 0) + 0.68 * s
    dist = clamp(default(viewDist, 0.40 * s), 0.30, 0.56)
    drop = dist * (0.54 if standing else 0.46)
    forward = dist * (0.82 if standing else 0.86)
    outPos.set(base.root.x + _fwd.x * forward, headY - drop, base.root.z + _fwd.z * forward)
    # Media local +X = reader's right, +Y = normal facing reader's eyes, +Z = foot of page.
    _vHead.set(base.root.x, headY + tiltBoost * s, base.root.z)
    _bY.subVectors(_vHead, outPos).normalize()
    _bX.copy(_right)
    _bZ.crossVectors(_bX, _bY).normalize()
    _bY.crossVectors(_bZ, _bX).normalize()
    _mBasis.makeBasis(_bX, _bY, _bZ)
    outQuat.setFromRotationMatrix(_mBasis)

def planReading(opts=undefined, *_):
    """Plans a deterministic, seek-safe reading choreography on any written-media catalog item.

    Options:
    - `media`: codex, paperback, coil notebook, sheaf, scroll, or broadsheet newspaper
    - `held`: `true` for two-handed held reading, `false` for desk-rested reading (defaults to
              `true` when `standing`, otherwise `false`)
    - `standing`: `true` for standing posture (adds pinned-foot subtle sway)
    - `turnHand`: hand that turns pages (`0` right default, or `1` left)
    - `startLeaf`: initial leaf index for books (defaults to current `info.book.leaf` or 24)
    - `turns`: number of page turns to schedule for books (default `2`)
    - `readInterval`: seconds spent reading each spread before turning (default `2.6`)
    - `openAngle`: book open angle in radians (defaults to flat on desk or ~2.35 rad when held)
    - `scrollSpan`: open sheet width in metres for scrolls (default `0.26`)
    - `scrollAdvance`: metres of scroll unrolled per column advance (default `0.18`)
    - `scrollSteps`: number of scroll advances (default `2`)
    - `unfoldFrom` / `unfoldTo`: newspaper unfold range in `[0, 2]` (default `1.0 -> 1.85`)
    - `viewDistance`: held viewing distance in metres (auto-read from `info.use.viewingDistance`)
    """
    media, held, standing, turnHand, startLeaf, turns, readInterval, openAngle, scrollStart, scrollSpan, scrollAdvance, scrollSteps, unfoldFrom, unfoldTo, viewDistance, seed = fields(opts,
        media=undefined, held=None, standing=False, turnHand=0, startLeaf=None, turns=2, readInterval=2.6,
        openAngle=None, scrollStart=0.65, scrollSpan=0.26, scrollAdvance=0.18, scrollSteps=2, unfoldFrom=1.0,
        unfoldTo=1.85, viewDistance=None, seed="read")
    if not media:
        raise RangeError("planReading: media is required")
    if turnHand != 0 and turnHand != 1:
        raise RangeError("planReading: turnHand must be 0 or 1")

    kind = detectReadingKind(media)
    info = media.userData.info or Obj()
    isHeld = standing or kind == "newspaper" if nil(held) else held
    maxOpen = default(info.maxOpen, PI)
    resolvedOpen = clamp(openAngle, 0.6, maxOpen) if not nil(openAngle) else min(maxOpen,
        2.35) if isHeld else min(maxOpen, PI)

    paper = info.paper or Obj()
    stiffness = default(paper.stiffness, 2.2e-4)
    # Stiffness scale: thin book paper (~1e-4 N*m) -> 0.0, heavy parchment (~7.6e-3 N*m) -> 1.0.
    stiffFactor = clamp(math.log10(max(1e-5, stiffness) / 1.5e-4) / 1.8, 0, 1)

    useDist = default(get(get(info.use, "viewingDistance"), 1), 0.40)
    resolvedDist = default(viewDistance, useDist)

    # Build transitions for smooth everyday-tier articulated hand shape changes.
    pinchIn = planHandTransition(HAND_POSES.flat_rest, ACTIVITY_HAND_POSES.pagePinch, Obj(duration=0.96,
        tier="everyday"))
    pinchToSmooth = planHandTransition(ACTIVITY_HAND_POSES.pagePinch, ACTIVITY_HAND_POSES.pageSmooth, Obj(duration=0.88,
        tier="everyday"))
    smoothToFlat = planHandTransition(ACTIVITY_HAND_POSES.pageSmooth, HAND_POSES.flat_rest, Obj(duration=0.72,
        tier="everyday"))
    holdToPinch = planHandTransition(HAND_POSES.book_hold, ACTIVITY_HAND_POSES.pagePinch, Obj(duration=0.96,
        tier="everyday"))
    smoothToHold = planHandTransition(ACTIVITY_HAND_POSES.pageSmooth, HAND_POSES.book_hold, Obj(duration=0.80,
        tier="everyday"))

    turnEvents = []
    scrollEvents = []
    unfoldEvent = None
    duration = 4.0
    initLeaf = math.floor(min(24, max(2, math.floor(default(paper.leaves, 40) * 0.3))) if nil(got := get(info.book,
        "leaf") if nil(startLeaf) else startLeaf) else got)

    if kind == "book":
        turnSpec = info.turn or Obj(reach=0.72, separate=1.15, sweep=[0.55, 0.95], smooth=[0.55, 0.78], back=0.85)
        tReach = max(0.96, default(turnSpec.reach, 0.72))
        tSep = max(0.95, default(turnSpec.separate, 1.15) * (0.85 + 0.30 * stiffFactor))
        swRange = turnSpec.sweep if isinstance(turnSpec.sweep, list) else [0.65, 1.05]
        tSweep = max(0.90, lerp(swRange[0], swRange[1], stiffFactor) * 1.42)
        smRange = turnSpec.smooth if isinstance(turnSpec.smooth, list) else [0.55, 0.75]
        tSmooth = max(0.96, lerp(smRange[0], smRange[1], stiffFactor) * 1.25)
        tBack = max(0.96, default(turnSpec.back, 0.85) * 1.18)

        clock = max(0.8, readInterval)
        for i in irange(turns):
            r0 = clock
            r1 = r0 + tReach
            r2 = r1 + tSep
            r3 = r2 + tSweep
            r4 = r3 + tSmooth
            r5 = r4 + tBack
            turnEvents.append(Obj(index=i, leaf=initLeaf + i, tStart=r0, tPinch=r1, tSweepStart=r2, tSweepEnd=r3,
                tSmoothEnd=r4, tEnd=r5, duration=r5 - r0))
            clock = r5 + max(0.9, readInterval * (0.88 + 0.24 * hash01(f"{seed}.ri", i)))
        duration = max(clock, 3.0)
    elif kind == "scroll":
        maxLen = default(length(info), 6.0)
        span = clamp(scrollSpan, 0.16, min(0.36, maxLen * 0.4))
        start = clamp(scrollStart, 0.25, max(0.25, maxLen - span - scrollAdvance * scrollSteps - 0.25))
        clock = 1.25
        for i in irange(scrollSteps):
            dur = 1.65 + 0.25 * hash01(f"{seed}.sc", i)
            nextStart = clamp(start + scrollAdvance, 0.15, maxLen - span - 0.15)
            scrollEvents.append(Obj(index=i, tStart=clock, tEnd=clock + dur, fromStart=start, toStart=nextStart,
                span=span))
            start = nextStart
            clock += dur + 1.55 + 0.35 * hash01(f"{seed}.sd", i)
        duration = max(clock, 4.0)
    else:
        # Broadsheet newspaper: read front -> smooth spread open -> read wide columns -> partial close.
        tOpenStart = 1.45
        tOpenEnd = 3.85
        tCloseStart = 5.80
        tCloseEnd = 8.20
        unfoldEvent = Obj({"from": clamp(unfoldFrom, 0.2, 2), "to": clamp(unfoldTo, 0.2, 2), "tOpenStart": tOpenStart,
            "tOpenEnd": tOpenEnd, "tCloseStart": tCloseStart, "tCloseEnd": tCloseEnd})
        duration = tCloseEnd + 0.85

    bookFitCache = Map()
    cornerLUT = buildCornerLUT(media, resolvedOpen, isHeld) if kind == "book" else None
    return Obj(media=media, kind=kind, held=isHeld, standing=standing, turnHand=turnHand, openAngle=resolvedOpen,
        stiffness=stiffness, stiffFactor=stiffFactor, viewDistance=resolvedDist, initLeaf=initLeaf, cornerLUT=cornerLUT,
        turnEvents=turnEvents, scrollStart=default(get(at(scrollEvents, 0), "fromStart"), scrollStart),
        scrollSpan=default(get(at(scrollEvents, 0), "span"), scrollSpan), scrollEvents=scrollEvents,
        unfoldEvent=unfoldEvent, pinchIn=pinchIn, pinchToSmooth=pinchToSmooth, smoothToFlat=smoothToFlat,
        holdToPinch=holdToPinch, smoothToHold=smoothToHold, driftFlat=createGripDrift(HAND_POSES.flat_rest,
        Obj(amplitude=0.45, period=4.2, seed=71)), driftHold=createGripDrift(HAND_POSES.book_hold, Obj(amplitude=0.65,
        period=3.9, seed=79)), shapeBufs=[createHandShapeBuffer(), createHandShapeBuffer()], mittBuf=Obj(curl=0.12,
        cup=0.05, thumbAbduct=0.25, thumbOppose=0.1, wristPitch=0, wristYaw=0, grasp=[0, -0.02, 0.068]),
        bookFitCache=bookFitCache, duration=duration, seed=seed)

# Zero-GC mitt shape blend between two `HAND_PRESETS` entries (keeps mitt page turns C2 smooth).
def blendMittInto(dst, a, b, k):
    dst.curl = lerp(a.curl, b.curl, k)
    dst.cup = lerp(a.cup, b.cup, k)
    dst.thumbAbduct = lerp(a.thumbAbduct, b.thumbAbduct, k)
    dst.thumbOppose = lerp(a.thumbOppose, b.thumbOppose, k)
    dst.wristPitch = lerp(a.wristPitch or 0, b.wristPitch or 0, k)
    dst.wristYaw = lerp(a.wristYaw or 0, b.wristYaw or 0, k)
    dst.grasp[0] = lerp(a.grasp[0], b.grasp[0], k)
    dst.grasp[1] = lerp(a.grasp[1], b.grasp[1], k)
    dst.grasp[2] = lerp(a.grasp[2], b.grasp[2], k)
    return dst

def getBookHoldFit(plan, figure):
    fit = plan.bookFitCache.get(figure)
    if not fit:
        thickness = clamp(default(get(plan.media.userData.info, "height"), 0.018), 0.004, 0.032)
        fit = fitPinchGrasp(Obj(style="book", thickness=thickness, size=[0.09, 0.14], offset=0.028, edge=True,
            figure=figure))
        plan.bookFitCache.set(figure, fit)
    return fit

# Smooth C-infinity reading gaze scan over a spread or column (zero modulo wraps or branch jumps).
# Reflects Proudlock et al. (2003) reading head kinematics: gentle horizontal sweep + slow vertical drift.
def readingScanUV(t, linePeriod=2.6, pagePeriod=7.4):
    put(_scanUV, 0, 0.5 + 0.44 * math.sin(div(2 * PI * t, linePeriod) - 0.6))
    put(_scanUV, 1, 0.5 + 0.42 * math.sin(div(2 * PI * t, pagePeriod) - 1.1))
    return _scanUV

def poseRead(figure, base, opts=undefined, *_):
    """Evaluates a frame-pure reading pose at time `t` (seconds) along `plan`."""
    plan, t, deskTopY, drive, gazeWeight, out = fields(opts, plan=undefined, t=0, deskTopY=None, drive=True,
        gazeWeight=0.9, out=None)
    if not plan:
        raise RangeError("poseRead: plan from planReading is required")
    pose = cloneBasePose(base, out)
    stage = figure.root.parent
    s = figure.dims.scale
    tc = clamp(t, 0, plan.duration)
    api = plan.media.userData.api or Obj()
    info = plan.media.userData.info or Obj()
    anchors = plan.media.userData.anchors if truthy(plan.media.userData.anchors) else Obj()
    floor = deskElbowFloor(deskTopY, s)

    if plan.standing:
        applyStandingSway(figure, pose, tc, _swayOpts)
    applyDeskBreath(figure, pose, tc, _breathHeld if plan.held else _breathDesk)

    # ── 1. Books, codices, notebooks & sheaves ─────────────────────────────────
    if plan.kind == "book":
        turnHand = plan.turnHand
        steadyHand = 1 - turnHand

        # Determine current leaf count & active page-turn stage.
        completed = 0
        activeTurn = None
        sinceLastTurn = tc
        untilNextTurn = plan.duration
        for i in irange(length(plan.turnEvents)):
            ev = plan.turnEvents[i]
            if tc >= ev.tEnd:
                completed = i + 1
                sinceLastTurn = tc - ev.tEnd
            elif tc >= ev.tStart:
                activeTurn = ev
                break
            else:
                untilNextTurn = ev.tStart - (at(plan.turnEvents, i - 1).tEnd if i > 0 else 0)
                break

        turnProgress = 0
        turnStage = "read"
        if activeTurn:
            if tc < activeTurn.tPinch:
                turnStage = "reach"
                turnProgress = 0
            elif tc < activeTurn.tSweepStart:
                turnStage = "separate"
                u = (tc - activeTurn.tPinch) / max(1e-9, activeTurn.tSweepStart - activeTurn.tPinch)
                turnProgress = 0.08 * minJerk(u)
            elif tc < activeTurn.tSweepEnd:
                turnStage = "sweep"
                u = (tc - activeTurn.tSweepStart) / max(1e-9, activeTurn.tSweepEnd - activeTurn.tSweepStart)
                turnProgress = lerp(0.08, 0.94, minJerk(u))
            elif tc < activeTurn.tSmoothEnd:
                turnStage = "smooth"
                u = (tc - activeTurn.tSweepEnd) / max(1e-9, activeTurn.tSmoothEnd - activeTurn.tSweepEnd)
                turnProgress = lerp(0.94, 1.0, minJerk(u))
            else:
                turnStage = "return"
                turnProgress = 1.0

        # Drive book geometry deterministically BEFORE querying `pageRight`, `pageLeft`, `getLeafCornerWorld`.
        currentLeaf = plan.initLeaf + completed
        if drive:
            if callable(get(api, "setHeld")):
                api.setHeld(1 if plan.held else 0)
            if callable(get(api, "setOpen")):
                api.setOpen(plan.openAngle)
            if callable(get(api, "setReading")):
                api.setReading(currentLeaf + (1 if turnProgress >= 1 else turnProgress))
            elif callable(get(api, "setPageTurn")):
                api.setPageTurn(0 if turnProgress >= 1 else turnProgress)

        if plan.held:
            evalHeldMediaPose(figure, pose, plan.viewDistance, plan.standing, 0.04, _vBookPos, _qBook)
            if drive:
                setPropStageTransform(plan.media, stage, _vBookPos, _qBook)
                setPropHeld(plan.media, True)

        plan.media.updateWorldMatrix(True, True)
        pageRightNode = anchors.pageRight or anchors.page or get(get(anchorsOf(plan.media), "page"),
            "node") or plan.media
        pageLeftNode = anchors.pageLeft or None
        nodeStageFrame(pageRightNode, stage, _pfRight)
        if pageLeftNode:
            nodeStageFrame(pageLeftNode, stage, _pfLeft)
        else:
            _pfLeft.origin.copy(_pfRight.origin)
            _pfLeft.x.copy(_pfRight.x)
            _pfLeft.y.copy(_pfRight.y)
            _pfLeft.z.copy(_pfRight.z)

        pageW = default(get(get(anchorsOf(plan.media), "page"), "leafWidth") if nil(info.pageWidth) else info.pageWidth,
            0.15)
        pageH = default(get(get(anchorsOf(plan.media), "page"), "leafHeight") if nil(info.pageDepth)
            else info.pageDepth, 0.22)
        flatLift = 0.0155 * s

        # Rest positions & orientations for left (`1`) and right (`0`) hands on the book.
        if plan.held:
            # Two-handed cover-edge hold on the outer left & right margins of the open V spread.
            leftEdgeX_2 = -pageW * 0.88 if pageLeftNode else pageW * 0.06
            rightEdgeX_2 = pageW * 0.88
            _vL.copy(_pfLeft.origin).addScaledVector(_pfLeft.x, leftEdgeX_2).addScaledVector(_pfLeft.z,
                pageH * 0.16).addScaledVector(_pfLeft.y, -0.010 * s)
            _vR.copy(_pfRight.origin).addScaledVector(_pfRight.x, rightEdgeX_2).addScaledVector(_pfRight.z,
                pageH * 0.16).addScaledVector(_pfRight.y, -0.010 * s)

            # Palms wrap underneath/outside each cover with thumbs resting onto the outer front margin.
            _hY.copy(_pfLeft.x).multiplyScalar(-0.78).addScaledVector(_pfLeft.y, -0.62).normalize()
            _hZ.copy(_pfLeft.z).multiplyScalar(-0.74).addScaledVector(_pfLeft.x, 0.52).addScaledVector(_pfLeft.y, 0.18)
            handQuatFromDorsalAndFingers(_hY, _hZ, _qL)

            _hY.copy(_pfRight.x).multiplyScalar(0.78).addScaledVector(_pfRight.y, -0.62).normalize()
            _hZ.copy(_pfRight.z).multiplyScalar(-0.74).addScaledVector(_pfRight.x, -0.52).addScaledVector(_pfRight.y,
                0.18)
            handQuatFromDorsalAndFingers(_hY, _hZ, _qR)
        else:
            # Desk-rested reading: steadying hand rests cleanly on the outer lower-left margin (well
            # clear of the turning leaf's landing zone!), turning hand rests on the outer right margin.
            leftMarginX = -pageW * 0.96 if pageLeftNode else -pageW * 0.08
            rightMarginX = pageW * 0.86
            _vL.copy(_pfLeft.origin).addScaledVector(_pfLeft.x, leftMarginX).addScaledVector(_pfLeft.z,
                pageH * 0.36).addScaledVector(_pfLeft.y, flatLift)
            _vR.copy(_pfRight.origin).addScaledVector(_pfRight.x, rightMarginX).addScaledVector(_pfRight.z,
                pageH * 0.28).addScaledVector(_pfRight.y, flatLift)

            # Fingers angle naturally along the outer borders (not pointing across into the spine).
            _hZ.copy(_pfLeft.z).multiplyScalar(-0.98).addScaledVector(_pfLeft.x, 0.14).normalize()
            handQuatFromDorsalAndFingers(_pfLeft.y, _hZ, _qL)

            _hZ.copy(_pfRight.z).multiplyScalar(-0.92).addScaledVector(_pfRight.x, -0.34).normalize()
            handQuatFromDorsalAndFingers(_pfRight.y, _hZ, _qR)

        # Steadying hand stays cleanly planted on its margin / cover with subtle living drift.
        steadyPos = _vL if steadyHand == 1 else _vR
        steadyQuat = _qL if steadyHand == 1 else _qR
        stH = pose.hands[steadyHand]
        setHandPos(stH, steadyPos.x, steadyPos.y, steadyPos.z)
        setHandQuat(stH, steadyQuat, 1)
        stH.floor = None
        stH.swivel = -0.44
        if isArticulated(figure):
            (plan.driftHold if plan.held else plan.driftFlat).sample(tc, plan.shapeBufs[steadyHand])
            stH.shape = plan.shapeBufs[steadyHand]
        else:
            stH.shape = HAND_PRESETS.book_hold if plan.held else HAND_PRESETS.rest_flat

        # Turning hand: rests at margin/cover between turns, or executes the 5-stage page turn!
        restPos = _vR if turnHand == 0 else _vL
        restQuat = _qR if turnHand == 0 else _qL
        trH = pose.hands[turnHand]
        hasCornerFn = callable(get(api, "getLeafCornerWorld"))

        if not activeTurn:
            setHandPos(trH, restPos.x, restPos.y, restPos.z)
            setHandQuat(trH, restQuat, 1)
            trH.floor = None
            trH.swivel = -0.44
            if isArticulated(figure):
                (plan.driftHold if plan.held else plan.driftFlat).sample(tc + 1.3, plan.shapeBufs[turnHand])
                trH.shape = plan.shapeBufs[turnHand]
            else:
                trH.shape = HAND_PRESETS.book_hold if plan.held else HAND_PRESETS.rest_flat
        else:
            queryLeafCornerStage(plan, stage, _pfRight, pageW, pageH, 0, _vCorner0)
            queryLeafCornerStage(plan, stage, _pfRight, pageW, pageH, turnProgress, _vCorner)
            queryLeafCornerStage(plan, stage, _pfRight, pageW, pageH, 0.94, _vCorner1)

            # Pinch orientation: kept upright over the page corner so thumb-index pinch tracks the leaf
            # edge cleanly while palm & curled ulnar digits stay clear above-right of the rising sheet.
            sideSign = 1 if turnHand == 0 else -1
            rollAcross = lerp(0.14, -0.14, minJerk(clamp((turnProgress - 0.08) / 0.86, 0, 1)))
            _hY.copy(_pfRight.y).multiplyScalar(0.95).addScaledVector(_pfRight.x,
                sideSign * (0.24 + rollAcross * 0.34)).addScaledVector(_pfRight.z, -0.06).normalize()
            _hZ.copy(_pfRight.z).multiplyScalar(-0.96).addScaledVector(_pfRight.x, -sideSign * 0.22).normalize()
            handQuatFromDorsalAndFingers(_hY, _hZ, _qTurn)

            # Smooth orientation on the newly turned left page (`pageSmooth` flat over the gutter/left page).
            _hZ.copy(_pfLeft.z).multiplyScalar(-0.82).addScaledVector(_pfLeft.x, -sideSign * 0.52).normalize()
            handQuatFromDorsalAndFingers(_pfLeft.y, _hZ, _qSmooth)

            # Smooth stroke runs gently from outer left page toward the gutter crease, staying safely above page.
            smLift = 0.015 * s
            _vSmooth0.copy(_pfLeft.origin).addScaledVector(_pfLeft.x, -pageW * 0.62 if pageLeftNode else pageW
                * 0.16).addScaledVector(_pfLeft.z, pageH * 0.14).addScaledVector(_pfLeft.y, smLift)
            _vSmooth1.copy(_pfLeft.origin).addScaledVector(_pfLeft.x, -pageW * 0.24 if pageLeftNode else pageW
                * 0.34).addScaledVector(_pfLeft.z, pageH * 0.04).addScaledVector(_pfLeft.y, smLift)

            enterTr = plan.holdToPinch if plan.held else plan.pinchIn
            exitTr = plan.smoothToHold if plan.held else plan.smoothToFlat
            cornerLift = 0.009 * s  # Pinch fingertips sit cleanly on the corner with zero page/desk clip.

            if turnStage == "reach":
                u = clamp((tc - activeTurn.tStart) / max(1e-9, activeTurn.tPinch - activeTurn.tStart), 0, 1)
                k = minJerk(u)
                _vA.copy(_vCorner0).addScaledVector(_pfRight.y, cornerLift)
                _vB.lerpVectors(restPos, _vA, k).addScaledVector(_pfRight.y, smoothBell(u) * 0.028)
                _qBlend.slerpQuaternions(restQuat, _qTurn, k)
                setHandPos(trH, _vB.x, _vB.y, _vB.z)
                setHandQuat(trH, _qBlend, 1)
                if isArticulated(figure):
                    enterTr.sample(u * enterTr.duration, plan.shapeBufs[turnHand])
                    trH.shape = plan.shapeBufs[turnHand]
                else:
                    trH.shape = blendMittInto(plan.mittBuf, HAND_PRESETS.book_hold if plan.held
                        else HAND_PRESETS.rest_flat, HAND_PRESETS.writing_pinch, k)
            elif turnStage == "separate" or turnStage == "sweep":
                # Pinch tracks the live conical `getLeafCornerWorld(turnProgress)` with zero drift!
                _vA.copy(_vCorner).addScaledVector(_pfRight.y, cornerLift)
                setHandPos(trH, _vA.x, _vA.y, _vA.z)
                setHandQuat(trH, _qTurn, 1)
                trH.shape = ACTIVITY_HAND_POSES.pagePinch if isArticulated(figure) else HAND_PRESETS.writing_pinch
            elif turnStage == "smooth":
                u = clamp((tc - activeTurn.tSweepEnd) / max(1e-9, activeTurn.tSmoothEnd - activeTurn.tSweepEnd), 0, 1)
                k = minJerk(u)
                _vA.copy(_vCorner1).addScaledVector(_pfRight.y, cornerLift)
                if u < 0.45:
                    w = minJerk(u / 0.45)
                    _vB.lerpVectors(_vA, _vSmooth0, w).addScaledVector(_pfLeft.y, smoothBell(u / 0.45) * 0.016)
                else:
                    w = minJerk((u - 0.45) / 0.55)
                    _vB.lerpVectors(_vSmooth0, _vSmooth1, w)
                _qBlend.slerpQuaternions(_qTurn, _qSmooth, k)
                setHandPos(trH, _vB.x, _vB.y, _vB.z)
                setHandQuat(trH, _qBlend, 1)
                if isArticulated(figure):
                    plan.pinchToSmooth.sample(u * plan.pinchToSmooth.duration, plan.shapeBufs[turnHand])
                    trH.shape = plan.shapeBufs[turnHand]
                else:
                    trH.shape = blendMittInto(plan.mittBuf, HAND_PRESETS.writing_pinch, HAND_PRESETS.rest_flat, k)
            else:
                # Return smoothly over the spread back to the resting right margin / cover grip.
                u = clamp((tc - activeTurn.tSmoothEnd) / max(1e-9, activeTurn.tEnd - activeTurn.tSmoothEnd), 0, 1)
                k = minJerk(u)
                _vB.lerpVectors(_vSmooth1, restPos, k).addScaledVector(_pfRight.y, smoothBell(u) * 0.036)
                _qBlend.slerpQuaternions(_qSmooth, restQuat, k)
                setHandPos(trH, _vB.x, _vB.y, _vB.z)
                setHandQuat(trH, _qBlend, 1)
                if isArticulated(figure):
                    exitTr.sample(u * exitTr.duration, plan.shapeBufs[turnHand])
                    trH.shape = plan.shapeBufs[turnHand]
                else:
                    trH.shape = blendMittInto(plan.mittBuf, HAND_PRESETS.rest_flat,
                        HAND_PRESETS.book_hold if plan.held else HAND_PRESETS.rest_flat, k)
            trH.floor = None
            trH.swivel = -0.44

        # Reading posture & subtle line-by-line head/gaze scan (smooth C-infinity, zero jumps).
        pose.spine.pitch = (pose.spine.pitch or 0) + (0.05 if plan.held else 0.18)
        if not plan.held:
            applyReachLean(figure, pose, turnHand, _pfRight.origin, 1, 0.24)

        readingScanUV(tc, 2.8, 7.6)
        sx = _scanUV[0]
        sy = _scanUV[1]
        spreadSpanX = pageW * 0.75 if pageLeftNode else pageW * 0.42
        midX = 0 if pageLeftNode else pageW * 0.5
        _vGaze.copy(_pfRight.origin).addScaledVector(_pfRight.x, midX + spreadSpanX * (sx - 0.5)
            * 0.55).addScaledVector(_pfRight.z, pageH * (sy - 0.5) * 0.52)

        if activeTurn:
            turnGazeW = minJerkWindow(tc, activeTurn.tStart, activeTurn.tPinch, activeTurn.tSweepEnd,
                activeTurn.tSmoothEnd)
            _vGaze.lerp(_vCorner, turnGazeW * 0.55)
        _gazeOpts.weight = gazeWeight
        _gazeOpts.maxYaw = 0.36
        _gazeOpts.maxPitch = 0.62
        _gazeOpts.thoraxShare = 0.14
        applyGazeToward(figure, pose, _vGaze, _gazeOpts)

        pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="read_book", stage=turnStage,
            leaf=currentLeaf, turnProgress=0))
        pose.activity.kind = "read_book"
        pose.activity.stage = turnStage
        pose.activity.leaf = currentLeaf + (1 if turnProgress >= 1 else turnProgress)
        pose.activity.turnProgress = turnProgress
        return pose

    # ── 2. Horizontal Scrolls (papyrus / parchment) ────────────────────────────
    if plan.kind == "scroll":
        curStart = plan.scrollStart
        curSpan = plan.scrollSpan
        rollRate = 0
        scrolling = False

        for i in irange(length(plan.scrollEvents)):
            ev = plan.scrollEvents[i]
            if tc >= ev.tEnd:
                curStart = ev.toStart
            elif tc >= ev.tStart:
                u = clamp((tc - ev.tStart) / max(1e-9, ev.tEnd - ev.tStart), 0, 1)
                curStart = lerp(ev.fromStart, ev.toStart, minJerk(u))
                rollRate = smoothBell(u)
                scrolling = True
                break
            else:
                break

        if drive and callable(get(api, "setScroll")):
            api.setScroll(curStart, curSpan)
        if plan.held:
            evalHeldMediaPose(figure, pose, plan.viewDistance, plan.standing, 0.02, _vBookPos, _qBook)
            if drive:
                setPropStageTransform(plan.media, stage, _vBookPos, _qBook)
                setPropHeld(plan.media, True)

        plan.media.updateWorldMatrix(True, True)
        nodeStageFrame(anchors.rollLeft, stage, _rfLeft)
        nodeStageFrame(anchors.rollRight, stage, _rfRight)
        live = info.scroll or Obj()
        rL = default(live.radiusLeft, 0.022)
        rR = default(live.radiusRight, 0.026)
        sheetH_2 = default(info.sheetHeight, 0.24)

        # Hands clasp the outer flanks of both moving rolls, adapting to live `radiusLeft`/`radiusRight`.
        twistPulse = 0.14 * rollRate * math.sin(tc * 3.8)
        # Left roll (`hand = 1`): clasp outer flank of `rollLeft` (`-x`), fingers wrapping cleanly behind/over.
        _vL.copy(_rfLeft.origin).addScaledVector(_rfLeft.x, -(rL * 0.72 + 0.002 * s)).addScaledVector(_rfLeft.y,
            -rL * 0.22 if plan.held else max(0.015 * s, rL * 0.50)).addScaledVector(_rfLeft.z, sheetH_2 * 0.12)
        _hY.copy(_rfLeft.y).multiplyScalar(0.35 if plan.held else 0.76).addScaledVector(_rfLeft.x,
            -0.94 if plan.held else -0.65).normalize()
        _hZ.copy(_rfLeft.z).multiplyScalar(-0.78).addScaledVector(_rfLeft.x, 0.56 + twistPulse * 0.35).normalize()
        handQuatFromDorsalAndFingers(_hY, _hZ, _qL)

        # Right roll (`hand = 0`): clasp outer flank of `rollRight` (`+x`), fingers wrapping cleanly behind/over.
        _vR.copy(_rfRight.origin).addScaledVector(_rfRight.x, rR * 0.72 + 0.002 * s).addScaledVector(_rfRight.y,
            -rR * 0.22 if plan.held else max(0.015 * s, rR * 0.50)).addScaledVector(_rfRight.z, sheetH_2 * 0.12)
        _hY.copy(_rfRight.y).multiplyScalar(0.35 if plan.held else 0.76).addScaledVector(_rfRight.x,
            0.94 if plan.held else 0.65).normalize()
        _hZ.copy(_rfRight.z).multiplyScalar(-0.78).addScaledVector(_rfRight.x, -0.56 + twistPulse * 0.35).normalize()
        handQuatFromDorsalAndFingers(_hY, _hZ, _qR)

        for h in range(2):
            hState = pose.hands[h]
            pos = _vR if h == 0 else _vL
            q = _qR if h == 0 else _qL
            setHandPos(hState, pos.x, pos.y, pos.z)
            setHandQuat(hState, q, 1)
            hState.floor = None if plan.held else floor
            hState.swivel = -0.46
            if isArticulated(figure):
                plan.driftHold.sample(tc + h * 1.7 + rollRate * 0.4, plan.shapeBufs[h])
                hState.shape = plan.shapeBufs[h]
            else:
                hState.shape = HAND_PRESETS.cup_cradle

        pose.spine.pitch = (pose.spine.pitch or 0) + (0.06 if plan.held else 0.18)
        # Gaze scans smoothly across the open column between `rollLeft` and `rollRight`.
        readingScanUV(tc, 3.2, 8.2)
        _vGaze.lerpVectors(_rfLeft.origin, _rfRight.origin, lerp(0.32, 0.68, _scanUV[0])).addScaledVector(_rfLeft.z,
            sheetH_2 * lerp(-0.22, 0.22, _scanUV[1]))
        _gazeOpts.weight = gazeWeight
        _gazeOpts.maxYaw = 0.34
        _gazeOpts.maxPitch = 0.60
        _gazeOpts.thoraxShare = 0.14
        applyGazeToward(figure, pose, _vGaze, _gazeOpts)

        pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="read_scroll", start=curStart, span=curSpan,
            scrolling=scrolling))
        pose.activity.kind = "read_scroll"
        pose.activity.start = curStart
        pose.activity.span = curSpan
        pose.activity.scrolling = scrolling
        return pose

    # ── 3. Broadsheet Newspaper ────────────────────────────────────────────────
    uf = plan.unfoldEvent
    openW = minJerkWindow(tc, uf.tOpenStart, uf.tOpenEnd, uf.tCloseStart, uf.tCloseEnd)
    unfold = lerp(uf["from"], uf.to, openW)

    if drive and callable(get(api, "setUnfold")):
        api.setUnfold(unfold)
    if plan.held:
        evalHeldMediaPose(figure, pose, max(0.44 * s, plan.viewDistance), plan.standing, 0.06, _vBookPos, _qBook)
        if drive:
            setPropStageTransform(plan.media, stage, _vBookPos, _qBook)
            setPropHeld(plan.media, True)

    plan.media.updateWorldMatrix(True, True)
    # Read live outer grip anchors (`left` on `front`, `right` on `body`) directly!
    grips = get(anchorsOf(plan.media), "grips") or []
    gLeft = next((g for g in grips if g.name == "left"), undefined) or at(grips, 0)
    gRight = next((g for g in grips if g.name == "right"), undefined) or at(grips, 1)
    sheetW = default(info.pageWidth, 0.3745)
    sheetH = default(info.pageDepth, 0.597)

    # Clamp abducted hand span comfortably within figure's arm span (`<= 0.56 * s`), tracking
    # the outer edges smoothly without any hard radial-clamp corner during the cross-spread unfold.
    maxHalfSpan = 0.27 * s
    nodeStageFrame(plan.media, stage, _pfRight)
    spreadFactor = clamp(unfold - 1, 0, 1)
    rightEdgeX = min(maxHalfSpan, sheetW * 0.48)
    leftEdgeX = -min(maxHalfSpan, sheetW * lerp(0.48, 0.72, spreadFactor))

    edgeY = -0.004 * s if plan.held else 0.018 * s
    _vL.copy(_pfRight.origin).addScaledVector(_pfRight.x, leftEdgeX).addScaledVector(_pfRight.y,
        edgeY + 0.018 * smoothBell(spreadFactor)).addScaledVector(_pfRight.z, sheetH * 0.04)
    _vR.copy(_pfRight.origin).addScaledVector(_pfRight.x, rightEdgeX).addScaledVector(_pfRight.y,
        edgeY).addScaledVector(_pfRight.z, sheetH * 0.04)
    halfSpan = max(abs(leftEdgeX), abs(rightEdgeX))

    _hY.copy(_pfRight.x).multiplyScalar(-0.74).addScaledVector(_pfRight.y, -0.67).normalize()
    _hZ.copy(_pfRight.z).multiplyScalar(-0.78).addScaledVector(_pfRight.x, 0.56).normalize()
    handQuatFromDorsalAndFingers(_hY, _hZ, _qL)

    _hY.copy(_pfRight.x).multiplyScalar(0.74).addScaledVector(_pfRight.y, -0.67).normalize()
    _hZ.copy(_pfRight.z).multiplyScalar(-0.78).addScaledVector(_pfRight.x, -0.56).normalize()
    handQuatFromDorsalAndFingers(_hY, _hZ, _qR)

    for h in range(2):
        hState = pose.hands[h]
        pos = _vR if h == 0 else _vL
        q = _qR if h == 0 else _qL
        setHandPos(hState, pos.x, pos.y, pos.z)
        setHandQuat(hState, q, 1)
        hState.floor = None if plan.held else floor
        hState.swivel = -0.36  # Slightly abducted arms for broadsheet width.
        if isArticulated(figure):
            plan.driftHold.sample(tc + h * 1.4, plan.shapeBufs[h])
            hState.shape = plan.shapeBufs[h]
        else:
            hState.shape = HAND_PRESETS.book_hold

    pose.spine.pitch = (pose.spine.pitch or 0) + (0.04 if plan.held else 0.16)
    # Wide-sheet head scanning across broadsheet columns (~40% head share).
    readingScanUV(tc, 4.0, 9.2)
    _vGaze.copy(_pfRight.origin).addScaledVector(_pfRight.x, halfSpan * lerp(-0.85, 0.85,
        _scanUV[0])).addScaledVector(_pfRight.z, sheetH * lerp(-0.24, 0.18, _scanUV[1]))
    _gazeOpts.weight = gazeWeight
    _gazeOpts.maxYaw = 0.52
    _gazeOpts.maxPitch = 0.58
    _gazeOpts.thoraxShare = 0.18
    applyGazeToward(figure, pose, _vGaze, _gazeOpts)

    pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="read_newspaper", unfold=unfold))
    pose.activity.kind = "read_newspaper"
    pose.activity.unfold = unfold
    return pose

def applyRead(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseRead(figure, base, opts))

READING_ACTIVITY_CATALOG = freeze_data(Obj(planReading=planReading, poseRead=poseRead, applyRead=applyRead))
