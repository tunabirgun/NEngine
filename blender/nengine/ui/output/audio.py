# SPDX-License-Identifier: GPL-3.0-or-later
"""Sound cue validation, VSE audio placement, timing, gain/pan/ducking curves and built-in mixdown."""
import json
from math import isfinite, log10
from pathlib import Path
from tempfile import TemporaryDirectory

import aud
import bpy
import numpy as np

from .assembly import _collides_with_strip_inputs, _resolve_path, inspect_wav
from .files import publish

MANAGED_AUDIO_TAG = 'ne_output_audio'
MAX_CUE_JSON_BYTES = 4 * 1024 * 1024


def effective_fps(scene):
    """Return effective scene frame rate in frames per second."""
    base = float(scene.render.fps_base) if scene.render.fps_base else 1.0
    return float(scene.render.fps) / base


def seconds_to_frame(seconds, *, fps=60.0, fps_base=1.0, frame_start=1):
    """Convert non-negative or signed timeline seconds to an integer Blender frame."""
    if not isinstance(seconds, (int, float)) or isinstance(seconds, bool) or not isfinite(seconds):
        raise ValueError(f'seconds must be a finite number (got {seconds!r})')
    rate = float(fps) / float(fps_base)
    if not (rate > 0 and isfinite(rate)):
        raise ValueError(f'Invalid frame rate ({fps}/{fps_base})')
    return int(frame_start) + int(round(float(seconds) * rate))


def frame_to_seconds(frame, *, fps=60.0, fps_base=1.0, frame_start=1):
    """Convert a Blender frame index to seconds relative to `frame_start`."""
    if not isinstance(frame, (int, float)) or isinstance(frame, bool) or not isfinite(frame):
        raise ValueError(f'frame must be a finite number (got {frame!r})')
    rate = float(fps) / float(fps_base)
    if not (rate > 0 and isfinite(rate)):
        raise ValueError(f'Invalid frame rate ({fps}/{fps_base})')
    return (float(frame) - float(frame_start)) / rate


def db_to_linear(db):
    """Convert decibels to linear amplitude multiplier."""
    if not isinstance(db, (int, float)) or isinstance(db, bool) or not isfinite(db):
        raise ValueError(f'db must be finite (got {db!r})')
    return 10.0 ** (float(db) / 20.0)


def linear_to_db(gain):
    """Convert linear amplitude to decibels."""
    if not isinstance(gain, (int, float)) or isinstance(gain, bool) or not isfinite(gain) or gain < 0:
        raise ValueError(f'gain must be finite and >= 0 (got {gain!r})')
    return -float('inf') if gain == 0 else 20.0 * log10(float(gain))


def _ensure_sequencer(scene):
    return scene.sequence_editor or scene.sequence_editor_create()


def _strip_fcurve_prefix(strip_name):
    escaped = strip_name.replace('\\', '\\\\').replace('"', '\\"')
    return f'sequence_editor.strips_all["{escaped}"].'


def remove_strip_fcurves(scene, strip_name):
    """Remove only F-Curves targeting `strip_name` on `scene.animation_data.action`."""
    anim = getattr(scene, 'animation_data', None)
    action = anim.action if anim else None
    if action is None:
        return 0
    prefix = _strip_fcurve_prefix(strip_name)
    removed = 0
    for layer in getattr(action, 'layers', ()):
        for strip in getattr(layer, 'strips', ()):
            for bag in getattr(strip, 'channelbags', ()):
                stale = [fc for fc in bag.fcurves if fc.data_path.startswith(prefix)]
                for fc in stale:
                    bag.fcurves.remove(fc)
                    removed += 1
    return removed


def find_free_channel(se, start_frame, end_frame, preferred=2, max_channel=64):
    """Find the lowest VSE channel >= `preferred` that does not overlap `[start_frame, end_frame)`."""
    ch = max(1, int(preferred))
    while ch <= max_channel:
        clash = any(
            s.channel == ch and s.left_handle < end_frame and s.right_handle > start_frame
            for s in se.strips
        )
        if not clash:
            return ch
        ch += 1
    return max(1, int(preferred))


def _resolve_cue_file(raw_file, audio_dir=None):
    if not isinstance(raw_file, str) or not raw_file.strip():
        return None
    text = raw_file.strip()
    if text.startswith('//'):
        text = bpy.path.abspath(text)
    p = Path(text).expanduser()
    if p.is_absolute():
        return p.resolve()
    if audio_dir is not None:
        base = _resolve_path(audio_dir)
        direct = (base / p).resolve()
        if direct.exists():
            return direct
        if not p.suffix:
            for ext in ('.wav', '.flac', '.ogg', '.mp3', '.aac', '.m4a'):
                candidate = (base / f'{text}{ext}').resolve()
                if candidate.exists():
                    return candidate
        return direct
    return p.resolve()


