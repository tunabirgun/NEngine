# SPDX-License-Identifier: MIT
# Translated from src/core/director.js. Do not edit.
"""NEngine Seek-Safe Multi-World Scene Director

Coordinates multiple worlds inside a single scene graph, switching active
visibility per frame, evaluating bounded world-local `tLocal` time, story-
motivated orthographic camera choreography, the 13-slot fixed lighting rig,
editorial typography overlays, and deterministic 64-bit FNV-1a scene
signatures for Forward / Reverse / Seeded-Shuffled seek-parity checks.
"""
import math
from ..js import (Error, Map, Obj, RangeError, at, default, div, fields, fixed, freeze_data, get, includes, irange,
    iround, is_finite, is_integer, is_number, is_object, json_text, length, merge, nil, pairs, rem, same, slice_of,
    sort, text, truthy, undefined, with_getters)
from . import three as T
from .math import clamp, glide, weightedGlide, createDigest
from .camera import (createStageCamera, applyCamSpec, lerpCamSpec, bridgeCamSpec, fitCameraToBounds, cameraBasis,
    pointsOf)
from .lighting_rig import createLightingRig
from .overlay_composer import STAGE_SLIDE_DIP_CLEARANCE_FRAMES, createOverlayComposer, validateStageSlideSeparation
from .env import CC_SAFE_RATIO, FPS, resolveTheme

SHOT_TYPES = freeze_data(["establishing", "macro_push", "lateral_track", "vertical_crane", "stage_slide", "hold"])
MAX_STATIC_HOLD_SECONDS = 15
MAX_DARK_FRAMES = 8
CAMERA_TRANSITION_MODES = freeze_data(["cut", "crane", "track", "zoom", "glide"])

BAND_CENTRE = (0.07 + CC_SAFE_RATIO - 0.022) / 2

# ---------------------------------------------------------------------------
# ROOM_CAM Shot Builders
# ---------------------------------------------------------------------------
def establishing(subject, opts=undefined, *_):
    azimuth, elevation, arc, ease, aspect, offsetX = fields(opts, azimuth=45, elevation=21, arc=6, ease=1.07,
        aspect=undefined, offsetX=0)
    if aspect is undefined:
        aspect = 16 / 9
    bounds = pointsOf(subject) if subject and get(subject, "isObject3D") else subject
    def pan(spec, *_):
        return merge(spec, shiftX=-offsetX * 2 * spec.halfHeight * aspect)
    to = fitCameraToBounds(bounds, Obj(azimuth=azimuth, elevation=elevation, aspect=aspect))
    from_ = fitCameraToBounds(bounds, Obj(azimuth=azimuth - arc, elevation=elevation, aspect=aspect))
    return Obj({"type": "establishing", "from": pan(merge(from_, halfHeight=max(from_.halfHeight,
        to.halfHeight) * ease)), "to": pan(to)})

def macroPush(from_, focus, halfHeight, opts=undefined, *_):
    azimuth, elevation = fields(opts, azimuth=undefined, elevation=undefined)
    if azimuth is undefined:
        azimuth = from_.azimuth
    if elevation is undefined:
        elevation = from_.elevation
    up = cameraBasis(azimuth, elevation).up
    drop = halfHeight * (1 - 2 * BAND_CENTRE)
    return Obj({"type": "macro_push", "from": from_, "to": merge(from_, azimuth=azimuth, elevation=elevation,
        halfHeight=halfHeight, ccMatte=1, shiftX=0, target=[focus[0] - up.x * drop, focus[1] - up.y * drop,
        focus[2] - up.z * drop])})

def lateralTrack(from_, distance, *_):
    right = cameraBasis(from_.azimuth, from_.elevation).right
    return Obj({"type": "lateral_track", "from": from_, "to": merge(from_, target=[from_.target[0] + right.x * distance,
        from_.target[1], from_.target[2] + right.z * distance])})

def verticalCrane(from_, rise, elevationDelta=undefined, *_):
    if elevationDelta is undefined:
        elevationDelta = 0
    return Obj({"type": "vertical_crane", "from": from_, "to": merge(from_, target=[from_.target[0],
        from_.target[1] + rise, from_.target[2]], elevation=from_.elevation + elevationDelta)})
