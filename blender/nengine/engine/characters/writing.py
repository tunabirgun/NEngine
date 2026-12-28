# SPDX-License-Identifier: MIT
# Translated from src/characters/writing.js. Do not edit.
"""NEngine Writing Choreography Controller

Drives handwriting on any written-media catalog item (codices, bound & coil notebooks,
legal pads, loose sheets, wax & clay tablets, and legacy manuscript folios) with any
writing instrument (quill, dip pen, fountain pen, pencil, ballpoint, marker, chalk,
bronze stylus, touch stylus), synchronized directly with `createInkTrace`.

Key properties:
- Zero hard-coded pen or page heights: nib contact is derived directly from `anchors.nib`
  and the media's `page` frame (`anchorsOf(media).page` / `anchors.page`).
- Fitted articulated tripod grip (`fitGrasp` / `placeGrasp`) per figure height, girth and
  instrument barrel radius, with clean degradation for default mitt figures.
- Realistic word-level strokes, C2 pen-lift hops, forearm re-anchoring every 3-5 words,
  line returns, optional thinking pauses, and full ink-dip cycles (dip + rim wipe) for
  quills and dip pens.
"""
import math
from ..js import (Float64Array, Map, Obj, RangeError, Uint8Array, at as js_at, default, div, fields, fold, freeze_data,
    get, i32, irange, iround, length, nil, put, set_item, slice_of, take, undefined)
from ..core import three as T
from ..core.math import clamp, lerp
from ..library.anchors import anchorsOf
from ..library.writing_instruments import cursiveStrokes, createInkTrace, WRITING_PACE
from .figures import HAND_PRESETS
from .hand_poses import HAND_POSES
from .hand_grasp import fitGrasp, placeGrasp
from .hand_motion import createGripDrift
from .hand_model import createHandShapeBuffer
from .activity_kit import (PI, minJerk, minJerkWindow, smoothBell, isArticulated, cloneBasePose, setPropHeld,
    deskElbowFloor, setHandPos, setHandQuat, nodeToStage, createStageFrame, anchorStageFrame, nodeStageFrame,
    alignPropAnchor, handQuatFromDorsalAndFingers, applyGazeToward, applyReachLean, applyDeskBreath)

# Reusable scratch objects (zero per-call heap allocations in hot loops).
_pageFrame = createStageFrame()
_nibStage = T.Vector3()
_dipStage = T.Vector3()
_rimStage = T.Vector3()
_prevPt = T.Vector3()
_nextPt = T.Vector3()
_steadyPt = T.Vector3()
_gazePt = T.Vector3()
_shaft = T.Vector3()
_wristRef = T.Vector3()
_penZ = T.Vector3()
_penY = T.Vector3()
_dorsal = T.Vector3()
_fingers = T.Vector3()
_sideX = T.Vector3()
_penQuat = T.Quaternion()
_steadyQuat = T.Quaternion()
_mBasis = T.Matrix4()
_placeOpts = Obj(hand=0)
_breathDesk = Obj(rateHz=0.19, wristLock=True)
_gazeOpts = Obj(weight=0.9, maxYaw=0.55, maxPitch=0.58, thoraxShare=0.16)

def writePageToStage(pf, lx, ly, lz, target):
    return target.copy(pf.origin).addScaledVector(pf.x, lx).addScaledVector(pf.y, ly).addScaledVector(pf.z, lz)

