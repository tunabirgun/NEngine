# SPDX-License-Identifier: GPL-3.0-or-later
"""Scene/shot markers, synchronized SRT/VTT/JSON subtitles, and editorial title/overlay text strips in Blender VSE."""
import json
from math import isfinite
from pathlib import Path
import re

import bpy

from .assembly import _resolve_path
from .audio import (
    MANAGED_AUDIO_TAG,
    effective_fps,
    find_free_channel,
    frame_to_seconds,
    remove_strip_fcurves,
    seconds_to_frame,
)
from .formats import safe_zone_for, theme_palette

MANAGED_SUBTITLE_TAG = 'ne_output_subtitle'
MANAGED_OVERLAY_TAG = 'ne_output_overlay'
MANAGED_MARKER_PROP = 'ne_output_markers'
MAX_SUBTITLE_BYTES = 4 * 1024 * 1024

CARD_TYPES = ('part_card', 'dateline', 'quote', 'kinetic', 'fullscreen_words')
OVERLAY_KINDS = ('title', 'lower_third', *CARD_TYPES)

_TS_RE = re.compile(
    r'^\s*(?:(?P<h>\d{1,3}):)?(?P<m>\d{1,2}):(?P<s>\d{1,2})(?:[,.](?P<ms>\d{1,3}))?\s*$'
)
_RANGE_RE = re.compile(r'^(.+?)\s*-->\s*(.+?)(?:\s+.*)?$')


def _ensure_sequencer(scene):
    return scene.sequence_editor or scene.sequence_editor_create()


def _load_font(font_path):
    if not font_path:
        return None
    p = _resolve_path(font_path)
    if not p.exists() or not p.is_file():
        raise FileNotFoundError(f'Font file not found: {p}')
    return bpy.data.fonts.load(str(p), check_existing=True)


def _scaled_font_size(height, base_at_1080):
    return max(6.0, float(base_at_1080) * (float(height) / 1080.0))


