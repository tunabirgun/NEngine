# SPDX-License-Identifier: MIT
"""Test hierarchies, subframes, reveal, shape animation, instances, and clean replay."""
from pathlib import Path
import sys
import math
import bpy
import numpy as np

repo = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(repo))
from nengine.scene.take import Take, bake_take
from nengine.engine.core import three as T
from nengine.engine.js import Obj
from nengine.scene.rig import C

out = Path(sys.argv[sys.argv.index('--')+1]).resolve()
out.mkdir(exist_ok=True,parents=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 60
scene.cursor.location = (0.5,-0.25,0.125)
root = T.Group()
root.name = 'Stand'
pivot = T.Group()
pivot.name = 'Pivot'
pivot.position.set(0.25,0.8,0)
root.add(pivot)
mat = T.MeshStandardMaterial(Obj(color=0xd9b576))
beam = T.Mesh(T.BoxGeometry(0.5,0.15,0.1),mat)
beam.name = 'Beam'
beam.position.set(0.5,0.0,0)
pivot.add(beam)
shade = T.Mesh(T.BoxGeometry(0.24,0.24,0.01),mat)
shade.name = 'Paper'
root.add(shade)
dots = T.InstancedMesh(T.BoxGeometry(0.02,0.02,0.02),mat,3)
dots.name = 'Mark'
root.add(dots)
m = T.Matrix4()
def sample(t):
    pivot.rotation.y = -t*math.pi
    shade.visible = t >= 0.05
    shade.geometry.attributes.position.array[1] = 0.12+t
    shade.geometry.setDrawRange(0, 3*round(t*60))
    for j in range(3):
        dots.setMatrixAt(j,m.makeTranslation(j*0.1, t, j*0.2))
group = bake_take(Take(root,sample,0.2,'Arm'),start=9,step=0.5)
assert len([o for o in group.objects if o.type=='MESH'])==5
bpy.context.preferences.filepaths.save_version=0
path = out/'native.blend'
bpy.ops.wm.save_as_mainfile(filepath=str(path),compress=True)
bpy.ops.wm.open_mainfile(filepath=str(path))
scene=bpy.context.scene
for delta in (0,4.5,12,6,9,0):
    t=delta/60
    sample(t)
    root.updateMatrixWorld(True)
    scene.frame_set(int(9+delta),subframe=delta%1)
    graph=bpy.context.evaluated_depsgraph_get()
    expected=C@np.array(beam.matrixWorld.elements)[12:15]+np.array(scene.cursor.location)
    assert np.allclose(scene.objects['Beam'].matrix_world.translation, expected, atol=1e-6)
    assert scene.objects['Paper'].hide_render == (delta<3)
    if delta>=3:
        paper=scene.objects['Paper'].evaluated_get(graph)
        assert len(paper.data.polygons)==round(t*60),len(paper.data.polygons)
        assert abs(paper.data.vertices[0].co.z-0.12-t)<1e-5,paper.data.vertices[0].co
    assert abs(scene.objects['Mark'].matrix_world.translation.z-0.125-t)<1e-6
assert not bpy.utils.blend_paths()
print('Native take passed six seeks with integer and half-frame keys')
