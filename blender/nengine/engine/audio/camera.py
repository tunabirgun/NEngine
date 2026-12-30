# SPDX-License-Identifier: MIT
# Translated from src/audio/camera.js. Do not edit.
"""Offline listener for animated Three.js cameras, mono sources and explicit mesh blockers."""
import math
from ..js import (Float32Array, Float64Array, JsTypeError, Map, Obj, RangeError, Set, at as js_at, div, every, fields,
    for_each, from_end, get, irange, iround, is_finite, is_integer, is_number, is_view, length, merge, nil, pairs,
    power, rem, take, truthy, undefined)
from ..core.three import THREE
from .placement import equalPowerPan
from .mix import (filterSamples, lowpass, SOUNDTRACK_LIMITS, STEP_BACK, stepBackDb, voicesOverStreet)

def blocked(eye, target, walls, ray):
    beam = target.clone().sub(eye)
    ray.far = beam.length()
    if not ray.far:
        return False
    ray.set(eye, beam.normalize())
    if length(ray.intersectObjects(walls, False)):
        return True
    # A single-sided wall can face away from the lens.
    ray.set(target, beam.negate())
    return length(ray.intersectObjects(walls, False)) > 0

def sampleCameraAudio(sources, opts=undefined):
    """Return a Map keyed by source Object3D, with one sample per frame. update(frame, seconds)
    sets the pose before sampling, starting at frame zero. The last pose stays in the scene.
    Distances are metres and smoothing is the occlusion time constant in seconds.
    """
    camera, frames, fps, update, blockers, radius, smoothing, referenceDistance = fields(opts, camera=undefined,
        frames=undefined, fps=60, update=undefined, blockers=[], radius=0.18, smoothing=0.1, referenceDistance=1)
    if not is_integer(frames) or frames < 1 or not every([fps, radius, smoothing, referenceDistance],
            is_finite) or fps <= 0 or radius < 0 or smoothing < 0 or referenceDistance <= 0:
        raise RangeError("Invalid camera audio timing or distance")
    tracks = Map()
    for source in Set(sources):
        if not get(source, "isObject3D"):
            raise JsTypeError("Expected a source Object3D")
        tracks.set(source, Obj(distance=Float64Array(frames), pan=Float64Array(frames), gain=Float64Array(frames),
            occlusion=Float64Array(frames)))
    if not truthy(tracks.size):
        return tracks
    if not (get(camera, "isPerspectiveCamera") or get(camera, "isOrthographicCamera")) or any(not get(x,
            "isMesh") for x in blockers):
        raise JsTypeError("Expected a perspective or orthographic camera and mesh blockers")
    alpha = -math.expm1(div(-1, fps * smoothing)) if smoothing else 1
    ray = THREE.Raycaster()
    for i in irange(frames):
        undefined if nil(update) else update(i, div(i, fps))
        camera.updateProjectionMatrix()
        eye = camera.getWorldPosition(THREE.Vector3())
        offsets = [THREE.Vector3()]
        for mesh in blockers:
            mesh.updateWorldMatrix(True, False)
        if radius and len(blockers):
            for axis in [0, 1]:
                delta = THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, axis).setLength(radius)
                offsets.extend([delta, delta.clone().negate()])
        for source, track in tracks:
            pos = source.getWorldPosition(THREE.Vector3())
            distance = pos.distanceTo(eye)
            local = pos.clone().applyMatrix4(camera.matrixWorldInverse)
            track.distance[i] = distance
            track.gain[i] = referenceDistance / max(0.3, distance)
            track.pan[i] = max(-0.94, min(0.94, local.applyMatrix4(camera.projectionMatrix).x)) if local.z < 0 else 0
            shade = div(len([d for d in offsets if blocked(eye, pos.clone().add(d), blockers, ray)]),
                len(offsets)) if len(blockers) else 0
            prev = js_at(track.occlusion, i - 1) if i else shade
            track.occlusion[i] = prev + alpha * (shade - prev)
    return tracks

def validatePCM(pcm, *_):
    if not (isinstance(pcm, list) or is_view(pcm)) or not len(pcm):
        raise JsTypeError("Expected nonempty finite mono PCM")
    for i in range(len(pcm)):
        if not is_finite(pcm[i]):
            raise JsTypeError("Expected finite PCM samples")

