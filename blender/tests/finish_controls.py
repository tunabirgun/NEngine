# SPDX-License-Identifier: MIT
"""Exercise the installed film operators using the film and soundtrack test outputs."""
from pathlib import Path
import sys

import bpy

here = Path(sys.argv[-1]).resolve()
assert Path(bpy.utils.user_resource('EXTENSIONS')).resolve().is_relative_to(here)
out = here / 'finished'
out.mkdir()
bpy.ops.wm.read_factory_settings(use_empty=True)
addon = 'bl_ext.user_default.nengine'
assert bpy.ops.preferences.addon_enable(module=addon) == {'FINISHED'}
from bl_ext.user_default.nengine.job import running, Refused
from bl_ext.user_default.nengine.ui import output
from bl_ext.user_default.nengine.ui.output.finish_job import NENGINE_OT_finish_film as Operator

ctx = bpy.context
scene = ctx.scene
cfg = scene.ne_output
scene.name = 'Timeline'
scene.frame_set(41, subframe=.25)
scene.timeline_markers.new('Preserve', frame=23)
scene.render.filepath = '//working_'
old_text = bpy.data.texts.new('Film Check')
old_text.write('My notes')
other = bpy.data.scenes.new('Other')
before = set(bpy.data.scenes)
hero = here/'film/ramp.mp4'
shifted = here/'film/shift.mp4'
mix = here/'soundtrack/30_18/original.wav'
source_bytes = {p: p.read_bytes() for p in (hero, shifted, mix)}


def run(mode):
    cfg.film_task = mode
    assert bpy.ops.nengine.finish_film.poll()
    assert bpy.ops.nengine.finish_film('EXEC_DEFAULT') == {'FINISHED'}
    assert not running and ctx.scene == scene and set(bpy.data.scenes) == before
    assert scene.frame_current == 41 and scene.frame_subframe == .25
    assert scene.render.filepath == '//working_' and scene.timeline_markers['Preserve'].frame == 23
    if mode != 'SOUND':
        return bpy.data.texts[scene['ne_last_film_'+mode]]


cfg.film_input = str(hero)
report = run('CHECK')
assert report != old_text and '18 frames' in report.as_string()
assert old_text.as_string() == 'My notes'
assert run('CHECK') == report
report.write('Personal note')
second = run('CHECK')
assert second != report and 'Personal note' in report.as_string()
other['ne_last_film_CHECK'] = second.name
third = run('CHECK')
assert third != second and second.as_string() == third.as_string()
cfg.film_other = str(shifted)
comparison = run('COMPARE')
assert '1 changed interval' in comparison.as_string() and 'Frames 7–9' in comparison.as_string(), comparison.as_string()
cfg.film_other = str(hero)
assert '0 changed intervals' in run('COMPARE').as_string()
cfg.film_input = str(shifted)
cfg.sequence_audio_path = str(mix)
result = out/'sound.mp4'
cfg.film_destination = str(result)
run('SOUND')
assert result.is_file()
assert output.diff_films(shifted, result, scale=1., threshold=0)['same']
saved = result.read_bytes()
try:
    Operator.begin(None, ctx)
except Refused:
    pass
else:
    raise AssertionError('Existing output was accepted')
assert saved == result.read_bytes() and not running

# Cancel both while work is running and after it has completed but before
# importing it into a scene that has changed underneath the operator.
aborted = out/'cancel.mp4'
cfg.film_destination = str(aborted)
job = Operator.begin(None, ctx)
assert job in running
job.close()
job.close()
assert job.state == 'cancelled' and not job.folder.exists() and not running
assert not aborted.exists()
job = Operator.begin(None, ctx)
job.wait()
assert job.state == 'done', job.error
job.scene_id = other.session_uid
try:
    Operator.put(None, ctx, job)
except Refused:
    pass
else:
    raise AssertionError('A result was applied to a different scene')
assert not aborted.exists() and not job.folder.exists() and not running
for fps, frames in ((24, 12), (30, 18), (60, 12), (60, 4)):
    source = here / f'soundtrack/{fps}_{frames}/copied.mp4'
    target = out / f'picture_{fps}_{frames}.mp4'
    info = output.encode_picture(source, target, preset='GOOD')
    assert info['frames'] == frames and info['fps'] == fps and info['verification']['ok'], info
    assert info['width'] == 80 and info['height'] == 48
    assert output.diff_films(source, target, scale=1., threshold=5)['same']
    assert set(bpy.data.scenes) == before
assert all(p.read_bytes() == data for p, data in source_bytes.items())
assert bpy.ops.preferences.addon_disable(module=addon) == {'FINISHED'}
assert not hasattr(scene, 'ne_output')
print('PASS installed film check, comparison, WAV exchange, report ownership, cancellation, scene ownership and four picture transcodes')
