# SPDX-License-Identifier: GPL-3.0-or-later
"""Render size presets, caption safe zones, theme palettes, MP4/PNG export settings and metadata hygiene."""
from dataclasses import dataclass

import bpy

# Caption and overlay safe zones matching NEngine's core/env.js contracts.
# VSE TextStrip.location uses normalized bottom-up Y (0 = bottom, 1 = top).
SAFE_ZONES = {
    'widescreen_cc_16x9': {
        'cc_safe_y_4k': 1814,
        'cc_safe_ratio': 1814.0 / 2160.0,
        'matte_top': 0.775,
        'matte_full': 0.836,
        'subtitle_x': 0.5,
        'subtitle_y': 0.11,
        'wrap_width': 0.78,
        'font_scale': 1.0,
    },
    'vertical_9x16': {
        'left_margin_ratio': 96.0 / 1080.0,
        'max_width_ratio': 680.0 / 1080.0,
        'subtitle_top_ratio': 1184.0 / 1920.0,
        'subtitle_bottom_ratio': 1384.0 / 1920.0,
        'apparatus_max_y_ratio': 1056.0 / 1920.0,
        'subtitle_x': 0.5,
        'subtitle_y': 1.0 - ((1184.0 + 1384.0) / 2.0 / 1920.0),
        'wrap_width': 680.0 / 1080.0,
        'font_scale': 0.82,
    },
    'portrait_3x4': {
        'subtitle_x': 0.5,
        'subtitle_y': 0.12,
        'wrap_width': 0.8,
        'font_scale': 0.9,
    },
    'square_1x1': {
        'subtitle_x': 0.5,
        'subtitle_y': 0.14,
        'wrap_width': 0.82,
        'font_scale': 0.92,
    },
}


def _hex_rgba(code, alpha=1.0):
    code = code.lstrip('#')
    r = int(code[0:2], 16) / 255.0
    g = int(code[2:4], 16) / 255.0
    b = int(code[4:6], 16) / 255.0
    return (r, g, b, float(alpha))


# Editorial overlay palettes matching night_study and archival_paper themes.
THEME_PALETTES = {
    'night_study': {
        'label': 'Night Study',
        'ground': _hex_rgba('#14110E', 1.0),
        'veil': _hex_rgba('#14110E', 0.78),
        'box': _hex_rgba('#14110E', 0.72),
        'ink': _hex_rgba('#E6E2DA', 1.0),
        'muted': _hex_rgba('#8A8377', 1.0),
        'accent': _hex_rgba('#7FA8C9', 1.0),
        'shadow': (0.0, 0.0, 0.0, 0.65),
        'outline': _hex_rgba('#14110E', 0.9),
    },
    'archival_paper': {
        'label': 'Archival Paper',
        'ground': _hex_rgba('#F6F1E6', 1.0),
        'veil': _hex_rgba('#F6F1E6', 0.84),
        'box': _hex_rgba('#F6F1E6', 0.82),
        'ink': _hex_rgba('#2A2622', 1.0),
        'muted': _hex_rgba('#6A6258', 1.0),
        'accent': _hex_rgba('#2C4A6E', 1.0),
        'shadow': (0.0, 0.0, 0.0, 0.25),
        'outline': _hex_rgba('#F6F1E6', 0.9),
    },
}


@dataclass(frozen=True)
class RenderFormat:
    key: str
    label: str
    width: int | None
    height: int | None
    fps: int
    fps_base: float
    media_type: str  # 'VIDEO' or 'IMAGE'
    crf: str | int
    ffmpeg_preset: str
    gopsize: int
    with_audio: bool
    audio_bitrate: int
    color_depth: str
    png_compression: int
    description: str


