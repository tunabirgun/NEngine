# SPDX-License-Identifier: MIT
"""Create every starter in a disposable Blender session and revisit its first and end poses."""
from pathlib import Path
import sys
import traceback
import bpy
import numpy as np

bpy.ops.wm.read_factory_settings(use_empty=True)
if 'installed' in sys.argv:
    assert bpy.ops.preferences.addon_enable(module='bl_ext.user_default.nengine')=={'FINISHED'}
    from bl_ext.user_default.nengine.scene.templates import new_scene,TEMPLATES
else:
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
    from nengine.scene.templates import new_scene,TEMPLATES

failed = []
before=bpy.context.scene
for key in TEMPLATES:
    try:
        rate=30 if key in ('street-reel','gothic-study') else 60
        width,height=(1080,1920) if key=='street-reel' else (1920,1080)
        scene=new_scene(key,seconds=1,fps=rate,width=width,height=height,step=6)
        assert scene.frame_end==rate and scene.camera.data.type=='ORTHO'
        assert scene.render.resolution_x==width and scene.render.resolution_y==height
        assert before in list(bpy.data.scenes) and len(before.objects)==0
        meshes=[o for o in scene.objects if o.type=='MESH']
        assert len(meshes)>=2
        def pose(f):
            scene.frame_set(f)
            return np.array([np.array(o.matrix_world) for o in meshes])
        first=pose(1)
        err=float(np.max(np.abs(pose(rate+1)-first)))
        change=float(np.max(np.abs(pose(7)-first)))
        assert np.isfinite(first).all() and err < .000001 and change>1e-6,(key,err,change)
        assert np.allclose(pose(1),first)
        print('PASS',key,len(meshes),'meshes,',len(bpy.data.actions),'actions, error',err,flush=True)
    except Exception as e:
        traceback.print_exc()
        print('FAIL',key,str(e)[:180],flush=True)
        failed.append(key)
assert not failed,failed
assert not any(bpy.utils.blend_paths(absolute=True,packed=False))
print('PASS standalone templates',len(TEMPLATES),flush=True)
