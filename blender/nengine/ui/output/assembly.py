# SPDX-License-Identifier: GPL-3.0-or-later
"""Separate VSE sequence scene assembly and built-in Blender H.264/AAC MP4 rendering for PNG frames + local WAV."""
from dataclasses import dataclass
from math import isclose
import os
from pathlib import Path
import re
import struct
from tempfile import TemporaryDirectory
import wave

import aud
import bpy
import numpy as np

from ...crew import render_slot
from .formats import clear_optional_metadata, configure_mp4_export
from .files import publish
from .movie import finish_export

_PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'
_NATURAL_SPLIT_RE = re.compile(r'(\d+)')


def _natural_sort_key(path):
    parts = _NATURAL_SPLIT_RE.split(path.name)
    key = [(0, int(tok)) if tok.isdigit() else (1, tok.casefold()) for tok in parts]
    key.append((2, path.name))
    return key


def _resolve_path(raw_path):
    if isinstance(raw_path, Path):
        text = str(raw_path)
    elif isinstance(raw_path, str):
        text = raw_path.strip()
    else:
        raise TypeError(f'Expected a filesystem path, got {type(raw_path).__name__}')
    if not text:
        raise ValueError('Path must be non-empty')
    if text.startswith('//'):
        text = bpy.path.abspath(text)
    return Path(text).expanduser().resolve()


def _same_file(a, b):
    try:
        return a.resolve() == b.resolve() or (a.exists() and b.exists() and os.path.samefile(a, b))
    except OSError:
        return a == b


def inspect_png(path):
    """Validate a PNG header (first 26 bytes) and return exact pixel dimensions without decoding pixels."""
    p = _resolve_path(path)
    if not p.exists():
        raise FileNotFoundError(f'Missing PNG frame: {p}')
    if not p.is_file():
        raise ValueError(f'PNG frame path is not a regular file: {p}')
    try:
        with p.open('rb') as handle:
            head = handle.read(26)
    except OSError as exc:
        raise ValueError(f'Cannot read PNG frame "{p.name}": {exc}') from exc
    if len(head) < 26 or head[:8] != _PNG_SIGNATURE or head[12:16] != b'IHDR':
        raise ValueError(f'Malformed or non-PNG image file: {p.name}')
    width, height, bit_depth, color_type = struct.unpack('>IIBB', head[16:26])
    if width <= 0 or height <= 0:
        raise ValueError(f'Invalid PNG dimensions ({width}x{height}) in {p.name}')
    return {
        'path': str(p),
        'width': int(width),
        'height': int(height),
        'bit_depth': int(bit_depth),
        'color_type': int(color_type),
    }


def inspect_wav(path):
    """Read-only WAV header inspection using Python's standard `wave` module."""
    p = _resolve_path(path)
    if not p.exists():
        raise FileNotFoundError(f'Missing WAV audio file: {p}')
    if not p.is_file():
        raise ValueError(f'WAV audio path is not a regular file: {p}')
    try:
        with wave.open(str(p), 'rb') as wf:
            channels = int(wf.getnchannels())
            sampwidth = int(wf.getsampwidth())
            samplerate = int(wf.getframerate())
            nframes = int(wf.getnframes())
    except (wave.Error, EOFError, OSError) as exc:
        raise ValueError(f'Invalid or unreadable WAV file "{p.name}": {exc}') from exc
    if channels <= 0 or samplerate <= 0 or nframes <= 0:
        raise ValueError(
            f'WAV file "{p.name}" has invalid audio geometry '
            f'(channels={channels}, samplerate={samplerate}, samples={nframes})'
        )
    return {
        'path': str(p),
        'samplerate': samplerate,
        'channels': channels,
        'sampwidth': sampwidth,
        'nframes': nframes,
        'duration_sec': nframes / float(samplerate),
    }