RENDER_FORMATS = {
    'portrait_4k': RenderFormat(
        key='portrait_4k',
        label='Portrait 4K (9:16)',
        width=2160,
        height=3840,
        fps=60,
        fps_base=1.0,
        media_type='VIDEO',
        crf='PERC_LOSSLESS',
        ffmpeg_preset='BEST',
        gopsize=60,
        with_audio=True,
        audio_bitrate=320,
        color_depth='8',
        png_compression=15,
        description='2160x3840 60 fps portrait master, H.264 MP4 high fidelity + AAC 48 kHz stereo 320k',
    ),
    'portrait_34': RenderFormat(
        key='portrait_34',
        label='Portrait 3:4 Master',
        width=2160,
        height=2880,
        fps=60,
        fps_base=1.0,
        media_type='VIDEO',
        crf='PERC_LOSSLESS',
        ffmpeg_preset='BEST',
        gopsize=60,
        with_audio=True,
        audio_bitrate=320,
        color_depth='8',
        png_compression=15,
        description='2160x2880 60 fps 3:4 portrait master, H.264 MP4 high fidelity + AAC 48 kHz stereo 320k',
    ),
    'portrait_1080': RenderFormat(
        key='portrait_1080',
        label='Portrait 1080p (9:16)',
        width=1080,
        height=1920,
        fps=60,
        fps_base=1.0,
        media_type='VIDEO',
        crf='HIGH',
        ffmpeg_preset='BEST',
        gopsize=60,
        with_audio=True,
        audio_bitrate=320,
        color_depth='8',
        png_compression=15,
        description='1080x1920 60 fps vertical delivery, H.264 MP4 + AAC 48 kHz stereo 320k',
    ),
    'essay_1080': RenderFormat(
        key='essay_1080',
        label='Essay 1080p (16:9)',
        width=1920,
        height=1080,
        fps=60,
        fps_base=1.0,
        media_type='VIDEO',
        crf='HIGH',
        ffmpeg_preset='BEST',
        gopsize=60,
        with_audio=True,
        audio_bitrate=320,
        color_depth='8',
        png_compression=15,
        description='1920x1080 60 fps widescreen essay delivery, H.264 MP4 + AAC 48 kHz stereo 320k',
    ),
    'essay_4k': RenderFormat(
        key='essay_4k',
        label='Essay 4K (16:9)',
        width=3840,
        height=2160,
        fps=60,
        fps_base=1.0,
        media_type='VIDEO',
        crf='PERC_LOSSLESS',
        ffmpeg_preset='BEST',
        gopsize=60,
        with_audio=True,
        audio_bitrate=320,
        color_depth='8',
        png_compression=15,
        description='3840x2160 60 fps widescreen 4K essay master, H.264 MP4 high fidelity + AAC 48 kHz stereo 320k',
    ),
    'draft_720': RenderFormat(
        key='draft_720',
        label='Draft 720p (16:9)',
        width=1280,
        height=720,
        fps=60,
        fps_base=1.0,
        media_type='VIDEO',
        crf='MEDIUM',
        ffmpeg_preset='GOOD',
        gopsize=60,
        with_audio=True,
        audio_bitrate=192,
        color_depth='8',
        png_compression=15,
        description='1280x720 60 fps fast review draft, H.264 MP4 + AAC 48 kHz stereo 192k',
    ),
    'square_1080': RenderFormat(
        key='square_1080',
        label='Square 1080 (1:1)',
        width=1080,
        height=1080,
        fps=60,
        fps_base=1.0,
        media_type='VIDEO',
        crf='HIGH',
        ffmpeg_preset='BEST',
        gopsize=60,
        with_audio=True,
        audio_bitrate=320,
        color_depth='8',
        png_compression=15,
        description='1080x1080 60 fps square delivery, H.264 MP4 + AAC 48 kHz stereo 320k',
    ),
    'png_sequence': RenderFormat(
        key='png_sequence',
        label='PNG 16-bit Sequence',
        width=None,
        height=None,
        fps=60,
        fps_base=1.0,
        media_type='IMAGE',
        crf='PERC_LOSSLESS',
        ffmpeg_preset='BEST',
        gopsize=60,
        with_audio=False,
        audio_bitrate=320,
        color_depth='16',
        png_compression=15,
        description='16-bit RGB PNG frame sequence at current resolution, compression 15, for VSE MP4 assembly',
    ),
    'png_sequence_portrait_4k': RenderFormat(
        key='png_sequence_portrait_4k',
        label='PNG 16-bit Portrait 4K',
        width=2160,
        height=3840,
        fps=60,
        fps_base=1.0,
        media_type='IMAGE',
        crf='PERC_LOSSLESS',
        ffmpeg_preset='BEST',
        gopsize=60,
        with_audio=False,
        audio_bitrate=320,
        color_depth='16',
        png_compression=15,
        description='2160x3840 60 fps 16-bit RGB PNG frame sequence, compression 15',
    ),
    'png_sequence_essay_4k': RenderFormat(
        key='png_sequence_essay_4k',
        label='PNG 16-bit Essay 4K',
        width=3840,
        height=2160,
        fps=60,
        fps_base=1.0,
        media_type='IMAGE',
        crf='PERC_LOSSLESS',
        ffmpeg_preset='BEST',
        gopsize=60,
        with_audio=False,
        audio_bitrate=320,
        color_depth='16',
        png_compression=15,
        description='3840x2160 60 fps 16-bit RGB PNG frame sequence, compression 15',
    ),
    'post_34': RenderFormat(
        key='post_34',
        label='Portrait 3:4 Post (1080 × 1440)',
        width=1080,
        height=1440,
        fps=60,
        fps_base=1.0,
        media_type='VIDEO',
        crf='PERC_LOSSLESS',
        ffmpeg_preset='BEST',
        gopsize=120,
        with_audio=True,
        audio_bitrate=320,
        color_depth='8',
        png_compression=15,
        description='1080x1440 60 fps 3:4 portrait master, H.264 MP4 high fidelity + AAC 48 kHz stereo 320k',
    ),
}