def _placement_from_engine(cue, listener=None, space='open'):
    """Compute optional NEngine acoustic placement (gain/pan) via translated engine.audio."""
    try:
        from ...engine import js
        from ...engine.audio import placement as eng_placement
    except Exception:
        return None
    level = cue.get('level')
    pos = cue.get('position')
    if not level or not (isinstance(pos, (list, tuple)) and len(pos) == 3):
        return None
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and isfinite(v) for v in pos):
        return None
    src = js.Obj(
        level=str(level),
        position=[float(pos[0]), float(pos[1]), float(pos[2])],
        offsetDb=float(cue.get('offsetDb', cue.get('offset_db', 0.0)) or 0.0),
        obstruction=cue.get('obstruction', 0),
        turned=float(cue.get('turned', 0.0) or 0.0),
    )
    opts = js.Obj(space=space)
    if listener:
        opts.listener = js.Obj(**listener)
    try:
        res = eng_placement.planPlacement(src, opts)
    except Exception:
        return None
    # Reference normal speech (-20 LUFS) maps to linear volume 1.0 in VSE.
    lufs = float(res.lufs)
    rel_db = max(-48.0, min(12.0, lufs - (-20.0)))
    return {
        'volume': db_to_linear(rel_db),
        'pan': max(-1.0, min(1.0, float(res.pan))),
        'delay': float(res.delay),
        'lufs': lufs,
    }


