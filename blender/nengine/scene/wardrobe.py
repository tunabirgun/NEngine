# SPDX-License-Identifier: GPL-3.0-or-later
"""Collision and simulation helpers in the GNM mannequin's bind space."""
from math import ceil, floor

import bpy
from mathutils.bvhtree import BVHTree


def simulate_cloth(top, body, first, last):
    """Blend a pinned upper garment with a free hem using Blender's cloth solver."""
    body.modifiers.new('Cloth contact', 'COLLISION')
    body.collision.thickness_outer = .002
    body.collision.thickness_inner = .002
    pin = top.vertex_groups.new(name='Yoke and sleeves')
    waist = body.parent.data.bones['hips'].head_local.z+.051
    for v in top.data.vertices:
        x, _, z = v.co
        strength = 1. if abs(x) > .205 else max(.32, min(1., .5+4.*(z-waist)))
        pin.add([v.index], strength, 'REPLACE')
    cloth = top.modifiers.new('Fabric motion', 'CLOTH')
    settings = cloth.settings
    settings.vertex_group_mass = pin.name
    settings.pin_stiffness = 1.
    settings.use_dynamic_mesh = True
    settings.quality = 6
    settings.mass = .12
    settings.tension_stiffness = 28.
    settings.compression_stiffness = 24.
    settings.shear_stiffness = 12.
    settings.bending_stiffness = .65
    contacts = cloth.collision_settings
    contacts.use_collision = contacts.use_self_collision = True
    contacts.distance_min = .003
    contacts.self_distance_min = .002
    contacts.collision_quality = 4
    cloth.point_cache.frame_start = floor(first)
    cloth.point_cache.frame_end = max(ceil(last), floor(first)+1)


def floor_contact(parts, *, depth=.004, limit=.008):
    """Flatten slight sole compression at local Z=0, also on subframes. Use on level floors only.

    Parts deeper than `limit` keep their shape. Only the height of points changes.
    """
    tree = bpy.data.node_groups.new('Sole contact', 'GeometryNodeTree')
    for direction in ('INPUT', 'OUTPUT'):
        tree.interface.new_socket(name='Geometry', in_out=direction, socket_type='NodeSocketGeometry')
    link = tree.links.new

    def node(kind, x, y, **settings):
        item = tree.nodes.new(kind)
        item.location = x, y
        for name, value in settings.items():
            setattr(item, name, value)
        return item

    source, result = node('NodeGroupInput', -900, 200), node('NodeGroupOutput', 440, 200)
    axes = node('ShaderNodeSeparateXYZ', -720, -100)
    lowest = node('GeometryNodeAttributeStatistic', -520, 60, data_type='FLOAT', domain='POINT')
    fade = node('ShaderNodeMapRange', -320, 60, interpolation_type='SMOOTHSTEP')
    for name, value in (('From Min', -limit), ('From Max', -depth), ('To Min', 0.), ('To Max', -1.)):
        fade.inputs[name].default_value = value
    below = node('ShaderNodeMath', -320, -240, operation='MINIMUM')
    below.inputs[1].default_value = 0.
    lift = node('ShaderNodeMath', -120, -60, operation='MULTIPLY')
    offset = node('ShaderNodeCombineXYZ', 60, -60)
    apply = node('GeometryNodeSetPosition', 240, 200)
    link(node('GeometryNodeInputPosition', -900, -100).outputs[0], axes.inputs[0])
    link(source.outputs[0], lowest.inputs['Geometry'])
    link(axes.outputs['Z'], next(s for s in lowest.inputs if s.name == 'Attribute' and s.enabled))
    link(next(s for s in lowest.outputs if s.name == 'Min' and s.enabled), fade.inputs['Value'])
    link(axes.outputs['Z'], below.inputs[0])
    link(fade.outputs['Result'], lift.inputs[0])
    link(below.outputs[0], lift.inputs[1])
    link(lift.outputs[0], offset.inputs['Z'])
    link(source.outputs[0], apply.inputs['Geometry'])
    link(offset.outputs[0], apply.inputs['Offset'])
    link(apply.outputs[0], result.inputs[0])
    for obj in parts:
        obj.modifiers.new('Floor contact', 'NODES').node_group = tree


def _sample_frame(scene, frame):
    whole = floor(frame)
    scene.frame_set(whole, subframe=float(frame-whole))


