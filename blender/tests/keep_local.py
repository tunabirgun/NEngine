# SPDX-License-Identifier: MIT
"""A scratch library may contain persistent data. No reference to it should outlive appending."""
from pathlib import Path
from types import SimpleNamespace
import sys

import bpy

out = Path(sys.argv[-1]).resolve()
assert bpy.app.background and not bpy.data.filepath
out.mkdir(exist_ok=False)
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from nengine.scene.activity_job import ActivityJob, _write_take

ctx=bpy.context
for fake_mesh,fake_surface in ((False,False),(True,False),(True,True),(False,True)):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    folder = out/f'{int(fake_mesh)}{int(fake_surface)}'
    folder.mkdir()
    source = bpy.data.collections.new('Paper study')
    source['ne_start']=1.
    source['ne_duration']=12.
    mesh=bpy.data.meshes.new('Page')
    mesh.from_pydata([(0.,0.,0.),(1.,0.,0.),(1.,1.,0.)],[],[(0,1,2)])
    mesh.use_fake_user=fake_mesh
    surface=bpy.data.materials.new('Paper')
    mesh.materials.append(surface)
    surface.use_fake_user=fake_surface
    source.objects.link(bpy.data.objects.new('Page',mesh))
    _write_take(folder, source)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    own=bpy.data.meshes.new('Personal model')
    own.use_fake_user=True
    personal=bpy.data.materials.new('My material')
    personal.use_fake_user=True
    other_mesh=bpy.data.meshes.new('Page')
    other_surface=bpy.data.materials.new('Paper')
    job=SimpleNamespace(folder=folder,state='done',target_id=ctx.scene.collection.session_uid,
                        scene_id=ctx.scene.session_uid,inputs={'fps':ctx.scene.render.fps/ctx.scene.render.fps_base},
                        close=lambda:None)
    result=ActivityJob.finish(job,ctx)
    assert not bpy.utils.blend_paths(),bpy.utils.blend_paths()
    assert not bpy.data.libraries and own.use_fake_user and personal.use_fake_user
    assert not other_mesh.use_fake_user and not other_surface.use_fake_user
    assert len(bpy.data.meshes)==3 and len(bpy.data.materials)==3
    assert result.objects[0].data!=other_mesh and result.objects[0].data.materials[0]!=other_surface
    assert result.objects[0].data.polygons[0].material_index==0
    assert result.objects[0].data.use_fake_user == fake_mesh
    assert result.objects[0].data.materials[0].use_fake_user == fake_surface
    file=folder/'replay.blend'
    bpy.ops.wm.save_as_mainfile(filepath=str(file))
    bpy.ops.wm.open_mainfile(filepath=str(file))
    assert not bpy.utils.blend_paths()
    assert len(bpy.context.scene.objects)==1 and bpy.data.meshes['Personal model'].use_fake_user
    assert bpy.data.materials['My material'].use_fake_user
    assert bpy.context.scene.objects[0].data.use_fake_user == fake_mesh
    assert bpy.context.scene.objects[0].data.materials[0].use_fake_user == fake_surface
    print('PASS local append with saved mesh and surface flags',fake_mesh,fake_surface,flush=True)
