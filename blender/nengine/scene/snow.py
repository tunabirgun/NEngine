# SPDX-License-Identifier: GPL-3.0-or-later
"""Bake a frame-addressable snow field into a self-contained Blender object."""
import math

import bpy
import numpy as np

from ..solver.snow import Snowfall


def bake_snowfall(paths: Snowfall, *, scene=None, collection=None, material=None,
                  radius_scale=1., name="Snowfall"):
    """Instance real flakes with native nodes. Input times start at scene.frame_start."""
    if not math.isfinite(radius_scale) or radius_scale <= 0:
        raise ValueError("radius_scale must be positive")
    scene = scene or bpy.context.scene
    collection = collection or scene.collection
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(paths.origin.tolist(), [], [])
    tree = bpy.data.node_groups.new(name, 'GeometryNodeTree')
    for direction in ('INPUT', 'OUTPUT'):
        tree.interface.new_socket(name='Geometry', in_out=direction, socket_type='NodeSocketGeometry')

    def node(kind, x, y):
        item = tree.nodes.new(kind)
        item.location = x, y
        return item

    def set_input(socket, value):
        if isinstance(value, bpy.types.NodeSocket):
            tree.links.new(value, socket)
        else:
            socket.default_value = value

    def field(label, values, y, vector=False):
        kind = 'FLOAT_VECTOR' if vector else 'FLOAT'
        attr = mesh.attributes.new(label, kind, 'POINT')
        attr.data.foreach_set('vector' if vector else 'value', np.asarray(values, dtype='f').ravel())
        inp = node('GeometryNodeInputNamedAttribute', -1450, y)
        inp.data_type = kind
        inp.inputs['Name'].default_value = label
        return inp.outputs['Attribute']

    def op(kind, a, b, x, y):
        item = node('ShaderNodeMath', x, y)
        item.operation = kind
        set_input(item.inputs[0], a)
        if b is not None:
            set_input(item.inputs[1], b)
        return item.outputs[0]

    inp = node('NodeGroupInput', 0, 790)
    out = node('NodeGroupOutput', 1140, 790)
    frame = node('GeometryNodeInputSceneTime', -2050, 710).outputs['Frame']
    zero = op('SUBTRACT', frame, scene.frame_start, -1850, 710)
    sec = op('DIVIDE', zero, scene.render.fps / scene.render.fps_base, -1650, 710)
    age = op('SUBTRACT', sec, field('Birth', paths.start, 600), -1220, 680)
    left = op('SUBTRACT', field('Landing', paths.end, 410), sec, -1220, 470)
    vis = op('MINIMUM', age, left, -1010, 670)
    size = op('MULTIPLY', field('Diameter', paths.diameter, 200), radius_scale*.0005, -1000, 250)
    ramp = op('DIVIDE', vis, .12, -810, 670)
    ramp.node.use_clamp = True
    scale = op('MULTIPLY', size, ramp, -600, 670)

    rate = field('Velocity', paths.velocity, 0, True)
    drift = node('ShaderNodeVectorMath', -620, 375)
    drift.operation = 'SCALE'
    set_input(drift.inputs[0], rate)
    set_input(drift.inputs['Scale'], age)
    cycles = op('MULTIPLY', field('Frequency', paths.frequency, -220), age, -1210, -165)
    angle = op('ADD', cycles, field('Phase', paths.phase, -420), -995, -195)
    sway = field('Sway', paths.sway, -620)
    dx = op('MULTIPLY', op('SINE', angle, None, -770, -105), sway, -550, -105)
    y_angle = op('MULTIPLY', angle, .83, -770, -330)
    dy = op('MULTIPLY', op('COSINE', y_angle, None, -550, -330), sway, -350, -330)
    flutter = node('ShaderNodeCombineXYZ', 45, -80)
    set_input(flutter.inputs[0], dx)
    set_input(flutter.inputs[1], op('MULTIPLY', dy, .63, -155, -330))
    delta = node('ShaderNodeVectorMath', 250, 140)
    delta.operation = 'ADD'
    set_input(delta.inputs[0], drift.outputs[0])
    set_input(delta.inputs[1], flutter.outputs[0])
    pos = node('GeometryNodeSetPosition', 450, 790)
    set_input(pos.inputs['Geometry'], inp.outputs[0])
    set_input(pos.inputs['Offset'], delta.outputs[0])
    ice = node('GeometryNodeMeshIcoSphere', 295, 390)
    ice.inputs['Subdivisions'].default_value = 1
    flake = ice.outputs[0]
    if material is not None:
        coat = node('GeometryNodeSetMaterial', 500, 395)
        set_input(coat.inputs['Geometry'], flake)
        coat.inputs['Material'].default_value = material
        flake = coat.outputs[0]
    inst = node('GeometryNodeInstanceOnPoints', 860, 790)
    set_input(inst.inputs['Points'], pos.outputs[0])
    set_input(inst.inputs['Selection'], op('GREATER_THAN', vis, 0., 580, 1070))
    set_input(inst.inputs['Instance'], flake)
    set_input(inst.inputs['Scale'], scale)
    set_input(out.inputs[0], inst.outputs[0])
    obj = bpy.data.objects.new(name, mesh)
    obj.modifiers.new(name, 'NODES').node_group = tree
    collection.objects.link(obj)
    return obj


