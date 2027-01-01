# SPDX-License-Identifier: GPL-3.0-or-later
"""Synthetic multi-condition tests for nengine.ui.output (VSE audio, captions, markers, overlays, formats & PNG+WAV MP4).

Run with:
  BLENDER_USER_RESOURCES=<scratch>/profile \\
    /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --offline-mode \\
    --disable-autoexec -t 1 --python-exit-code 1 --python tests/output_test.py -- <scratch>
"""
import json
import math
from pathlib import Path
import re
import struct
import sys
import warnings
import wave

import aud
import bpy
import numpy as np

warnings.simplefilter('error', DeprecationWarning)

BLENDER_ROOT = Path(__file__).resolve().parents[1]
if str(BLENDER_ROOT) not in sys.path:
    sys.path.insert(0, str(BLENDER_ROOT))

OUT = (
    Path(sys.argv[sys.argv.index('--') + 1]).resolve()
    if '--' in sys.argv and sys.argv.index('--') + 1 < len(sys.argv)
    else Path.cwd() / 'output_test_scratch'
)
WORK = OUT / 'output_test_work'
WORK.mkdir(parents=True, exist_ok=True)

import nengine  # noqa: E402
from nengine.ui import output  # noqa: E402


# ── Synthetic media generators (no external tools, no private material) ──────

def make_png(path, width, height, rgb8, *, depth=8):
    """Write a small synthetic solid-colour PNG using Blender's built-in image writer."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    img = bpy.data.images.new('_synth_png', width=width, height=height, alpha=False, float_buffer=(depth == 16))
    try:
        r, g, b = (c / 255.0 for c in rgb8)
        img.colorspace_settings.name = 'Non-Color'
        img.pixels.foreach_set([r, g, b, 1.0] * (width * height))
        if depth == 16:
            sc = bpy.context.scene
            old_mt = sc.render.image_settings.media_type
            old_ff = sc.render.image_settings.file_format
            old_cm = sc.render.image_settings.color_mode
            old_cd = sc.render.image_settings.color_depth
            try:
                sc.render.image_settings.media_type = 'IMAGE'
                sc.render.image_settings.file_format = 'PNG'
                sc.render.image_settings.color_mode = 'RGB'
                sc.render.image_settings.color_depth = '16'
                img.save_render(str(path), scene=sc)
            finally:
                sc.render.image_settings.media_type = old_mt
                sc.render.image_settings.file_format = old_ff
                sc.render.image_settings.color_mode = old_cm
                sc.render.image_settings.color_depth = old_cd
        else:
            img.filepath_raw = str(path)
            img.file_format = 'PNG'
            img.save()
    finally:
        bpy.data.images.remove(img)
    return path


def make_wav(path, duration_sec, *, samplerate=48000, channels=2, freq_l=440.0, freq_r=660.0, amp=0.35, lead_silence_sec=0.0):
    """Write a synthetic PCM 16-bit WAV file using stdlib `wave`."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    n_samples = max(1, int(round(duration_sec * samplerate)))
    silent_n = int(round(lead_silence_sec * samplerate))
    peak_i16 = int(round(max(0.0, min(0.95, amp)) * 32767.0))
    buf = bytearray()
    for i in range(n_samples):
        if i < silent_n:
            sl = sr = 0
        else:
            t = (i - silent_n) / float(samplerate)
            sl = int(round(peak_i16 * math.sin(2.0 * math.pi * freq_l * t)))
            sr = int(round(peak_i16 * math.sin(2.0 * math.pi * freq_r * t)))
        if channels == 1:
            buf += struct.pack('<h', sl)
        else:
            buf += struct.pack('<hh', sl, sr)
    with wave.open(str(path), 'wb') as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(samplerate)
        wf.writeframes(bytes(buf))
    return path


def fresh_file():
    bpy.ops.wm.read_homefile(use_empty=True, use_factory_startup=True)
    sc = bpy.context.scene
    sc.render.fps = 60
    sc.render.fps_base = 1.0
    sc.frame_start = 1
    sc.frame_end = 120
    return sc


def seed_user_work(scene):
    """Add synthetic manual user state (object + action keyframe + VSE strip + marker) to prove non-destruction."""
    mesh = bpy.data.meshes.new('UserBoxMesh')
    obj = bpy.data.objects.new('UserBox', mesh)
    scene.collection.objects.link(obj)
    obj.location = (1.25, -2.5, 0.75)
    obj.keyframe_insert('location', frame=1)
    obj.location = (2.5, -2.5, 0.75)
    obj.keyframe_insert('location', frame=20)
    action_name = obj.animation_data.action.name

    se = scene.sequence_editor_create()
    user_strip = se.strips.new_effect(name='UserManualColor', type='COLOR', channel=1, frame_start=1, length=30)
    user_strip.color = (0.15, 0.35, 0.55)
    user_marker = scene.timeline_markers.new('UserManualCut', frame=5)

    return {
        'scene_name': scene.name,
        'object_name': obj.name,
        'action_name': action_name,
        'strip_name': user_strip.name,
        'marker_name': user_marker.name,
        'marker_frame': int(user_marker.frame),
    }


def assert_user_work_intact(snap):
    sc = bpy.data.scenes[snap['scene_name']]
    assert snap['object_name'] in sc.objects, 'User object removed'
    obj = sc.objects[snap['object_name']]
    assert obj.animation_data and obj.animation_data.action.name == snap['action_name'], 'User action replaced'
    assert sc.sequence_editor is not None, 'User sequence editor removed'
    assert snap['strip_name'] in sc.sequence_editor.strips, 'User VSE strip removed'
    ustrip = sc.sequence_editor.strips[snap['strip_name']]
    assert ustrip.left_handle == 1 and ustrip.right_handle == 31, 'User VSE strip timing altered'
    assert any(
        m.name == snap['marker_name'] and m.frame == snap['marker_frame']
        for m in sc.timeline_markers
    ), 'User marker removed or moved'


