# SPDX-License-Identifier: GPL-3.0-or-later
"""Install in an isolated profile, bake, save, export solver ground-truth poses, then test faults."""
import json
from pathlib import Path
import sys
from time import perf_counter
from zipfile import ZipFile

import bpy
from bpy_extras.anim_utils import action_get_channelbag_for_slot
import numpy as np

out = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
out.mkdir(parents=True, exist_ok=True)
user = Path(bpy.utils.user_resource('EXTENSIONS')).resolve()
if not bpy.app.background or not user.is_relative_to(out):
    raise RuntimeError("Set BLENDER_USER_RESOURCES to a fresh directory under the output directory")
archive = out / 'nengine.zip'
with ZipFile(archive) as z:
    assert z.testzip() is None
    assert 'library/body.json' in z.namelist() and 'walk.json' not in z.namelist()
    assert not z.comment and not any(p.comment or p.extra for p in z.infolist())

# Keep factory brush references and home directories out of the example file.
bpy.ops.wm.read_factory_settings(use_empty=True)
for screen in bpy.data.screens:
    for area in screen.areas:
        for space in area.spaces:
            if space.type == 'FILE_BROWSER' and space.params:
                space.params.directory = b'//'
assert bpy.ops.extensions.package_install_files(
    filepath=str(archive), repo="user_default", enable_on_install=True) == {'FINISHED'}
assert bpy.types.NENGINE_PT_walk.bl_category == "NoeticEngine"
from bl_ext.user_default.nengine import api
from bl_ext.user_default.nengine.checks import TOUCH
from bl_ext.user_default.nengine.scene.rig import measure
from bl_ext.user_default.nengine.solver import Walk

assert len(api.GRASP_PROFILES) == 33
assert api.select_grasp('pen').id == 20
grip = api.fit_grasp(20, side='L')
assert len(grip.bones(np.eye(4), .75)) == 15
assert grip.duration > 0 and grip.sample(.75) == grip.sample(.25, release=True)
assert grip.sample(0., release=True) == grip.angles
coin = api.fit_grasp(geometry='disc')
assert coin.profile.id == 24 and coin.profile.geometry == 'disk'
assert max(abs(gap) for gap in coin.gaps[:2]) < .001

plan = Walk()
context = bpy.context
original = context.scene
start = perf_counter()
assert bpy.ops.nengine.walk() == {'FINISHED'}
total = perf_counter() - start
scene = context.scene
assert scene != original and scene.camera and scene.render.fps == plan.fps
assert len([o for o in scene.objects if o.type == 'LIGHT']) >= 1
assert len([o for o in scene.objects if o.type == 'EMPTY']) == 2
rig, = [o for o in scene.objects if o.type == 'ARMATURE']
body, = rig.children
anim = rig.animation_data
curves = action_get_channelbag_for_slot(anim.action, anim.action_slot).fcurves
assert len(curves) == len(rig.data.bones) * 7
report = json.loads(scene['walk_check'])
print(f"Build + check {total:.3f} s, bake {scene['walk_bake_seconds']:.3f} s, {len(curves)} curves,", report)
assert not report["codes"] and report["strides"] >= 2
assert scene.frame_start == 1 and scene.frame_end == plan.end + 1
assert not bpy.utils.blend_paths()
del scene['walk_bake_seconds']
assert bpy.ops.wm.save_as_mainfile(filepath=str(out / 'walk.blend'), compress=True) == {'FINISHED'}
print("Saved bytes", (out / 'walk.blend').stat().st_size)

# Export the solver's exact 120 Hz poses and quarter-frame midpoints for offline playback verification.
n120 = 2 * plan.end + 1
p0 = plan.pose(0.0)
names = list(p0.joints)
joints = np.empty((n120, len(names), 3, 4), dtype=np.float64)
feet = np.empty((n120, 2, 3, 3), dtype=np.float64)
contact = np.empty((n120, 2, 3), dtype=bool)
for k in range(n120):
    p = plan.pose(k / 2.0)
    for i, nm in enumerate(names):
        joints[k, i] = p.joints[nm][:3]
    feet[k] = p.feet
    contact[k] = p.feet[..., 1] < TOUCH

mid_joints = np.empty((n120 - 1, len(names), 3, 4), dtype=np.float64)
mid_feet = np.empty((n120 - 1, 2, 3, 3), dtype=np.float64)
for k in range(n120 - 1):
    p = plan.pose(k / 2.0 + 0.25)
    for i, nm in enumerate(names):
        mid_joints[k, i] = p.joints[nm][:3]
    mid_feet[k] = p.feet

# Deterministic LCG permutation matching the old replay shuffle.
seed = 1729
shuffled = list(range(n120))
for k in range(n120 - 1, 0, -1):
    seed = (seed * 1664525 + 1013904223) & 0xFFFFFFFF
    j = int((seed / 2**32) * (k + 1))
    shuffled[k], shuffled[j] = shuffled[j], shuffled[k]

(out / 'walk.json').write_text(json.dumps({'end': int(plan.end), 'fps': int(plan.fps)}))
np.savez(
    out / 'solver_poses.npz',
    end=np.int64(plan.end),
    fps=np.int64(plan.fps),
    names=np.asarray(names),
    joints=joints,
    feet=feet,
    contact=contact,
    mid_joints=mid_joints,
    mid_feet=mid_feet,
    shuffled=np.asarray(shuffled, dtype=np.int64),
)

# Introduce faults on a separate parent after saving the clean file.
parent = bpy.data.objects.new("Fault", None)
scene.collection.objects.link(parent)
rig.parent = parent
for drift, sink, code in ((0.003, 0, 'GAIT_SLIP'), (0, 0.004, 'GAIT_SOLE_DEPTH')):
    parent.animation_data_clear()
    for frame in (scene.frame_start, scene.frame_end):
        parent.location = (0, -(frame - 1) * drift, -sink)
        parent.keyframe_insert("location", frame=frame)
    anim = parent.animation_data
    for curve in action_get_channelbag_for_slot(anim.action, anim.action_slot).fcurves:
        for key in curve.keyframe_points:
            key.interpolation = 'LINEAR'
    fault = measure(context, rig, body)
    print("Injected", fault)
    assert fault['codes'] == [code] and fault['strides'] >= 2