def collect_png_frames(frames):
    """Resolve an ordered list of validated PNG frame paths from a directory or explicit path sequence."""
    if isinstance(frames, (str, Path)):
        root = _resolve_path(frames)
        if not root.exists():
            raise FileNotFoundError(f'PNG frame directory does not exist: {root}')
        if root.is_dir():
            candidates = [
                p for p in root.iterdir()
                if p.is_file() and not p.name.startswith('.') and p.suffix.lower() == '.png'
            ]
            candidates.sort(key=_natural_sort_key)
        elif root.is_file():
            candidates = [root]
        else:
            raise ValueError(f'Unsupported PNG frames input: {root}')
    else:
        try:
            raw_items = list(frames)
        except TypeError as exc:
            raise TypeError('frames must be a directory path or an ordered sequence of PNG paths') from exc
        candidates = [_resolve_path(item) for item in raw_items]

    if not candidates:
        raise ValueError('No PNG frames found')
    return candidates


def _group_by_directory(paths):
    """Group contiguous frame paths that share one parent directory."""
    runs = []
    offset = 0
    for path in paths:
        parent = path.parent
        if runs and runs[-1][0] == parent:
            runs[-1][2].append(path)
        else:
            runs.append((parent, offset, [path]))
        offset += 1
    return runs


def _strip_audio_info(strip):
    sound = getattr(strip, 'sound', None)
    if sound is None:
        return None
    ch_name = getattr(sound, 'channels', 'STEREO')
    ch_map = {'MONO': 1, 'STEREO': 2, 'STEREO_LFE': 3, 'SURROUND4': 4, 'SURROUND51': 6, 'SURROUND71': 8}
    return {
        'path': str(_resolve_path(sound.filepath)) if sound.filepath else '',
        'samplerate': int(getattr(sound, 'samplerate', 0) or 0),
        'channels': ch_map.get(ch_name, 2),
        'channels_enum': ch_name,
    }


def _configure_vse_color_passthrough(scene):
    """Keep already-rendered sRGB PNG pixels unaltered through Blender's VSE."""
    scene.render.use_sequencer = True
    scene.render.use_compositing = False
    scene.render.dither_intensity = 0.0
    if hasattr(scene, 'sequencer_colorspace_settings'):
        scene.sequencer_colorspace_settings.name = 'sRGB'
    view = scene.view_settings
    view.view_transform = 'Standard'
    view.look = 'None'
    view.exposure = 0.0
    view.gamma = 1.0
    if hasattr(view, 'use_curve_mapping'):
        view.use_curve_mapping = False
    if hasattr(view, 'use_white_balance'):
        view.use_white_balance = False


def _cleanup_new_sounds(sounds_before):
    for snd in list(bpy.data.sounds):
        if snd not in sounds_before and snd.users == 0:
            bpy.data.sounds.remove(snd)


def _remove_scene_safely(scene, sounds_before=None):
    if scene is not None and scene.name in bpy.data.scenes and len(bpy.data.scenes) > 1:
        bpy.data.scenes.remove(scene)
    if sounds_before is not None:
        _cleanup_new_sounds(sounds_before)


@dataclass
class SequenceBuildResult:
    scene: object
    scene_name: str
    frame_count: int
    width: int
    height: int
    fps: int
    fps_base: float
    frame_start: int
    frame_end: int
    duration_sec: float
    video_strips: list
    audio_strip: object
    audio_info: dict | None
    export_settings: dict
    warnings: list


