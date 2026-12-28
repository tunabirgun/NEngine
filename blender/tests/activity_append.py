# SPDX-License-Identifier: MIT
"""Verify installed background calculation, Blender data append and subsequent standalone playback."""
import json
from pathlib import Path
import sys
import bpy

out = Path(sys.argv[-1]).resolve()
assert Path(bpy.utils.user_resource('EXTENSIONS')).resolve().is_relative_to(out)
name='bl_ext.user_default.nengine'
bpy.ops.wm.read_factory_settings(use_empty=True)
assert bpy.ops.preferences.addon_enable(module=name)=={'FINISHED'}
from bl_ext.user_default.nengine.scene.activities import TITLES
from bl_ext.user_default.nengine.job import running
from bl_ext.user_default.nengine.ui import output
ctx=bpy.context
scene=ctx.scene
scene.render.fps=60
scene.ne_action_settings.length=0.15
for i,key in enumerate(('turn','cat','typing')):
    scene.cursor.location.x=2*i
    scene.frame_set(1+20*i)
    assert bpy.ops.nengine.activity(action=key)=={'FINISHED'}
    assert len(running)==0
    group=scene.collection.children[-1]
    assert json.loads(group['ne_recipe'])['activity']==key
    assert any(obj.animation_data and obj.animation_data.action for obj in group.objects)
    assert group['ne_start']==1+20*i
    assert abs(ctx.active_object.location.x-2*i)<1e-6
    print('Appended',key,len(group.objects),flush=True)
print('Append sources',list(bpy.utils.blend_paths())[:3],
      [(lib.name,lib.users) for lib in bpy.data.libraries],
      [(image.name,bool(image.packed_file)) for image in bpy.data.images if image.filepath][:5])
assert not any(o.library or (o.data and o.data.library) for o in scene.objects)
assert not bpy.utils.blend_paths()
ctx.preferences.filepaths.save_version=0
file=out/'groups.blend'
assert bpy.ops.wm.save_as_mainfile(filepath=str(file),compress=True)=={'FINISHED'}
assert bpy.ops.preferences.addon_disable(module=name)=={'FINISHED'}
assert bpy.ops.wm.open_mainfile(filepath=str(file))=={'FINISHED'}
print('After reopen',list(bpy.utils.blend_paths())[:3],flush=True)
assert not bpy.utils.blend_paths(), 'A saved take depends on another file'
assert len(ctx.scene.collection.children)==3
for i,group in enumerate(ctx.scene.collection.children):
    ctx.scene.frame_set(1+20*i)
    start=[o.matrix_world.copy() for o in group.objects]
    ctx.scene.frame_set(5+20*i)
    assert any(m!=o.matrix_world for m,o in zip(start,group.objects))
print('PASS three independently animated groups play without add-on or files',len(TITLES),'available activities')
