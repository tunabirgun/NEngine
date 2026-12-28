# SPDX-License-Identifier: MIT
"""Capture planning and native, resumable Blender output."""
from .capture_sharded import FPS, GOP, DEFAULT_UNIT_FRAMES, planShards, planUnits, isCaptureSize


def captureSharded(directory, **settings):
    from ...capture import render_frames
    return render_frames(directory, **settings)


def verifyVideo(path, **spec):
    from ...ui.output import verify_rendered_mp4
    return verify_rendered_mp4(path, **spec)


def encodeFilm(frames, audio_path=None, output_path=None, **settings):
    """Take a source movie and destination or a PNG sequence, WAV and destination."""
    from ...ui.output import assemble_png_wav_mp4, encode_picture
    if output_path is None:
        return encode_picture(frames, audio_path, **settings)
    return assemble_png_wav_mp4(frames, audio_path, output_path, **settings)


def muxFilm(video, audio, out, **settings):
    from ...ui.output import replace_soundtrack
    return replace_soundtrack(video, audio, out, **settings)


def auditFilm(path, **spec):
    from ...ui.output import audit_film
    return audit_film(path, **spec)


def diffFilms(a, b, **spec):
    from ...ui.output import diff_films
    return diff_films(a, b, **spec)


def __getattr__(name):
    if name=='FILM_LIMITS':
        from ...ui.output import FILM_LIMITS
        return FILM_LIMITS
    raise AttributeError(name)


def runCaptureGates(scene, **settings):
    from ...checks.motion import check_motion
    return check_motion(scene, **settings)


__all__ = ['FPS', 'GOP', 'DEFAULT_UNIT_FRAMES', 'planShards', 'planUnits', 'captureSharded',
           'verifyVideo', 'encodeFilm', 'muxFilm', 'auditFilm', 'diffFilms', 'FILM_LIMITS',
           'runCaptureGates', 'isCaptureSize']
