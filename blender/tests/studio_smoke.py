# SPDX-License-Identifier: MIT
"""Exercise the public controls through a locally installed extension in an empty profile."""
from pathlib import Path
import sys
import json
import bpy

out = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
module = 'bl_ext.user_default.nengine'
assert Path(bpy.utils.user_resource('EXTENSIONS')).resolve().is_relative_to(out)
bpy.ops.wm.read_factory_settings(use_empty=True)
assert bpy.ops.preferences.addon_enable(module=module) == {'FINISHED'}
from bl_ext.user_default.nengine import options
from bl_ext.user_default.nengine.ui import settings, add
from bl_ext.user_default.nengine.options.animation import walk_strips
from bl_ext.user_default.nengine.scene import lighting

ctx = bpy.context
scene = ctx.scene
scene.render.fps = 60
scene.frame_start = 1
scene.frame_end = 245
assert len(options.OBJECTS) == 349 and len(options.MATERIAL_CATALOG) >= 68
assert len({item[0] for item in add.found('')}) == len(options.OBJECTS)+2
print("Catalog",len(options.OBJECTS),len(options.MATERIAL_CATALOG),flush=True)
for x,kind in enumerate(['armchair','parlor_oil_lamp','gothic_casement_window']):
    scene.cursor.location.x = 3*x+4
    assert bpy.ops.nengine.add(kind=kind) == {'FINISHED'}
    assert ctx.object.get('ne_kind') == kind
    print("Object",kind,ctx.object.name,flush=True)
for preset in ('Studio','Evening','Calm'):
    assert bpy.ops.nengine.choose(kind='light',choice=preset) == {'FINISHED'}
    assert scene.ne_light.light == preset
    v = settings.read(scene,'light')
    v['light_strength'] = 73.0
    settings.apply(ctx,scene,'light',v)
    assert abs(scene.ne_light.light_strength-73)<1e-5
    print("Lighting",preset,lighting.light_preset_note(scene),flush=True)
scene.cursor.location = (0,0,0)
assert bpy.ops.nengine.add(kind='person',movement='walk') == {'FINISHED'}
rig = ctx.object
assert rig.type=='ARMATURE' and rig.get('ne_kind') == 'person' and rig.ne_finish
assert bpy.ops.nengine.move(kind='turn',choice='Left') == {'FINISHED'}
assert bpy.ops.nengine.move(kind='idle',choice='Waiting') == {'FINISHED'}
steps = [s.action.get('ne_movement') for s in walk_strips(rig)]
print('Steps',steps,flush=True)
# The sequence editor inserts an editable transition between the walk and the turn.
assert steps==['walk','idle','turn','idle']
scene.cursor.location.x = -3
assert bpy.ops.nengine.detailed_person() == {'FINISHED'}
figure = ctx.object
assert figure.type=='ARMATURE' and figure.get('ne_look') and figure.get('ne_person')
assert bpy.ops.nengine.perform.poll()
print("Figure",len(figure.data.bones),flush=True)
assert not bpy.utils.blend_paths()
file = out/'joined.blend'
bpy.context.preferences.filepaths.save_version=0
assert bpy.ops.wm.save_as_mainfile(filepath=str(file),compress=True) == {'FINISHED'}
assert bpy.ops.wm.open_mainfile(filepath=str(file)) == {'FINISHED'}
rig, = [o for o in ctx.scene.objects if o.get('ne_kind')=='person']
assert [s.action.get('ne_movement') for s in walk_strips(rig)]==steps
for frame in (1,72,115,198,1):
    ctx.scene.frame_set(frame)
    assert rig.matrix_world.is_negative is False
assert not bpy.utils.blend_paths()
assert bpy.ops.preferences.addon_disable(module=module)=={'FINISHED'}
assert not hasattr(bpy.types,'NENGINE_PT_walk')
assert bpy.ops.preferences.addon_enable(module=module)=={'FINISHED'}
assert hasattr(bpy.types,'NENGINE_PT_walk')
print('Joined add, presets, sequence, detailed figure, native replay and re-registration PASS')
