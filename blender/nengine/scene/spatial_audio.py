# SPDX-License-Identifier: GPL-3.0-or-later
"""Offline camera listener and stereo dialogue/foley stems for Blender."""
from math import expm1, isfinite

import aud
import bpy
import numpy as np
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

from ..engine.audio import mix
from ..engine.js import Obj


def _blocked(eye, target, walls):
    # Transform both endpoints so the finite range survives nonuniform scale.
    for mesh, inverse in walls:
        origin = inverse @ eye
        beam = inverse @ target - origin
        if beam.length > 0 and mesh.ray_cast(origin, beam.normalized(), distance=beam.length)[0]:
            return True
    return False


def sample_camera_audio(sources, *, scene=None, camera=None, blockers=(),
                        radius=.18, smoothing=.1, reference_distance=1.):
    """Sample the physical listener. See _camera_tracks for the per-frame fields."""
    return _camera_tracks(sources, scene=scene, camera=camera, blockers=blockers,
                          radius=radius, smoothing=smoothing, reference_distance=reference_distance)


def _camera_tracks(sources, *, scene=None, camera=None, blockers=(), radius=.18,
                   smoothing=.1, reference_distance=1., visual=False):
    """Return per-object distance, pan, gain and occlusion arrays from frame_start through frame_end.

    Sources are Blender objects (use an Empty on a moving head or foot). Only listed
    meshes block sound. Distances use metres, smoothing is a time constant in seconds.
    Without a camera override, follow the scene's camera cuts.
    """
    scene = scene or bpy.context.scene
    sources = tuple(dict.fromkeys(sources))
    blockers = tuple(blockers)
    if not all(map(isfinite, (radius, smoothing, reference_distance))) or min(radius, smoothing) < 0 or reference_distance <= 0:
        raise ValueError("Expected nonnegative radius and smoothing, positive reference distance")
    if any(not isinstance(obj, bpy.types.Object) for obj in sources):
        raise ValueError("Sources must be Blender objects")
    if any(not isinstance(obj, bpy.types.Object) or obj.type != 'MESH' for obj in blockers):
        raise ValueError("Blockers must be mesh objects")
    frames = range(scene.frame_start, scene.frame_end + 1)
    tracks = {obj: {k: np.empty(len(frames)) for k in ('distance', 'pan', 'gain', 'occlusion')} for obj in sources}
    for track in tracks.values():
        track['position'] = np.empty((len(frames), 3))
        track['in_frame'] = np.empty(len(frames), bool)
        track['hidden'] = np.empty(len(frames), bool)
    if not tracks:
        return tracks
    dt = scene.render.fps_base / scene.render.fps
    alpha = -expm1(-dt / smoothing) if smoothing else 1.
    scale = scene.unit_settings.scale_length
    previous = scene.frame_current, scene.frame_subframe
    layer = bpy.context.view_layer if scene == bpy.context.scene else scene.view_layers[0]
    with bpy.context.temp_override(scene=scene, view_layer=layer):
        try:
            for i, frame in enumerate(frames):
                scene.frame_set(frame)
                graph = bpy.context.evaluated_depsgraph_get()
                active = camera or scene.camera
                if not active or active.type != 'CAMERA':
                    raise ValueError("Expected a perspective or orthographic camera")
                cam = active.evaluated_get(graph)
                if cam.data.type not in ('PERSP', 'ORTHO'):
                    raise ValueError("Expected a perspective or orthographic camera")
                eye = cam.matrix_world.translation
                # Only sightlines follow parallel projection. A listener stays at the eye.
                parallel = visual and cam.data.type == 'ORTHO'
                backward = cam.matrix_world.col[2].xyz.normalized()
                walls = []
                for obj in blockers:
                    mesh = obj.evaluated_get(graph)
                    if not mesh.hide_render:
                        walls.append((mesh, mesh.matrix_world.inverted()))
                offsets = [Vector((0, 0, 0))]
                if radius and walls:
                    for axis in cam.matrix_world.to_3x3().col[:2]:
                        shift = axis.normalized() * (radius / scale)
                        offsets.extend((shift, -shift))
                for obj, track in tracks.items():
                    evaluated = obj.evaluated_get(graph)
                    pos = evaluated.matrix_world.translation
                    screen = world_to_camera_view(scene, cam, pos)
                    distance = (pos - eye).length * scale
                    track['position'][i] = tuple(pos * scale)
                    track['hidden'][i] = evaluated.hide_render
                    track['in_frame'][i] = (cam.data.clip_start <= screen.z <= cam.data.clip_end and
                                            0 <= screen.x <= 1 and 0 <= screen.y <= 1)
                    track['distance'][i] = distance
                    track['gain'][i] = reference_distance / max(.3, distance)
                    track['pan'][i] = max(-.94, min(.94, 2 * screen.x - 1)) if screen.z > 0 else 0.
                    hits = 0
                    for offset in offsets:
                        target = pos + offset
                        origin = target + backward*screen.z if parallel else eye
                        if visual and screen.z > cam.data.clip_start:
                            origin = origin.lerp(target, cam.data.clip_start/screen.z)
                        hits += _blocked(origin, target, walls)
                    shade = hits / len(offsets)
                    occlusion = track['occlusion']
                    occlusion[i] = shade if i == 0 or alpha == 1 else occlusion[i-1] + alpha * (shade - occlusion[i-1])
        finally:
            scene.frame_set(previous[0], subframe=previous[1])
    return tracks