def expect_raises(exc_types, fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except exc_types:
        return
    raise AssertionError(f'Expected {exc_types} from {fn.__name__}, but it succeeded')


def refused(op, **kwargs):
    """True when a Blender operator refuses execution cleanly (CANCELLED or reported ERROR)."""
    try:
        return op(**kwargs) == {'CANCELLED'}
    except RuntimeError:
        return True


# ── Condition 1: Registration lifecycle, panels, operators & zero scripts ────

def test_condition_1_registration():
    nengine.register()
    assert hasattr(bpy.types.Scene, 'ne_output')
    ops = [c.bl_idname for c in output.CLASSES if issubclass(c, bpy.types.Operator)]
    panels = [c.bl_idname for c in output.CLASSES if issubclass(c, bpy.types.Panel)]
    assert len(ops) == 10 and set(ops) == {
        'nengine.finish_film', 'nengine.frame_diorama', 'nengine.output_apply_format',
        'nengine.output_add_marker', 'nengine.output_add_audio', 'nengine.output_import_subtitles',
        'nengine.output_add_overlay', 'nengine.output_build_sequence', 'nengine.output_render_sequence',
        'nengine.output_mixdown_audio',
    }, ops
    assert set(panels) == {'NENGINE_PT_output', 'NENGINE_PT_output_vse'}, panels
    assert bpy.types.NENGINE_PT_output.bl_space_type == 'VIEW_3D'
    assert bpy.types.NENGINE_PT_output.bl_category == 'NoeticEngine'
    assert bpy.types.NENGINE_PT_output_vse.bl_space_type == 'SEQUENCE_EDITOR'
    assert bpy.types.NENGINE_PT_output_vse.bl_category == 'NoeticEngine'

    nengine.unregister()
    assert not hasattr(bpy.types.Scene, 'ne_output')
    nengine.register()
    assert hasattr(bpy.types.Scene, 'ne_output')
    assert len(bpy.data.texts) == 0, 'Must not embed any scripts in scene'
    print('PASS Condition 1: registration lifecycle, panels and operators')


# ── Condition 2: Separate PNG + WAV sequence scene & 64x96 H.264/AAC MP4 ────

def test_condition_2_sequence_scene_portrait_64x96():
    user_scene = fresh_file()
    user_scene.frame_end = 4  # intentionally shorter than 12-frame sequence scene
    snap = seed_user_work(user_scene)

    media_dir = WORK / 'cond2_portrait'
    frames_dir = media_dir / 'frames'
    for idx in range(1, 13):
        # Distinct sRGB colour per frame; frame 6 is reference (128, 64, 192).
        rgb = (128, 64, 192) if idx == 6 else (min(240, 20 * idx), 80, max(20, 220 - 15 * idx))
        make_png(frames_dir / f'frame_{idx:04d}.png', 64, 96, rgb, depth=8)

    wav_path = make_wav(media_dir / 'master_48k.wav', duration_sec=12 / 60.0, samplerate=48000, channels=2, amp=0.4)
    out_mp4 = media_dir / 'portrait_master.mp4'
    if out_mp4.exists():
        out_mp4.unlink()

    # Build separate sequence scene and verify every invariant before rendering.
    built = output.build_sequence_scene(frames_dir, audio_path=wav_path, scene_name='PortraitSeq')
    seq = built.scene
    assert seq != user_scene and bpy.context.scene == user_scene, 'Must stay on user scene'
    assert_user_work_intact(snap)

    # Zero rescale & exact dimensions.
    assert (built.width, built.height) == (64, 96)
    assert (seq.render.resolution_x, seq.render.resolution_y, seq.render.resolution_percentage) == (64, 96, 100)
    assert seq.render.pixel_aspect_x == 1.0 and seq.render.pixel_aspect_y == 1.0
    assert len(built.video_strips) == 1
    vstrip = built.video_strips[0]
    assert (vstrip.transform.scale_x, vstrip.transform.scale_y) == (1.0, 1.0)
    assert (vstrip.transform.offset_x, vstrip.transform.offset_y, vstrip.transform.rotation) == (0.0, 0.0, 0.0)

    # Zero frame offset & explicit 60 fps + 48 kHz + H.264/AAC 320k.
    assert (seq.render.fps, seq.render.fps_base) == (60, 1.0)
    assert (seq.frame_start, seq.frame_end) == (1, 12)
    assert vstrip.left_handle == 1 and vstrip.right_handle == 13
    assert built.audio_strip is not None
    astrip = built.audio_strip
    assert astrip.left_handle == 1 and astrip.sound_offset == 0.0 and astrip.left_handle_offset == 0.0
    assert seq.render.image_settings.media_type == 'VIDEO'
    assert seq.render.image_settings.file_format == 'FFMPEG'
    assert seq.render.ffmpeg.format == 'MPEG4' and seq.render.ffmpeg.codec == 'H264'
    assert seq.render.ffmpeg.constant_rate_factor == 'PERC_LOSSLESS'
    assert seq.render.ffmpeg.audio_codec == 'AAC'
    assert seq.render.ffmpeg.audio_channels == 'STEREO'
    assert seq.render.ffmpeg.audio_mixrate == 48000
    assert seq.render.ffmpeg.audio_bitrate == 320
    assert seq.view_settings.view_transform == 'Standard' and seq.view_settings.look == 'None'
    assert seq.sequencer_colorspace_settings.name == 'sRGB'
    assert not seq.render.use_stamp and not seq.render.use_stamp_filename and not seq.render.use_stamp_hostname
    assert built.audio_info['samplerate'] == 48000 and built.audio_info['channels'] == 2

    # Render atomically and verify with built-in Blender only.
    neighbor = media_dir / 'portrait_master.part.mp4'
    neighbor.write_bytes(b'Another export in progress')
    rendered = output.render_sequence_scene(seq, out_mp4, overwrite=False, verify=True, check_non_silent=True)
    assert neighbor.read_bytes() == b'Another export in progress'
    assert not list(media_dir.glob('.sequence-*'))
    assert Path(rendered['output']).exists() and rendered['bytes'] > 0
    ver = rendered['verification']
    assert ver['ok'], ver['errors']
    assert ver['container']['valid_ftyp'] and ver['container']['has_avc1'] and ver['container']['has_mp4a']
    assert (ver['video']['width'], ver['video']['height'], ver['video']['frames']) == (64, 96, 12)
    assert math.isclose(ver['video']['fps'], 60.0, abs_tol=0.05)
    assert ver['audio']['samplerate'] == 48000 and ver['audio']['channels'] == 2 and ver['audio']['peak'] > 0.1

    # The synthetic stereo tones start immediately. An extra silent priming
    # packet or a tail beyond the intended 200 ms must be caught.
    decoded = aud.Sound.file(str(out_mp4)).data()
    nonzero = np.where(np.max(np.abs(decoded), axis=1) > 0.05)[0]
    print('Stereo decode', len(decoded), ver['audio']['samples'], 'onset', nonzero[:3], flush=True)
    assert nonzero.size > 0 and int(nonzero[0]) < 24, f'Unexpected audio delay: first sample at {nonzero[:5]}'
    assert ver['audio']['samples'] == 9600
    assert float(np.max(np.abs(decoded[:, 0] - decoded[:, 1]))) > 0.05, 'Stereo channels collapsed to mono'

    # Also verify lightweight header-only verification path (check_non_silent=False, zero PCM decode).
    fast_ver = output.verify_rendered_mp4(
        out_mp4,
        expected_width=64,
        expected_height=96,
        expected_frames=12,
        expected_fps=60,
        expect_audio=True,
        expected_samplerate=48000,
        expected_channels=2,
        check_non_silent=False,
    )
    assert fast_ver['ok'] and fast_ver['audio']['peak'] is None and fast_ver['audio']['samples'] > 0

    # Planted-fault verification: verify_rendered_mp4 must catch dimension, frame count, fps and rate mismatches.
    bad_w = output.verify_rendered_mp4(out_mp4, expected_width=128, expected_height=96, expected_frames=12, expected_fps=60)
    assert not bad_w['ok'] and any('Width mismatch' in e for e in bad_w['errors']), bad_w
    bad_f = output.verify_rendered_mp4(out_mp4, expected_width=64, expected_height=96, expected_frames=9, expected_fps=60)
    assert not bad_f['ok'] and any('Frame count mismatch' in e for e in bad_f['errors']), bad_f
    bad_fps = output.verify_rendered_mp4(out_mp4, expected_width=64, expected_height=96, expected_frames=12, expected_fps=24)
    assert not bad_fps['ok'] and any('FPS mismatch' in e for e in bad_fps['errors']), bad_fps
    bad_sr = output.verify_rendered_mp4(out_mp4, expected_width=64, expected_height=96, expected_frames=12, expected_fps=60, expected_samplerate=44100)
    assert not bad_sr['ok'] and any('sample rate mismatch' in e for e in bad_sr['errors']), bad_sr

    # Verify per-frame colour pass-through & exact frame order directly from the rendered MP4!
    dec_sc = bpy.data.scenes.new('_CheckMP4Frames')
    try:
        dec_sc.render.resolution_x = 64
        dec_sc.render.resolution_y = 96
        dec_sc.render.resolution_percentage = 100
        dec_sc.render.fps = 60
        dec_sc.frame_start = 1
        dec_sc.frame_end = 12
        dec_sc.render.use_sequencer = True
        dec_sc.render.use_compositing = False
        dec_sc.view_settings.view_transform = 'Standard'
        dec_sc.view_settings.look = 'None'
        dec_sc.sequencer_colorspace_settings.name = 'sRGB'
        dse = dec_sc.sequence_editor_create()
        dse.strips.new_movie(name='DecM', filepath=str(out_mp4), channel=1, frame_start=1)
        dec_sc.render.image_settings.media_type = 'IMAGE'
        dec_sc.render.image_settings.file_format = 'PNG'
        dec_sc.render.image_settings.color_mode = 'RGB'
        dec_sc.render.image_settings.color_depth = '8'
        dec_sc.render.use_file_extension = False
        for check_f, expected_rgb in ((1, [20.0, 80.0, 205.0]), (6, [128.0, 64.0, 192.0]), (12, [240.0, 80.0, 40.0])):
            dec_sc.frame_set(check_f)
            probe_png = media_dir / f'mp4_check_f{check_f}.png'
            dec_sc.render.filepath = str(probe_png)
            with bpy.context.temp_override(scene=dec_sc):
                bpy.ops.render.render(write_still=True)
            rb = bpy.data.images.load(str(probe_png))
            try:
                rb.colorspace_settings.name = 'Non-Color'
                px = np.empty(len(rb.pixels), 'f')
                rb.pixels.foreach_get(px)
                got_rgb = (px[:3] * 255.0).round()
                assert np.allclose(got_rgb, expected_rgb, atol=2.0), (
                    f'MP4 frame {check_f} colour/order mismatch: expected {expected_rgb}, got {got_rgb}'
                )
            finally:
                bpy.data.images.remove(rb)
    finally:
        bpy.data.scenes.remove(dec_sc)

    # Verify no optional identifying stamp metadata leaked into MP4 bytes.
    raw = out_mp4.read_bytes()
    assert not any(tag in raw for tag in (b'Lavc', b'Lavf', b'x264 - core '))
    assert b'PortraitSeq' not in raw and b'UserBox' not in raw and b'UserManualCut' not in raw

    # Overwrite guard: must refuse overwrite=False and keep existing bytes intact.
    orig_size = out_mp4.stat().st_size
    expect_raises(FileExistsError, output.render_sequence_scene, seq, out_mp4, overwrite=False)
    assert out_mp4.stat().st_size == orig_size

    # One-call convenience wrapper with keep_scene=False must leave zero extra scenes or sounds.
    scenes_before = set(bpy.data.scenes.keys())
    sounds_before = set(bpy.data.sounds.keys())
    out_mp4_2 = media_dir / 'portrait_onecall.mp4'
    res2 = output.assemble_png_wav_mp4(
        frames_dir, wav_path, out_mp4_2, keep_scene=False, overwrite=True, check_non_silent=True
    )
    assert res2['scene_kept'] is False and res2['scene_name'] is None
    assert Path(res2['output']).exists() and res2['verification']['ok']
    assert set(bpy.data.scenes.keys()) == scenes_before, 'Temporary sequence scene leaked'
    assert set(bpy.data.sounds.keys()) == sounds_before, 'Temporary sound datablock leaked'
    assert bpy.context.scene == user_scene
    assert_user_work_intact(snap)
    print('PASS Condition 2: 64x96 PNG+WAV sequence scene, zero offset/rescale, 60fps/48kHz H.264+AAC320k')


# ── Condition 3: Multi-dir list, 16-bit PNG, numeric CRF, longer WAV trim & video-only ─

def test_condition_3_multidir_16bit_crf_and_video_only():
    user_scene = fresh_file()
    media_dir = WORK / 'cond3_variants'
    dir_a = media_dir / 'part_a'
    dir_b = media_dir / 'part_b'

    # Explicit order spanning two directories + non-lexicographic numbering.
    ordered = [
        make_png(dir_a / 'shot_10.png', 64, 96, (40, 120, 200), depth=16),
        make_png(dir_a / 'shot_2.png', 64, 96, (60, 140, 180), depth=16),
        make_png(dir_b / 'shot_1.png', 64, 96, (128, 64, 192), depth=16),
        make_png(dir_b / 'shot_9.png', 64, 96, (180, 90, 60), depth=16),
        make_png(dir_a / 'shot_3.png', 64, 96, (210, 160, 40), depth=16),
        make_png(dir_a / 'shot_4.png', 64, 96, (90, 200, 110), depth=16),
    ]
    # WAV intentionally longer (0.40s = 24 frames) than 6-frame video (0.10s).
    long_wav = make_wav(media_dir / 'long_48k.wav', duration_sec=0.40, samplerate=48000, channels=2, amp=0.3)

    built = output.build_sequence_scene(
        ordered,
        audio_path=long_wav,
        scene_name='MultiDirSeq',
        crf=14,
        trim_audio_to_video=True,
    )
    assert len(built.video_strips) == 3, f'Expected 3 contiguous directory runs, got {len(built.video_strips)}'
    assert [s.left_handle for s in built.video_strips] == [1, 3, 5]
    assert [s.right_handle for s in built.video_strips] == [3, 5, 7]
    assert built.audio_strip.left_handle == 1 and built.audio_strip.right_handle == 7
    assert built.audio_strip.sound_offset == 0.0
    assert built.export_settings['constant_rate_factor'] == 'CUSTOM'
    assert built.export_settings['custom_constant_rate_factor'] == 14
    assert any('exceeds video' in w for w in built.warnings), built.warnings

    mp4_multi = media_dir / 'multidir_crf14.mp4'
    res = output.render_sequence_scene(built.scene, mp4_multi, overwrite=True, check_non_silent=True)
    assert res['verification']['ok'], res['verification']['errors']
    assert res['verification']['video']['frames'] == 6
    assert res['verification']['audio']['samplerate'] == 48000

    # Video-only sequence (audio_path=None).
    mp4_silent = media_dir / 'video_only.mp4'
    res_silent = output.assemble_png_wav_mp4(
        ordered[:4], None, mp4_silent, keep_scene=False, overwrite=True, verify=True
    )
    assert res_silent['export_settings']['audio_codec'] == 'NONE'
    assert res_silent['verification']['ok']
    assert res_silent['verification']['video']['frames'] == 4
    assert res_silent['verification']['audio'] is None
    assert bpy.context.scene == user_scene
    print('PASS Condition 3: multi-dir explicit order, 16-bit PNG, numeric CRF 14, audio trim, video-only')


# ── Condition 4: Missing inputs, malformed media/cues — zero destructive mutations ─

def test_condition_4_malformed_and_missing_non_destructive():
    scene = fresh_file()
    snap = seed_user_work(scene)
    bad_dir = WORK / 'cond4_bad'
    bad_dir.mkdir(parents=True, exist_ok=True)

    scenes_before = set(bpy.data.scenes.keys())
    sounds_before = set(bpy.data.sounds.keys())

    # 1. Missing directory and empty directory.
    expect_raises(FileNotFoundError, output.build_sequence_scene, bad_dir / 'does_not_exist')
    empty_dir = bad_dir / 'empty'
    empty_dir.mkdir(exist_ok=True)
    expect_raises(ValueError, output.build_sequence_scene, empty_dir)

    # 2. Corrupt non-PNG file.
    corrupt_png = bad_dir / 'corrupt.png'
    corrupt_png.write_text('not a png file', encoding='utf-8')
    expect_raises(ValueError, output.build_sequence_scene, [corrupt_png])

    # 3. Mismatched dimensions (refuse rescale).
    p_a = make_png(bad_dir / 'size_a.png', 64, 96, (100, 100, 100))
    p_b = make_png(bad_dir / 'size_b.png', 96, 64, (100, 100, 100))
    expect_raises(ValueError, output.build_sequence_scene, [p_a, p_b], require_uniform_size=True)

    # 4. Odd dimensions refused for H.264 4:2:0 without rescale.
    p_odd = make_png(bad_dir / 'odd.png', 65, 96, (100, 100, 100))
    expect_raises(ValueError, output.build_sequence_scene, [p_odd], require_even_dimensions=True)

    # 5. Missing WAV and corrupt WAV.
    expect_raises(FileNotFoundError, output.build_sequence_scene, [p_a], audio_path=bad_dir / 'missing.wav')
    corrupt_wav = bad_dir / 'corrupt.wav'
    corrupt_wav.write_bytes(b'NOT_A_WAV_HEADER_DATA')
    expect_raises(ValueError, output.build_sequence_scene, [p_a], audio_path=corrupt_wav)

    # 6. Output colliding with input audio file refused before overwriting.
    good_wav = make_wav(bad_dir / 'good.wav', 0.1, samplerate=48000, channels=2)
    wav_bytes_before = good_wav.read_bytes()
    built = output.build_sequence_scene([p_a, p_a], audio_path=good_wav)
    try:
        expect_raises(ValueError, output.render_sequence_scene, built.scene, good_wav, overwrite=True)
        assert good_wav.read_bytes() == wav_bytes_before
    finally:
        bpy.data.scenes.remove(built.scene)

    assert set(bpy.data.scenes.keys()) == scenes_before, 'Failed builds leaked a scene'
    for snd in list(bpy.data.sounds):
        if snd.name not in sounds_before and snd.users == 0:
            bpy.data.sounds.remove(snd)

    # 7. Malformed audio cues: strict mode raises without mutating; skip mode keeps valid only.
    bad_cues = [
        'not-a-dict',
        {'id': 'nan_start', 'file': str(good_wav), 'start': float('nan')},
        {'id': 'bad_pan', 'file': str(good_wav), 'start': 0.1, 'pan': 3.5},
        {'id': 'neg_dur', 'file': str(good_wav), 'start': 0.1, 'duration': -1.0},
        {'id': 'missing_file', 'file': str(bad_dir / 'nope.wav'), 'start': 0.2},
        {'id': 'bad_curve', 'file': str(good_wav), 'start': 0.0, 'curve': [[0.0, 'oops']]},
        {'id': 'valid_one', 'file': str(good_wav), 'start': 0.5, 'gain_db': -6.0, 'pan': -0.25},
    ]
    strips_before = len(scene.sequence_editor.strips)
    expect_raises(ValueError, output.apply_audio_cues, scene, bad_cues, skip_missing=False)
    assert len(scene.sequence_editor.strips) == strips_before, 'Strict cue validation mutated scene'

    rep = output.apply_audio_cues(scene, bad_cues, skip_missing=True)
    assert rep['placed_count'] == 1 and len(rep['skipped']) == 6 and len(rep['errors']) == 6
    assert rep['placed'][0].name == 'valid_one'
    assert rep['placed'][0].left_handle == 31  # 1 + 0.5 * 60

    # 8. Malformed SRT and overlapping fullscreen_words cards.
    srt_res = output.parse_srt('1\nBAD TIMESTAMP\nHello\n\n2\n00:00:02,000 --> 00:00:01,000\nInverted\n\n3\n00:00:00,500 --> 00:00:01,500\nGood caption\n')
    assert len(srt_res['entries']) == 1 and len(srt_res['errors']) == 2
    assert srt_res['entries'][0]['text'] == 'Good caption'

    bad_cards = [
        {'type': 'fullscreen_words', 'words': ['One', 'Two'], 'startFrame': 10, 'endFrame': 40},
        {'type': 'dateline', 'place': 'Room', 'date': '1900', 'startFrame': 20, 'endFrame': 50},
        {'type': 'unknown_card', 'startFrame': 60, 'endFrame': 80},
    ]
    card_check = output.validate_editorial_cards(bad_cards)
    assert len(card_check['errors']) >= 2
    expect_raises(ValueError, output.apply_editorial_cards, scene, bad_cards, skip_invalid=False)

    assert_user_work_intact(snap)
    print('PASS Condition 4: missing/corrupt media and malformed cues handled non-destructively')


# ── Condition 5: Audio cues, acoustic placement, curves, ducking & WAV mixdown ─

def test_condition_5_audio_cues_ducking_mixdown():
    scene = fresh_file()
    scene.frame_start = 1
    scene.frame_end = 60  # 1.0 s @ 60 fps
    snap = seed_user_work(scene)

    aud_dir = WORK / 'cond5_audio'
    bed_wav = make_wav(aud_dir / 'bed_room.wav', 1.0, samplerate=48000, channels=2, freq_l=220.0, freq_r=220.0, amp=0.25)
    voice_wav = make_wav(aud_dir / 'voice_line.wav', 0.4, samplerate=48000, channels=2, freq_l=520.0, freq_r=520.0, amp=0.45)
    step_wav = make_wav(aud_dir / 'step_stone.wav', 0.2, samplerate=48000, channels=2, freq_l=320.0, freq_r=320.0, amp=0.35)

    # Also add an untagged user SoundStrip to verify replace_managed never touches it.
    user_sound = scene.sequence_editor.strips.new_sound(
        name='UserKeepSound', filepath=str(step_wav), channel=5, frame_start=1
    )
    user_sound.volume = 0.2

    cues_doc = {
        'audio': {
            'cues': [
                {
                    'id': 'bed',
                    'file': 'bed_room',
                    'start': 0.0,
                    'duration': 1.0,
                    'gain_db': -3.0,
                    'curve': [[0.0, 0.0], [0.5, -2.0], [1.0, 0.0]],
                },
                {
                    'id': 'voice_1',
                    'file': 'voice_line',
                    'start': 0.25,
                    'duration': 0.4,
                    'speech': True,
                    'gain_db': 0.0,
                },
                {
                    'id': 'footstep_1',
                    'file': 'step_stone',
                    'start': 0.1,
                    'level': 'step_shoe',
                    'position': [2.0, 1.6, 1.5],
                },
            ]
        }
    }
    cues_json = aud_dir / 'cues.studio.json'
    cues_json.write_text(json.dumps(cues_doc, indent=2), encoding='utf-8')
    loaded_cues = output.load_audio_cues_json(cues_json)
    assert len(loaded_cues) == 3

    rep = output.apply_audio_cues(
        scene,
        loaded_cues,
        audio_dir=aud_dir,
        base_channel=2,
        apply_ducking=True,
        duck_db=3.0,
        duck_before=0.1,
        duck_after=0.1,
    )
    assert rep['placed_count'] == 3 and not rep['errors'], rep
    by_name = {s.name: s for s in rep['placed']}
    assert by_name['voice_1'].left_handle == 16  # 1 + round(0.25 * 60)
    assert by_name['footstep_1'].pan > 0.0  # placed to the right (+x)
    assert scene.animation_data and scene.animation_data.action, 'Expected ducking/curve keyframes on scene action'

    # Re-apply with replace_managed=True: user_sound must survive untouched!
    rep2 = output.apply_audio_cues(
        scene, loaded_cues, audio_dir=aud_dir, base_channel=2, replace_managed=True, apply_ducking=True
    )
    assert rep2['placed_count'] == 3
    assert 'UserKeepSound' in scene.sequence_editor.strips

    # Built-in 48 kHz stereo WAV mixdown + loudness measurement.
    mix_wav = aud_dir / 'mixdown_48k.wav'
    pending = aud_dir / 'mixdown_48k.part.wav'
    pending.write_bytes(b'Independent project')
    voice_bytes = voice_wav.read_bytes()
    expect_raises(ValueError, output.mixdown_scene_audio, scene, voice_wav, overwrite=True)
    assert voice_wav.read_bytes() == voice_bytes
    mix_res = output.mixdown_scene_audio(scene, mix_wav, overwrite=True, mixrate=48000, channels='STEREO')
    assert pending.read_bytes() == b'Independent project'
    assert Path(mix_res['path']) == mix_wav
    assert not list(aud_dir.glob('.mixdown-*'))
    assert Path(mix_res['output']).exists() and mix_res['samplerate'] == 48000 and mix_res['channels'] == 2

    measured = output.measure_audio_file(mix_wav)
    assert measured['samplerate'] == 48000 and measured['channels'] == 2
    assert measured['peak_linear'] > 0.05 and math.isfinite(measured['peak_dbfs'])
    assert measured['lufs'] is not None and math.isfinite(measured['lufs'])

    # Clear managed audio strips only -> user sound & user color strip & user action stay intact.
    removed = output.clear_managed_strips(scene, tags=(output.MANAGED_AUDIO_TAG,))
    assert removed == 3
    assert 'UserKeepSound' in scene.sequence_editor.strips
    assert_user_work_intact(snap)
    print(f'PASS Condition 5: audio cues, placement, ducking, 48kHz mixdown (LUFS={measured["lufs"]:.1f})')


# ── Condition 6: Markers, SRT/VTT/JSON subtitles, overlays & VSE render ─────

def test_condition_6_markers_subtitles_overlays_and_render():
    scene = fresh_file()
    scene.render.resolution_x = 64
    scene.render.resolution_y = 96
    scene.frame_start = 1
    scene.frame_end = 10
    snap = seed_user_work(scene)

    cam_data = bpy.data.cameras.new('ShotCam')
    cam_obj = bpy.data.objects.new('ShotCam', cam_data)
    scene.collection.objects.link(cam_obj)

    # 1. Shot markers + camera binding + non-destructive replace_managed.
    m_res = output.sync_shot_markers(
        scene,
        [
            {'name': 'Establishing', 'frame': 1, 'camera': cam_obj},
            {'name': 'Push', 'start_seconds': 0.1},
            {'name': 'Hold', 'frame': 9},
        ],
    )
    assert m_res['count'] == 3 and not m_res['errors']
    exported = output.export_markers(scene)
    assert [e['name'] for e in exported] == ['Establishing', 'UserManualCut', 'Push', 'Hold']
    assert exported[0]['camera'] == 'ShotCam'

    # Re-sync with replace_managed=True: manual marker stays untouched!
    m_res2 = output.sync_shot_markers(scene, [{'name': 'CutA', 'frame': 2}], replace_managed=True)
    assert m_res2['count'] == 1
    names_now = [m.name for m in scene.timeline_markers]
    assert 'UserManualCut' in names_now and 'CutA' in names_now and 'Hold' not in names_now

    # 2. SRT format/parse round-trip + VTT + JSON subtitle loading.
    sub_dir = WORK / 'cond6_subs'
    sub_dir.mkdir(parents=True, exist_ok=True)
    srt_text = output.format_srt([
        {'start': 0.0, 'end': 0.08, 'text': 'First caption'},
        {'start': 0.09, 'end': 0.16, 'text': 'Second line\nwrapped'},
    ])
    srt_file = sub_dir / 'captions.srt'
    srt_file.write_text(srt_text, encoding='utf-8')
    parsed_srt = output.load_subtitles(srt_file)
    assert len(parsed_srt['entries']) == 2 and not parsed_srt['errors']

    vtt_file = sub_dir / 'captions.vtt'
    vtt_file.write_text(
        'WEBVTT\n\nNOTE synthetic test\n\n00:00.000 --> 00:00.080\nHello VTT\n\n00:00:00.090 --> 00:00:00.160\nSecond VTT\n',
        encoding='utf-8',
    )
    parsed_vtt = output.load_subtitles(vtt_file)
    assert len(parsed_vtt['entries']) == 2 and not parsed_vtt['errors']

    # 3. Portrait safe-zone vs Essay widescreen safe-zone subtitle placement.
    sub_portrait = output.apply_subtitles(scene, parsed_srt['entries'], theme='night_study', fade_frames=1)
    assert sub_portrait['safe_zone'] == 'vertical_9x16' and sub_portrait['count'] == 2
    assert math.isclose(sub_portrait['strips'][0].location[1], output.SAFE_ZONES['vertical_9x16']['subtitle_y'], abs_tol=1e-4)

    essay_scene = bpy.data.scenes.new('EssaySubScene')
    essay_scene.render.resolution_x = 96
    essay_scene.render.resolution_y = 64
    essay_scene.render.fps = 60
    sub_essay = output.apply_subtitles(essay_scene, parsed_vtt['entries'], theme='archival_paper', fade_frames=1)
    assert sub_essay['safe_zone'] == 'widescreen_cc_16x9' and sub_essay['count'] == 2
    assert math.isclose(sub_essay['strips'][0].location[1], output.SAFE_ZONES['widescreen_cc_16x9']['subtitle_y'], abs_tol=1e-4)

    # 4. Editorial cards (part_card, dateline, quote, kinetic, fullscreen_words) + VSE composite render.
    card_res = output.apply_editorial_cards(
        essay_scene,
        [
            {'type': 'part_card', 'kicker': 'Part I', 'title': 'Opening', 'startFrame': 1, 'endFrame': 4},
            {'type': 'dateline', 'place': 'Study', 'date': '1890', 'startFrame': 5, 'endFrame': 8},
            {'type': 'quote', 'text': 'Calm light holds the room.', 'attribution': 'Notes', 'startFrame': 9, 'endFrame': 12},
            {'type': 'kinetic', 'lines': ['First', 'Second'], 'startFrame': 13, 'endFrame': 16},
            {'type': 'fullscreen_words', 'words': ['Quiet', 'Loop'], 'startFrame': 20, 'endFrame': 24},
        ],
        theme='night_study',
        fade_frames=1,
    )
    assert card_res['count'] >= 8 and not card_res['errors']

    # Render a 6-frame 64x96 sequence with PNG background + subtitle + title overlay + WAV!
    ov_dir = sub_dir / 'ov_render'
    frames = [make_png(ov_dir / f'bg_{i:04d}.png', 64, 96, (20, 20, 24)) for i in range(1, 7)]
    wav = make_wav(ov_dir / 'voice.wav', 6 / 60.0, samplerate=48000, channels=2, amp=0.3)
    built = output.build_sequence_scene(frames, audio_path=wav, scene_name='OverlayRenderSeq')
    output.apply_subtitles(
        built.scene,
        [{'start_frame': 1, 'end_frame': 7, 'text': 'CAPTION'}],
        channel=4,
        theme='night_study',
        fade_frames=0,
    )
    output.add_title_overlay(
        built.scene,
        'TITLE',
        subtitle='SUB',
        start_frame=1,
        end_frame=7,
        kind='title',
        channel=6,
        fade_frames=0,
    )
    mp4_ov = ov_dir / 'with_overlays.mp4'
    ren = output.render_sequence_scene(built.scene, mp4_ov, overwrite=True, check_non_silent=True)
    assert ren['verification']['ok'] and ren['verification']['video']['frames'] == 6

    # Verify the overlay/subtitle text actually rendered visibly over the dark (20, 20, 24) background.
    ov_png = ov_dir / 'overlay_frame1.png'
    built.scene.frame_set(1)
    built.scene.render.image_settings.media_type = 'IMAGE'
    built.scene.render.image_settings.file_format = 'PNG'
    built.scene.render.image_settings.color_depth = '8'
    built.scene.render.filepath = str(ov_png)
    built.scene.render.use_file_extension = False
    with bpy.context.temp_override(scene=built.scene):
        bpy.ops.render.render(write_still=True)
    ov_img = bpy.data.images.load(str(ov_png))
    try:
        ov_img.colorspace_settings.name = 'Non-Color'
        ov_px = np.empty(len(ov_img.pixels), 'f')
        ov_img.pixels.foreach_get(ov_px)
        max_luma = float(np.max(ov_px.reshape(-1, 4)[:, :3])) * 255.0
        assert max_luma > 120.0, f'Overlay/subtitle text not visibly rendered (max pixel={max_luma:.1f})'
    finally:
        bpy.data.images.remove(ov_img)

    assert_user_work_intact(snap)
    print('PASS Condition 6: markers, SRT/VTT subtitles, portrait/essay safe zones, editorial overlays & MP4 render')


# ── Condition 7: Render format presets, aliases & the 8 assembly operators ────

def test_condition_7_formats_and_operators():
    scene = fresh_file()
    op_dir = WORK / 'cond7_ops'
    frames_dir = op_dir / 'frames'
    for i in range(1, 5):
        make_png(frames_dir / f'f_{i:04d}.png', 64, 96, (60, 100, 140))
    wav = make_wav(op_dir / 'sound.wav', 4 / 60.0, samplerate=48000, channels=2, amp=0.3)
    srt = op_dir / 'subs.srt'
    srt.write_text('1\n00:00:00,000 --> 00:00:00,060\nOperator Caption\n', encoding='utf-8')

    # Verify every canonical format + alias.
    for key in (*output.RENDER_FORMATS, *output.FORMAT_ALIASES):
        info = output.apply_render_format(scene, key)
        assert info['fps'] == 60
        assert not scene.render.use_stamp and not scene.render.use_stamp_filename

    # png_sequence must keep current custom resolution!
    scene.render.resolution_x, scene.render.resolution_y = 64, 96
    png_info = output.apply_render_format(scene, 'png_sequence')
    assert (png_info['width'], png_info['height']) == (64, 96)
    assert scene.render.image_settings.file_format == 'PNG'
    assert scene.render.image_settings.color_depth == '16'
    assert scene.render.image_settings.compression == 15

    # Exercise every single UI operator cleanly (invalid -> refused, valid -> FINISHED).
    cfg = scene.ne_output
    cfg.format_preset = 'essay_1080'
    assert bpy.ops.nengine.output_apply_format() == {'FINISHED'}
    assert (scene.render.resolution_x, scene.render.resolution_y) == (1920, 1080)

    cfg.marker_name = ''
    assert refused(bpy.ops.nengine.output_add_marker)
    cfg.marker_name = 'OpMarker'
    assert bpy.ops.nengine.output_add_marker() == {'FINISHED'}
    assert any(m.name == 'OpMarker' for m in scene.timeline_markers)

    cfg.audio_path = ''
    assert refused(bpy.ops.nengine.output_add_audio)
    cfg.audio_path = str(wav)
    cfg.audio_start = 0.0
    cfg.audio_gain_db = -3.0
    assert bpy.ops.nengine.output_add_audio() == {'FINISHED'}

    cfg.subtitle_path = ''
    assert refused(bpy.ops.nengine.output_import_subtitles)
    cfg.subtitle_path = str(srt)
    assert bpy.ops.nengine.output_import_subtitles() == {'FINISHED'}

    cfg.overlay_title = ''
    cfg.overlay_subtitle = ''
    assert refused(bpy.ops.nengine.output_add_overlay)
    cfg.overlay_kind = 'lower_third'
    cfg.overlay_title = 'Speaker'
    cfg.overlay_subtitle = 'Archive'
    assert bpy.ops.nengine.output_add_overlay() == {'FINISHED'}

    cfg.audio_mixdown_path = ''
    assert refused(bpy.ops.nengine.output_mixdown_audio)
    scene.frame_start, scene.frame_end = 1, 4
    cfg.audio_mixdown_path = str(op_dir / 'op_mixdown.wav')
    cfg.sequence_overwrite = True
    assert bpy.ops.nengine.output_mixdown_audio() == {'FINISHED'}
    assert Path(cfg.audio_mixdown_path).exists()

    cfg.frames_dir = ''
    assert refused(bpy.ops.nengine.output_build_sequence)
    cfg.frames_dir = str(frames_dir)
    cfg.sequence_audio_path = str(wav)
    cfg.sequence_crf = 'PERC_LOSSLESS'
    assert bpy.ops.nengine.output_build_sequence() == {'FINISHED'}

    cfg.sequence_output_path = ''
    assert refused(bpy.ops.nengine.output_render_sequence)
    cfg.sequence_output_path = str(op_dir / 'op_rendered.mp4')
    assert bpy.ops.nengine.output_render_sequence() == {'FINISHED'}
    assert Path(cfg.sequence_output_path).exists()
    print('PASS Condition 7: all format presets, aliases and 8 assembly operators')


# ── Condition 8: Blend save/reopen persistence & package hygiene audit ──────

def test_condition_8_persistence_and_hygiene():
    scene = fresh_file()
    snap = seed_user_work(scene)
    p_dir = WORK / 'cond8_persist'
    frames = [make_png(p_dir / f'f_{i:04d}.png', 64, 96, (80, 90, 100)) for i in range(1, 5)]
    wav = make_wav(p_dir / 's.wav', 4 / 60.0, samplerate=48000, channels=2)

    built = output.build_sequence_scene(frames, audio_path=wav, scene_name='SavedSeq')
    output.set_marker(built.scene, 'SeqStart', frame=1)
    output.add_title_overlay(built.scene, 'Title', start_frame=1, end_frame=5, fade_frames=0)

    blend_path = p_dir / 'saved_output.blend'
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    bpy.ops.wm.open_mainfile(filepath=str(blend_path))

    assert_user_work_intact(snap)
    assert 'SavedSeq' in bpy.data.scenes
    reopened = bpy.data.scenes['SavedSeq']
    assert reopened.render.fps == 60 and reopened.render.ffmpeg.audio_mixrate == 48000
    assert reopened.render.ffmpeg.audio_codec == 'AAC' and reopened.render.ffmpeg.audio_bitrate == 320
    assert len(reopened.sequence_editor.strips) >= 3
    assert any(m.name == 'SeqStart' and m.frame == 1 for m in reopened.timeline_markers)
    assert len(bpy.data.texts) == 0, 'Saved .blend must contain zero embedded scripts'

    # Static hygiene scan of our new output package source files.
    pkg_dir = BLENDER_ROOT / 'nengine' / 'ui' / 'output'
    py_files = sorted(pkg_dir.glob('*.py'))
    assert len(py_files) >= 5, py_files
    forbidden = (
        re.compile('/' + 'Users/'),
        re.compile(r'/Applications/'),
        re.compile(r'\bsubprocess\b'),
        re.compile(r'\bos\.system\b'),
        re.compile(r'\bexec\s*\('),
        re.compile(r'\beval\s*\('),
        re.compile(r'\burllib\b'),
        re.compile(r'\brequests\b'),
        re.compile(r'\bhttp\.client\b'),
        re.compile(r'\bsocket\b'),
        re.compile(r'\bffprobe\b'),
    )
    for pf in py_files:
        src = pf.read_text(encoding='utf-8')
        assert src.startswith('# SPDX-License-Identifier: GPL-3.0-or-later'), f'Missing SPDX header in {pf.name}'
        for pat in forbidden:
            assert not pat.search(src), f'Forbidden pattern {pat.pattern!r} found in {pf.name}'

    nengine.unregister()
    assert not hasattr(bpy.types.Scene, 'ne_output')
    print('PASS Condition 8: .blend save/reopen persistence and package static hygiene')


def main():
    test_condition_1_registration()
    test_condition_2_sequence_scene_portrait_64x96()
    test_condition_3_multidir_16bit_crf_and_video_only()
    test_condition_4_malformed_and_missing_non_destructive()
    test_condition_5_audio_cues_ducking_mixdown()
    test_condition_6_markers_subtitles_overlays_and_render()
    test_condition_7_formats_and_operators()
    test_condition_8_persistence_and_hygiene()
    print('ALL 8 CONDITIONS PASSED (0 DeprecationWarnings, 0 external tools)')


if __name__ == '__main__':
    main()
