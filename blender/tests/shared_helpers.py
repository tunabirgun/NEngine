# SPDX-License-Identifier: GPL-3.0-or-later
"""Regression checks for cached body data, shader inputs and shared option helpers."""
from pathlib import Path

import bpy
import numpy as np

from nengine.checks import _twist_y_deg, motion
from nengine.library.nodes import Graph
from nengine.options import books, objects_seating, objects_tables_storage, timber
from nengine.scene import flames, materials, rig
from nengine.solver import Walk


def bodies():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    rig._body_template.cache_clear()
    scene = bpy.context.scene
    rest = Walk(seed=3).pose(0)

    def create():
        arm = rig.skeleton(bpy.context, scene.collection, rest.joints)
        arm.select_set(False)
        obj, bounds = rig.skin(scene.collection, arm, rest)
        assert obj.modifiers[0].object == arm
        return obj, bounds

    first, bounds = create()
    first.data.vertices[0].co.z += 1.
    first.data.materials[0].roughness = .999
    first.vertex_groups[0].name = 'Edited'
    second, new_bounds = create()
    assert bounds == new_bounds
    assert first.data != second.data and first.data.vertices[0].co != second.data.vertices[0].co
    assert first.data.materials[0] != second.data.materials[0]
    assert first.vertex_groups[0].name != second.vertex_groups[0].name
    info = rig._body_template.cache_info()
    assert (info.hits, info.misses) == (1, 1)
    path = Path(rig.__file__).parents[1] / 'library' / 'body.json'
    stat = path.stat()
    parts = rig._body_template(path, stat.st_mtime_ns, stat.st_size)
    assert all(not a.flags.writeable for part in parts for a in part[1:4])
    assert rig._body_template(path, stat.st_mtime_ns + 1, stat.st_size) is not parts


def nodes():
    for module in books, timber, materials, flames:
        g = Graph(bpy.data.node_groups.new('Test', 'ShaderNodeTree'))
        fac = g.value('Blend', .5)
        source = g.xyz(1., 0., 0.)
        mix = module._mix_vec if module in (books, timber) else module._mix_v
        result = mix(g, fac, source, (1., 1., 0.))
        n = result.node
        assert result == n.outputs[1] and n.data_type == 'VECTOR' and n.clamp_factor
        assert n.inputs[0].links[0].from_socket == fac and n.inputs[4].links[0].from_socket == source
        assert tuple(n.inputs[5].default_value) == (1., 1., 0.)
        assert n.location.x == (-1800 if module is flames else source.node.location.x + 220)
        ramp = module._ramp(g, fac, .25, .5, .75, 1.).node
        assert ramp.clamp and ramp.interpolation_type == 'SMOOTHSTEP'
        assert [ramp.inputs[i].default_value for i in range(1, 5)] == [.25, .5, .75, 1.]
        if module is not flames:
            assert module._ramp(g, fac, 0., 1., smooth=False).node.interpolation_type == 'LINEAR'
            blend = module._mix_f(g, fac, 0., 1.)
            assert blend == blend.node.outputs[0] and blend.node.data_type == 'FLOAT'


bodies()
nodes()
for table in objects_seating, objects_tables_storage:
    assert table._safe_dim_limits(.5, .5, 1.5) == (.251, .749)
    choices = ('B', 'A')
    assert table._with_default(choices, 'A') is choices
    assert table._with_default(choices, 'C') == ('C', 'B', 'A')
assert motion._twist_y_deg is _twist_y_deg
assert _twist_y_deg(np.eye(3), np.array(((0, 0, 1), (0, 1, 0), (-1, 0, 0)))) == 90.