ROOM_CAM = freeze_data(Obj(
# Slow arrival framing an entire architectural bay or diorama at 18-24 deg
# elevation. `offsetX` shifts the stage horizontally (fraction of width)
# to leave a quiet margin for stationary datelines.
establishing=establishing, 
# Intimate push onto a hand, latch, instrument, or specimen centered in the
# caption-safe band.
macroPush=macroPush, lateralTrack=lateralTrack, verticalCrane=verticalCrane, stageSlide=lambda from_, metres, *_: Obj({"type": "stage_slide",
    "from": from_, "to": merge(from_, shiftX=(from_.shiftX or 0) + metres)}), hold=lambda spec, *_: Obj({"type": "hold",
    "from": spec, "to": spec})))

def shotAt(shots, frame):
    for shot in shots:
        if frame < shot.end:
            return shot
    return shots[len(shots) - 1]

def resolveShotTransition(prev, shot):
    """Resolves a smooth intra-world camera transition between `prev.to` and `shot.from`.
    Opt-in via `shot.transition` or `prev.transitionOut` (`'crane' | 'track' | 'zoom' | 'glide'`).
    Returns `null` when a hard cut is explicitly requested or no bridge is configured.
    """
    if not prev or not shot:
        return None
    if get(shot, "transition") is False or get(shot, "transition") == "cut" or get(get(shot, "transition"),
            "mode") == "cut":
        return None

    explicit = get(shot, "transition") if get(shot, "transition") and is_object(get(shot, "transition")) else None
    rawMode = (get(prev, "transitionOut") if isinstance(get(prev, "transitionOut"), str) and get(prev,
        "transitionOut") in ("crane", "track", "zoom", "glide",) else None) if nil(got := (get(shot,
        "transition") if isinstance(get(shot, "transition"), str) else None) if nil(got_2 := get(explicit,
        "mode")) else got_2) else got

    if not rawMode or rawMode == "cut":
        return None

    a = get(prev, "to")
    b = get(shot, "from")
    dTarget = math.hypot(b.target[0] - a.target[0], b.target[1] - a.target[1], b.target[2] - a.target[2])
    dAz = abs(rem(rem(b.azimuth - a.azimuth, 360) + 540, 360) - 180)
    dEl = abs(b.elevation - a.elevation)
    dHH = abs(math.log(max(1e-6, b.halfHeight) / max(1e-6, a.halfHeight)))
    dSh = abs((b.shiftX or 0) - (a.shiftX or 0))

    # Already geometrically continuous at the boundary.
    if dTarget < 1e-4 and dAz < 1e-3 and dEl < 1e-3 and dHH < 1e-4 and dSh < 1e-4:
        return None

    defaultFrames = 120
    defaultArcLift = 0
    defaultElevLift = 0
    defaultMaxHH = None

    if rawMode == "crane":
        defaultFrames = clamp(iround(114 + dTarget * 12), 114, 156)
        defaultArcLift = clamp((dTarget - 1.0) * 0.045, 0.04, 0.14) if dTarget > 1.2 else 0
        defaultElevLift = 1.6
        defaultMaxHH = 2.85
    elif rawMode == "track":
        defaultFrames = clamp(iround(118 + dTarget * 14), 120, 174)
        defaultArcLift = clamp((dTarget - 1.0) * 0.055, 0.05, 0.16) if dTarget > 1.2 else 0
        defaultElevLift = 0.7
        defaultMaxHH = 2.85

    shotLen = max(0, get(shot, "end") - get(shot, "start"))
    delayFrames = max(0, iround(default(get(explicit, "delayFrames"), 0)))
    maxAllowed = max(0, math.floor((shotLen - delayFrames) * 0.35))
    requestedFrames = max(0, iround(default(get(explicit, "frames"), defaultFrames)))
    frames = min(requestedFrames, maxAllowed)
    if frames < 2:
        return None

    return Obj(mode=rawMode, frames=frames, delayFrames=delayFrames, arcLift=default(get(explicit, "arcLift"),
        defaultArcLift), elevLift=default(get(explicit, "elevLift"), defaultElevLift),
        maxHalfHeight=explicit.maxHalfHeight if get(explicit, "maxHalfHeight") is not undefined else defaultMaxHH)

