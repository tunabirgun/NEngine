# SPDX-License-Identifier: GPL-3.0-or-later
"""Bind a fitted garment mesh to a GNM body using its rest-surface weights."""
from math import isfinite
from pathlib import Path

import bpy
from mathutils.bvhtree import BVHTree


def _barycentric(point, a, b, c):
    u, v, q = b - a, c - a, point - a
    uu, uv, vv = u.dot(u), u.dot(v), v.dot(v)
    den = uu * vv - uv * uv
    if den <= 1e-20:
        raise ValueError('Nearest body triangle is degenerate')
    y = (vv * q.dot(u) - uv * q.dot(v)) / den
    z = (uu * q.dot(v) - uv * q.dot(u)) / den
    return (1 - y - z, y, z)


def bind_garment(rig, garment, *, max_distance=0.15):
    """Bind a fitted rest-pose mesh; max_distance is in world-space metres."""
    if bpy.context.mode != 'OBJECT':
        raise ValueError('Return to Object Mode before binding')
    if not isinstance(rig, bpy.types.Object) or rig.type != 'ARMATURE':
        raise ValueError('Expected a body armature')
    if not isinstance(garment, bpy.types.Object) or garment.type != 'MESH' or not garment.data.vertices:
        raise ValueError('Expected a nonempty garment mesh')
    if not isinstance(max_distance, (int, float)) or not isfinite(max_distance) or max_distance <= 0:
        raise ValueError('max_distance must be a positive distance in metres')
    body = next((child for child in rig.children if child.type == 'MESH' and child.get('ne_gnm_body')), None)
    if body is None or not any(m.type == 'ARMATURE' and m.object == rig for m in body.modifiers):
        raise ValueError('Armature must have a skinned Motion Study child')
    if garment == body or garment.parent or any(m.type == 'ARMATURE' for m in garment.modifiers):
        raise ValueError('Garment must be an unparented mesh without an armature modifier')
    bones = set(rig.data.bones.keys())
    groups = {g.index: g.name for g in body.vertex_groups if g.name in bones}
    if not groups or any(g.name in bones for g in garment.vertex_groups):
        raise ValueError('Body needs bone weights and garment must not have bone groups')
    body.data.calc_loop_triangles()
    triangles = [tuple(tri.vertices) for tri in body.data.loop_triangles]
    if not triangles:
        raise ValueError('Body has no surface triangles')
    points = [body.matrix_world @ v.co for v in body.data.vertices]
    tree = BVHTree.FromPolygons(points, triangles, all_triangles=True)
    source = []
    for vertex in body.data.vertices:
        source.append({groups[g.group]: g.weight for g in vertex.groups if g.group in groups and g.weight > 0})
    weights = []
    for vertex in garment.data.vertices:
        point = garment.matrix_world @ vertex.co
        nearest, _, index, distance = tree.find_nearest(point)
        if nearest is None or distance > max_distance:
            raise ValueError('Garment is too far from the body rest surface')
        tri = triangles[index]
        blend = _barycentric(nearest, *(points[i] for i in tri))
        values = {}
        for i, factor in zip(tri, blend):
            for name, weight in source[i].items():
                values[name] = values.get(name, 0.0) + max(0.0, factor) * weight
        total = sum(values.values())
        if total <= 1e-12:
            raise ValueError('Nearest body surface has no bone weights')
        weights.append({name: weight / total for name, weight in values.items() if weight > 1e-12})
    created = {}
    try:
        for vertex, values in enumerate(weights):
            for name, weight in values.items():
                if name not in created:
                    created[name] = garment.vertex_groups.new(name=name)
                created[name].add([vertex], weight, 'REPLACE')
        world = garment.matrix_world.copy()
        garment.parent = rig
        garment.matrix_world = world
        modifier = garment.modifiers.new('Body weights', 'ARMATURE')
        modifier.object = rig
    except Exception:
        garment.parent = None
        for group in created.values():
            garment.vertex_groups.remove(group)
        raise
    return garment


def import_garment(path, rig, *, max_distance=0.15):
    """Import one OBJ mesh and bind it to the rig, preserving Blender's import coordinates."""
    path = Path(bpy.path.abspath(str(path)))
    if path.suffix.lower() != '.obj' or not path.is_file():
        raise ValueError('Expected an existing OBJ file')
    before = set(bpy.data.objects)
    try:
        bpy.ops.wm.obj_import(filepath=str(path))
        added = set(bpy.data.objects) - before
        meshes = [obj for obj in added if obj.type == 'MESH']
        if len(added) != 1 or len(meshes) != 1:
            raise ValueError('OBJ must import as a single mesh')
        return bind_garment(rig, meshes[0], max_distance=max_distance)
    except Exception:
        for obj in set(bpy.data.objects) - before:
            bpy.data.objects.remove(obj, do_unlink=True)
        raise