def resolveWritingSurface(media, maxLines=6):
    """Resolves the writing page node, ruled lines, and bounding dimensions from any catalog
    written-media item (codex, coil notebook, legal pad, wax tablet, clay tablet, or folio).
    """
    pageContract = get(anchorsOf(media), "page") or None
    named = get(get(media, "userData"), "anchors") or Obj()
    info = get(get(media, "userData"), "info") or Obj()

    pageNode = get(pageContract, "node") or named.pageRight or named.page or media
    surfaceLift = 0.00024
    width = default(info.width if nil(got := info.pageWidth if nil(got_2 := get(pageContract,
        "leafWidth")) else got_2) else got, 0.16)
    height = default(info.depth if nil(got_3 := info.pageDepth if nil(got_4 := get(pageContract,
        "leafHeight")) else got_4) else got_3, 0.22)
    lines = []

    if isinstance(info.lines, list) and length(info.lines) > 0:
        # Catalog ruled notebooks, legal pads, wax tablets, and legacy ManuscriptFolio.
        legacyFolio = not pageContract and not named.pageRight and not nil(info.pageTop)
        if legacyFolio:
            pageNode = media
            surfaceLift = info.pageTop + 0.0005
        lines = [Obj(x0=default(l.x0, 0.022), z=default(l.z, 0), length=default(length(l),
            width * 0.72)) for l in slice_of(info.lines, 0, maxLines)]
    elif info.face and isinstance(info.face, list):
        # Clay tablet: `page` anchor lies at `[-w/2, h, 0]`, face centred inside `[w, d]`.
        fw, fd = take(info.face, 2)
        count = min(maxLines, max(3, math.floor(fd / 0.0085)))
        pitch = div(fd, count + 1)
        x0 = (width - fw) * 0.5 + 0.002
        for i in irange(count):
            lines.append(Obj(x0=x0, z=-fd * 0.5 + (i + 1) * pitch, length=max(0.014, fw - 0.004)))
    else:
        # Unruled open codex / sheet: synthesize natural writing lines on the right-hand page.
        marginIn = width * 0.14
        marginOut = width * 0.14
        pitch = min(0.011, max(0.0075, height / 24))
        zStart = -height * 0.36
        count = min(maxLines, max(2, math.floor(height * 0.7 / pitch)))
        for i in irange(count):
            lines.append(Obj(x0=marginIn, z=zStart + i * pitch, length=max(0.04, width - marginIn - marginOut)))

    # Approximate page centre and safe steadying-hand target in `pageNode` local space.
    minX = math.inf
    maxX = -math.inf
    minZ = math.inf
    maxZ = -math.inf
    for l in lines:
        if l.x0 < minX:
            minX = l.x0
        if l.x0 + length(l) > maxX:
            maxX = l.x0 + length(l)
        if l.z < minZ:
            minZ = l.z
        if l.z > maxZ:
            maxZ = l.z
    hasLeftPage = bool(named.pageLeft)
    return Obj(pageContract=pageContract, pageNode=pageNode, pageLeftNode=named.pageLeft or None,
        surfaceLift=surfaceLift, width=width, height=height, lines=lines, bounds=Obj(minX=minX, maxX=maxX, minZ=minZ,
        maxZ=maxZ), hasLeftPage=hasLeftPage, isLegacyFolio=not pageContract and not named.pageRight
        and not nil(info.pageTop))

def resolveInstrument(pen):
    """Resolves the writing instrument's nib anchor, contract grip anchor, barrel radius, and lean."""
    anchors = get(get(pen, "userData"), "anchors") or Obj()
    info = get(get(pen, "userData"), "info") or Obj()
    gripAnchor = get(get(anchorsOf(pen), "grips"), 0) or None
    nibNode = anchors.nib or None
    if not nibNode:
        raise RangeError("planHandwriting: writing instrument must expose userData.anchors.nib")
    if not gripAnchor:
        raise RangeError("planHandwriting: writing instrument must expose a contract grips anchor")
    tip = info.tip or Obj(kind="pointed", width=0.00065, hair=0.00035, lean=[0.7, 0.9, 1.1], ink="ink",
        wordsPerDip=None)
    return Obj(nibNode=nibNode, gripAnchor=gripAnchor, radius=default(gripAnchor.radius if nil(info.radius)
        else info.radius, 0.0045), gripAlong=default(info.gripAlong, 0.034), tip=tip, lean=default(get(tip.lean, 1),
        0.94), dipWords=default(tip.wordsPerDip, None))