# Compatibility aliases matching NEngine core/env.js and Studio preset names.
FORMAT_ALIASES = {
    'post1080': 'post_34',
    'draft1080': 'essay_1080',
    'editorial_1080': 'essay_1080',
    'master4k': 'essay_4k',
    'cinema_4k': 'essay_4k',
    'vertical1080': 'portrait_1080',
    'vertical_916': 'portrait_1080',
    'square_11': 'square_1080',
    'png_seq': 'png_sequence',
}

_STAMP_BOOL_PROPS = (
    'use_stamp',
    'use_stamp_date',
    'use_stamp_time',
    'use_stamp_render_time',
    'use_stamp_frame',
    'use_stamp_frame_range',
    'use_stamp_memory',
    'use_stamp_hostname',
    'use_stamp_camera',
    'use_stamp_lens',
    'use_stamp_scene',
    'use_stamp_marker',
    'use_stamp_filename',
    'use_stamp_sequencer_strip',
    'use_stamp_note',
)


def resolve_format(format_key):
    """Return the RenderFormat for a canonical key or NEngine alias."""
    if not isinstance(format_key, str) or not format_key.strip():
        raise ValueError('Format key must be a non-empty string')
    key = FORMAT_ALIASES.get(format_key.strip(), format_key.strip())
    if key not in RENDER_FORMATS:
        valid = ', '.join(sorted(RENDER_FORMATS))
        raise ValueError(f'Unknown render format "{format_key}" (expected one of: {valid})')
    return RENDER_FORMATS[key]


def safe_zone_for(width, height):
    """Return the safe-zone key and dictionary matching a frame aspect ratio."""
    w = int(width)
    h = int(height)
    if 4*w == 3*h:
        key = 'portrait_3x4'
    elif h > w:
        key = 'vertical_9x16'
    elif w == h:
        key = 'square_1x1'
    else:
        key = 'widescreen_cc_16x9'
    return key, dict(SAFE_ZONES[key])