def validate_audio_cues(cues, *, audio_dir=None, allow_missing_files=False):
    """Validate audio cue descriptors without mutating any Blender scene.

    Returns `{'valid': [...], 'skipped': [...], 'errors': [...]}`.
    """
    if not isinstance(cues, (list, tuple)):
        return {
            'valid': [],
            'skipped': [],
            'errors': ['Audio cues must be a list or tuple of cue dictionaries'],
        }

    valid = []
    skipped = []
    errors = []

    for idx, raw in enumerate(cues):
        if not isinstance(raw, dict):
            msg = f'Cue #{idx}: expected dict, got {type(raw).__name__}'
            errors.append(msg)
            skipped.append({'index': idx, 'reason': msg})
            continue

        cue_id = str(raw.get('id') or raw.get('name') or f'cue_{idx}')

        # Timing: accepts `start` (seconds) or `frame` / `start_frame`.
        has_frame = 'frame' in raw or 'start_frame' in raw
        has_sec = 'start' in raw or 'start_seconds' in raw
        start_sec = raw.get('start', raw.get('start_seconds'))
        start_frame = raw.get('frame', raw.get('start_frame'))

        if has_frame and start_frame is not None:
            if not isinstance(start_frame, (int, float)) or isinstance(start_frame, bool) or not isfinite(start_frame):
                msg = f'Cue "{cue_id}": start frame must be finite'
                errors.append(msg)
                skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
                continue
            start_frame = int(round(start_frame))
            start_sec = None
        elif has_sec and start_sec is not None:
            if not isinstance(start_sec, (int, float)) or isinstance(start_sec, bool) or not isfinite(start_sec):
                msg = f'Cue "{cue_id}": start seconds must be finite'
                errors.append(msg)
                skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
                continue
            start_sec = float(start_sec)
            start_frame = None
        else:
            msg = f'Cue "{cue_id}": missing start time (seconds or frame)'
            errors.append(msg)
            skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
            continue

        duration = raw.get('duration', raw.get('duration_seconds'))
        if duration is not None:
            if not isinstance(duration, (int, float)) or isinstance(duration, bool) or not isfinite(duration) or duration <= 0:
                msg = f'Cue "{cue_id}": duration must be a positive finite number'
                errors.append(msg)
                skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
                continue
            duration = float(duration)

        offset = raw.get('offset', raw.get('sound_offset', 0.0))
        if not isinstance(offset, (int, float)) or isinstance(offset, bool) or not isfinite(offset) or offset < 0:
            msg = f'Cue "{cue_id}": offset must be finite and >= 0'
            errors.append(msg)
            skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
            continue
        offset = float(offset)

        volume = raw.get('volume')
        gain_db = raw.get('gain_db', raw.get('offsetDb', raw.get('offset_db')))
        if volume is not None:
            if not isinstance(volume, (int, float)) or isinstance(volume, bool) or not isfinite(volume) or volume < 0:
                msg = f'Cue "{cue_id}": volume must be finite and >= 0'
                errors.append(msg)
                skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
                continue
            volume = float(volume)
        elif gain_db is not None:
            if not isinstance(gain_db, (int, float)) or isinstance(gain_db, bool) or not isfinite(gain_db):
                msg = f'Cue "{cue_id}": gain_db must be finite'
                errors.append(msg)
                skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
                continue
            gain_db = float(gain_db)

        pan = raw.get('pan', 0.0)
        if not isinstance(pan, (int, float)) or isinstance(pan, bool) or not isfinite(pan) or not (-1.0 <= pan <= 1.0):
            msg = f'Cue "{cue_id}": pan must be in [-1, 1]'
            errors.append(msg)
            skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
            continue
        pan = float(pan)

        channel = raw.get('channel')
        if channel is not None:
            if not isinstance(channel, int) or isinstance(channel, bool) or channel < 1 or channel > 128:
                msg = f'Cue "{cue_id}": channel must be an integer in 1..128'
                errors.append(msg)
                skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
                continue

        curve = raw.get('curve')
        norm_curve = None
        if curve is not None:
            if not isinstance(curve, (list, tuple)):
                msg = f'Cue "{cue_id}": curve must be a list of [seconds, db] pairs'
                errors.append(msg)
                skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
                continue
            bad_pt = False
            pts = []
            for pt in curve:
                if (
                    not isinstance(pt, (list, tuple))
                    or len(pt) != 2
                    or not all(isinstance(v, (int, float)) and not isinstance(v, bool) and isfinite(v) for v in pt)
                ):
                    bad_pt = True
                    break
                pts.append((float(pt[0]), float(pt[1])))
            if bad_pt:
                msg = f'Cue "{cue_id}": malformed curve point (expected [seconds, db])'
                errors.append(msg)
                skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
                continue
            norm_curve = pts

        raw_file = raw.get('filepath', raw.get('file'))
        resolved = _resolve_cue_file(raw_file, audio_dir=audio_dir)
        if resolved is None:
            msg = f'Cue "{cue_id}": missing file path'
            errors.append(msg)
            skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
            continue
        if not resolved.exists() or not resolved.is_file():
            msg = f'Cue "{cue_id}": audio file not found ({resolved.name})'
            if not allow_missing_files:
                errors.append(msg)
                skipped.append({'index': idx, 'id': cue_id, 'reason': msg})
                continue

        valid.append({
            'id': cue_id,
            'filepath': str(resolved),
            'start_seconds': start_sec,
            'start_frame': start_frame,
            'duration_seconds': duration,
            'offset': offset,
            'volume': volume,
            'gain_db': gain_db,
            'pan': pan,
            'channel': channel,
            'mute': bool(raw.get('mute', False)),
            'speech': bool(raw.get('speech', False)),
            'level': raw.get('level'),
            'position': raw.get('position'),
            'obstruction': raw.get('obstruction', 0),
            'turned': raw.get('turned', 0.0),
            'curve': norm_curve,
        })

    return {'valid': valid, 'skipped': skipped, 'errors': errors}


def load_audio_cues_json(filepath):
    """Load an audio cue list from a standalone JSON file or `.studio.json` document."""
    p = _resolve_path(filepath)
    if not p.exists() or not p.is_file():
        raise FileNotFoundError(f'Audio cue JSON file not found: {p}')
    if p.stat().st_size > MAX_CUE_JSON_BYTES:
        raise ValueError(f'Audio cue JSON exceeds {MAX_CUE_JSON_BYTES // (1024 * 1024)} MiB safety limit')
    try:
        doc = json.loads(p.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f'Malformed audio cue JSON "{p.name}": {exc}') from exc
    if isinstance(doc, list):
        return doc
    if isinstance(doc, dict):
        if isinstance(doc.get('cues'), list):
            return doc['cues']
        audio_sec = doc.get('audio')
        if isinstance(audio_sec, dict) and isinstance(audio_sec.get('cues'), list):
            return audio_sec['cues']
    raise ValueError('Audio cue JSON must be a list of cues, {"cues": [...]}, or {"audio": {"cues": [...]}}')