def evaluateShots(shots, frame):
    if not truthy(shots) or not len(shots):
        raise RangeError("director: a segment requires at least one shot")
    if frame <= shots[0].start:
        return shots[0]["from"]
    for i in range(len(shots)):
        shot = shots[i]
        if frame < shot.end:
            tr = resolveShotTransition(at(shots, i - 1), shot) if i > 0 else None
            if tr:
                tStart = shot.start + tr.delayFrames
                tEnd = tStart + tr.frames
                if frame <= tStart:
                    return at(shots, i - 1).to
                if frame < tEnd:
                    return bridgeCamSpec(at(shots, i - 1).to, shot["from"], div(frame - tStart, tr.frames), tr)
                return shot["from"] if shot.type == "hold" else lerpCamSpec(shot["from"], shot.to, weightedGlide(frame,
                    tEnd, shot.end - tEnd))
            return shot["from"] if shot.type == "hold" else lerpCamSpec(shot["from"], shot.to, weightedGlide(frame,
                shot.start, shot.end - shot.start))
    return shots[len(shots) - 1].to

def buildSegmentDipEnvelopes(timeline, opts=undefined):
    """Builds dark-out dip envelopes for segment transitions and optional closing
    fade-out. When passed into `mergeDarkEnvelopes` alongside interlude cards,
    outgoing dips and subsequent Part Cards fuse into one unbroken obsidian hold
    with zero incoming-world bleed.
    """
    fadeOutFrames, cards = fields(opts, fadeOutFrames=0, cards=[])
    envelopes = []
    if not truthy(timeline) or not len(timeline):
        return envelopes
    totalFrames = timeline[len(timeline) - 1].end

    for i in range(1, len(timeline)):
        prev = at(timeline, i - 1)
        seg = timeline[i]
        if seg.transition == "cut":
            # If a cut lands directly on an interlude card start, anchor darkness at seg.start
            # so the incoming world never flashes during the card's scene-fade lead.
            startsInterlude = any((c.type == "part_card" or c.type == "fullscreen_words") and same(c.startFrame,
                seg.start) for c in cards)
            if startsInterlude:
                envelopes.append(Obj(fadeOutStart=seg.start, darkStart=seg.start, darkEnd=seg.start,
                    fadeInEnd=seg.start, outCurve="glide", inCurve="glide", kind="cut_to_card"))
            continue
        rampOut = default(prev.dipFrames, 14)
        darkOut = min(MAX_DARK_FRAMES, default(prev.darkFrames, 4)) / 2
        rampIn = default(seg.dipFrames, 14)
        darkIn = min(MAX_DARK_FRAMES, default(seg.darkFrames, 4)) / 2
        envelopes.append(Obj(fadeOutStart=prev.end - darkOut - rampOut, darkStart=prev.end - darkOut,
            darkEnd=seg.start + darkIn, fadeInEnd=seg.start + darkIn + rampIn, outCurve="glide", inCurve="glide",
            kind="segment_dip"))

    if fadeOutFrames > 0:
        envelopes.append(Obj(fadeOutStart=totalFrames - 1 - fadeOutFrames, darkStart=totalFrames - 1, darkEnd=math.inf,
            fadeInEnd=math.inf, outCurve="glide", inCurve="glide", kind="fade_out"))
    return envelopes

def checkLockedAction(shot, fps, playback):
    """Long locked shots need visible action in every window. Sample the declared
    subject anchors at 3 Hz in screen space. Depth-only or hidden motion is
    insufficient. Use only with frame-pure worlds, since this seeks the scene.
    """
    if not playback or not isinstance(shot.motionSubjects, list) or not length(shot.motionSubjects):
        return False
    if not is_finite(fps) or fps <= 0 or not is_integer(shot.start) or not is_integer(shot.end) or shot.end <= shot.start:
        return False
    camera, evaluate, root = playback.camera, playback.evaluate, playback.root
    anchors = [root.getObjectByName(name) for name in shot.motionSubjects]
    if any(not anchor for anchor in anchors):
        return False
    count = math.ceil(div(shot.end - shot.start, fps * MAX_STATIC_HOLD_SECONDS))
    span = div(shot.end - shot.start, count)
    projected = T.Vector3()
    samples = [T.Box2() for _ in anchors]
    for i in range(count):
        for box in samples:
            box.makeEmpty()
        stop = shot.start + (i + 1) * span
        active = False
        for f in irange(math.ceil(shot.start + i * span), stop, max(1, iround(fps / 3))):
            if evaluate(f).pureCard:
                continue
            for j in range(len(anchors)):
                node = at(anchors, j)
                while node and node.visible:
                    node = node.parent
                if node:
                    continue
                projected.setFromMatrixPosition(anchors[j].matrixWorld).project(camera)
                if max(abs(projected.x), abs(projected.y), abs(projected.z)) > 1:
                    continue
                box = samples[j]
                box.expandByPoint(projected)
                if box.max.x - box.min.x >= 0.01 or box.max.y - box.min.y >= 0.01:
                    active = True
            if active:
                break
        if not active:
            return False
    return count > 0