def planHandwriting(opts=undefined, *_):
    """Builds a deterministic, seek-safe handwriting choreography plan.

    Automatically generates cursive strokes along the media's lines (or uses supplied `strokes`),
    creates and couples a `createInkTrace` ribbon when `K` is given (or uses `trace`), schedules
    forearm re-anchor hops every 3-5 words, optional composing pauses, and ink-dip excursions
    whenever an `inkwell` is supplied (or `wordsPerDip` is set for a quill / dip pen).
    """
    media, pen, inkwell, K, strokes, trace, rate, maxLines, wordsPerDip, compose, hand, seed, xHeight, advance = fields(opts,
        media=undefined, pen=undefined, inkwell=None, K=None, strokes=None, trace=None, rate=92, maxLines=5,
        wordsPerDip=None, compose=False, hand=0, seed="write", xHeight=None, advance=None)
    if not media or not pen:
        raise RangeError("planHandwriting: media and pen are required")
    if hand != 0 and hand != 1:
        raise RangeError("planHandwriting: hand must be 0 (right) or 1 (left)")
    if not (rate > 15 and rate <= 220):
        raise RangeError("planHandwriting: rate must lie in (15, 220] letters/min")

    # Ensure any open codex/sheaf starts with its turning leaf lying flat (no stray mid-turn leaf).
    if callable(get(get(media.userData, "api"), "setPageTurn")):
        media.userData.api.setPageTurn(0)

    surface = resolveWritingSurface(media, maxLines)
    tool = resolveInstrument(pen)

    # Scale stroke height slightly for small clay tablets or broad markers.
    isSmallTablet = surface.width < 0.09
    strokeXHeight = (0.0014 if isSmallTablet else 0.0036 if tool.tip.width > 0.002
        else 0.0023) if nil(xHeight) else xHeight
    strokeAdvance = (0.0020 if isSmallTablet else 0.0046 if tool.tip.width > 0.002
        else 0.0031) if nil(advance) else advance
    strokeList = strokes or cursiveStrokes(surface.lines, Obj(xHeight=strokeXHeight, advance=strokeAdvance, rate=rate,
        seed=seed))

    activeTrace = trace or (createInkTrace(K, surface.pageNode, strokeList, Obj(tip=tool.tip, above=surface.surfaceLift,
        progress=0)) if K and not get(surface, "isLegacyFolio") else None)

    # Flatten stroke points & times into typed arrays matching `createInkTrace` exactly.
    cleanStrokes = [s for s in strokeList if length(s) > 1]
    total = fold(cleanStrokes, lambda a, s: a + length(s), 0)
    px = Float64Array(total)
    pz = Float64Array(total)
    at = Float64Array(total)
    first = Uint8Array(total)
    strokeEnds = []
    idx = 0
    clock = 0
    for si in range(len(cleanStrokes)):
        st = cleanStrokes[si]
        for k in range(len(st)):
            p = st[k]
            px[idx] = p[0]
            pz[idx] = p[1]
            first[idx] = 1 if k == 0 else 0
            step = math.hypot(px[idx] - js_at(px, idx - 1), pz[idx] - js_at(pz, idx - 1)) if idx else 0
            if k:
                clock += div(step, WRITING_PACE.trace)
            elif idx:
                down = pz[idx] - js_at(pz, idx - 1)
                clock += WRITING_PACE.lineReturn if px[idx] < js_at(px, idx
                    - 1) - 0.02 and down > 0 else WRITING_PACE.liftBetweenWords if step > WRITING_PACE.wordGap * 0.7 else WRITING_PACE.liftInWord
            if len(p) > 2:
                clock = p[2]
            at[idx] = clock
            idx += 1
        strokeEnds.append(idx - 1)
    traceDuration = js_at(at, total - 1)

    # Decide ink-dip cadence: active whenever an inkwell is provided (default from tool or 3 words).
    dipEvery = max(1, iround((js_at(tool.dipWords, 1) if tool.dipWords else 3) if nil(wordsPerDip)
        else wordsPerDip)) if inkwell else 0

    # Build master-clock segments: write segments interleaved with dip and thinking pauses.
    DIP_DURATION = 2.8
    THINK_DURATION = 2.2
    segments = []
    master = 0
    traceStart = 0
    wordsSinceDip = 0
    wordsSinceThink = 0

    for si in range(len(strokeEnds)):
        endIdx = strokeEnds[si]
        nextStart = endIdx + 1 if endIdx + 1 < total else -1
        # Detect word boundary (gap >= 0.3 s between this stroke's end and next stroke's start).
        isWordEnd = nextStart < 0 or at[nextStart] - at[endIdx] >= 0.3
        if not isWordEnd:
            continue
        wordsSinceDip += 1
        wordsSinceThink += 1

        wantDip = dipEvery > 0 and nextStart >= 0 and wordsSinceDip >= dipEvery
        wantThink = not wantDip and compose and nextStart >= 0 and wordsSinceThink >= 9

        if wantDip or wantThink:
            pauseTraceT = at[endIdx]
            if pauseTraceT > traceStart:
                segments.append(Obj(kind="write", t0=master, t1=master + (pauseTraceT - traceStart), traceT0=traceStart,
                    traceT1=pauseTraceT))
                master += pauseTraceT - traceStart
            if wantDip:
                segments.append(Obj(kind="dip", t0=master, t1=master + DIP_DURATION, traceTime=pauseTraceT,
                    fromX=px[endIdx], fromZ=pz[endIdx], toX=px[nextStart], toZ=pz[nextStart]))
                master += DIP_DURATION
                wordsSinceDip = 0
                # Resume directly at the start of the next word (skip duplicate lift wait).
                traceStart = at[nextStart]
            else:
                segments.append(Obj(kind="think", t0=master, t1=master + THINK_DURATION, traceTime=pauseTraceT,
                    fromX=px[endIdx], fromZ=pz[endIdx], toX=px[nextStart], toZ=pz[nextStart]))
                master += THINK_DURATION
                wordsSinceThink = 0
                traceStart = at[nextStart]
    if traceDuration > traceStart or len(segments) == 0:
        segments.append(Obj(kind="write", t0=master, t1=master + max(1e-6, traceDuration - traceStart),
            traceT0=traceStart, traceT1=traceDuration))
        master += max(1e-6, traceDuration - traceStart)

    # Forearm re-anchor knots (piecewise constant over clusters of ~35 mm along each line).
    anchorT = []
    anchorX = []
    anchorZ = []
    clusterX = px[0]
    clusterZ = pz[0]
    anchorT.append(at[0])
    anchorX.append(clusterX)
    anchorZ.append(clusterZ)
    for k in irange(1, total):
        if not js_at(first, k):
            continue
        dx = px[k] - clusterX
        dz = abs(pz[k] - clusterZ)
        if dx > 0.034 or dx < -0.02 or dz > 0.005:
            clusterX = px[k]
            clusterZ = pz[k]
            anchorT.append(at[k])
            anchorX.append(clusterX)
            anchorZ.append(clusterZ)

    # Cache fitted tripod grasps & grip drift per figure identity (zero per-frame fitting).
    fitCache = Map()
    shapeBuf = createHandShapeBuffer()

    plan = Obj(media=media, pen=pen, inkwell=inkwell, hand=hand, surface=surface, tool=tool, trace=activeTrace, px=px,
        pz=pz, at=at, first=first, total=total, traceDuration=traceDuration, duration=master, segments=segments,
        dipCount=len([s for s in segments if s.kind == "dip"]), anchorT=Float64Array(anchorT),
        anchorX=Float64Array(anchorX), anchorZ=Float64Array(anchorZ), fitCache=fitCache, shapeBuf=shapeBuf, seed=seed)
    return plan