def place_audio_file(
    scene,
    filepath,
    *,
    start_seconds=0.0,
    start_frame=None,
    channel=2,
    name=None,
    volume=1.0,
    gain_db=None,
    pan=0.0,
    sound_offset=0.0,
    duration_seconds=None,
    mute=False,
    avoid_overlap=True,
    managed_tag=MANAGED_AUDIO_TAG,
):
    """Place a local audio file onto `scene`'s VSE timeline cleanly without disturbing user strips."""
    p = _resolve_path(filepath)
    if not p.exists() or not p.is_file():
        raise FileNotFoundError(f'Audio file not found: {p}')
    if p.suffix.lower() == '.wav':
        inspect_wav(p)

    if gain_db is not None:
        if not isinstance(gain_db, (int, float)) or isinstance(gain_db, bool) or not isfinite(gain_db):
            raise ValueError(f'gain_db must be finite (got {gain_db!r})')
        eff_volume = db_to_linear(gain_db)
    else:
        if not isinstance(volume, (int, float)) or isinstance(volume, bool) or not isfinite(volume) or volume < 0:
            raise ValueError(f'volume must be finite and >= 0 (got {volume!r})')
        eff_volume = float(volume)

    if not isinstance(pan, (int, float)) or isinstance(pan, bool) or not isfinite(pan) or not (-1.0 <= pan <= 1.0):
        raise ValueError(f'pan must be in [-1, 1] (got {pan!r})')
    if not isinstance(sound_offset, (int, float)) or isinstance(sound_offset, bool) or not isfinite(sound_offset) or sound_offset < 0:
        raise ValueError(f'sound_offset must be finite and >= 0 (got {sound_offset!r})')

    rate = effective_fps(scene)
    if start_frame is not None:
        frame = int(round(start_frame))
    else:
        frame = seconds_to_frame(
            start_seconds,
            fps=scene.render.fps,
            fps_base=scene.render.fps_base,
            frame_start=scene.frame_start,
        )

    se = _ensure_sequencer(scene)
    est_end = frame + max(1, int(round((duration_seconds or 1.0) * rate)))
    target_channel = (
        find_free_channel(se, frame, est_end, preferred=int(channel))
        if avoid_overlap
        else max(1, int(channel))
    )

    strip = se.strips.new_sound(
        name=name or p.stem,
        filepath=str(p),
        channel=target_channel,
        frame_start=frame,
    )
    strip.sound_offset = float(sound_offset)
    strip.volume = float(eff_volume)
    strip.pan = float(pan)
    strip.mute = bool(mute)

    if duration_seconds is not None:
        if not isinstance(duration_seconds, (int, float)) or duration_seconds <= 0 or not isfinite(duration_seconds):
            se.strips.remove(strip)
            raise ValueError(f'duration_seconds must be positive and finite (got {duration_seconds!r})')
        target_end = frame + max(1, int(round(float(duration_seconds) * rate)))
        if target_end < strip.right_handle:
            strip.right_handle = target_end

    if managed_tag:
        strip['ne_output_managed'] = managed_tag
    return strip


def _step_back_db(t, lines, *, amount_db=2.0, before=0.5, after=0.6, period=None):
    """Cosine ducking curve matching NEngine audio/mix.js `stepBackDb`."""
    from math import cos, pi
    near = 0.0
    shifts = (-period, 0.0, period) if period else (0.0,)
    for start, end in lines:
        for shift in shifts:
            x = t + shift
            u_in = (x - start + before) / before if before > 0 else (1.0 if x >= start else 0.0)
            u_out = (end + after - x) / after if after > 0 else (1.0 if x <= end else 0.0)
            v = max(0.0, min(1.0, min(u_in, u_out)))
            if v > near:
                near = v
    return -abs(float(amount_db)) * (0.5 - 0.5 * cos(pi * near))