def theme_palette(theme='night_study'):
    """Return the overlay RGBA palette for a known theme key."""
    if theme not in THEME_PALETTES:
        valid = ', '.join(sorted(THEME_PALETTES))
        raise ValueError(f'Unknown theme "{theme}" (expected one of: {valid})')
    return dict(THEME_PALETTES[theme])


def _enum_ids(struct, prop_name):
    prop = struct.bl_rna.properties.get(prop_name)
    if prop is None or prop.type != 'ENUM':
        return ()
    return tuple(item.identifier for item in prop.enum_items)


def _clamp_int_prop(struct, prop_name, value):
    val = int(value)
    prop = struct.bl_rna.properties.get(prop_name)
    if prop is not None and prop.type == 'INT':
        val = max(int(prop.hard_min), min(int(prop.hard_max), val))
    return val


def clear_optional_metadata(scene):
    """Disable optional render stamps and identifying file/host/scene metadata."""
    render = scene.render
    for prop in _STAMP_BOOL_PROPS:
        if hasattr(render, prop):
            setattr(render, prop, False)
    if hasattr(render, 'stamp_note_text'):
        render.stamp_note_text = ''


def configure_mp4_export(
    scene,
    *,
    fps=60,
    fps_base=1.0,
    crf='PERC_LOSSLESS',
    ffmpeg_preset='BEST',
    gopsize=60,
    with_audio=True,
    audio_codec='AAC',
    audio_channels='STEREO',
    audio_mixrate=48000,
    audio_bitrate=320,
    clear_metadata=True,
):
    """Configure Blender built-in FFmpeg H.264 MP4 and AAC stereo 48 kHz export settings.

    Returns a dictionary of the applied settings and any fallback warnings.
    """
    if not isinstance(fps, int) or fps <= 0:
        raise ValueError(f'fps must be a positive integer (got {fps!r})')
    if not isinstance(fps_base, (int, float)) or fps_base <= 0:
        raise ValueError(f'fps_base must be positive (got {fps_base!r})')
    if not isinstance(gopsize, int) or gopsize < 0:
        raise ValueError(f'gopsize must be a non-negative integer (got {gopsize!r})')

    render = scene.render
    im = render.image_settings
    ff = render.ffmpeg
    warnings = []

    render.fps = int(fps)
    render.fps_base = float(fps_base)
    render.frame_map_old = 100
    render.frame_map_new = 100

    # Blender 5.x requires media_type='VIDEO' before file_format='FFMPEG'.
    if hasattr(im, 'media_type') and 'VIDEO' in _enum_ids(im, 'media_type'):
        im.media_type = 'VIDEO'
    im.file_format = 'FFMPEG'
    if 'RGB' in _enum_ids(im, 'color_mode'):
        im.color_mode = 'RGB'

    formats = _enum_ids(ff, 'format')
    if 'MPEG4' not in formats:
        raise RuntimeError(f'MPEG4 container unavailable in this Blender build (available: {formats})')
    ff.format = 'MPEG4'

    codecs = _enum_ids(ff, 'codec')
    if 'H264' not in codecs:
        raise RuntimeError(f'H264 codec unavailable in this Blender build (available: {codecs})')
    ff.codec = 'H264'

    crf_modes = _enum_ids(ff, 'constant_rate_factor')
    applied_crf_mode = None
    applied_custom_crf = None
    if isinstance(crf, bool):
        raise ValueError('crf must be a CRF preset name or integer 0..51, not bool')
    if isinstance(crf, int):
        if not (0 <= crf <= 51):
            raise ValueError(f'Numeric crf must be in 0..51 (got {crf})')
        if 'CUSTOM' in crf_modes and hasattr(ff, 'custom_constant_rate_factor'):
            ff.constant_rate_factor = 'CUSTOM'
            ff.custom_constant_rate_factor = _clamp_int_prop(ff, 'custom_constant_rate_factor', crf)
            applied_crf_mode = 'CUSTOM'
            applied_custom_crf = int(ff.custom_constant_rate_factor)
        else:
            fallback = 'PERC_LOSSLESS' if 'PERC_LOSSLESS' in crf_modes else 'HIGH'
            ff.constant_rate_factor = fallback
            applied_crf_mode = fallback
            warnings.append(f'Custom CRF unavailable; fell back to {fallback}')
    else:
        mode = str(crf).upper()
        if mode not in crf_modes:
            raise ValueError(f'Unknown constant_rate_factor "{crf}" (available: {crf_modes})')
        ff.constant_rate_factor = mode
        applied_crf_mode = mode

    presets = _enum_ids(ff, 'ffmpeg_preset')
    req_preset = str(ffmpeg_preset).upper()
    if req_preset in presets:
        ff.ffmpeg_preset = req_preset
    elif presets:
        ff.ffmpeg_preset = presets[0]
        warnings.append(f'FFmpeg preset "{ffmpeg_preset}" unavailable; used {ff.ffmpeg_preset}')

    ff.gopsize = _clamp_int_prop(ff, 'gopsize', gopsize)
    if hasattr(ff, 'use_autosplit'):
        ff.use_autosplit = False

    audio_codecs = _enum_ids(ff, 'audio_codec')
    audio_channel_modes = _enum_ids(ff, 'audio_channels')
    applied_audio_codec = 'NONE'
    applied_audio_channels = None
    applied_audio_mixrate = None
    applied_audio_bitrate = None

    if with_audio:
        req_acodec = str(audio_codec).upper()
        if req_acodec in audio_codecs:
            ff.audio_codec = req_acodec
        else:
            fallback = next((c for c in ('AAC', 'FLAC', 'MP3', 'PCM') if c in audio_codecs), 'NONE')
            ff.audio_codec = fallback
            warnings.append(f'Audio codec "{audio_codec}" unavailable; used {fallback}')
        applied_audio_codec = ff.audio_codec

        req_channels = str(audio_channels).upper()
        if req_channels in audio_channel_modes:
            ff.audio_channels = req_channels
        elif 'STEREO' in audio_channel_modes:
            ff.audio_channels = 'STEREO'
            warnings.append(f'Audio channels "{audio_channels}" unavailable; used STEREO')
        applied_audio_channels = ff.audio_channels

        ff.audio_mixrate = _clamp_int_prop(ff, 'audio_mixrate', audio_mixrate)
        applied_audio_mixrate = int(ff.audio_mixrate)
        if applied_audio_mixrate != int(audio_mixrate):
            warnings.append(f'Audio mixrate clamped to {applied_audio_mixrate} Hz')

        ff.audio_bitrate = _clamp_int_prop(ff, 'audio_bitrate', audio_bitrate)
        applied_audio_bitrate = int(ff.audio_bitrate)
        if applied_audio_bitrate != int(audio_bitrate):
            warnings.append(f'Audio bitrate clamped to {applied_audio_bitrate} kbps')

        ff.audio_volume = 1.0
    else:
        if 'NONE' in audio_codecs:
            ff.audio_codec = 'NONE'

    if clear_metadata:
        clear_optional_metadata(scene)

    return {
        'format': ff.format,
        'codec': ff.codec,
        'constant_rate_factor': applied_crf_mode,
        'custom_constant_rate_factor': applied_custom_crf,
        'ffmpeg_preset': ff.ffmpeg_preset,
        'gopsize': int(ff.gopsize),
        'fps': int(render.fps),
        'fps_base': float(render.fps_base),
        'audio_codec': applied_audio_codec,
        'audio_channels': applied_audio_channels,
        'audio_mixrate': applied_audio_mixrate,
        'audio_bitrate': applied_audio_bitrate,
        'warnings': warnings,
    }


