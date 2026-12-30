# SPDX-License-Identifier: GPL-3.0-or-later
"""Bounded scattering volumes using the engine's visibility and height profiles."""
import math

import bpy

from .. import own
from ..engine.core.atmosphere import ATMOSPHERE_PRESETS, createAtmosphereState
from ..engine.js import Obj
from ..library.nodes import Graph


def add_atmosphere(scene, bounds, preset='mist', *, visibility=None, distance_scale=None,
                   scale_height=None, anisotropy=0.72):
    """Add one editable Volume between two XYZ corners in metres. Z rises from the lower corner."""
    lo, hi = bounds
    if (len(lo) != 3 or len(hi) != 3 or not all(map(math.isfinite, (*lo, *hi)))
            or any(a >= b for a, b in zip(lo, hi))):
        raise ValueError('Expected finite minimum and maximum XYZ corners with positive spans')
    if preset not in vars(ATMOSPHERE_PRESETS):
        raise ValueError(f'Unknown atmosphere preset: {preset!r}')
    if not -1 < anisotropy < 1:
        raise ValueError('anisotropy must be strictly between -1 and 1')
    opts = Obj(preset=preset)
    for key, value in (('visibility', visibility), ('distanceScale', distance_scale), ('scaleHeight', scale_height)):
        if value is not None:
            if not math.isfinite(value):
                raise ValueError(f'{key} must be finite')
            opts[key] = value
    air = createAtmosphereState(opts)
    peak = max(air.extinction)
    color = tuple(c / peak for c in air.extinction)

    name = f'Atmosphere {preset}'
    mat = bpy.data.materials.new(name)
    mat.node_tree.nodes.clear()
    shader = Graph(mat.node_tree)
    grid = shader.node('ShaderNodeVolumeInfo').outputs['Density']
    density = shader.math('MULTIPLY', grid, peak * air.distanceScale)
    scatter = shader.node('ShaderNodeVolumeScatter', {
        'Color': (*color, 1.0), 'Density': density, 'Anisotropy': anisotropy,
    }, phase='HENYEY_GREENSTEIN')
    shader.node('ShaderNodeOutputMaterial', {'Volume': scatter.outputs['Volume']})
    own.stamp(mat)

    tree = bpy.data.node_groups.new(name, 'GeometryNodeTree')
    for direction in ('INPUT', 'OUTPUT'):
        tree.interface.new_socket(name='Geometry', in_out=direction, socket_type='NodeSocketGeometry')
    g = Graph(tree)
    # Volume Cube places voxel centres on its endpoints. Inset each face by half a cell.
    cells = 32
    half = tuple((b - a) / (2 * cells) for a, b in zip(lo, hi))
    inputs = {
        'Min': tuple(a + h for a, h in zip(lo, half)),
        'Max': tuple(b - h for b, h in zip(hi, half)),
        'Resolution X': cells, 'Resolution Y': cells, 'Resolution Z': cells,
    }
    if air.scaleHeight:
        z = g.split(g.node('GeometryNodeInputPosition').outputs['Position'])[2]
        height = g.math('SUBTRACT', z, lo[2])
        inputs['Density'] = g.math('EXPONENT', g.math('DIVIDE', height, -air.scaleHeight))
    cube = g.node('GeometryNodeVolumeCube', inputs)
    volume = g.node('GeometryNodeSetMaterial', {'Geometry': cube.outputs['Volume'], 'Material': mat})
    g.node('NodeGroupOutput', {0: volume.outputs['Geometry']})

    obj = bpy.data.objects.new(name, bpy.data.volumes.new(name))
    obj.data.materials.append(mat)
    obj.modifiers.new(name, 'NODES').node_group = own.stamp(tree)
    obj['ne_check_ignore'] = True  # Scattering air has no solid collision surface.
    scene.collection.objects.link(obj)
    return obj