def apply_audio_cues(
    scene,
    cues,
    *,
    audio_dir=None,
    base_channel=2,
    replace_managed=False,
    skip_missing=True,
    use_placement=True,
    listener=None,
    space='open',
    apply_ducking=False,
    duck_db=2.0,
    duck_before=0.5,
    duck_after=0.6,
    loop_period=None,
):
    """Validate and place audio cues on `scene`'s VSE without mutating user strips.

    When `skip_missing=False`, any validation error raises `ValueError` BEFORE mutating the scene.
    """
    checked = validate_audio_cues(cues, audio_dir=audio_dir, allow_missing_files=False)
    if not skip_missing and checked['errors']:
        raise ValueError('Audio cue validation failed: ' + '; '.join(checked['errors']))

    se = _ensure_sequencer(scene)
    if replace_managed:
        for strip in list(se.strips):
            if strip.get('ne_output_managed') == MANAGED_AUDIO_TAG:
                remove_strip_fcurves(scene, strip.name)
                se.strips.remove(strip)

    placed = []
    errors = list(checked['errors'])
    skipped = list(checked['skipped'])
    speech_windows = []
    rate = effective_fps(scene)

    for item in checked['valid']:
        volume = item['volume']
        gain_db = item['gain_db']
        pan = item['pan']
        extra_delay = 0.0
        if use_placement and volume is None and item.get('level') and item.get('position'):
            acoustic = _placement_from_engine(item, listener=listener, space=space)
            if acoustic is not None:
                volume = acoustic['volume']
                if pan == 0.0:
                    pan = acoustic['pan']
                extra_delay = acoustic['delay']
                gain_db = None

        start_frame = item['start_frame']
        start_sec = item['start_seconds']
        if start_sec is not None:
            start_sec = start_sec + extra_delay
        elif extra_delay > 0.0:
            start_frame = start_frame + int(round(extra_delay * rate))

        try:
            strip = place_audio_file(
                scene,
                item['filepath'],
                start_seconds=0.0 if start_sec is None else start_sec,
                start_frame=start_frame,
                channel=item['channel'] if item['channel'] is not None else int(base_channel),
                name=item['id'],
                volume=1.0 if volume is None else volume,
                gain_db=gain_db if volume is None else None,
                pan=pan,
                sound_offset=item['offset'],
                duration_seconds=item['duration_seconds'],
                mute=item['mute'],
                avoid_overlap=item['channel'] is None,
                managed_tag=MANAGED_AUDIO_TAG,
            )
        except (OSError, ValueError, RuntimeError) as exc:
            msg = f'Cue "{item["id"]}": {exc}'
            if not skip_missing:
                raise ValueError(msg) from exc
            errors.append(msg)
            skipped.append({'id': item['id'], 'reason': str(exc)})
            continue

        base_vol = float(strip.volume)
        if item['curve']:
            for t_sec, rel_db in item['curve']:
                kf_frame = seconds_to_frame(
                    t_sec,
                    fps=scene.render.fps,
                    fps_base=scene.render.fps_base,
                    frame_start=scene.frame_start,
                )
                strip.volume = max(0.0, base_vol * db_to_linear(rel_db))
                strip.keyframe_insert('volume', frame=kf_frame)
            strip.volume = base_vol

        if item['speech']:
            s_sec = frame_to_seconds(
                strip.left_handle,
                fps=scene.render.fps,
                fps_base=scene.render.fps_base,
                frame_start=scene.frame_start,
            )
            e_sec = frame_to_seconds(
                strip.right_handle,
                fps=scene.render.fps,
                fps_base=scene.render.fps_base,
                frame_start=scene.frame_start,
            )
            speech_windows.append((s_sec, e_sec))

        placed.append({'id': item['id'], 'strip': strip, 'speech': item['speech'], 'base_volume': base_vol})

    if apply_ducking and speech_windows:
        step_frames = max(1, int(round(rate * 0.1)))
        for rec in placed:
            if rec['speech']:
                continue
            strip = rec['strip']
            base_vol = rec['base_volume']
            f0, f1 = int(strip.left_handle), int(strip.right_handle)
            frames = list(range(f0, f1 + 1, step_frames))
            if frames and frames[-1] != f1:
                frames.append(f1)
            for fr in frames:
                t_sec = frame_to_seconds(
                    fr,
                    fps=scene.render.fps,
                    fps_base=scene.render.fps_base,
                    frame_start=scene.frame_start,
                )
                db = _step_back_db(
                    t_sec,
                    speech_windows,
                    amount_db=duck_db,
                    before=duck_before,
                    after=duck_after,
                    period=loop_period,
                )
                strip.volume = max(0.0, base_vol * db_to_linear(db))
                strip.keyframe_insert('volume', frame=fr)
            strip.volume = base_vol

    return {
        'placed': [r['strip'] for r in placed],
        'placed_count': len(placed),
        'skipped': skipped,
        'errors': errors,
    }


