# SPDX-License-Identifier: GPL-3.0-or-later
"""Check native material controls for connected timber, masonry and wet pavement."""
import bpy

from nengine import api
from nengine.scene.materials import update_material

origin = bpy.data.objects.new('Timber origin', None)
bpy.context.scene.collection.objects.link(origin)
for name in ('oak', 'wetSlate', 'limestone'):
    legacy = api.material(name)
    mat = api.material(name, texture_frame=origin, shelters=[(-2, 0, -1, 1, 2.5), (0, 2, -1, 1, 2.5)])
    nodes = mat.node_tree.nodes
    coord = nodes['NE_Coord']
    assert coord.inputs['Assembly'].links[0].from_node.object == origin
    assert 'Assembly' not in legacy.node_tree.nodes['NE_Coord'].inputs
    assert not any(n.type == 'OBJECT_INFO' for n in coord.node_tree.nodes)
    for wet in (0, 45, 100):
        update_material(mat, {'wetness': wet})
        assert nodes['NE_OpenWetness'].outputs[0].default_value == wet
        assert nodes['NE_SurfaceAdjust'].inputs['Wetness'].is_linked
        if 'Wetness' in nodes['NE_Family'].inputs:
            assert nodes['NE_Family'].inputs['Wetness'].is_linked

for bad in [(0, 0, 0, 1, 2), (0, 1, 0, 1, float('nan')), (0, 1)]:
    try:
        api.material('oak', shelters=[bad])
    except ValueError:
        continue
    raise AssertionError(bad)
print('PASS shared material coordinates and masked wetness controls')