def _keyframe_fade(strip, start_frame, end_frame, fade_frames, peak_alpha=1.0):
    """Apply smooth fade-in and fade-out alpha keyframes on a VSE strip."""
    span = int(end_frame - start_frame)
    fade = max(0, min(int(fade_frames), span // 2))
    if fade <= 0:
        strip.blend_alpha = float(peak_alpha)
        return
    strip.blend_alpha = 0.0
    strip.keyframe_insert('blend_alpha', frame=start_frame)
    strip.blend_alpha = float(peak_alpha)
    strip.keyframe_insert('blend_alpha', frame=start_frame + fade)
    strip.keyframe_insert('blend_alpha', frame=end_frame - fade)
    strip.blend_alpha = 0.0
    strip.keyframe_insert('blend_alpha', frame=end_frame)
    strip.blend_alpha = float(peak_alpha)


# ── Scene & Shot Markers ─────────────────────────────────────────────────────

def _read_managed_markers(scene):
    raw = scene.get(MANAGED_MARKER_PROP)
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [tuple(x) for x in parsed if isinstance(x, list) and len(x) == 2]
    except (TypeError, ValueError):
        pass
    return []


def _write_managed_markers(scene, entries):
    scene[MANAGED_MARKER_PROP] = json.dumps([[str(n), int(f)] for n, f in entries])


def set_marker(
    scene,
    name,
    frame=None,
    *,
    seconds=None,
    camera=None,
    replace_same_frame=False,
    managed=False,
):
    """Add a Blender TimelineMarker on `scene`, optionally bound to a camera object."""
    label = str(name or '').strip()
    if not label:
        raise ValueError('Marker name must be non-empty')
    if frame is None:
        if seconds is not None:
            frame = seconds_to_frame(
                seconds,
                fps=scene.render.fps,
                fps_base=scene.render.fps_base,
                frame_start=scene.frame_start,
            )
        else:
            frame = int(scene.frame_current)
    else:
        if not isinstance(frame, (int, float)) or isinstance(frame, bool) or not isfinite(frame):
            raise ValueError(f'Marker frame must be finite (got {frame!r})')
        frame = int(round(frame))

    cam_obj = None
    if camera is not None:
        if isinstance(camera, str):
            cam_obj = scene.objects.get(camera) or bpy.data.objects.get(camera)
            if cam_obj is None or cam_obj.type != 'CAMERA':
                raise ValueError(f'Marker camera "{camera}" not found or is not a camera')
        elif isinstance(camera, bpy.types.Object) and camera.type == 'CAMERA':
            cam_obj = camera
        else:
            raise ValueError('Marker camera must be a CAMERA object or its name')

    markers = scene.timeline_markers
    if replace_same_frame:
        for existing in list(markers):
            if existing.frame == frame and existing.name == label:
                markers.remove(existing)

    marker = markers.new(label, frame=frame)
    if cam_obj is not None:
        marker.camera = cam_obj

    if managed:
        tracked = _read_managed_markers(scene)
        tracked.append((marker.name, int(marker.frame)))
        _write_managed_markers(scene, tracked)
    return marker


def sync_shot_markers(scene, shots, *, replace_managed=False, prefix='', skip_invalid=True):
    """Create Blender timeline markers for shot/segment boundaries without deleting user markers.

    Each shot dict may provide `name` (or `label`/`world`/`type`), `frame` (or `start_frame`/`start`
    in frames, or `start_seconds` in seconds), and optional `camera`.
    """
    if not isinstance(shots, (list, tuple)):
        raise ValueError('shots must be a list or tuple of shot dictionaries')

    normalized = []
    errors = []
    for idx, item in enumerate(shots):
        if not isinstance(item, dict):
            msg = f'Shot #{idx}: expected dict, got {type(item).__name__}'
            errors.append(msg)
            continue
        raw_name = item.get('name') or item.get('label') or item.get('world') or item.get('type') or f'Shot {idx + 1}'
        label = f'{prefix}{str(raw_name).strip()}'.strip()
        if not label:
            errors.append(f'Shot #{idx}: empty marker label')
            continue
        if 'start_seconds' in item and item['start_seconds'] is not None:
            val = item['start_seconds']
            if not isinstance(val, (int, float)) or isinstance(val, bool) or not isfinite(val):
                errors.append(f'Shot "{label}": start_seconds must be finite')
                continue
            frame = seconds_to_frame(
                float(val),
                fps=scene.render.fps,
                fps_base=scene.render.fps_base,
                frame_start=scene.frame_start,
            )
        else:
            raw_f = item.get('frame', item.get('start_frame', item.get('start')))
            if not isinstance(raw_f, (int, float)) or isinstance(raw_f, bool) or not isfinite(raw_f):
                errors.append(f'Shot "{label}": missing or non-finite frame')
                continue
            frame = int(round(raw_f))
        normalized.append({'name': label, 'frame': frame, 'camera': item.get('camera')})

    if not skip_invalid and errors:
        raise ValueError('Shot marker validation failed: ' + '; '.join(errors))

    if replace_managed:
        tracked = _read_managed_markers(scene)
        remaining = list(tracked)
        for m in list(scene.timeline_markers):
            pair = (m.name, int(m.frame))
            if pair in remaining:
                scene.timeline_markers.remove(m)
                remaining.remove(pair)
        _write_managed_markers(scene, [])

    created = []
    for entry in normalized:
        try:
            m = set_marker(
                scene,
                entry['name'],
                frame=entry['frame'],
                camera=entry['camera'],
                managed=True,
            )
            created.append(m)
        except ValueError as exc:
            if not skip_invalid:
                raise
            errors.append(str(exc))

    return {'markers': created, 'count': len(created), 'errors': errors}


def export_markers(scene):
    """Export `scene.timeline_markers` sorted by frame as plain dictionaries."""
    rows = []
    for m in sorted(scene.timeline_markers, key=lambda x: (x.frame, x.name)):
        rows.append({
            'name': m.name,
            'frame': int(m.frame),
            'seconds': frame_to_seconds(
                m.frame,
                fps=scene.render.fps,
                fps_base=scene.render.fps_base,
                frame_start=scene.frame_start,
            ),
            'camera': m.camera.name if m.camera else None,
        })
    return rows


# ── Synchronized Subtitles (SRT / VTT / JSON) ────────────────────────────────

def _parse_timestamp(text):
    m = _TS_RE.match(text)
    if not m:
        return None
    h = int(m.group('h') or 0)
    mins = int(m.group('m'))
    secs = int(m.group('s'))
    ms_raw = m.group('ms') or '0'
    ms = int(ms_raw.ljust(3, '0'))
    if mins >= 60 or secs >= 60:
        return None
    return h * 3600.0 + mins * 60.0 + secs + ms / 1000.0


def _format_srt_timestamp(seconds):
    total_ms = max(0, int(round(float(seconds) * 1000.0)))
    h, rem = divmod(total_ms, 3600_000)
    m, rem = divmod(rem, 60_000)
    s, ms = divmod(rem, 1000)
    return f'{h:02d}:{m:02d}:{s:02d},{ms:03d}'


def parse_srt(text):
    """Parse SubRip (.srt) caption text into `{'entries': [...], 'errors': [...]}`."""
    if not isinstance(text, str):
        raise TypeError('SRT content must be a string')
    clean = text.lstrip('\ufeff').replace('\r\n', '\n').replace('\r', '\n')
    blocks = re.split(r'\n{2,}', clean.strip()) if clean.strip() else []
    entries = []
    errors = []

    for idx, block in enumerate(blocks, start=1):
        lines = [ln for ln in block.split('\n') if ln.strip() != '']
        if not lines:
            continue
        ts_idx = 0
        if len(lines) >= 2 and lines[0].strip().isdigit() and '-->' in lines[1]:
            ts_idx = 1
        elif '-->' not in lines[0]:
            errors.append(f'SRT block #{idx}: missing timestamp line')
            continue

        match = _RANGE_RE.match(lines[ts_idx])
        if not match:
            errors.append(f'SRT block #{idx}: malformed timestamp range')
            continue
        start = _parse_timestamp(match.group(1))
        end = _parse_timestamp(match.group(2))
        if start is None or end is None or end <= start:
            errors.append(f'SRT block #{idx}: invalid timestamp range "{lines[ts_idx]}"')
            continue
        body = '\n'.join(lines[ts_idx + 1:]).strip()
        if not body:
            errors.append(f'SRT block #{idx}: empty caption text')
            continue
        entries.append({'index': len(entries) + 1, 'start': start, 'end': end, 'text': body})

    return {'entries': entries, 'errors': errors}


def format_srt(entries):
    """Serialize caption entries (`start`, `end`, `text`) into standard SubRip (.srt) text."""
    blocks = []
    for idx, item in enumerate(entries, start=1):
        start = float(item['start'])
        end = float(item['end'])
        text = str(item['text']).strip()
        if not (isfinite(start) and isfinite(end) and end > start and text):
            raise ValueError(f'Subtitle entry #{idx} has invalid timing or empty text')
        blocks.append(f'{idx}\n{_format_srt_timestamp(start)} --> {_format_srt_timestamp(end)}\n{text}')
    return '\n\n'.join(blocks) + ('\n' if blocks else '')


def parse_vtt(text):
    """Parse WebVTT (.vtt) caption text into `{'entries': [...], 'errors': [...]}`."""
    if not isinstance(text, str):
        raise TypeError('VTT content must be a string')
    clean = text.lstrip('\ufeff').replace('\r\n', '\n').replace('\r', '\n')
    blocks = re.split(r'\n{2,}', clean.strip()) if clean.strip() else []
    entries = []
    errors = []

    for idx, block in enumerate(blocks, start=1):
        lines = [ln for ln in block.split('\n') if ln.strip() != '']
        if not lines:
            continue
        head = lines[0].strip()
        if idx == 1 and head.startswith('WEBVTT'):
            continue
        if head.startswith(('NOTE', 'STYLE', 'REGION')):
            continue
        ts_idx = 0 if '-->' in lines[0] else (1 if len(lines) >= 2 and '-->' in lines[1] else -1)
        if ts_idx < 0:
            errors.append(f'VTT block #{idx}: missing timestamp line')
            continue
        match = _RANGE_RE.match(lines[ts_idx])
        if not match:
            errors.append(f'VTT block #{idx}: malformed timestamp range')
            continue
        start = _parse_timestamp(match.group(1))
        end = _parse_timestamp(match.group(2))
        if start is None or end is None or end <= start:
            errors.append(f'VTT block #{idx}: invalid timestamp range "{lines[ts_idx]}"')
            continue
        body = '\n'.join(lines[ts_idx + 1:]).strip()
        if not body:
            errors.append(f'VTT block #{idx}: empty caption text')
            continue
        entries.append({'index': len(entries) + 1, 'start': start, 'end': end, 'text': body})

    return {'entries': entries, 'errors': errors}


def load_subtitles(filepath):
    """Load subtitles from `.srt`, `.vtt`, or `.json` file into `{'entries': [...], 'errors': [...]}`."""
    p = _resolve_path(filepath)
    if not p.exists() or not p.is_file():
        raise FileNotFoundError(f'Subtitle file not found: {p}')
    if p.stat().st_size > MAX_SUBTITLE_BYTES:
        raise ValueError(f'Subtitle file exceeds {MAX_SUBTITLE_BYTES // (1024 * 1024)} MiB safety limit')
    raw = p.read_text(encoding='utf-8')
    ext = p.suffix.lower()
    if ext == '.srt':
        return parse_srt(raw)
    if ext == '.vtt':
        return parse_vtt(raw)
    if ext == '.json':
        try:
            doc = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError(f'Malformed subtitle JSON "{p.name}": {exc}') from exc
        if isinstance(doc, list):
            return {'entries': doc, 'errors': []}
        if isinstance(doc, dict) and isinstance(doc.get('subtitles', doc.get('captions', doc.get('entries'))), list):
            items = doc.get('subtitles', doc.get('captions', doc.get('entries')))
            return {'entries': items, 'errors': []}
        raise ValueError('Subtitle JSON must be a list or contain "subtitles"/"captions"/"entries"')
    raise ValueError(f'Unsupported subtitle format "{ext}" (expected .srt, .vtt, or .json)')


def validate_subtitle_cues(entries, *, fps=60.0, fps_base=1.0, frame_start=1):
    """Validate and normalize subtitle cues to integer frame spans without mutating any scene."""
    if not isinstance(entries, (list, tuple)):
        return {'valid': [], 'skipped': [], 'errors': ['Subtitles must be a list or tuple']}

    valid = []
    skipped = []
    errors = []

    for idx, item in enumerate(entries):
        if not isinstance(item, dict):
            msg = f'Subtitle #{idx}: expected dict, got {type(item).__name__}'
            errors.append(msg)
            skipped.append({'index': idx, 'reason': msg})
            continue
        text = str(item.get('text', '')).strip()
        if not text:
            msg = f'Subtitle #{idx}: empty text'
            errors.append(msg)
            skipped.append({'index': idx, 'reason': msg})
            continue
        speaker = str(item.get('speaker', '')).strip()
        if speaker and not text.startswith(f'{speaker}:'):
            display_text = f'{speaker}: {text}' if item.get('show_speaker') else text
        else:
            display_text = text

        if 'start_frame' in item or 'startFrame' in item:
            sf = item.get('start_frame', item.get('startFrame'))
            ef = item.get('end_frame', item.get('endFrame'))
            if (
                not isinstance(sf, (int, float)) or isinstance(sf, bool) or not isfinite(sf)
                or not isinstance(ef, (int, float)) or isinstance(ef, bool) or not isfinite(ef)
            ):
                msg = f'Subtitle #{idx}: start_frame/end_frame must be finite'
                errors.append(msg)
                skipped.append({'index': idx, 'reason': msg})
                continue
            f_start, f_end = int(round(sf)), int(round(ef))
        else:
            st = item.get('start')
            et = item.get('end')
            if (
                not isinstance(st, (int, float)) or isinstance(st, bool) or not isfinite(st)
                or not isinstance(et, (int, float)) or isinstance(et, bool) or not isfinite(et)
            ):
                msg = f'Subtitle #{idx}: start/end seconds must be finite'
                errors.append(msg)
                skipped.append({'index': idx, 'reason': msg})
                continue
            if st < 0 or et <= st:
                msg = f'Subtitle #{idx}: invalid time span {st}..{et} s'
                errors.append(msg)
                skipped.append({'index': idx, 'reason': msg})
                continue
            f_start = seconds_to_frame(st, fps=fps, fps_base=fps_base, frame_start=frame_start)
            f_end = seconds_to_frame(et, fps=fps, fps_base=fps_base, frame_start=frame_start)

        if f_end <= f_start:
            msg = f'Subtitle #{idx}: end frame ({f_end}) must exceed start frame ({f_start})'
            errors.append(msg)
            skipped.append({'index': idx, 'reason': msg})
            continue

        valid.append({
            'index': idx,
            'name': str(item.get('id') or f'Sub_{len(valid) + 1:03d}'),
            'text': display_text,
            'frame_start': f_start,
            'frame_end': f_end,
            'location': item.get('location'),
        })

    return {'valid': valid, 'skipped': skipped, 'errors': errors}


def apply_subtitles(
    scene,
    entries,
    *,
    channel=6,
    theme='night_study',
    safe_zone=None,
    font_size=None,
    use_box=True,
    use_shadow=True,
    use_outline=False,
    fade_frames=4,
    font_path=None,
    replace_managed=False,
    skip_invalid=True,
):
    """Build synchronized Blender VSE `TextStrip` subtitles in caption-safe bands."""
    palette = theme_palette(theme)
    font = _load_font(font_path) if font_path else None
    checked = validate_subtitle_cues(
        entries,
        fps=scene.render.fps,
        fps_base=scene.render.fps_base,
        frame_start=scene.frame_start,
    )
    if not skip_invalid and checked['errors']:
        raise ValueError('Subtitle validation failed: ' + '; '.join(checked['errors']))

    if safe_zone is None:
        zone_key, zone = safe_zone_for(scene.render.resolution_x, scene.render.resolution_y)
    else:
        from .formats import SAFE_ZONES
        if safe_zone not in SAFE_ZONES:
            raise ValueError(f'Unknown safe_zone "{safe_zone}"')
        zone_key, zone = safe_zone, dict(SAFE_ZONES[safe_zone])

    se = _ensure_sequencer(scene)
    if replace_managed:
        clear_managed_strips(scene, tags=(MANAGED_SUBTITLE_TAG,))

    size_px = (
        float(font_size)
        if font_size is not None
        else _scaled_font_size(scene.render.resolution_y, 44.0 * zone['font_scale'])
    )

    strips = []
    for item in checked['valid']:
        f0, f1 = item['frame_start'], item['frame_end']
        length = max(1, f1 - f0)
        ch = find_free_channel(se, f0, f1, preferred=int(channel))
        strip = se.strips.new_effect(
            name=item['name'],
            type='TEXT',
            channel=ch,
            frame_start=f0,
            length=length,
        )
        strip.text = item['text']
        strip.font_size = size_px
        if font is not None:
            strip.font = font
        strip.color = palette['ink']
        strip.alignment_x = 'CENTER'
        strip.anchor_x = 'CENTER'
        strip.anchor_y = 'CENTER'
        loc = item['location'] if item['location'] is not None else (zone['subtitle_x'], zone['subtitle_y'])
        strip.location = (float(loc[0]), float(loc[1]))
        strip.wrap_width = float(zone['wrap_width'])
        strip.blend_type = 'ALPHA_OVER'

        strip.use_box = bool(use_box)
        if use_box:
            strip.box_color = palette['box']
            strip.box_margin = 0.015
            if hasattr(strip, 'box_roundness'):
                strip.box_roundness = 0.08

        strip.use_shadow = bool(use_shadow)
        if use_shadow:
            strip.shadow_color = palette['shadow']
        strip.use_outline = bool(use_outline)
        if use_outline:
            strip.outline_color = palette['outline']

        if fade_frames and fade_frames > 0:
            _keyframe_fade(strip, f0, f1, fade_frames, peak_alpha=1.0)

        strip['ne_output_managed'] = MANAGED_SUBTITLE_TAG
        strips.append(strip)

    return {
        'strips': strips,
        'count': len(strips),
        'safe_zone': zone_key,
        'skipped': checked['skipped'],
        'errors': checked['errors'],
    }


# ── Title & Editorial Overlay Text Plates ────────────────────────────────────

def _resolve_frame_span(scene, start_frame, end_frame, start_seconds, end_seconds, default_duration=3.0):
    rate = effective_fps(scene)
    if start_frame is not None:
        f0 = int(round(start_frame))
    elif start_seconds is not None:
        f0 = seconds_to_frame(
            start_seconds,
            fps=scene.render.fps,
            fps_base=scene.render.fps_base,
            frame_start=scene.frame_start,
        )
    else:
        f0 = int(scene.frame_current)

    if end_frame is not None:
        f1 = int(round(end_frame))
    elif end_seconds is not None:
        f1 = seconds_to_frame(
            end_seconds,
            fps=scene.render.fps,
            fps_base=scene.render.fps_base,
            frame_start=scene.frame_start,
        )
    else:
        f1 = f0 + max(1, int(round(float(default_duration) * rate)))

    if f1 <= f0:
        raise ValueError(f'Overlay end frame ({f1}) must be greater than start frame ({f0})')
    return f0, f1


def add_title_overlay(
    scene,
    text,
    *,
    start_frame=None,
    end_frame=None,
    start_seconds=None,
    end_seconds=None,
    subtitle='',
    kind='title',
    theme='night_study',
    channel=8,
    location=None,
    alignment=None,
    side='left',
    font_size=None,
    fade_frames=12,
    veil=None,
    veil_opacity=None,
    font_path=None,
    name=None,
):
    """Create a Blender VSE title, lower-third, or editorial card overlay (`TextStrip` + optional `ColorStrip`)."""
    if kind not in OVERLAY_KINDS:
        valid = ', '.join(OVERLAY_KINDS)
        raise ValueError(f'Unknown overlay kind "{kind}" (expected one of: {valid})')
    body = str(text or '').strip()
    sub = str(subtitle or '').strip()
    if not body and not sub:
        raise ValueError('Overlay requires non-empty text or subtitle')

    palette = theme_palette(theme)
    font = _load_font(font_path) if font_path else None
    f0, f1 = _resolve_frame_span(scene, start_frame, end_frame, start_seconds, end_seconds)
    length = f1 - f0
    height = int(scene.render.resolution_y)
    se = _ensure_sequencer(scene)
    created = []
    prefix = name or f'Overlay_{kind}'

    is_interlude = kind in ('part_card', 'fullscreen_words')
    want_veil = is_interlude if veil is None else bool(veil)
    if want_veil:
        bg_alpha = 1.0 if is_interlude else (0.72 if veil_opacity is None else float(veil_opacity))
        bg_ch = find_free_channel(se, f0, f1, preferred=int(channel))
        bg = se.strips.new_effect(
            name=f'{prefix}_BG',
            type='COLOR',
            channel=bg_ch,
            frame_start=f0,
            length=length,
        )
        bg.color = palette['ground'][:3]
        bg.blend_type = 'ALPHA_OVER'
        if fade_frames and fade_frames > 0:
            _keyframe_fade(bg, f0, f1, fade_frames, peak_alpha=bg_alpha)
        else:
            bg.blend_alpha = bg_alpha
        bg['ne_output_managed'] = MANAGED_OVERLAY_TAG
        created.append(bg)
        text_pref_ch = bg_ch + 1
    else:
        text_pref_ch = int(channel)

    # Default layout per editorial overlay kind (VSE bottom-up Y).
    if kind == 'lower_third':
        default_loc = (0.08, 0.16)
        default_align = 'LEFT'
        default_anchor_x = 'LEFT'
        default_size = _scaled_font_size(height, 52.0)
        default_wrap = 0.78
    elif kind == 'dateline':
        default_loc = (0.25, 0.52)
        default_align = 'LEFT'
        default_anchor_x = 'LEFT'
        default_size = _scaled_font_size(height, 48.0)
        default_wrap = 0.55
    elif kind in ('quote', 'kinetic'):
        left = side == 'left'
        default_loc = (0.08 if left else 0.58, 0.58)
        default_align = 'LEFT'
        default_anchor_x = 'LEFT'
        default_size = _scaled_font_size(height, 44.0 if kind == 'quote' else 62.0)
        default_wrap = 0.36
    elif kind == 'fullscreen_words':
        default_loc = (0.5, 0.5)
        default_align = 'CENTER'
        default_anchor_x = 'CENTER'
        default_size = _scaled_font_size(height, 84.0)
        default_wrap = 0.78
    else:  # 'title' or 'part_card'
        default_loc = (0.5, 0.54 if sub else 0.5)
        default_align = 'CENTER'
        default_anchor_x = 'CENTER'
        default_size = _scaled_font_size(height, 74.0)
        default_wrap = 0.80

    align = str(alignment).upper() if alignment else default_align
    anchor_x = align if alignment else default_anchor_x
    loc = (float(location[0]), float(location[1])) if location is not None else default_loc

    if body:
        ch = find_free_channel(se, f0, f1, preferred=text_pref_ch)
        t_strip = se.strips.new_effect(
            name=prefix,
            type='TEXT',
            channel=ch,
            frame_start=f0,
            length=length,
        )
        t_strip.text = body
        t_strip.font_size = float(font_size) if font_size is not None else default_size
        if font is not None:
            t_strip.font = font
        t_strip.color = palette['ink']
        t_strip.alignment_x = align
        t_strip.anchor_x = anchor_x
        t_strip.anchor_y = 'CENTER'
        t_strip.location = loc
        t_strip.wrap_width = default_wrap
        t_strip.blend_type = 'ALPHA_OVER'
        t_strip.use_shadow = not is_interlude
        if t_strip.use_shadow:
            t_strip.shadow_color = palette['shadow']
        if fade_frames and fade_frames > 0:
            _keyframe_fade(t_strip, f0, f1, fade_frames, peak_alpha=1.0)
        t_strip['ne_output_managed'] = MANAGED_OVERLAY_TAG
        created.append(t_strip)
        text_pref_ch = ch + 1

    if sub:
        sub_y = max(0.06, loc[1] - 0.085) if kind != 'part_card' else min(0.92, loc[1] + 0.095)
        ch = find_free_channel(se, f0, f1, preferred=text_pref_ch)
        s_strip = se.strips.new_effect(
            name=f'{prefix}_Sub',
            type='TEXT',
            channel=ch,
            frame_start=f0,
            length=length,
        )
        s_strip.text = sub
        s_strip.font_size = max(6.0, (float(font_size) if font_size is not None else default_size) * 0.62)
        if font is not None:
            s_strip.font = font
        s_strip.color = palette['muted']
        s_strip.alignment_x = align
        s_strip.anchor_x = anchor_x
        s_strip.anchor_y = 'CENTER'
        s_strip.location = (loc[0], sub_y)
        s_strip.wrap_width = default_wrap
        s_strip.blend_type = 'ALPHA_OVER'
        s_strip.use_italic = kind in ('part_card', 'dateline', 'quote')
        if fade_frames and fade_frames > 0:
            _keyframe_fade(s_strip, f0, f1, fade_frames, peak_alpha=1.0)
        s_strip['ne_output_managed'] = MANAGED_OVERLAY_TAG
        created.append(s_strip)

    return created


def validate_editorial_cards(cards):
    """Validate NoeticEngine `overlay_composer.js`-style card definitions without mutating any scene."""
    if not isinstance(cards, (list, tuple)):
        return {'valid': [], 'skipped': [], 'errors': ['cards must be a list or tuple']}

    valid = []
    skipped = []
    errors = []
    fullscreens = []

    for idx, card in enumerate(cards):
        if not isinstance(card, dict):
            msg = f'Card #{idx}: expected dict, got {type(card).__name__}'
            errors.append(msg)
            skipped.append({'index': idx, 'reason': msg})
            continue
        ctype = card.get('type', card.get('kind', 'title'))
        if ctype not in OVERLAY_KINDS:
            msg = f'Card #{idx}: unknown card type "{ctype}"'
            errors.append(msg)
            skipped.append({'index': idx, 'reason': msg})
            continue
        sf = card.get('startFrame', card.get('start_frame'))
        ef = card.get('endFrame', card.get('end_frame'))
        ss = card.get('start')
        es = card.get('end')
        if sf is not None or ef is not None:
            if (
                not isinstance(sf, (int, float)) or isinstance(sf, bool) or not isfinite(sf)
                or not isinstance(ef, (int, float)) or isinstance(ef, bool) or not isfinite(ef)
                or ef <= sf
            ):
                msg = f'Card #{idx} ({ctype}): invalid startFrame/endFrame ({sf}..{ef})'
                errors.append(msg)
                skipped.append({'index': idx, 'reason': msg})
                continue
        elif ss is not None or es is not None:
            if (
                not isinstance(ss, (int, float)) or isinstance(ss, bool) or not isfinite(ss)
                or not isinstance(es, (int, float)) or isinstance(es, bool) or not isfinite(es)
                or es <= ss
            ):
                msg = f'Card #{idx} ({ctype}): invalid start/end seconds ({ss}..{es})'
                errors.append(msg)
                skipped.append({'index': idx, 'reason': msg})
                continue
        else:
            msg = f'Card #{idx} ({ctype}): missing frame or second range'
            errors.append(msg)
            skipped.append({'index': idx, 'reason': msg})
            continue

        entry = dict(card)
        entry['_type'] = ctype
        entry['_index'] = idx
        if ctype == 'fullscreen_words' and sf is not None and ef is not None:
            fullscreens.append((idx, int(round(sf)), int(round(ef))))
        valid.append(entry)

    # Enforce fullscreen_words exclusivity (matches overlay_composer.js validateCards).
    for fs_idx, fs_start, fs_end in fullscreens:
        for other in valid:
            if other['_index'] == fs_idx:
                continue
            osf = other.get('startFrame', other.get('start_frame'))
            oef = other.get('endFrame', other.get('end_frame'))
            if osf is not None and oef is not None and osf < fs_end and oef > fs_start:
                errors.append(
                    f'Card #{fs_idx} (fullscreen_words {fs_start}..{fs_end}) overlaps card #{other["_index"]}'
                )

    return {'valid': valid, 'skipped': skipped, 'errors': errors}


def apply_editorial_cards(
    scene,
    cards,
    *,
    channel=8,
    theme='night_study',
    font_path=None,
    fade_frames=12,
    replace_managed=False,
    skip_invalid=True,
):
    """Render NoeticEngine editorial cards (`part_card`, `dateline`, `quote`, `kinetic`, `fullscreen_words`) as VSE strips."""
    checked = validate_editorial_cards(cards)
    if not skip_invalid and checked['errors']:
        raise ValueError('Editorial card validation failed: ' + '; '.join(checked['errors']))

    if replace_managed:
        clear_managed_strips(scene, tags=(MANAGED_OVERLAY_TAG,))

    strips = []
    errors = list(checked['errors'])
    skipped = list(checked['skipped'])

    for card in checked['valid']:
        ctype = card['_type']
        if ctype == 'part_card':
            main_text = card.get('title', '')
            sub_text = card.get('kicker', '')
        elif ctype == 'dateline':
            main_text = card.get('place', '')
            sub_text = card.get('date', '')
        elif ctype == 'quote':
            main_text = card.get('text', '')
            sub_text = card.get('attribution', '')
        elif ctype == 'kinetic':
            lines = card.get('lines') or ()
            main_text = str(lines[0]) if len(lines) > 0 else ''
            sub_text = str(lines[1]) if len(lines) > 1 else ''
        elif ctype == 'fullscreen_words':
            words = card.get('words') or ()
            main_text = ' '.join(str(w) for w in words)
            sub_text = ''
        else:
            main_text = card.get('text', card.get('title', ''))
            sub_text = card.get('subtitle', '')

        try:
            made = add_title_overlay(
                scene,
                main_text,
                start_frame=card.get('startFrame', card.get('start_frame')),
                end_frame=card.get('endFrame', card.get('end_frame')),
                start_seconds=card.get('start'),
                end_seconds=card.get('end'),
                subtitle=sub_text,
                kind=ctype,
                theme=theme,
                channel=channel,
                side=card.get('side', 'left'),
                fade_frames=fade_frames,
                veil=card.get('veil'),
                font_path=font_path,
                name=f'Card_{card["_index"] + 1:02d}_{ctype}',
            )
            strips.extend(made)
        except ValueError as exc:
            if not skip_invalid:
                raise
            errors.append(str(exc))
            skipped.append({'index': card['_index'], 'reason': str(exc)})

    return {'strips': strips, 'count': len(strips), 'skipped': skipped, 'errors': errors}


def clear_managed_strips(scene, tags=None):
    """Remove only strips tagged by NoeticEngine output helpers; user strips stay untouched."""
    se = scene.sequence_editor
    if se is None:
        return 0
    allowed = set(tags) if tags is not None else {MANAGED_AUDIO_TAG, MANAGED_SUBTITLE_TAG, MANAGED_OVERLAY_TAG}
    removed = 0
    for strip in list(se.strips):
        if strip.get('ne_output_managed') in allowed:
            remove_strip_fcurves(scene, strip.name)
            se.strips.remove(strip)
            removed += 1
    return removed
