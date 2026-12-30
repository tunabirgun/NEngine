# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercise native shading, shadows, volume evaluation and colour management without a render."""
from pathlib import Path
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine import api, own
from nengine.scene.look import finish
from nengine.scene.materials import update_material


def source(node, socket):
    link, = node.inputs[socket].links
    assert link.is_valid
    return link.from_socket


assert {'add_atmosphere', 'color_grade', 'shadow_maps'} <= set(api.__all__)
scene = bpy.context.scene
legacy = api.material('wetSlate')
old = legacy.node_tree.nodes['NE_SurfaceAdjust']
assert 'AO Strength' not in old.inputs
old_graph = own.digest(legacy, old.node_tree)
orm = bpy.data.images.new('Packed', 2, 2, is_data=True)
normal = bpy.data.images.new('Normal', 2, 2, is_data=True)
art = bpy.data.images.new('Paint', 2, 2)
mat = api.material('wetSlate', image_map=art, orm_map=orm, normal_map=normal, normal_strength=.5,
                   ao_strength=.4, ao_distance=.25)
nodes = mat.node_tree.nodes
adj, bsdf = nodes['NE_SurfaceAdjust'], nodes['Principled BSDF']
scale = source(adj, 'Base Color').node
assert scale.operation == 'SCALE' and source(scale, 0).node.image == art
channels = source(scale, 'Scale').node
assert source(channels, 0).node.image == orm
assert source(scale, 'Scale') == channels.outputs[0]
assert source(adj, 'Roughness') == channels.outputs[1]
assert source(adj, 'Metallic') == source(bsdf, 'Metallic') == channels.outputs[2]
assert source(bsdf, 'Base Color') == adj.outputs['Base Color']
assert source(bsdf, 'Roughness') == adj.outputs['Roughness']
tangent = source(bsdf, 'Normal').node
assert tangent.space == 'TANGENT' and source(tangent, 'Color').node.image == normal
assert tangent.inputs['Strength'].default_value == .5
update_material(mat, {'wetness': 70})
np.testing.assert_allclose([adj.inputs[k].default_value for k in ('AO Strength', 'AO Distance', 'Wetness')],
                           [.4, .25, 70])
ao = next(n for n in adj.node_tree.nodes if n.type == 'AMBIENT_OCCLUSION')
group = source(ao, 'Distance').node
assert source(ao, 'Distance') == group.outputs['AO Distance']
assert group.outputs['AO Strength'].is_linked
assert own.digest(legacy, old.node_tree) == old_graph
before = len(bpy.data.materials)
for bad in ({'normal_map': art}, {'orm_map': art}, {'orm_map': orm, 'rough_map': orm},
            {'ao_distance': 0}, {'ao_strength': float('nan')}, {'normal_strength': -1}):
    with np.testing.assert_raises(ValueError):
        api.material('oak', **bad)
assert len(bpy.data.materials) == before and not art.colorspace_settings.is_data

user = next(obj.data for obj in scene.objects if obj.type == 'LIGHT')
user.shadow_filter_radius = 3.5
rig = api.apply_light_preset(scene, 'Day')
sun = next(obj.data for obj in rig if obj.data.use_shadow)
scene.eevee.use_shadows = False
scene.eevee.taa_render_samples = 37
assert api.shadow_maps(scene, 'Crisp') == 1
assert scene.eevee.use_shadows and scene.eevee.shadow_ray_count == 2 and scene.eevee.taa_render_samples == 37
np.testing.assert_allclose(sun.shadow_maximum_resolution, .001)
assert api.shadow_maps(scene, 'Clean', set_samples=True) == 1 and scene.eevee.taa_render_samples == 96
shared = bpy.data.scenes.new('Shared rig')
shared.collection.children.link(rig[0].users_collection[0])
assert api.shadow_maps(shared, 'Crisp') == 0
np.testing.assert_allclose(sun.shadow_maximum_resolution, .002)
shared.collection.children.unlink(rig[0].users_collection[0])
sun.shadow_filter_radius = 2.5
assert api.shadow_maps(scene, 'Balanced') == 0
assert sun.shadow_filter_radius == 2.5 and user.shadow_filter_radius == 3.5

effect = finish(scene)
exp = effect.node_group.interface.items_tree['Exposure Scale'].identifier
look = 'AgX - Medium High Contrast'
view = api.color_grade(scene, exposure=1, temperature=6050, tint=4, look=look)
assert view.view_transform == 'AgX' and view.look == look and view.use_white_balance
assert view.white_balance_temperature == 6050 and view.white_balance_tint == 4
assert getattr(effect.properties.inputs, exp).value == 2
with np.testing.assert_raises(ValueError):
    api.color_grade(scene, temperature=0, exposure=2, look='None')
assert view.exposure == 1 and view.look == look

world = scene.world
sky = own.digest(world)
bounds = ((-3, -4, -1), (3, 4, 2))
volume = api.add_atmosphere(scene, bounds, preset='mist', anisotropy=.5)
evaluated = volume.evaluated_get(bpy.context.evaluated_depsgraph_get())
assert evaluated.type == 'VOLUME' and evaluated.data.grids['density']
assert evaluated.data.materials[0].original == volume.active_material
np.testing.assert_allclose([evaluated.bound_box[i] for i in (0, 6)], bounds, atol=1e-6)
tree = volume.modifiers[0].node_group
cube = next(n for n in tree.nodes if n.bl_idname == 'GeometryNodeVolumeCube')
assert source(cube, 'Density').node.operation == 'EXPONENT'
output = next(n for n in evaluated.data.materials[0].node_tree.nodes if n.type == 'OUTPUT_MATERIAL')
assert not output.inputs['Surface'].is_linked
scatter = source(output, 'Volume').node
assert scatter.phase == 'HENYEY_GREENSTEIN' and scatter.inputs['Anisotropy'].default_value == .5
density = source(scatter, 'Density').node
assert density.operation == 'MULTIPLY' and source(density, 0).name == 'Density'
air = api.core.createAtmosphereState(api.params(preset='mist'))
np.testing.assert_allclose(np.array(scatter.inputs['Color'].default_value[:3]) * density.inputs[1].default_value,
                           np.array(air.extinction) * air.distanceScale, rtol=1e-6)
before = (len(bpy.data.objects), len(bpy.data.materials), len(bpy.data.node_groups))
with np.testing.assert_raises(ValueError):
    api.add_atmosphere(scene, ((0, 0, 0), (2, 2, 0)))
for bad in ({'visibility': 0}, {'preset': 'unknown'}, {'anisotropy': 1}, {'scale_height': -1}):
    with np.testing.assert_raises(ValueError):
        api.add_atmosphere(scene, bounds, **bad)
assert before == (len(bpy.data.objects), len(bpy.data.materials), len(bpy.data.node_groups))
assert scene.world == world and own.digest(world) == sky
print('PASS native PBR channels, occlusion, EEVEE shadows, atmosphere and colour grading')