def build_sequence_scene(
    frames,
    audio_path=None,
    *,
    scene_name='NoeticEngine Sequence',
    fps=60,
    fps_base=1.0,
    frame_start=1,
    audio_mixrate=48000,
    audio_bitrate=320,
    audio_channels='STEREO',
    audio_codec='AAC',
    crf='PERC_LOSSLESS',
    ffmpeg_preset='BEST',
    gopsize=60,
    trim_audio_to_video=True,
    require_uniform_size=True,
    require_even_dimensions=True,
    require_audio_match=False,
    video_channel=1,
    audio_channel=2,
    clear_metadata=True,
):
    """Build a separate VSE scene from ordered PNG frames and a local WAV file.

    Guarantees:
    - Separate new `bpy.types.Scene`; existing scenes, objects, actions and strips stay untouched.
    - Zero frame offset between frame 0 of PNG sequence and sample 0 of local WAV (`left_handle == frame_start`, `sound_offset == 0.0`).
    - Zero rescale (`resolution_x/y` matched to PNG IHDR, `resolution_percentage == 100`, `fit_method == 'ORIGINAL'`, scale 1.0).
    - Faithful sRGB pass-through (`Standard` view transform, `sRGB` sequencer color space, zero dither).
    - Explicit 60 fps and 48 kHz, H.264 MP4 high fidelity and AAC stereo 320k where available.
    - Built-in Blender only; fails cleanly without leftovers on missing or malformed input.
    """
    if not isinstance(fps, int) or fps <= 0:
        raise ValueError(f'fps must be a positive integer (got {fps!r})')
    if not isinstance(fps_base, (int, float)) or fps_base <= 0:
        raise ValueError(f'fps_base must be positive (got {fps_base!r})')
    if not isinstance(frame_start, int) or frame_start < 0:
        raise ValueError(f'frame_start must be a non-negative integer (got {frame_start!r})')
    if video_channel == audio_channel:
        raise ValueError('video_channel and audio_channel must be distinct')

    # 1. Validate every PNG frame BEFORE creating any scene or datablock.
    frame_paths = collect_png_frames(frames)
    first_meta = inspect_png(frame_paths[0])
    width, height = first_meta['width'], first_meta['height']

    for idx, frame_path in enumerate(frame_paths[1:], start=1):
        meta = inspect_png(frame_path)
        if require_uniform_size and (meta['width'] != width or meta['height'] != height):
            raise ValueError(
                f'Frame {idx} ("{frame_path.name}") size {meta["width"]}x{meta["height"]} '
                f'does not match frame 0 size {width}x{height} (no rescale permitted)'
            )

    if require_even_dimensions and ((width % 2) != 0 or (height % 2) != 0):
        raise ValueError(
            f'PNG dimensions {width}x{height} must be even for H.264 4:2:0 encoding without rescale'
        )

    # 2. Validate local audio file BEFORE mutating Blender data.
    warnings = []
    audio_abs = None
    audio_info = None
    if audio_path is not None and str(audio_path).strip() != '':
        audio_abs = _resolve_path(audio_path)
        if not audio_abs.exists():
            raise FileNotFoundError(f'Missing audio file: {audio_abs}')
        if not audio_abs.is_file():
            raise ValueError(f'Audio path is not a regular file: {audio_abs}')
        if audio_abs.suffix.lower() == '.wav':
            audio_info = inspect_wav(audio_abs)
            if audio_info['samplerate'] != int(audio_mixrate):
                msg = (
                    f'WAV sample rate is {audio_info["samplerate"]} Hz '
                    f'(requested export mixrate {int(audio_mixrate)} Hz)'
                )
                if require_audio_match:
                    raise ValueError(msg)
                warnings.append(msg)

    frame_count = len(frame_paths)
    effective_fps = fps / float(fps_base)
    duration_sec = frame_count / effective_fps
    frame_end = frame_start + frame_count - 1

    if audio_info is not None:
        frame_dur = 1.0 / effective_fps
        diff = audio_info['duration_sec'] - duration_sec
        if diff < -frame_dur:
            msg = (
                f'WAV duration ({audio_info["duration_sec"]:.4f} s) is shorter than video '
                f'({duration_sec:.4f} s) by {-diff:.4f} s'
            )
            if require_audio_match:
                raise ValueError(msg)
            warnings.append(msg)
        elif diff > frame_dur:
            warnings.append(
                f'WAV duration ({audio_info["duration_sec"]:.4f} s) exceeds video ({duration_sec:.4f} s); '
                f'output will end cleanly at frame {frame_end}'
            )

    # 3. Create isolated sequence scene; roll back completely if anything fails.
    sounds_before = set(bpy.data.sounds)
    seq_scene = bpy.data.scenes.new(scene_name or 'NoeticEngine Sequence')
    try:
        render = seq_scene.render
        render.resolution_x = width
        render.resolution_y = height
        render.resolution_percentage = 100
        render.pixel_aspect_x = 1.0
        render.pixel_aspect_y = 1.0
        render.use_border = False
        render.use_crop_to_border = False

        # Set explicit FPS BEFORE adding any sound strip so VSE frames audio at exact fps.
        export_settings = configure_mp4_export(
            seq_scene,
            fps=fps,
            fps_base=fps_base,
            crf=crf,
            ffmpeg_preset=ffmpeg_preset,
            gopsize=gopsize,
            with_audio=audio_abs is not None,
            audio_codec=audio_codec,
            audio_channels=audio_channels,
            audio_mixrate=audio_mixrate,
            audio_bitrate=audio_bitrate,
            clear_metadata=clear_metadata,
        )
        warnings.extend(export_settings.get('warnings', ()))

        _configure_vse_color_passthrough(seq_scene)

        seq_scene.frame_start = frame_start
        seq_scene.frame_end = frame_end
        seq_scene.frame_step = 1
        seq_scene.frame_current = frame_start
        seq_scene.sync_mode = 'AUDIO_SYNC'
        seq_scene.use_audio = True
        seq_scene.audio_volume = 1.0

        se = seq_scene.sequence_editor_create()
        video_strips = []
        for run_idx, (_parent, offset, group_paths) in enumerate(_group_by_directory(frame_paths)):
            strip_name = 'Frames' if run_idx == 0 else f'Frames_{run_idx + 1}'
            strip = se.strips.new_image(
                name=strip_name,
                filepath=str(group_paths[0]),
                channel=int(video_channel),
                frame_start=frame_start + offset,
                fit_method='ORIGINAL',
            )
            for extra_path in group_paths[1:]:
                strip.elements.append(extra_path.name)
            strip.colorspace_settings.name = 'sRGB'
            strip.alpha_mode = 'STRAIGHT'
            strip.transform.scale_x = 1.0
            strip.transform.scale_y = 1.0
            strip.transform.offset_x = 0.0
            strip.transform.offset_y = 0.0
            strip.transform.rotation = 0.0
            strip['ne_output_managed'] = 'ne_output_sequence_video'
            video_strips.append(strip)

        audio_strip = None
        if audio_abs is not None:
            audio_strip = se.strips.new_sound(
                name='Audio',
                filepath=str(audio_abs),
                channel=int(audio_channel),
                frame_start=frame_start,
            )
            audio_strip.sound_offset = 0.0
            audio_strip.left_handle_offset = 0.0
            audio_strip.volume = 1.0
            audio_strip.pan = 0.0
            if trim_audio_to_video and audio_strip.right_handle > frame_start + frame_count:
                audio_strip.right_handle = frame_start + frame_count
            audio_strip['ne_output_managed'] = 'ne_output_sequence_audio'
            if audio_info is None:
                audio_info = _strip_audio_info(audio_strip)

        seq_scene['ne_sequence_scene'] = True

        return SequenceBuildResult(
            scene=seq_scene,
            scene_name=seq_scene.name,
            frame_count=frame_count,
            width=width,
            height=height,
            fps=int(render.fps),
            fps_base=float(render.fps_base),
            frame_start=int(seq_scene.frame_start),
            frame_end=int(seq_scene.frame_end),
            duration_sec=duration_sec,
            video_strips=video_strips,
            audio_strip=audio_strip,
            audio_info=audio_info,
            export_settings=export_settings,
            warnings=warnings,
        )
    except Exception:
        _remove_scene_safely(seq_scene, sounds_before)
        raise