# Binary search for last index with array[i] <= value.
def locate(arr, n=undefined, value=undefined):
    lo = 0
    hi = n - 1
    while lo < hi:
        mid = i32(lo + hi + 1) >> 1
        if arr[mid] <= value:
            lo = mid
        else:
            hi = mid - 1
    return lo

def getToolFit(plan, figure):
    entry = plan.fitCache.get(figure)
    if not entry:
        fit = fitGrasp(plan.tool.gripAnchor, Obj(figure=figure, tip=plan.tool.gripAlong))
        drift = createGripDrift(fit.shape, Obj(amplitude=1.3, period=2.8, seed=17))
        entry = Obj(fit=fit, drift=drift)
        plan.fitCache.set(figure, entry)
    return entry

# Evaluates local `(x, y, z)` nib position on `pageNode` at `traceTime`, with C2 smooth hops.
_nibLocal = [0, 0, 0]

def evalTraceLocal(plan, traceTime):
    px, pz, at, first, total, surface, tool = plan.px, plan.pz, plan.at, plan.first, plan.total, plan.surface, plan.tool
    c = clamp(traceTime, at[0], plan.traceDuration)
    k = min(total - 2, locate(at, total, c))
    span = max(1e-9, at[k + 1] - at[k])
    u = clamp((c - at[k]) / span, 0, 1)
    lifting = js_at(first, k + 1) == 1
    raise_ = 0.016 if tool.tip.width > 0.003 else 0.0035
    if lifting:
        ddx = px[k + 1] - px[k]
        ddz = pz[k + 1] - pz[k]
        dist = math.sqrt(ddx * ddx + ddz * ddz)
        e = minJerk(u)
        hop = smoothBell(u) * raise_ * (2.8 if dist > 0.03 else 1.0)
        put(_nibLocal, 0, lerp(px[k], px[k + 1], e))
        put(_nibLocal, 1, surface.surfaceLift + hop)
        put(_nibLocal, 2, lerp(pz[k], pz[k + 1], e))
        return False
    put(_nibLocal, 0, lerp(px[k], px[k + 1], u))
    put(_nibLocal, 1, surface.surfaceLift)
    put(_nibLocal, 2, lerp(pz[k], pz[k + 1], u))
    return True

