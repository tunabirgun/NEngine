# SPDX-License-Identifier: GPL-3.0-or-later
"""Run in Blender with -- BODY.npz."""
from pathlib import Path
import sys
import tempfile

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.scene.gnm import bake_gnm_body
from nengine.scene.garment import bind_garment, import_garment
from nengine.solver import Walk

path = sys.argv[sys.argv.index('--') + 1]
scene = bpy.context.scene
rig = bake_gnm_body(path, Walk(distance=1))
body = next(child for child in rig.children if child.name == 'Motion Study')
body.data.calc_loop_triangles()
triangles = body.data.loop_triangles


def make_patch(index, offset=0):
    tri = triangles[index]
    coords = [body.matrix_world @ body.data.vertices[i].co + Vector((0, offset, 0)) for i in tri.vertices]
    mesh = bpy.data.meshes.new('Patch')
    mesh.from_pydata(coords, [], [(0, 1, 2)])
    obj = bpy.data.objects.new('Patch', mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def deformed(obj, frame):
    scene.frame_set(frame)
    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    return [evaluated.matrix_world @ v.co for v in evaluated.data.vertices]

for index in (100, len(triangles) // 3, 2 * len(triangles) // 3):
    patch = make_patch(index)
    bind_garment(rig, patch)
    assert patch.parent == rig and patch.modifiers[-1].object == rig
    for vertex in patch.data.vertices:
        assert abs(sum(g.weight for g in vertex.groups) - 1) < 1e-5
    first = deformed(patch, 1)
    later = deformed(patch, 20)
    body_later = deformed(body, 20)
    assert max((later[j] - body_later[i]).length for j, i in enumerate(triangles[index].vertices)) < 1e-4
    assert max((a-b).length for a, b in zip(first, later)) > 0.001
    again = deformed(patch, 1)
    assert max((a-b).length for a, b in zip(first, again)) < 1e-6

scene.frame_set(1)
far = make_patch(100, 5)
try:
    bind_garment(rig, far)
    raise AssertionError('Distant mesh accepted')
except ValueError:
    assert far.parent is None and len(far.vertex_groups) == 0 and len(far.modifiers) == 0

with tempfile.TemporaryDirectory() as directory:
    tri = triangles[100]
    coords = [body.matrix_world @ body.data.vertices[i].co for i in tri.vertices]
    obj_path = Path(directory) / 'patch.obj'
    obj_path.write_text(''.join(f'v {v.x} {v.z} {-v.y}\n' for v in coords) + 'f 1 2 3\n')
    imported = import_garment(obj_path, rig)
    assert imported.parent == rig and len(imported.data.vertices) == 3
    assert max((a-b).length for a, b in zip(deformed(imported, 1), deformed(imported, 20))) > 0.001
print('Garment binding tests passed')

from nengine.scene.garment import refit_garment

scene.frame_set(1)
target = bake_gnm_body(path, Walk(distance=1), height=1.86, chest=1.1, waist=0.9, hips=1.08, reach=1.08)
target_body = next(child for child in target.children if child.get('ne_gnm_body'))
bpy.context.view_layer.update()
for already_bound in (False, True):
    scene.frame_set(1)
    original = make_patch(100)
    if already_bound:
        bind_garment(rig, original)
    before = [v.co.copy() for v in original.data.vertices]
    fitted = refit_garment(original, rig, target)
    assert fitted.parent == target and original.parent == (rig if already_bound else None)
    assert all((a-v.co).length < 1e-7 for a, v in zip(before, original.data.vertices))
    body_at_frame = deformed(target_body, 20)
    fitted_at_frame = deformed(fitted, 20)
    assert max((fitted_at_frame[j] - body_at_frame[i]).length for j, i in enumerate(triangles[100].vertices)) < 1e-4
bad = make_patch(100, 5)
try:
    refit_garment(bad, rig, target)
    raise AssertionError('Distant garment accepted')
except ValueError:
    assert bad.parent is None and not bad.vertex_groups
print('Garment refitting tests passed')