def configure_png_export(
    scene,
    *,
    fps=60,
    fps_base=1.0,
    color_depth='16',
    color_mode='RGB',
    compression=15,
    clear_metadata=True,
):
    """Configure Blender built-in PNG image sequence output."""
    if not isinstance(fps, int) or fps <= 0:
        raise ValueError(f'fps must be a positive integer (got {fps!r})')
    if not isinstance(fps_base, (int, float)) or fps_base <= 0:
        raise ValueError(f'fps_base must be positive (got {fps_base!r})')

    render = scene.render
    im = render.image_settings
    render.fps = int(fps)
    render.fps_base = float(fps_base)
    render.frame_map_old = 100
    render.frame_map_new = 100

    if hasattr(im, 'media_type') and 'IMAGE' in _enum_ids(im, 'media_type'):
        im.media_type = 'IMAGE'
    im.file_format = 'PNG'
    if color_mode in _enum_ids(im, 'color_mode'):
        im.color_mode = color_mode
    if str(color_depth) in _enum_ids(im, 'color_depth'):
        im.color_depth = str(color_depth)
    im.compression = _clamp_int_prop(im, 'compression', compression)

    if clear_metadata:
        clear_optional_metadata(scene)

    return {
        'file_format': im.file_format,
        'color_mode': im.color_mode,
        'color_depth': im.color_depth,
        'compression': int(im.compression),
        'fps': int(render.fps),
        'fps_base': float(render.fps_base),
    }