def check_outfit(rig, frames):
    """List outfit intersections, including sweeps between winter accessory samples."""
    wear = [o for o in rig.children if o.type == 'MESH' and o.get('ne_winter_layer')]
    if wear:
        from .wear_fit import check_layers
        return check_layers(rig, wear, frames)
    parts = [o for o in rig.children if o.type == 'MESH' and o.get('ne_layer')]
    if not parts:
        raise ValueError('Choose an outfitted GNM body')
    pairs = {frozenset(p) for p in [('body', 'top'), ('body', 'bottom'), ('head', 'glasses'),
                                    ('bag', 'top'), ('bag', 'body'), ('hat', 'glasses'),
                                    ('bag', 'bottom'), ('bag', 'hair'), ('bag', 'head'), ('bag', 'hat'),
                                    ('hair', 'glasses'), ('hat', 'hair')]}
    scene = bpy.context.scene
    before = scene.frame_current, scene.frame_subframe
    hits = []
    try:
        for frame in frames:
            _sample_frame(scene, frame)
            graph = bpy.context.evaluated_depsgraph_get()
            trees = {}

            def tree(obj):
                if obj not in trees:
                    ev = obj.evaluated_get(graph)
                    world = ev.matrix_world
                    trees[obj] = BVHTree.FromPolygons([world @ v.co for v in ev.data.vertices],
                                                      [tuple(f.vertices) for f in ev.data.polygons])
                return trees[obj]

            for i, a in enumerate(parts):
                for b in parts[i+1:]:
                    if frozenset((a['ne_layer'], b['ne_layer'])) in pairs:
                        n = len(tree(a).overlap(tree(b)))
                        if n:
                            hits.append((frame, a.name, b.name, n))
    finally:
        scene.frame_set(before[0], subframe=before[1])
    return hits


def check_fit(rig, frames):
    """Measure the top against the intact skin beneath it, including the skin the outfit covers.

    Each row gives crossing face pairs against the skin, vertices estimated inside it, the smallest
    signed normal distance in metres, and crossings of the garment and of the underarm skin with themselves.
    Faces that share a vertex are not compared. Pass consecutive frames when the cloth is live.
    """
    top = next((o for o in rig.children if o.get('ne_layer') == 'top'), None)
    fit = top and top.modifiers.get('Skin clearance')
    if not fit or not fit.target:
        raise ValueError('Choose an outfitted GNM body')
    skin = fit.target
    x, _, z = rig.data.bones['left_arm'].head_local
    underarm = {v.index for v in skin.data.vertices if abs(abs(v.co.x)-x) < .11 and -.23 < v.co.z-z < .01}
    scene = bpy.context.scene
    before = scene.frame_current, scene.frame_subframe
    rows = []

    def crossings(tree, faces):
        return [(a, b) for a, b in tree.overlap(tree) if a < b and not set(faces[a]) & set(faces[b])]

    try:
        for frame in frames:
            _sample_frame(scene, frame)
            graph = bpy.context.evaluated_depsgraph_get()
            shapes = []
            for obj in (top, skin):
                ev = obj.evaluated_get(graph)
                points = [ev.matrix_world @ v.co for v in ev.data.vertices]
                faces = [tuple(f.vertices) for f in ev.data.polygons]
                shapes.append((points, faces, BVHTree.FromPolygons(points, faces)))
            (points, faces, cloth), (_, skin_faces, surface) = shapes
            depths = []
            for p in points:
                near, normal, _, _ = surface.find_nearest(p)
                depths.append((p-near).dot(normal))
            folds = [p for p in crossings(surface, skin_faces)
                     if any(underarm.intersection(skin_faces[i]) for i in p)]
            rows.append({'frame': frame, 'skin_pairs': len(cloth.overlap(surface)),
                         'inside': sum(d < -1e-5 for d in depths), 'clearance': min(depths),
                         'garment_self': len(crossings(cloth, faces)), 'underarm_self': len(folds)})
    finally:
        scene.frame_set(before[0], subframe=before[1])
    return rows


def covered_skin(body, covered):
    """Keep a full collision mesh, omitting only fully covered faces on the dressed surface."""
    collider = body.copy()
    collider.name = 'Garment fit surface'
    del collider['ne_gnm_body']
    del collider['ne_layer']
    collider.hide_render = True
    body.users_collection[0].objects.link(collider)
    collider.hide_set(True)
    field = body.data.attributes.new(name='Under clothing', type='BOOLEAN', domain='FACE')
    field.data.foreach_set('value', covered)
    tree = bpy.data.node_groups.new('Covered skin', 'GeometryNodeTree')
    for direction in ('INPUT', 'OUTPUT'):
        tree.interface.new_socket(name='Geometry', in_out=direction, socket_type='NodeSocketGeometry')
    nodes, link = tree.nodes, tree.links.new
    mask = nodes.new('GeometryNodeInputNamedAttribute')
    mask.data_type = 'BOOLEAN'
    mask.inputs['Name'].default_value = field.name
    cut = nodes.new('GeometryNodeDeleteGeometry')
    cut.domain, cut.mode = 'FACE', 'ONLY_FACE'
    source, result = nodes.new('NodeGroupInput'), nodes.new('NodeGroupOutput')
    source.location, mask.location, result.location = (-220, 100), (-220, -60), (240, 0)
    link(source.outputs[0], cut.inputs['Geometry'])
    link(mask.outputs['Attribute'], cut.inputs['Selection'])
    link(cut.outputs['Geometry'], result.inputs[0])
    body.modifiers.new('Under clothing', 'NODES').node_group = tree
    return collider