def _filtered(pcm, rate, filters):
    sound = aud.Sound.buffer(np.ascontiguousarray(pcm, dtype='f4'), rate)
    for coeff in filters:
        sound = sound.filter(tuple(coeff.b), tuple(coeff.a))
    return sound.data().reshape(pcm.shape)


def _active_level(pcm, rate):
    weighted = _filtered(pcm, rate, mix.kFilters(rate))
    power = np.einsum('ij,ij->i', weighted, weighted, dtype='f8')
    cumulative = np.empty(len(power) + 1)
    cumulative[0] = 0.
    np.cumsum(power, out=cumulative[1:])
    return mix.activeLoudness(Obj(sum=cumulative, n=len(power), rate=rate), 0, len(power) / rate)


def _pcm(samples, *, stereo=False):
    pcm = np.asarray(samples, dtype='f4')
    valid_shape = pcm.ndim == 1 or stereo and pcm.ndim == 2 and pcm.shape[1] in (1, 2)
    if not valid_shape or not len(pcm) or not np.isfinite(pcm).all():
        raise ValueError("Expected finite mono PCM or a mono/stereo ambience bed")
    return pcm


def footfall_cues(events, sources, samples, *, gain=1.):
    """Use the same strike times as the snow mesh. No sound generation or file I/O.

    Map (actor, side) to a moving foot marker and surface names to nonempty
    lists of mono recordings. Cycle independently per actor and surface.
    """
    counters, cues = {}, []
    if not isfinite(gain) or gain < 0:
        raise ValueError('Expected a finite nonnegative gain')
    for hit in sorted(events, key=lambda h: h.time):
        key = (hit.actor, hit.surface)
        bank = samples[hit.surface]
        if not len(bank):
            raise ValueError('Empty footstep sound bank')
        i = counters.get(key, 0)
        counters[key] = i+1
        cues.append(dict(source=sources[hit.actor, hit.side], pcm=bank[i % len(bank)],
                         start=hit.time, gain=gain, kind='foley'))
    return cues