def mixdown_scene_audio(
    scene,
    output_path,
    *,
    overwrite=False,
    container='WAV',
    codec='PCM',
    audio_format='S16',
    channels='STEREO',
    mixrate=48000,
    bitrate=320,
):
    """Export `scene`'s VSE audio track atomically using Blender's built-in `bpy.ops.sound.mixdown`."""
    out_abs = _resolve_path(output_path)
    if out_abs.exists() and not overwrite:
        raise FileExistsError(f'Audio output already exists (pass overwrite=True to replace): {out_abs}')
    if out_abs.exists() and out_abs.is_dir():
        raise ValueError(f'Audio output path is a directory: {out_abs}')

    hit = _collides_with_strip_inputs(scene, (out_abs,))
    if hit is not None:
        raise ValueError(f'Audio output collides with input media: {hit}')
    out_abs.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='.mixdown-', dir=out_abs.parent) as scratch:
        part_path = Path(scratch) / ('mix' + (out_abs.suffix or '.wav'))
        with bpy.context.temp_override(scene=scene):
            res = bpy.ops.sound.mixdown(
                filepath=str(part_path),
                check_existing=False,
                container=str(container).upper(),
                codec=str(codec).upper(),
                format=str(audio_format).upper(),
                channels=str(channels).upper(),
                mixrate=int(mixrate),
                bitrate=int(bitrate),
            )
        if res != {'FINISHED'} or not part_path.exists() or part_path.stat().st_size == 0:
            raise RuntimeError(f'Blender audio mixdown failed (result={res})')
        info = inspect_wav(part_path) if out_abs.suffix.lower() == '.wav' else {}
        publish(part_path, out_abs, overwrite)
        info['path'] = str(out_abs)
        return {
            'output': str(out_abs),
            'bytes': int(out_abs.stat().st_size),
            'scene': scene.name,
            **info,
        }


def _loudness(pcm, rate):
    """Use the engine's K-weighting and gating with Blender's native IIR filters."""
    from ...engine.audio import mix
    from ...engine.js import Obj
    sound = aud.Sound.buffer(np.ascontiguousarray(pcm, dtype='f4'), rate)
    for coeff in mix.kFilters(rate):
        sound = sound.filter(tuple(coeff.b), tuple(coeff.a))
    weighted = sound.data().reshape(len(pcm), -1)
    power = np.einsum('ij,ij->i', weighted, weighted, dtype='f8')
    summed = np.empty(len(pcm)+1, dtype='f8')
    summed[0] = 0.
    np.cumsum(power, out=summed[1:])
    return float(mix.integrated(Obj(n=len(pcm), rate=rate, sum=summed)))


def _oversampled_peak(pcm, rate):
    """Peak of Blender's highest-quality 4x resampling, including joins between blocks."""
    pad = 1024
    peak = 0.
    length = 10 * rate
    for start in range(0, len(pcm), length):
        end = min(start+length, len(pcm))
        first = max(0, start-pad)
        block = np.ascontiguousarray(pcm[first:end+pad], dtype='f4')
        stream = aud.Sound.buffer(block, rate).resample(4*rate, 3)
        window = stream.data()[4*(start-first):4*(end-first)]
        peak = max(peak, float(np.max(np.abs(window))))
    return peak


def measure_audio_file(filepath, *, oversample=False):
    """Measure sample rate, channels, duration, peak dBFS and integrated LUFS using Blender's `aud`."""
    p = _resolve_path(filepath)
    if not p.exists() or not p.is_file():
        raise FileNotFoundError(f'Audio file not found: {p}')
    snd = aud.Sound.file(str(p))
    rate, channels = snd.specs
    rate_i = int(round(rate))
    channels_i = int(channels)
    pcm = snd.data()
    # Compressed decoders can return an entire last block after the edit ends.
    presented = int(snd.length)
    if 0 < presented <= len(pcm) and len(pcm) - presented <= 1024:
        pcm = pcm[:presented]
    if pcm.ndim == 1:
        pcm = pcm[:, np.newaxis]
    n_samples = int(pcm.shape[0])
    peak_lin = float(np.max(np.abs(pcm))) if n_samples > 0 else 0.0
    rms_lin = float(np.sqrt(np.mean(pcm*pcm, dtype='f8'))) if n_samples > 0 else 0.0
    lufs = _loudness(pcm, rate_i) if n_samples else None
    peak_4x = max(peak_lin, _oversampled_peak(pcm, rate_i)) if oversample else None

    return {
        'path': str(p),
        'samplerate': rate_i,
        'channels': channels_i,
        'samples': n_samples,
        'duration_sec': n_samples / float(rate_i) if rate_i > 0 else 0.0,
        'peak_linear': peak_lin,
        'peak_dbfs': linear_to_db(peak_lin),
        'peak_4x_dbfs': linear_to_db(peak_4x) if oversample else None,
        'rms_dbfs': linear_to_db(rms_lin),
        'lufs': lufs,
    }