def _inspect_mp4_atoms(path):
    """Walk top-level ISO BMFF boxes read-only to locate `ftyp` and `moov` at any file size."""
    size = path.stat().st_size
    if size < 16:
        return {'valid_ftyp': False, 'has_avc1': False, 'has_mp4a': False, 'bytes': int(size)}
    valid_ftyp = False
    moov_bytes = b''
    max_moov = 16 * 1024 * 1024
    with path.open('rb') as handle:
        pos = 0
        steps = 0
        while pos + 8 <= size and steps < 256:
            steps += 1
            handle.seek(pos)
            header = handle.read(16)
            if len(header) < 8:
                break
            box_size, box_type = struct.unpack('>I4s', header[:8])
            hdr_len = 8
            if box_size == 1:
                if len(header) < 16:
                    break
                box_size = struct.unpack('>Q', header[8:16])[0]
                hdr_len = 16
            elif box_size == 0:
                box_size = size - pos
            if box_size < hdr_len or pos + box_size > size:
                break
            if pos == 0 and box_type == b'ftyp':
                valid_ftyp = True
            elif box_type == b'moov':
                payload_len = min(box_size - hdr_len, max_moov)
                handle.seek(pos + hdr_len)
                moov_bytes = handle.read(payload_len)
            pos += box_size
    return {
        'valid_ftyp': valid_ftyp,
        'has_avc1': b'avc1' in moov_bytes,
        'has_mp4a': b'mp4a' in moov_bytes,
        'bt709_limited': b'colrnclx\x00\x01\x00\x01\x00\x01\x00' in moov_bytes,
        'bytes': int(size),
    }