def refit_garment(garment, source_rig, target_rig, *, max_distance=0.15, clearance=0.0):
    """Copy a fitted garment between corresponding GNM rest meshes."""
    if bpy.context.mode != 'OBJECT':
        raise ValueError('Return to Object Mode before refitting')
    if (not isinstance(garment, bpy.types.Object) or garment.type != 'MESH'
            or not garment.data.vertices or garment.data.shape_keys):
        raise ValueError('Expected a nonempty garment mesh without shape keys')
    if any(m.type != 'SOLIDIFY' and not (m.type == 'SHRINKWRAP' and m.target and m.target.parent == source_rig)
           and (m.type != 'ARMATURE' or m.object != source_rig) for m in garment.modifiers):
        raise ValueError('Apply or remove garment modifiers before refitting')
    if garment.parent not in (None, source_rig):
        raise ValueError('Garment must be unparented or bound to the source rig')
    if (not isinstance(max_distance, (int, float)) or not isfinite(max_distance) or max_distance <= 0
            or not isinstance(clearance, (int, float)) or not isfinite(clearance) or clearance < 0):
        raise ValueError('Invalid maximum distance or clearance')
    bodies = []
    for rig in (source_rig, target_rig):
        if not isinstance(rig, bpy.types.Object) or rig.type != 'ARMATURE':
            raise ValueError('Expected two GNM armatures')
        body = next((child for child in rig.children if child.type == 'MESH' and child.get('ne_gnm_body')), None)
        if body is None or not any(m.type == 'ARMATURE' and m.object == rig for m in body.modifiers):
            raise ValueError('Expected a skinned GNM body')
        body.data.calc_loop_triangles()
        bodies.append(body)
    source, target = bodies
    triangles = [tuple(tri.vertices) for tri in source.data.loop_triangles]
    if (len(source.data.vertices) != len(target.data.vertices) or not triangles
            or [tuple(poly.vertices) for poly in source.data.polygons] !=
            [tuple(poly.vertices) for poly in target.data.polygons]):
        raise ValueError('Bodies must have matching topology')
    # Compare in each rig's rest coordinate frame, independent of scene placement.
    src_transform = source_rig.matrix_world.inverted() @ source.matrix_world
    dst_transform = target_rig.matrix_world.inverted() @ target.matrix_world
    garment_transform = source_rig.matrix_world.inverted() @ garment.matrix_world
    src = [src_transform @ v.co for v in source.data.vertices]
    dst = [dst_transform @ v.co for v in target.data.vertices]
    tree = BVHTree.FromPolygons(src, triangles, all_triangles=True)
    fitted = []
    for vertex in garment.data.vertices:
        point = garment_transform @ vertex.co
        nearest, normal, index, distance = tree.find_nearest(point)
        if nearest is None or distance > max_distance:
            raise ValueError('Garment is too far from the source rest surface')
        tri = triangles[index]
        a, b, c = (src[i] for i in tri)
        x, y, z = (dst[i] for i in tri)
        blend = _barycentric(nearest, a, b, c)
        tangent = (b - a).normalized()
        target_tangent = (y - x).normalized()
        target_normal = (y - x).cross(z - x).normalized()
        if tangent.length < 0.5 or target_tangent.length < 0.5 or target_normal.length < 0.5:
            raise ValueError('Body contains a degenerate triangle')
        offset = point - nearest
        bitangent = normal.cross(tangent)
        target_bitangent = target_normal.cross(target_tangent)
        result = x * blend[0] + y * blend[1] + z * blend[2]
        result += target_tangent * offset.dot(tangent) + target_bitangent * offset.dot(bitangent)
        result += target_normal * max(clearance, offset.dot(normal))
        fitted.append(result)
    copy = garment.copy()
    copy.data = garment.data.copy()
    bpy.context.collection.objects.link(copy)
    try:
        copy.parent = None
        for modifier in list(copy.modifiers):
            if modifier.type == 'ARMATURE':
                copy.modifiers.remove(modifier)
            elif modifier.type == 'SHRINKWRAP':
                modifier.target = next((obj for obj in target_rig.children
                                        if obj.data == target.data and obj.hide_render), target)
        for group in list(copy.vertex_groups):
            if group.name in source_rig.data.bones or group.name in target_rig.data.bones:
                copy.vertex_groups.remove(group)
        copy.matrix_world = target_rig.matrix_world.copy()
        for vertex, point in zip(copy.data.vertices, fitted):
            vertex.co = point
        bind_garment(target_rig, copy, max_distance=max_distance + clearance)
        copy.modifiers.move(len(copy.modifiers)-1, 0)
        return copy
    except Exception:
        mesh = copy.data
        bpy.data.objects.remove(copy, do_unlink=True)
        bpy.data.meshes.remove(mesh)
        raise