def validateChoreography(segments, opts=undefined):
    """Validates camera choreography invariants: known shot types, contiguous shot
    ranges, establishing elevation bounds, anti-ping-pong zoom, static hold limits,
    and (when `cards` is provided) >= 48-frame Stage-Slide dip/card separation.
    """
    fps, cards, fadeOutFrames, minSlideDipGap, playback = fields(opts, fps=FPS, cards=None, fadeOutFrames=0,
        minSlideDipGap=STAGE_SLIDE_DIP_CLEARANCE_FRAMES, playback=None)
    issues = []
    for seg in segments:
        shots = seg.shots if truthy(seg.shots) else []
        still = 0
        for i, shot in pairs(shots):
            if not includes(SHOT_TYPES, shot.type):
                issues.append(f"{text(seg.world)}: unknown shot type \"{text(shot.type)}\"")
            if i and abs(shot.start - at(shots, i - 1).end) > 1e-9:
                issues.append(f"{text(seg.world)}: shot {text(i)} does not follow shot {text(i - 1)}")
            if shot.type == "establishing" and (shot.to.elevation < 18 or shot.to.elevation > 24):
                issues.append(f"{text(seg.world)}: establishing elevation {text(shot.to.elevation)} outside 18-24 deg")
            moved = shot.type != "hold" and json_text(shot["from"]) != json_text(shot.to)
            lockedAction = shot.type == "hold" and shot.motionSubjects and shot.end - shot.start > fps * MAX_STATIC_HOLD_SECONDS and checkLockedAction(shot,
                fps, playback)
            still = 0 if moved or lockedAction else still + (shot.end - shot.start)
            if div(still, fps) > MAX_STATIC_HOLD_SECONDS:
                issues.append(f"{text(seg.world)}: camera static for {fixed(div(still, fps), 1)} s (limit {MAX_STATIC_HOLD_SECONDS} s)")
            if i >= 1:
                prev = at(shots, i - 1)
                a = math.log(div(prev.to.halfHeight, prev["from"].halfHeight))
                b = math.log(div(shot.to.halfHeight, shot["from"].halfHeight))
                back = math.hypot(shot.to.target[0] - prev["from"].target[0], shot.to.target[1]
                    - prev["from"].target[1], shot.to.target[2] - prev["from"].target[2])
                if abs(a) > 0.08 and abs(a + b) < 0.03 and back < 0.05:
                    issues.append(f"{text(seg.world)}: shots {text(i - 1)} and {text(i)} ping-pong zoom")
    if isinstance(cards, list) and len(cards) > 0:
        sorted_ = sort(slice_of(segments), lambda a, b: default(a.start, 0) - default(b.start, 0))
        dipEnvelopes = buildSegmentDipEnvelopes(sorted_, Obj(fadeOutFrames=fadeOutFrames, cards=cards))
        slideGuard = validateStageSlideSeparation(cards, Obj(dipEnvelopes=dipEnvelopes, minGapFrames=minSlideDipGap,
            strict=False))
        for issue in slideGuard.issues:
            issues.append(issue.message)
    return Obj(ok=len(issues) == 0, issues=issues)