def verify_rendered_mp4(
    mp4_path,
    *,
    expected_width=None,
    expected_height=None,
    expected_frames=None,
    expected_fps=None,
    expect_audio=True,
    expected_samplerate=48000,
    expected_channels=2,
    check_non_silent=False,
):
    """Verify a rendered MP4 using Blender's built-in VSE MovieStrip and `aud` decoder only."""
    p = _resolve_path(mp4_path)
    errors = []
    warnings = []
    if not p.exists() or not p.is_file():
        return {
            'ok': False,
            'errors': [f'Missing rendered MP4: {p}'],
            'warnings': warnings,
            'container': None,
            'video': None,
            'audio': None,
        }

    container = _inspect_mp4_atoms(p)
    if not container['valid_ftyp']:
        errors.append('Output file does not start with an MP4 ftyp box')
    if not container['has_avc1']:
        errors.append('MP4 container metadata does not declare an H.264 (avc1) video track')
    if expect_audio and not container['has_mp4a']:
        warnings.append('MP4 container metadata did not report mp4a in sampled header/tail boxes')

    video_info = None
    audio_info = None
    sounds_before = set(bpy.data.sounds)
    probe_scene = bpy.data.scenes.new('_NE_VerifyMP4')
    try:
        probe_fps = int(round(expected_fps)) if expected_fps else 60
        probe_scene.render.fps = max(1, probe_fps)
        probe_scene.render.fps_base = 1.0
        se = probe_scene.sequence_editor_create()
        movie = se.strips.new_movie(name='ProbeVideo', filepath=str(p), channel=1, frame_start=1)
        elem = movie.elements[0] if movie.elements else None
        got_w = int(getattr(elem, 'orig_width', 0) or 0)
        got_h = int(getattr(elem, 'orig_height', 0) or 0)
        got_fps = float(getattr(elem, 'orig_fps', 0.0) or 0.0)
        got_frames = int(movie.right_handle - movie.left_handle)
        video_info = {
            'width': got_w,
            'height': got_h,
            'fps': got_fps,
            'frames': got_frames,
        }
        if expected_width is not None and got_w != int(expected_width):
            errors.append(f'Width mismatch: expected {expected_width}, got {got_w}')
        if expected_height is not None and got_h != int(expected_height):
            errors.append(f'Height mismatch: expected {expected_height}, got {got_h}')
        if expected_frames is not None and got_frames != int(expected_frames):
            errors.append(f'Frame count mismatch: expected {expected_frames}, got {got_frames}')
        if expected_fps is not None and not isclose(got_fps, float(expected_fps), abs_tol=0.05):
            errors.append(f'FPS mismatch: expected {expected_fps}, got {got_fps:.3f}')

        if expect_audio:
            try:
                snd = aud.Sound.file(str(p))
                rate, channels = snd.specs
                rate_i = int(round(rate))
                channels_i = int(channels)
                length_samples = int(snd.length)
                peak = None
                if check_non_silent:
                    # The decoder can return the padding of the last AAC block.
                    pcm = snd.data()[:length_samples]
                    if len(pcm) < length_samples - 1:
                        errors.append('The decoded sound ends before the audio track')
                    peak = float(np.max(np.abs(pcm))) if pcm.size else 0.0
                    if peak <= 1e-6:
                        errors.append('Audio track is completely silent')
                audio_info = {
                    'samplerate': rate_i,
                    'channels': channels_i,
                    'samples': length_samples,
                    'duration_sec': length_samples / float(rate_i) if rate_i > 0 else 0.0,
                    'peak': peak,
                }
                if expected_samplerate is not None and rate_i != int(expected_samplerate):
                    errors.append(f'Audio sample rate mismatch: expected {expected_samplerate}, got {rate_i}')
                if expected_channels is not None and channels_i != int(expected_channels):
                    errors.append(f'Audio channel count mismatch: expected {expected_channels}, got {channels_i}')
                if length_samples <= 0:
                    errors.append('Audio track has zero decoded samples')
                elif got_fps > 0 and rate_i > 0 and got_frames > 0:
                    target = round(got_frames * rate_i / got_fps)
                    # MP4 presentation times can be rounded in milliseconds.
                    if abs(length_samples - target) > rate_i / 1000 + 1:
                        errors.append(f'Audio duration mismatch: picture needs {target} samples, got {length_samples}')
            except Exception as exc:
                errors.append(f'Failed to decode audio track from MP4: {exc}')
    finally:
        _remove_scene_safely(probe_scene, sounds_before)

    return {
        'ok': len(errors) == 0,
        'errors': errors,
        'warnings': warnings,
        'container': container,
        'video': video_info,
        'audio': audio_info,
    }