def bake_snow_tracks(tracks, *, scene=None, collection=None, material=None, name='Snow tracks'):
    """Make a persistent, seekable relief mesh. Shading and animation need no handlers."""
    scene = scene or bpy.context.scene
    collection = collection or scene.collection
    rows, cols = tracks.base.shape
    if min(rows, cols) < 2:
        raise ValueError('A snow mesh needs at least two rows and two columns')
    y, x = np.indices((rows, cols))
    coords = np.stack((tracks.origin[0]+x*tracks.spacing[0], tracks.origin[1]+y*tracks.spacing[1],
                       tracks.base+tracks.depth), axis=-1)
    start = (y[:-1, :-1]*cols+x[:-1, :-1]).ravel()
    # Bare patches have no duplicate face over the ground.
    faces = start[:, None]+np.array([0, 1, cols+1, cols])
    faces = faces[np.any(tracks.depth.ravel()[faces]>0, axis=1)]
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(rows*cols)
    mesh.vertices.foreach_set('co', coords.astype('f').ravel())
    mesh.loops.add(4*len(faces))
    mesh.loops.foreach_set('vertex_index', faces.astype('i').ravel())
    mesh.polygons.add(len(faces))
    mesh.polygons.foreach_set('loop_start', np.arange(len(faces), dtype='i')*4)
    mesh.update(calc_edges=True)
    mesh.shade_smooth()
    if material is not None:
        mesh.materials.append(material)
    fps = scene.render.fps/scene.render.fps_base
    stamp = scene.frame_start+np.where(np.isfinite(tracks.strike), tracks.strike, 0)*fps
    tree = bpy.data.node_groups.new(name, 'GeometryNodeTree')
    for direction in ('INPUT', 'OUTPUT'):
        tree.interface.new_socket(name='Geometry', in_out=direction, socket_type='NodeSocketGeometry')

    def node(kind, x, y):
        item = tree.nodes.new(kind)
        item.location = x, y
        return item

    def field(key, values, x):
        mesh.attributes.new(key, 'FLOAT', 'POINT').data.foreach_set('value', values.astype('f').ravel())
        attr = node('GeometryNodeInputNamedAttribute', x, -100)
        attr.data_type = 'FLOAT'
        attr.inputs['Name'].default_value = key
        return attr.outputs['Attribute']

    link = tree.links.new
    age = node('ShaderNodeMath', -600, 130)
    age.operation = 'SUBTRACT'
    link(node('GeometryNodeInputSceneTime', -800, 130).outputs['Frame'], age.inputs[0])
    link(field('Strike', stamp, -800), age.inputs[1])
    ramp = node('ShaderNodeMath', -420, 130)
    ramp.operation = 'DIVIDE'
    ramp.use_clamp = True
    ramp.inputs[1].default_value = fps*tracks.press_seconds
    link(age.outputs[0], ramp.inputs[0])
    rise = node('ShaderNodeMath', -240, 130)
    rise.operation = 'MULTIPLY'
    link(ramp.outputs[0], rise.inputs[0])
    link(field('Relief', tracks.relief, -420), rise.inputs[1])
    delta = node('ShaderNodeCombineXYZ', -60, 130)
    link(rise.outputs[0], delta.inputs['Z'])
    pos = node('GeometryNodeSetPosition', 130, 330)
    link(node('NodeGroupInput', -60, 330).outputs['Geometry'], pos.inputs['Geometry'])
    link(delta.outputs[0], pos.inputs['Offset'])
    link(pos.outputs['Geometry'], node('NodeGroupOutput', 320, 330).inputs['Geometry'])
    obj = bpy.data.objects.new(name, mesh)
    obj.modifiers.new(name, 'NODES').node_group = tree
    collection.objects.link(obj)
    return obj