# Evaluates forearm anchor `(x, z)` smoothly across cluster hops.
_anchorLocal = [0, 0]

def evalForearmAnchor(plan, traceTime):
    anchorT, anchorX, anchorZ = plan.anchorT, plan.anchorX, plan.anchorZ
    n = len(anchorT)
    i = locate(anchorT, n, traceTime)
    if i == 0:
        put(_anchorLocal, 0, anchorX[0])
        put(_anchorLocal, 1, anchorZ[0])
        return
    hopDur = 0.34
    u = clamp((traceTime - anchorT[i]) / hopDur, 0, 1)
    e = minJerk(u)
    put(_anchorLocal, 0, lerp(js_at(anchorX, i - 1), anchorX[i], e))
    put(_anchorLocal, 1, lerp(js_at(anchorZ, i - 1), anchorZ[i], e))

def poseHandwrite(figure, base, opts=undefined, *_):
    """Evaluates a frame-pure handwriting pose at time `t` (seconds) along `plan`.

    Drives the writing instrument transform and coupled `inkTrace` (when `drive = true`),
    computes exact nib-to-paper contact from `anchors.nib` and the media's `page` frame,
    fits the articulated tripod grip (with clean mitt degradation), positions the steadying
    hand on the opposite margin, and tracks gaze gently across the writing line and inkwell.
    """
    plan, t, deskTopY, hand, drive, gazeWeight, out = fields(opts, plan=undefined, t=0, deskTopY=None, hand=None,
        drive=True, gazeWeight=0.9, out=None)
    if not plan:
        raise RangeError("poseHandwrite: plan from planHandwriting is required")
    pose = cloneBasePose(base, out)
    stage = figure.root.parent
    d = figure.dims
    s = d.scale
    writeHand = plan.hand if nil(hand) else hand
    otherHand = 1 - writeHand
    sideSign = 1 if writeHand == 0 else -1  # +1 for right hand (+pageX), -1 for left hand (-pageX)

    tc = clamp(t, 0, plan.duration)

    # Locate active timeline segment (linear scan on tiny segment list; zero alloc).
    seg = plan.segments[length(plan.segments) - 1]
    for i in range(length(plan.segments)):
        if tc <= plan.segments[i].t1 or i == length(plan.segments) - 1:
            seg = plan.segments[i]
            break

    # Ensure any open codex/sheaf turning leaf stays flat BEFORE querying the page anchor frame.
    if drive and callable(get(get(plan.media.userData, "api"), "setPageTurn")):
        plan.media.userData.api.setPageTurn(0)

    # Extract live page stage frame directly from contract anchor or node.
    if plan.surface.pageContract:
        anchorStageFrame(plan.surface.pageContract, stage, _pageFrame)
    else:
        nodeStageFrame(plan.surface.pageNode, stage, _pageFrame)
    pO, pX, pY, pZ = _pageFrame.origin, _pageFrame.x, _pageFrame.y, _pageFrame.z

    traceTime = 0
    penDown = False
    dipWeight = 0
    lean = plan.tool.lean
    phaseName = seg.kind

    if seg.kind == "write":
        traceTime = seg.traceT0 + clamp(tc - seg.t0, 0, seg.t1 - seg.t0)
        penDown = evalTraceLocal(plan, traceTime)
        writePageToStage(_pageFrame, _nibLocal[0], _nibLocal[1], _nibLocal[2], _nibStage)
        _gazePt.copy(_nibStage)
    elif seg.kind == "dip" and plan.inkwell:
        traceTime = seg.traceTime
        u = clamp((tc - seg.t0) / max(1e-9, seg.t1 - seg.t0), 0, 1)
        writePageToStage(_pageFrame, seg.fromX, plan.surface.surfaceLift, seg.fromZ, _prevPt)
        writePageToStage(_pageFrame, seg.toX, plan.surface.surfaceLift, seg.toZ, _nextPt)
        iwAnchors = plan.inkwell.userData.anchors
        nodeToStage(stage, iwAnchors.dip, _dipStage)
        nodeToStage(stage, iwAnchors.rimTouch, _rimStage)
        mouthLift = 0.022
        dipDepth = 0.0045
        overDipX = _dipStage.x
        overDipY = _rimStage.y + mouthLift
        overDipZ = _dipStage.z

        if u < 0.32:
            # Smooth curved transport from page to hover directly above inkwell mouth.
            k = minJerk(u / 0.32)
            arc = smoothBell(u / 0.32) * 0.055
            _nibStage.set(lerp(_prevPt.x, overDipX, k), lerp(_prevPt.y, overDipY, k) + arc, lerp(_prevPt.z, overDipZ,
                k))
            dipWeight = k
        elif u < 0.44:
            # Dip straight down into inkwell pool (4.5 mm below ink surface).
            k = minJerk((u - 0.32) / 0.12)
            _nibStage.set(overDipX, lerp(overDipY, _dipStage.y - dipDepth, k), overDipZ)
            dipWeight = 1
        elif u < 0.52:
            # Withdraw vertically out of neck to mouth clearance.
            k = minJerk((u - 0.44) / 0.08)
            _nibStage.set(overDipX, lerp(_dipStage.y - dipDepth, _rimStage.y + 0.008, k), overDipZ)
            dipWeight = 1
        elif u < 0.66:
            # Gentle wipe against the inkwell rim to shed the drop.
            v = (u - 0.52) / 0.14
            toRim = minJerkWindow(v, 0, 0.35, 0.68, 1)
            _nibStage.set(lerp(overDipX, _rimStage.x, toRim), lerp(_rimStage.y + 0.008, _rimStage.y + 0.001, toRim),
                lerp(overDipZ, _rimStage.z, toRim))
            dipWeight = 1
        else:
            # Smooth curved return to the next word start on the page.
            w = (u - 0.66) / 0.34
            k = minJerk(w)
            arc = smoothBell(w) * 0.055
            _nibStage.set(lerp(overDipX, _nextPt.x, k), lerp(_rimStage.y + 0.008, _nextPt.y, k) + arc, lerp(overDipZ,
                _nextPt.z, k))
            dipWeight = 1 - k
        lean = lerp(plan.tool.lean, 1.30, dipWeight)
        # Gaze leads the hand slightly to the inkwell and back to the page.
        gazeToWell = minJerkWindow(u, 0.04, 0.24, 0.68, 0.88)
        _gazePt.lerpVectors(_nextPt, _rimStage, gazeToWell)
        phaseName = "dip_pool" if u >= 0.32 and u <= 0.52 else "dip_rim" if u > 0.52 and u < 0.66 else "dip_transfer"
    else:
        # Thinking pause: nib hovers smoothly 6 mm above the page while head lifts slightly.
        traceTime = seg.traceTime
        u = clamp((tc - seg.t0) / max(1e-9, seg.t1 - seg.t0), 0, 1)
        hover = minJerkWindow(u, 0, 0.22, 0.78, 1)
        writePageToStage(_pageFrame, lerp(seg.fromX, seg.toX, minJerk(u)), plan.surface.surfaceLift + 0.007 * hover,
            lerp(seg.fromZ, seg.toZ, minJerk(u)), _nibStage)
        _gazePt.copy(_nibStage).addScaledVector(pY, 0.06 * hover)

    # Synchronize ink trace accumulation strictly with `traceTime`.
    if drive:
        if plan.trace:
            plan.trace.setTime(traceTime)
        elif get(plan.surface, "isLegacyFolio") and callable(get(get(plan.media.userData, "api"), "setInk")):
            ratio = clamp(traceTime / max(1e-6, plan.traceDuration), 0, 1)
            plan.media.userData.api.setInk(ratio * length(plan.surface.lines))

    # Forearm re-anchor state shapes gentle wrist azimuth without shifting nib contact.
    evalForearmAnchor(plan, traceTime)
    wristLag = clamp((_nibLocal[0] - _anchorLocal[0]) * 2.2, -0.14, 0.14) * (1 - dipWeight)

    # Pen shaft direction: leans up by `lean` above the page, angled back toward the writer's
    # writing-side shoulder/web, smoothly steeper during inkwell dips.
    writeLean = clamp(max(lean, 1.04), 0.78, 1.34)
    cosL = math.cos(writeLean)
    sinL = math.sin(writeLean)
    az = sideSign * (0.22 - wristLag * 0.4)
    _shaft.copy(pY).multiplyScalar(sinL).addScaledVector(pZ, cosL * math.cos(az)).addScaledVector(pX,
        cosL * math.sin(az)).normalize()

    # `anchor.z` of the pen grip maps to `fit.grip.palm` (~ -Z of hand = toward the writer's wrist).
    # Approaching from the writing side (+sideX, +pZ) orthogonal to `_shaft` keeps `penZ.y >= -0.22`
    # so the wrist sits comfortably above the page while the curled ulnar fingers graze the paper
    # cleanly with zero skin penetration at all figure heights.
    _sideX.copy(pX).multiplyScalar(sideSign)
    _wristRef.copy(_sideX).multiplyScalar(0.86).addScaledVector(pZ, 0.46 - wristLag * 0.3).addScaledVector(pY,
        lerp(0.16, 0.08, dipWeight)).normalize()
    _penZ.copy(_wristRef).addScaledVector(_shaft, -_wristRef.dot(_shaft)).normalize()
    _penY.crossVectors(_penZ, _shaft).normalize()
    _mBasis.makeBasis(_shaft, _penY, _penZ)
    _penQuat.setFromRotationMatrix(_mBasis)

    # Place writing instrument so `anchors.nib` lands on `_nibStage` with 0.000 mm error.
    if drive:
        alignPropAnchor(plan.pen, plan.tool.nibNode, stage, _nibStage, _penQuat)
        setPropHeld(plan.pen, True)

    # Fit & place the writing hand directly on the pen's contract tripod grip anchor.
    src = getToolFit(plan, figure)
    fit, drift = src.fit, src.drift
    writeH = pose.hands[writeHand]
    if drive:
        plan.pen.updateWorldMatrix(True, True)
    _placeOpts.hand = writeHand
    placeGrasp(writeH, fit, plan.tool.gripAnchor, figure, _placeOpts)
    # Slide the tripod hold gently up the barrel for taller hands / short nib offsets so the
    # curled middle/ring/little fingers clear the page cleanly while remaining within gripReach.
    minGripAlong = 0.037 * s
    gripClimb = max(0, minGripAlong - plan.tool.gripAlong)
    if gripClimb > 0:
        writeH.pos[0] += _shaft.x * gripClimb
        writeH.pos[1] += _shaft.y * gripClimb
        writeH.pos[2] += _shaft.z * gripClimb

    # Living tripod micro-articulation while writing (zero allocations, inside calm rates).
    if isArticulated(figure):
        drift.sample(tc, plan.shapeBuf)
        writeH.shape = plan.shapeBuf
    else:
        writeH.shape = HAND_PRESETS.writing_pinch

    surfaceY = pO.y - 0.014 if nil(deskTopY) else deskTopY
    floor = deskElbowFloor(surfaceY, s)
    writeH.floor = floor
    writeH.swivel = -0.52
    writeH.roll = 0

    # Non-writing steadying hand rests flat on the opposite page margin, sliding subtly down lines.
    # `flat_rest` skin extends 12.5 mm * s below its contact point; lifting contact by 14.8 mm * s
    # places the actual palmar skin flush on the page with zero penetration.
    flatPalmLift = 0.0148 * s if isArticulated(figure) else 0.004 * s
    lineProgressZ = clamp(_nibLocal[2], plan.surface.bounds.minZ, plan.surface.bounds.maxZ)
    if plan.surface.hasLeftPage and writeHand == 0:
        # Open codex: rest left palm on the facing left page.
        nodeStageFrame(plan.surface.pageLeftNode, stage, _pageFrame)
        _steadyPt.copy(_pageFrame.origin).addScaledVector(_pageFrame.x, -plan.surface.width
            * 0.46).addScaledVector(_pageFrame.y, flatPalmLift).addScaledVector(_pageFrame.z,
            clamp(lineProgressZ + 0.025, -plan.surface.height * 0.3, plan.surface.height * 0.34))
        _dorsal.copy(_pageFrame.y)
        _fingers.copy(_pageFrame.z).multiplyScalar(-0.88).addScaledVector(_pageFrame.x, 0.47).normalize()
    else:
        steadyX = min(plan.surface.bounds.minX - 0.025, plan.surface.width
            * 0.08) if writeHand == 0 else max(plan.surface.bounds.maxX + 0.025, plan.surface.width * 0.88)
        steadyZ = clamp(lineProgressZ + 0.03, plan.surface.bounds.minZ, plan.surface.bounds.maxZ + 0.04)
        writePageToStage(_pageFrame, steadyX, plan.surface.surfaceLift + flatPalmLift, steadyZ, _steadyPt)
        _dorsal.copy(pY)
        _fingers.copy(pZ).multiplyScalar(-0.86).addScaledVector(pX, sideSign * 0.50).normalize()
    handQuatFromDorsalAndFingers(_dorsal, _fingers, _steadyQuat)

    otherH = pose.hands[otherHand]
    setHandPos(otherH, _steadyPt.x, _steadyPt.y, _steadyPt.z)
    setHandQuat(otherH, _steadyQuat, 1)
    otherH.floor = floor
    otherH.swivel = -0.54
    otherH.roll = 0
    otherH.shape = HAND_POSES.flat_rest if isArticulated(figure) else HAND_PRESETS.rest_flat

    # Gentle seated writing lean + wrist-locked breathing + gaze tracking nib / inkwell.
    pose.spine.pitch = (pose.spine.pitch or 0) + 0.14
    applyReachLean(figure, pose, writeHand, _nibStage, 1, 0.28)
    applyDeskBreath(figure, pose, tc, _breathDesk)
    _gazeOpts.weight = gazeWeight
    applyGazeToward(figure, pose, _gazePt, _gazeOpts)

    pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="writing", phase="", traceTime=0, penDown=False,
        dipWeight=0))
    pose.activity.kind = "writing"
    pose.activity.phase = phaseName
    pose.activity.traceTime = traceTime
    pose.activity.penDown = penDown
    pose.activity.dipWeight = dipWeight
    return pose

def applyHandwrite(figure=undefined, base=undefined, opts=undefined, *_):
    """Evaluates and applies a handwriting pose directly to `figure`."""
    return figure.applyPose(poseHandwrite(figure, base, opts))

WRITING_ACTIVITY_CATALOG = freeze_data(Obj(planHandwriting=planHandwriting, poseHandwrite=poseHandwrite,
    applyHandwrite=applyHandwrite))