def mix_camera_audio(cues, *, scene=None, camera=None, blockers=(), sample_rate=48000,
                     ambience=None, reference_distance=1., radius=.18, smoothing=.1,
                     duck_db=mix.STEP_BACK.db):
    """Mix mono cues into float32 (samples, 2) PCM covering the inclusive scene range.

    Each cue has source (object), pcm, start (seconds from frame_start, default 0),
    kind ('dialogue', 'chatter' or 'foley', default 'foley'), optional id and gain (linear).
    Supply all samples at sample_rate. A short mono/stereo ambience bed loops.
    Output includes unclipped pcm, voices, rest, tracks and per-line audit against
    all competing sound, including overlapping voices.
    """
    scene = scene or bpy.context.scene
    if not isinstance(sample_rate, int) or sample_rate < 8000 or not isfinite(duck_db) or duck_db < 0:
        raise ValueError("Expected integer sample rate >= 8000 and nonnegative duck_db")
    fps = scene.render.fps / scene.render.fps_base
    frames = scene.frame_end - scene.frame_start + 1
    frame_indices = np.arange(frames)
    count = round(frames * sample_rate / fps)
    voices = np.zeros((count, 2), 'f4')
    rest = np.zeros_like(voices)
    if ambience is not None:
        bed = _pcm(ambience, stereo=True).reshape(len(ambience), -1)
        rest[:] = np.resize(bed, (count, bed.shape[1]))
    cues = list(cues)
    tracks = sample_camera_audio((c['source'] for c in cues), scene=scene, camera=camera,
                                 blockers=blockers, radius=radius, smoothing=smoothing,
                                 reference_distance=reference_distance)
    lines = []
    focus = np.zeros(count, 'f4')
    for i, cue in enumerate(cues):
        mono = _pcm(cue['pcm'])
        start = cue.get('start', 0.)
        gain = cue.get('gain', 1.)
        kind = cue.get('kind', 'foley')
        if kind not in ('foley', 'dialogue', 'chatter') or not isfinite(start) or not isfinite(gain) or gain < 0:
            raise ValueError("Check cue kind, start and gain")
        offset = round(start * sample_rate)
        a, b = max(0, offset), min(count, offset + len(mono))
        if b <= a:
            continue
        track = tracks[cue['source']]
        clock = np.arange(a, b) * (fps / sample_rate)
        pan, direct, shade = (np.interp(clock, frame_indices, track[k]) for k in ('pan', 'gain', 'occlusion'))
        dry = mono[a-offset:b-offset]
        if shade.any():
            behind = _filtered(mono[:b-offset], sample_rate, [mix.lowpass(2080, sample_rate)])[a-offset:]
            dry = dry * (1 - .94 * shade) + .67 * behind * shade
        angle = np.pi / 4 * (pan + 1)
        stereo = ((dry * direct * gain)[:, None] * np.column_stack((np.cos(angle), np.sin(angle)))).astype('f4')
        if kind != 'dialogue':
            rest[a:b] += stereo
            continue
        voices[a:b] += stereo
        lines.append((cue.get('id', i), a, b, stereo))
        # Merge overlapping duck envelopes by maximum, never compound attenuation.
        before = round(mix.STEP_BACK.before * sample_rate)
        after = round(mix.STEP_BACK.after * sample_rate)
        lo, hi = max(0, a-before), min(count, b+after)
        t = np.arange(lo, hi)
        ramp = np.minimum(1., np.minimum(1 + (t-a)/before, 1 + (b-t)/after))
        np.maximum(focus[lo:hi], ramp, out=focus[lo:hi])
    if lines and duck_db:
        rest *= (10 ** (-duck_db * (.5 - .5 * np.cos(np.pi * focus)) / 20))[:, None]
    pcm = voices + rest
    report = []
    for label, a, b, line in lines:
        others = (voices[a:b] - line) + rest[a:b]
        over = _active_level(line, sample_rate) - _active_level(others, sample_rate)
        report.append(dict(id=label, start=a/sample_rate, end=b/sample_rate, over=over))
    violations = [dict(code='LINE_BURIED', **row) for row in report if row['over'] < mix.SOUNDTRACK_LIMITS.lineOver]
    return dict(pcm=pcm, voices=voices, rest=rest, tracks=tracks, sample_rate=sample_rate,
                audit=dict(ok=not violations, lines=report, violations=violations))
