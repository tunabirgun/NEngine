# SPDX-License-Identifier: GPL-3.0-or-later
"""Fixed shots in Blender coordinates. Fit along the optical axis at one reference frame."""
from math import cos, sin, radians, isfinite

import bpy
import numpy as np
from mathutils import Vector


def _camera_world(scene):
    # Keep the environment for diffuse lighting and reflections.
    world = scene.world.copy() if scene.world else bpy.data.worlds.new('Diorama')
    if not world.node_tree:
        world.use_nodes = True
    tree = world.node_tree
    output = tree.get_output_node('ALL')
    if output is None:
        output = tree.nodes.new('ShaderNodeOutputWorld')
    surface = output.inputs['Surface']
    if surface.is_linked:
        light = surface.links[0].from_socket
        ray = tree.nodes.new('ShaderNodeLightPath')
        mix = tree.nodes.new('ShaderNodeMixShader')
        ray.location = output.location - Vector((540, -390))
        mix.location = output.location - Vector((210, 0))
        tree.links.new(ray.outputs['Is Camera Ray'], mix.inputs[0])
        tree.links.new(light, mix.inputs[1])
        # Unconnected second shader is black for primary rays.
        tree.links.new(mix.outputs[0], surface)
    scene.world = world
    scene.render.film_transparent = False


def frame_diorama(objects, *, scene=None, azimuth=None, elevation=None,
                   perspective=None, margin=.055, black=True):
    """Create a fixed camera looking at evaluated mesh geometry at the current frame.

    Use the active camera's direction, projection kind and focal length by default.
    Explicit angles are degrees from -Y towards +X and above the horizon. Margin
    is the minimum clear fraction per edge. Supply the set, not the walking cast.
    """
    scene = scene or bpy.context.scene
    if scene != bpy.context.scene or not 0 <= margin < .5:
        raise ValueError('Use the active scene and a margin between 0 and 0.5 (exclusive)')
    if any(m.camera for m in scene.timeline_markers):
        raise ValueError('Unbind shot markers before creating a fixed shot')
    if (azimuth is None) != (elevation is None):
        raise ValueError('Supply both angles or neither')
    graph = bpy.context.evaluated_depsgraph_get()
    source = scene.camera.evaluated_get(graph) if scene.camera else None
    if source and azimuth is None:
        orientation = source.matrix_world.to_quaternion()
    else:
        az, el = (32., 28.) if azimuth is None else (azimuth, elevation)
        if not isfinite(az) or not -90 < el < 90:
            raise ValueError('Invalid camera angles')
        az, el = radians(az), radians(el)
        back = Vector((cos(el)*sin(az), -cos(el)*cos(az), sin(el)))
        orientation = (-back).to_track_quat('-Z', 'Y')
    if perspective is None:
        perspective = bool(source and source.data.type == 'PERSP')
    rotation = np.array(orientation.to_matrix(), dtype=float)
    points = []
    for ob in objects:
        if ob.type not in {'MESH', 'CURVE', 'FONT', 'SURFACE'} or ob.hide_render:
            continue
        obj = ob.evaluated_get(graph)
        mesh = obj.to_mesh()
        try:
            if mesh and mesh.vertices:
                coords = np.empty((len(mesh.vertices), 3), 'f')
                mesh.vertices.foreach_get('co', coords.ravel())
                m = np.asarray(obj.matrix_world)
                points.append((coords @ m[:3, :3].T + m[:3, 3]) @ rotation)
        finally:
            obj.to_mesh_clear()
    if not points:
        raise ValueError('Select renderable mesh or curve geometry')
    xyz = np.concatenate(points)
    low, high = xyz.min(0), xyz.max(0)
    span = high-low
    if not np.isfinite(span).all() or max(span[:2]) <= 1e-8:
        raise ValueError('The selection has no finite visible extent')
    r = scene.render
    aspect = r.resolution_x*r.pixel_aspect_x/(r.resolution_y*r.pixel_aspect_y)
    window = np.array([aspect, 1.]) / max(1., aspect)
    fill = 1.-2.*margin
    lens = source.data.lens if source and source.data.type == 'PERSP' else 85.
    # Fit the perspective frustum in local camera space. Offset the principal
    # point after projection, so asymmetry in depth never biases the framing.
    center = (high+low)/2
    size = max(span[:2]/window)/fill
    offset = np.zeros(2)
    if perspective:
        width = source.data.sensor_width if source else 36.
        slope = width/lens
        near, far = .01, max(.02, size/slope)
        xy = xyz[:, :2]-center[:2]
        dz = high[2]-xyz[:, 2:]
        for _ in range(30):
            distance = (near+far)*.5
            proj = xy/((distance+dz)*slope)
            lo, hi = proj.min(0), proj.max(0)
            if np.any((hi-lo) > fill*window):
                near = distance
            else:
                far = distance
        center[2] = high[2]+far
        proj = xy/((far+dz)*slope)
        offset = (proj.max(0)+proj.min(0))*.5
    else:
        center[2] = high[2]+max(size, 1.)
    data = bpy.data.cameras.new('Fixed diorama')
    data.type = 'PERSP' if perspective else 'ORTHO'
    data.sensor_fit = 'AUTO'
    if perspective:
        data.sensor_width, data.lens = width, lens
        data.shift_x, data.shift_y = offset
    else:
        data.ortho_scale = size
    data.clip_start = max(.001, (center[2]-high[2])*.25)
    data.clip_end = (center[2]-low[2])*2.
    camera = bpy.data.objects.new(data.name, data)
    scene.collection.objects.link(camera)
    camera.location = rotation @ center
    camera.rotation_mode = 'QUATERNION'
    camera.rotation_quaternion = orientation
    scene.camera = camera
    if black:
        _camera_world(scene)
    bpy.context.view_layer.update()
    return camera


def camera_state(scene):
    """Evaluated extrinsics and optics, including parent, constraint and lens animation."""
    if scene != bpy.context.scene or scene.camera is None:
        raise ValueError('Activate a scene with a camera')
    graph = bpy.context.evaluated_depsgraph_get()
    camera = scene.camera.evaluated_get(graph)
    render = scene.render
    projection = camera.calc_matrix_camera(graph, x=render.resolution_x, y=render.resolution_y,
                                           scale_x=render.pixel_aspect_x, scale_y=render.pixel_aspect_y)
    return (scene.camera.as_pointer(), np.stack((camera.matrix_world, projection)))


def check_fixed_camera(scene=None, *, first=None, last=None):
    """Return the Blender frame numbers on which the shot differs from frame one of the range."""
    scene = scene or bpy.context.scene
    first = scene.frame_start if first is None else first
    last = scene.frame_end if last is None else last
    if type(first) is not int or type(last) is not int or first > last:
        raise ValueError('Use an inclusive integer frame range')
    saved = scene.frame_current, scene.frame_subframe
    moved = []
    try:
        for frame in range(first, last+1):
            scene.frame_set(frame)
            key, matrices = camera_state(scene)
            if frame == first:
                initial, reference = key, matrices
            elif key != initial or not np.allclose(matrices, reference, atol=1e-6, rtol=0):
                moved.append(frame)
    finally:
        scene.frame_set(saved[0], subframe=saved[1])
    return moved