def mixCameraAudio(cues, options=undefined):
    """Mix { source, pcm, start (seconds), kind ('dialogue', 'chatter' or 'foley'), gain (linear), id }
    cues at one sample rate. Options extend sampleCameraAudio. The ambience bed loops.
    PCM, voices and rest are unclipped [left, right] arrays. Audit each line against all
    other simultaneous voices, foley and ambience. Use chatter for background
    voices that should recede with the street and never trigger ducking.
    """
    if options is undefined:
        options = Obj()
    frames, fps, sampleRate, ambience, duckDb = fields(options, frames=undefined, fps=60, sampleRate=48000,
        ambience=None, duckDb=undefined)
    if duckDb is undefined:
        duckDb = STEP_BACK.db
    if not is_integer(sampleRate) or sampleRate < 8000 or not is_finite(duckDb) or duckDb < 0:
        raise RangeError("Expected integer sample rate >= 8000 and nonnegative duckDb")
    tracks = sampleCameraAudio([c.source for c in cues], options)
    count = iround(div(frames * sampleRate, fps))
    def stereo(n):
        return [Float64Array(n), Float64Array(n)]
    voices = stereo(count)
    rest = stereo(count)
    lines = []
    if ambience is not None:
        bed = ambience if isinstance(ambience, list) and not is_number(ambience[0]) else [ambience]
        if not len(bed) or len(bed) > 2:
            raise JsTypeError("Expected mono or stereo ambience")
        for_each(bed, validatePCM)
        if length(bed[0]) != length(from_end(bed, -1)):
            raise RangeError("Ambience channels differ in length")
        for k, ch in enumerate(rest):
            data = bed[rem(k, len(bed))]
            for i in range(count):
                ch[i] = data[rem(i, length(data))]
    for item in pairs(cues):
        index, part = take(item, 2)
        source, pcm_2, start, kind, gain, id = fields(part, source=undefined, pcm=undefined, start=0, kind="foley",
            gain=1, id=index)
        validatePCM(pcm_2)
        if not kind in ("foley", "dialogue", "chatter",) or not is_finite(start) or not is_finite(gain) or gain < 0:
            raise RangeError("Check cue kind, start and gain")
        offset = iround(start * sampleRate)
        a = max(0, offset)
        b = min(count, offset + len(pcm_2))
        if b <= a:
            continue
        track = tracks.get(source)
        filtered = filterSamples(pcm_2, [lowpass(2080, sampleRate)]) if any(x > 0 for x in track.occlusion) else None
        line = stereo(b - a) if kind == "dialogue" else None
        bus = voices if truthy(line) else rest
        for i in range(a, b):
            frame = min(frames - 1, div(i * fps, sampleRate))
            j = math.floor(frame)
            next_ = min(frames - 1, j + 1)
            def at(x=undefined, *_):
                return x[j] + (x[next_] - x[j]) * (frame - j)
            shade = at(track.occlusion)
            dry = js_at(pcm_2, i - offset)
            x = (dry * (1 - 0.94 * shade) + 0.67 * js_at(filtered, i - offset) * shade if truthy(filtered)
                else dry) * gain * at(track.gain)
            pan = equalPowerPan(at(track.pan))
            bus[0][i] += x * pan.left
            bus[1][i] += x * pan.right
            if truthy(line):
                line[0][i - a] = x * pan.left
                line[1][i - a] = x * pan.right
        if truthy(line):
            lines.append(Obj(id=id, a=a, b=b, start=div(a, sampleRate), end=div(b, sampleRate), line=line))
    if duckDb and len(lines):
        focus = Float32Array(count)
        for l in lines:
            lo = max(0, math.floor((l.start - STEP_BACK.before) * sampleRate))
            hi = min(count, math.ceil((l.end + STEP_BACK.after) * sampleRate))
            single = [l]
            for i in range(lo, hi):
                focus[i] = min(focus[i], stepBackDb(div(i, sampleRate), single, Obj(db=duckDb)))
        for i in range(count):
            gain = power(10, focus[i] / 20)
            rest[0][i] *= gain
            rest[1][i] *= gain
    pcm = [[x + rest[k][i] for i, x in enumerate(ch)] for k, ch in enumerate(voices)]
    def fn(opts):
        id, a, b, start, end, line = opts.id, opts.a, opts.b, opts.start, opts.end, opts.line
        others = [[voices[k][a + i] - x + rest[k][a + i] for i, x in enumerate(ch)] for k, ch in enumerate(line)]
        over = voicesOverStreet(line, others, [Obj(start=0, end=div(b - a, sampleRate))],
            Obj(sampleRate=sampleRate)).mean
        return Obj(id=id, start=start, end=end, over=over)
    report = [fn(v) for v in lines]
    violations = [merge(Obj(code="LINE_BURIED"), l) for l in [l for l in report if l.over < SOUNDTRACK_LIMITS.lineOver]]
    return Obj(pcm=pcm, voices=voices, rest=rest, sampleRate=sampleRate, tracks=tracks,
        audit=Obj(ok=not len(violations), lines=report, violations=violations))