def _collides_with_strip_inputs(scene, targets):
    se = scene.sequence_editor
    if not se:
        return None
    target_dirs = {t.parent for t in targets}
    for strip in se.strips_all:
        if strip.type == 'SOUND' and strip.sound and strip.sound.filepath:
            try:
                src = _resolve_path(strip.sound.filepath)
            except (TypeError, ValueError):
                continue
            if any(_same_file(src, t) for t in targets):
                return src
        elif strip.type == 'MOVIE' and getattr(strip, 'filepath', ''):
            try:
                src = _resolve_path(strip.filepath)
            except (TypeError, ValueError):
                continue
            if any(_same_file(src, t) for t in targets):
                return src
        elif strip.type == 'IMAGE' and strip.directory:
            try:
                d = _resolve_path(strip.directory)
            except (TypeError, ValueError):
                continue
            if d not in target_dirs:
                continue
            target_names = {t.name for t in targets if t.parent == d}
            for elem in strip.elements:
                if elem.filename in target_names:
                    return d / elem.filename
    return None


@render_slot(block=bpy.app.background)
def render_sequence_scene(
    scene,
    output_path,
    *,
    overwrite=False,
    verify=True,
    expect_audio=None,
    check_non_silent=False,
):
    """Render a configured sequence scene atomically to MP4 without switching the user's active scene."""
    if isinstance(scene, str):
        if scene not in bpy.data.scenes:
            raise KeyError(f'Unknown scene "{scene}"')
        seq_scene = bpy.data.scenes[scene]
    else:
        seq_scene = scene

    if seq_scene is None or not isinstance(seq_scene, bpy.types.Scene):
        raise TypeError('scene must be a bpy.types.Scene or scene name')
    if seq_scene.sequence_editor is None or len(seq_scene.sequence_editor.strips_all) == 0:
        raise ValueError(f'Sequence scene "{seq_scene.name}" has no strips to render')
    if seq_scene.frame_end < seq_scene.frame_start:
        raise ValueError(
            f'Invalid frame range {seq_scene.frame_start}..{seq_scene.frame_end} on "{seq_scene.name}"'
        )

    out_abs = _resolve_path(output_path)
    if out_abs.exists() and not overwrite:
        raise FileExistsError(f'Output file already exists (pass overwrite=True to replace): {out_abs}')
    if out_abs.exists() and out_abs.is_dir():
        raise ValueError(f'Output path is a directory: {out_abs}')

    hit = _collides_with_strip_inputs(seq_scene, (out_abs,))
    if hit is not None:
        raise ValueError(f'Output path collides with input media: {hit}')

    out_abs.parent.mkdir(parents=True, exist_ok=True)
    render = seq_scene.render
    old_filepath = render.filepath
    old_use_ext = render.use_file_extension

    has_audio = (
        expect_audio
        if expect_audio is not None
        else (render.ffmpeg.audio_codec != 'NONE' and any(s.type == 'SOUND' and not s.mute for s in seq_scene.sequence_editor.strips_all))
    )

    scratch = TemporaryDirectory(prefix='.sequence-', dir=out_abs.parent)
    part_path = Path(scratch.name) / 'export.mp4'
    try:
        render.filepath = str(part_path)
        render.use_file_extension = False
        with bpy.context.temp_override(scene=seq_scene):
            result = bpy.ops.render.render(animation=True, scene=seq_scene.name)
        if result != {'FINISHED'}:
            raise RuntimeError(f'Blender VSE render did not finish cleanly (returned {result})')
        if not part_path.exists() or part_path.stat().st_size == 0:
            raise RuntimeError(f'Rendered output was not written to {part_path}')

        finish_export(part_path)
        verification = None
        if verify:
            expected_frames = int(seq_scene.frame_end - seq_scene.frame_start + 1)
            expected_fps = render.fps / float(render.fps_base)
            ch_map = {'MONO': 1, 'STEREO': 2, 'SURROUND4': 4, 'SURROUND51': 6, 'SURROUND71': 8}
            verification = verify_rendered_mp4(
                part_path,
                expected_width=int(render.resolution_x),
                expected_height=int(render.resolution_y),
                expected_frames=expected_frames,
                expected_fps=expected_fps,
                expect_audio=bool(has_audio),
                expected_samplerate=int(render.ffmpeg.audio_mixrate) if has_audio else None,
                expected_channels=ch_map.get(render.ffmpeg.audio_channels, 2) if has_audio else None,
                check_non_silent=check_non_silent,
            )
            if not verification['ok']:
                raise RuntimeError('MP4 verification failed: ' + '; '.join(verification['errors']))

        publish(part_path, out_abs, overwrite)
        render.filepath = str(out_abs)
        render.use_file_extension = False
        return {
            'output': str(out_abs),
            'bytes': int(out_abs.stat().st_size),
            'scene': seq_scene.name,
            'frames': int(seq_scene.frame_end - seq_scene.frame_start + 1),
            'width': int(render.resolution_x),
            'height': int(render.resolution_y),
            'fps': render.fps / float(render.fps_base),
            'verification': verification,
        }
    except Exception:
        render.filepath = old_filepath
        render.use_file_extension = old_use_ext
        raise
    finally:
        scratch.cleanup()


def assemble_png_wav_mp4(
    frames,
    audio_path,
    output_path,
    *,
    keep_scene=False,
    overwrite=False,
    verify=True,
    check_non_silent=False,
    **build_kwargs,
):
    """One-call helper: build separate PNG + WAV VSE sequence scene and render H.264/AAC MP4.

    Leaves user's active scene, manual edits, scenes, actions, and strips untouched.
    When `keep_scene=False` (default), removes the temporary sequence scene after rendering.
    """
    sounds_before = set(bpy.data.sounds)
    built = build_sequence_scene(frames, audio_path=audio_path, **build_kwargs)
    try:
        rendered = render_sequence_scene(
            built.scene,
            output_path,
            overwrite=overwrite,
            verify=verify,
            expect_audio=built.audio_strip is not None,
            check_non_silent=check_non_silent,
        )
        return {
            **rendered,
            'scene_kept': bool(keep_scene),
            'scene_name': built.scene_name if keep_scene else None,
            'audio_info': built.audio_info,
            'export_settings': built.export_settings,
            'warnings': list(built.warnings),
        }
    finally:
        if not keep_scene:
            _remove_scene_safely(built.scene, sounds_before)