def createDirector(opts):
    """Creates a frame-pure multi-world scene director.

    Options:
      { theme = nightStudyTheme, width = 1920, height = 1080, fps = 60,
        worlds: [{ name, root, update(ctx), lighting(ctx), mirrors? }],
        segments: [{ world, start, end, tOffset?, shots, transition? }],
        cards = [], fadeOutFrames = 0, shadows = true,
        lighting = null }   // opt-in rig options: { areaLights: 0..4, atmosphere: true }
    """
    theme, width, height, fps, worlds, segments, cards, fadeOutFrames, shadows, lighting, loop, minSlideDipGap, strictStageSlideGap, warnStageSlideGap = fields(opts,
        theme=undefined, width=1920, height=1080, fps=FPS, worlds=undefined, segments=undefined, cards=[],
        fadeOutFrames=0, shadows=True, lighting=None, loop=False, minSlideDipGap=STAGE_SLIDE_DIP_CLEARANCE_FRAMES,
        strictStageSlideGap=False, warnStageSlideGap=True)
    resolvedTheme = resolveTheme(theme)
    scene = T.Scene()
    scene.background = T.Color(resolvedTheme.palette.ground)

    rig = createLightingRig(merge(Obj(shadows=shadows), lighting or Obj()))
    scene.add(rig.group)

    byName = Map()
    for world in worlds:
        if byName.has(world.name):
            raise RangeError(f"director: duplicate world \"{text(world.name)}\"")
        byName.set(world.name, world)
        scene.add(world.root)
        world.root.visible = False

    timeline = sort(slice_of(segments), lambda a, b: a.start - b.start)
    for i, seg in pairs(timeline):
        if not byName.has(seg.world):
            raise RangeError(f"director: segment references unknown world \"{text(seg.world)}\"")
        if i and not same(seg.start, at(timeline, i - 1).end):
            raise RangeError("director: segments must be contiguous")

    totalFrames = timeline[len(timeline) - 1].end
    aspect = div(width, height)
    camera = createStageCamera()
    segmentDipEnvelopes = buildSegmentDipEnvelopes(timeline, Obj(fadeOutFrames=fadeOutFrames, cards=cards))
    overlay = createOverlayComposer(Obj(width=width, height=height, theme=resolvedTheme, cards=cards,
        dipEnvelopes=segmentDipEnvelopes, minSlideDipGap=minSlideDipGap, strictStageSlideGap=strictStageSlideGap,
        warn=warnStageSlideGap))
    last = None

    def segmentAt(frame, *_):
        for seg in timeline:
            if frame < seg.end:
                return seg
        return timeline[len(timeline) - 1]

    def shotIndexAt(shots, frame):
        for i in range(len(shots)):
            if frame < shots[i].end:
                return i
        return len(shots) - 1

    def segmentShutterInfo(frame):
        seg = segmentAt(frame)
        shotIdx = shotIndexAt(seg.shots, frame)
        shot = seg.shots[shotIdx]
        segLoops = bool(seg.loop or loop and len(timeline) == 1)
        joinCut = length(seg.shots) > 1 and not resolveShotTransition(seg.shots[length(seg.shots) - 1], seg.shots[0])
        wraps = segLoops and not joinCut
        prevCut = shotIdx > 0 and not resolveShotTransition(at(seg.shots, shotIdx - 1), shot)
        nextCut = shotIdx + 1 < length(seg.shots) and not resolveShotTransition(shot, seg.shots[shotIdx + 1])
        minF = shot.start if prevCut else -math.inf if wraps and shotIdx == 0 else seg.start
        maxF = max(shot.start, shot.end
            - 1) if nextCut else math.inf if wraps and shotIdx == length(seg.shots) - 1 else max(seg.start, seg.end - 1)
        return Obj(seg=seg, shotIdx=shotIdx, shot=shot, wraps=wraps, minF=minF, maxF=maxF)

    def shutterWindow(frameRaw=undefined, shutter=undefined, *_):
        """Computes the continuous frame interval `[start, end]` sampled by a shutter of
        length `shutter` around integer `frame`. Looped films wrap seamlessly across
        frame 0 and the end; non-looped films and hard scene/camera cuts stay inside
        the shot by opening one-sided at the first frame and closing one-sided at the last.
        """
        frame = clamp(iround(frameRaw), 0, totalFrames - 1)
        if not shutter > 0:
            return Obj(start=frame, end=frame, wraps=False)
        src = segmentShutterInfo(frame)
        wraps, minF, maxF = src.wraps, src.minF, src.maxF
        start = frame - 0.5 * shutter
        end = frame + 0.5 * shutter
        if start < minF:
            start = minF
            end = min(maxF, minF + shutter)
        elif end > maxF:
            end = maxF
            start = max(minF, maxF - shutter)
        return Obj(start=start, end=end, wraps=wraps)

    def evaluate(frameRaw, opts=undefined, *_):
        nonlocal last
        opts = default(opts, Obj())
        moment = opts.moment
        if moment is undefined:
            moment = 0
        if not is_number(moment) or not is_finite(moment):
            raise RangeError(f"director.evaluate: moment must be a finite number (got {text(moment)})")
        frame = clamp(iround(frameRaw), 0, totalFrames - 1)
        src = segmentShutterInfo(frame)
        seg, shot, wraps, minF, maxF = src.seg, src.shot, src.wraps, src.minF, src.maxF
        world = byName.get(seg.world)

        for w in worlds:
            w.root.visible = w == world

        poseFrame = frame
        camFrame = frame
        if moment != 0:
            raw = frame + moment
            if wraps and raw >= minF and raw <= maxF:
                len_ = max(1, seg.end - seg.start)
                poseFrame = seg.start + rem(rem(raw - seg.start, len_) + len_, len_)
                camFrame = poseFrame
            else:
                poseFrame = clamp(raw, max(seg.start, minF), min(max(seg.start, seg.end - 1e-6), maxF))
                camFrame = poseFrame

        ctx = Obj(frame=poseFrame, fLocal=poseFrame - seg.start, tLocal=(seg.tOffset or 0) + div(poseFrame - seg.start,
            fps), u=(poseFrame - seg.start) / max(1, seg.end - seg.start), fps=fps, segment=seg)

        world.update(ctx)
        board = overlay.update(frame)
        spec = merge(evaluateShots(seg.shots, camFrame))
        # Convert editorial 4K-reference stage slide into an orthographic frustum pan in metres.
        spec.shiftX = (spec.shiftX or 0) - board.stageShiftPx / 3840 * (2 * spec.halfHeight * aspect)
        applyCamSpec(camera, spec, aspect)

        # Update only the active world and rig hierarchies (skip hidden worlds).
        world.root.updateMatrixWorld(True)
        rig.apply(world.lighting(ctx), Obj(focus=spec.target, tLocal=ctx.tLocal))

        # Unified merged envelope: segment dips + Part Card / interlude holds never fight or bleed.
        dip = clamp(1 - board.stageVisibility)

        last = Obj(frame=frame, world=world, segment=seg, shot=shot, subjects=shot.subjects if truthy(shot.subjects)
            else None, ctx=ctx, camSpec=spec, dip=dip, ccMatte=spec.ccMatte or 0, overlay=board,
            pureCard=board.pureCard or dip >= 1 - 1e-9, mirrors=world.mirrors if truthy(world.mirrors) else [])
        return last

    def signature(frame, *_):
        """Streaming 64-bit FNV-1a digest of every visible transform, dynamic vertex
        buffer, emitter intensity, light/FX state, camera matrix, dip, and overlay.
        """
        if frame is not undefined:
            evaluate(frame)
        digest = createDigest()
        def visit(o, *_):
            if not o.visible:
                return
            if get(get(get(o.userData, "figure"), "garments"), "resting") is True or get(get(o.userData, "nxGarments"),
                    "resting") is True:
                who = get(o.userData.figure, "name") or o.userData.nxFigureName or o.name or "unnamed figure"
                raise Error(f"computeSceneSignature: clothes of {text(who)} are resting (frozen inside restClothes() / garments.rest()). "
                    + "Run checks that read drawn clothes outside restClothes() so garments drape for each pose.")
            digest.mixArray(o.matrixWorld.elements)
            if get(o, "isMesh"):
                mat = o.material
                if get(mat, "emissiveIntensity") is not undefined:
                    digest.mix(mat.emissiveIntensity)
                if get(mat, "opacity") is not undefined:
                    digest.mix(mat.opacity)
                if o.userData.nxDynamicGeometry and get(get(o.geometry, "attributes"), "position"):
                    digest.mixArray(o.geometry.attributes.position.array)
            for child in o.children:
                visit(child)
        visit(scene)
        rig.mixInto(digest)
        digest.mixArray(camera.matrixWorld.elements)
        digest.mixArray(camera.projectionMatrix.elements)
        digest.mix(last.dip)
        digest.mix(last.ccMatte)
        digest.mix(last.overlay.stageShiftPx)
        digest.mix(last.overlay.stageVisibility)
        digest.mixBytes(last.overlay.key)
        digest.mixBytes(last.world.name)
        return digest.hex()

    choreography = validateChoreography(timeline, Obj(fps=fps, playback=Obj(camera=camera, evaluate=evaluate,
        root=scene)))
    if last:
        evaluate(timeline[0].start)

    def state(*_):
        return last
    return with_getters(Obj(scene=scene, camera=camera, rig=rig, overlay=overlay, theme=resolvedTheme, worlds=worlds,
        timeline=timeline, totalFrames=totalFrames, fps=fps, width=width, height=height, aspect=aspect, loop=loop,
        choreography=choreography, stageSlideGuard=overlay.stageSlideGuard, dipEnvelopes=overlay.mergedEnvelopes,
        evaluate=evaluate, shutterWindow=shutterWindow, signature=signature, segmentAt=segmentAt,
        worldByName=lambda name=undefined, *_: byName.get(name), state=undefined), state=state)

def computeSceneSignature(director, frame=undefined):
    return director.signature(frame)