def apply_render_format(
    scene,
    format_key,
    *,
    set_fps=True,
    set_export=True,
    set_sync=True,
    clear_metadata=True,
):
    """Apply a portrait, essay, draft, square, or PNG-sequence format preset to `scene`."""
    spec = resolve_format(format_key)
    render = scene.render

    if spec.width is not None and spec.height is not None:
        render.resolution_x = int(spec.width)
        render.resolution_y = int(spec.height)
    render.resolution_percentage = 100
    render.pixel_aspect_x = 1.0
    render.pixel_aspect_y = 1.0
    render.use_border = False
    render.use_crop_to_border = False

    if set_fps:
        render.fps = int(spec.fps)
        render.fps_base = float(spec.fps_base)
        render.frame_map_old = 100
        render.frame_map_new = 100

    if set_sync:
        if 'AUDIO_SYNC' in _enum_ids(scene, 'sync_mode'):
            scene.sync_mode = 'AUDIO_SYNC'
        if hasattr(scene, 'use_audio'):
            scene.use_audio = True

    export_info = {}
    if set_export:
        if spec.media_type == 'VIDEO':
            export_info = configure_mp4_export(
                scene,
                fps=int(render.fps),
                fps_base=float(render.fps_base),
                crf=spec.crf,
                ffmpeg_preset=spec.ffmpeg_preset,
                gopsize=spec.gopsize,
                with_audio=spec.with_audio,
                audio_codec='AAC',
                audio_channels='STEREO',
                audio_mixrate=48000,
                audio_bitrate=spec.audio_bitrate,
                clear_metadata=clear_metadata,
            )
        else:
            export_info = configure_png_export(
                scene,
                fps=int(render.fps),
                fps_base=float(render.fps_base),
                color_depth=spec.color_depth,
                color_mode='RGB',
                compression=spec.png_compression,
                clear_metadata=clear_metadata,
            )
    elif clear_metadata:
        clear_optional_metadata(scene)

    zone_key, zone = safe_zone_for(render.resolution_x, render.resolution_y)
    return {
        'format': spec.key,
        'label': spec.label,
        'width': int(render.resolution_x),
        'height': int(render.resolution_y),
        'fps': int(render.fps),
        'fps_base': float(render.fps_base),
        'safe_zone': zone_key,
        'safe_zone_metrics': zone,
        'export': export_info,
    }
