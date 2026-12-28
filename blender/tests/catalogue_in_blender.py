# SPDX-License-Identifier: MIT
"""Verify Blender's actual Add operator in an empty offline test profile."""
from pathlib import Path
import json
import sys
import time
import traceback

import bpy
import numpy as np

out, *args = sys.argv[sys.argv.index('--')+1:]
out = Path(out).resolve()
assert bpy.app.background and not bpy.data.filepath and not out.exists()
assert Path(bpy.utils.user_resource('EXTENSIONS')).resolve().is_relative_to(out.parent)
module = 'bl_ext.user_default.nengine'
bpy.ops.wm.read_factory_settings(use_empty=True)
assert bpy.ops.preferences.addon_enable(module=module)=={'FINISHED'}
from bl_ext.user_default.nengine import options
from bl_ext.user_default.nengine.ui import add
from bl_ext.user_default.nengine.options.builder import read_values

keys = sorted(options.OBJECTS)
labels = dict(add.found(''))
assert set(keys)==set(labels)-{'person','bookcase'}
# Background mode has no UI icon IDs. Inspect the files installed with the package.
icons = Path(options.__file__).resolve().parents[1]/'library'/'pictures'
missing = [key for key in keys if not (icons/(key+'.png')).is_file()]
print('Catalog',len(keys),'missing icons',len(missing),missing[:14],flush=True)
selected = [keys[int(i)] if i.isdigit() else i for i in args] if args else keys
assert selected and set(selected)<=set(keys)
failed = []
with out.open('x') as record:
    for i, kind in enumerate(selected):
        t=time.perf_counter()
        try:
            if i:
                bpy.ops.wm.read_homefile(use_empty=True,use_factory_startup=True)
            if module not in bpy.context.preferences.addons:
                assert bpy.ops.preferences.addon_enable(module=module)=={'FINISHED'}
            bpy.context.scene.cursor.location=(.125,-.375,.5)
            choices=options.presets(kind)
            for name in choices:
                params=options.validate(kind,options.preset(kind,name))
                assert options.decode(kind,options.encode(kind,name,params))
            assert bpy.ops.nengine.add(kind=kind)=={'FINISHED'}
            bpy.context.view_layer.update()
            obj=bpy.context.object
            assert obj and obj.type=='MESH' and obj.get('ne_kind')==kind,(obj,kind)
            assert (obj.location-bpy.context.scene.cursor.location).length < .00001, obj.location
            assert len(obj.data.vertices) and len(obj.data.polygons)
            xyz=np.empty(3*len(obj.data.vertices),'f4')
            obj.data.vertices.foreach_get('co',xyz)
            assert np.isfinite(xyz).all() and np.ptp(xyz.reshape(-1,3),axis=0).max()>1e-6
            assert read_values(obj,kind) is not None
            row=dict(kind=kind,presets=len(choices),verts=len(xyz)//3,faces=len(obj.data.polygons),
                     seconds=round(time.perf_counter()-t,3),icon=kind not in missing)
        except Exception as error:
            traceback.print_exc(limit=4)
            failed.append(kind)
            row=dict(kind=kind,error=f'{type(error).__name__}: {error}'[:500])
        print(json.dumps(row),file=record,flush=True)
        if i%10==0 or len(selected)<=10 or 'error' in row:
            print('Built',i+1,str(row)[:240],flush=True)
print('Catalog built',len(selected)-len(failed),'of',len(selected),flush=True)
assert not failed,failed
