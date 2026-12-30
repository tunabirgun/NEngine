# SPDX-License-Identifier: GPL-3.0-or-later
"""Fit winter accessories to the outer cloth in the chest bone's bind space."""
from math import floor

import bpy
from bpy_extras.anim_utils import action_ensure_channelbag_for_slot
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np


def _points(mesh):
    points = np.empty((len(mesh.vertices), 3), 'f')
    mesh.vertices.foreach_get('co', points.ravel())
    return points


def _triangles(body, mesh=None):
    mesh = mesh or body.data
    groups = np.zeros(len(body.data.vertices), 'i')
    for label, (first, count) in body.data['ne_parts'].items():
        kind = label.split('.')[0]
        if kind in ('garment', 'lapelCloth', 'button', 'collarBand', 'trouser'):
            groups[first:first+count] = 1
        elif kind == 'sleeve':
            groups[first:first+count] = 2
    if len(groups) != len(mesh.vertices):
        from .winter_wear import _face_ranges
        for first, count in _face_ranges(body):
            groups[first:first+count] = -1
        groups = groups[groups >= 0]
        if len(groups) != len(mesh.vertices):
            raise ValueError('Cannot identify clothing after a change in mesh topology')
    mesh.calc_loop_triangles()
    faces = np.empty((len(mesh.loop_triangles), 3), 'i')
    mesh.loop_triangles.foreach_get('vertices', faces.ravel())
    return faces[groups[faces[:, 0]] == 1], faces[groups[faces[:, 0]] == 2]


def swept_hit(tree, low, high, before, after):
    """Earliest vertex crossing of a thin surface along the relative motion segment."""
    candidates = ((np.maximum(before, after) >= low) & (np.minimum(before, after) <= high)).all(1)
    starts = before[candidates]
    delta = after[candidates]-starts
    lengths = np.linalg.norm(delta, axis=1)
    first = 1.
    for i in np.flatnonzero(lengths > 1e-6):
        direction = Vector(delta[i]/lengths[i])
        _, normal, _, distance = tree.ray_cast(Vector(starts[i]), direction, lengths[i]*first)
        if distance is not None and distance > 1e-7 and abs(normal.dot(direction)) > 1e-5:
            first = min(first, distance/lengths[i])
    return first if first < 1. else None


def _sample_times(frames):
    times = sorted(set(frames))
    if not times or not np.isfinite(times).all():
        raise ValueError('Expected finite frame times')
    for a, b in zip(times, times[1:]):
        n = max(2, int(np.ceil((b-a)*2)))
        for i in range(n):
            yield a+(b-a)*i/n
    yield times[-1]


def check_layers(rig, wear, frames):
    """Check garment intersections and crossings between successive wearable samples."""
    body = next((obj for obj in rig.children if obj.get('ne_body')), None)
    if body is None or 'garment' not in body.data.get('ne_parts', {}):
        raise ValueError('Missing garment for winter accessories')
    scene = bpy.context.scene
    saved = scene.frame_current, scene.frame_subframe
    hits, last = [], {}
    previous_cloth = None
    try:
        for frame in _sample_times(frames):
            scene.frame_set(floor(frame), subframe=float(frame-floor(frame)))
            graph = bpy.context.evaluated_depsgraph_get()
            ev = body.evaluated_get(graph)
            faces = np.vstack(_triangles(body, ev.data))
            if not len(faces):
                raise ValueError('Missing garment triangles')
            ids, triangles = np.unique(faces, return_inverse=True)
            points = _points(ev.data)[ids]
            tree = BVHTree.FromPolygons(points.tolist(), triangles.reshape(-1, 3).tolist(), all_triangles=True)
            cloth = tree, points.min(0), points.max(0)
            for obj in wear:
                item = obj.evaluated_get(graph)
                co = _transform(_points(item.data), ev.matrix_world.inverted() @ item.matrix_world)
                mesh = BVHTree.FromPolygons(co.tolist(), [tuple(p.vertices) for p in item.data.polygons])
                item_shape = mesh, co.min(0), co.max(0)
                overlaps = tree.overlap(mesh)
                if overlaps:
                    hits.append((frame, obj.name, body.name, len(overlaps)))
                elif obj in last:
                    start, previous, was_clear, old_item = last[obj]
                    old_cloth, old_points, old_ids = previous_cloth
                    if previous.shape != co.shape or not np.array_equal(old_ids, ids):
                        raise ValueError(f'{obj.name} changes topology at frame {frame:g}')
                    if was_clear:
                        # Require crossings of both cloth poses to avoid treating motion
                        # of a strap following a moving coat as a pass through the coat.
                        u = swept_hit(*cloth, previous, co)
                        if u is not None and swept_hit(*old_cloth, previous, co) is not None:
                            hits.append((start+u*(frame-start), obj.name, body.name, 1))
                        else:
                            u = swept_hit(*item_shape, old_points, points)
                            if u is not None and swept_hit(*old_item, old_points, points) is not None:
                                hits.append((start+u*(frame-start), obj.name, body.name, 1))
                last[obj] = frame, co, not overlaps, item_shape
            previous_cloth = cloth, points, ids
    finally:
        scene.frame_set(saved[0], subframe=saved[1])
    return hits


def _transform(points, matrix):
    m = np.asarray(matrix)
    return points @ m[:3, :3].T + m[:3, 3]


def _lift(tree, points, normal, gap):
    """Find the outermost layer along the normal, even if the sample starts inside it."""
    reach = .16
    lift = 0.
    delta = normal*reach
    for point in points:
        _, _, _, distance = tree.ray_cast(Vector(point)+delta, -normal, reach+gap)
        if distance is not None:
            lift = max(lift, reach+gap-distance)
    return lift


def _smooth(required, loop=False):
    """Spread a local correction to neighbouring cross sections without losing clearance."""
    values = np.asarray(required)
    for _ in range(3):
        padded = np.pad(values, 1, mode='wrap' if loop else 'edge')
        values = np.maximum(values, .25*(padded[:-2]+2*values+padded[2:]))
    return values


def _underarm(trunk, sleeve, row):
    """Seat the whole leather cross section between the jacket and the arm."""
    axis = Vector((1., 0., 0.))
    inner, outer = -.16, .16
    for point in row:
        p = Vector(point)
        hit, _, _, _ = trunk.ray_cast(p+.16*axis, -axis, .32)
        if hit is not None:
            inner = max(inner, hit.x-p.x)
        hit, _, _, _ = sleeve.ray_cast(p-.14*axis, axis, .28)
        if hit is not None and hit.x > 0.:
            outer = min(outer, hit.x-p.x)
    if inner == -.16:
        return 0.
    return max(inner+.0004, min(inner+.003, (inner+outer)/2))


def _relax(moves, frames):
    """Lift immediately on contact and let the cloth settle over the following frames."""
    scene = bpy.context.scene
    seconds = np.diff(frames)*scene.render.fps_base/scene.render.fps
    for i, decay in enumerate(np.exp(-seconds/.075), 1):
        moves[i] += decay*np.maximum(0., moves[i-1]-moves[i])


def _follow(obj, frames, movement, directions, rows):
    """Bake local fabric deflection as linear shape keys, keeping both eyelets fixed."""
    from .figure import curve

    if len(frames) < 2:
        return
    travel = np.abs(movement).max(axis=0)
    active = np.flatnonzero(travel > .0001)
    if not len(active):
        return
    obj.shape_key_add(name='Basis')
    keys = obj.data.shape_keys
    animation = keys.animation_data_create()
    action = bpy.data.actions.new(obj.name+' contact')
    slot = action.slots.new('KEY', keys.name)
    channels = action_ensure_channelbag_for_slot(action, slot)
    for row in active:
        key = obj.shape_key_add(name=f'Section {row+1}', from_mix=False)
        key.slider_min = -1.
        shift = Vector(directions[row])*travel[row]
        for index in np.flatnonzero(rows == row):
            key.data[int(index)].co += shift
        curve(channels, key.path_from_id('value'), 0, frames, movement[:, row]/travel[row])
    animation.action = action
    animation.action_slot = slot


def fit_layers(rig, body, wear, style, start, end):
    scene = bpy.context.scene
    saved = scene.frame_current, scene.frame_subframe
    frames = [sum(saved)] if start is None else np.arange(start*2, end*2+1)*.5
    trunk, arms = _triangles(body)
    neck = rig.data.bones['cervical'].head_local.z
    cloth = {k: _points(obj.data) for k, obj in wear.items() if k in ('bag', 'strap', 'scarf', 'tails')}
    collar = np.zeros((len(frames), 48))
    shift = dict(bag=0., tails=0.)
    side = 1 if style == 'messenger' else -1
    up = Vector((0., 0., 1.))
    if 'strap' in cloth:
        # Webbing rows precede two buckles. Both fittings travel with their row.
        rows = cloth['strap'][:-40].reshape(-1, 4, 3)
        underarm = np.arange(37, len(rows)-5)
        moves = np.zeros((len(frames), len(rows)+len(underarm)))
        normals = [Vector(row[3]-row[0]).normalized() for row in rows]
        normals.extend(normals[i] for i in underarm)

    try:
        for sample, frame in enumerate(frames):
            scene.frame_set(floor(frame), subframe=float(frame-floor(frame)))
            graph = bpy.context.evaluated_depsgraph_get()
            parent = rig.evaluated_get(graph)
            chest = parent.pose.bones['thoracic']
            space = chest.bone.matrix_local @ chest.matrix.inverted() @ parent.matrix_world.inverted()
            ev = body.evaluated_get(graph)
            points = _transform(_points(ev.data), space @ ev.matrix_world)
            if len(points) != len(body.data.vertices):
                raise ValueError('Fit winter accessories before changing the garment topology')
            # Sleeves cover the shoulder. Below it the strap threads between the sleeve and ribs.
            high = arms[points[arms, 2].max(1) > neck-.12]
            tree = BVHTree.FromPolygons(points.tolist(), np.vstack((trunk, high)).tolist(), all_triangles=True)
            for name, direction in (('bag', side), ('tails', -1)):
                if name in cloth:
                    pose = space @ wear[name].evaluated_get(graph).matrix_world
                    local = _transform(cloth[name], pose)
                    shift[name] = max(shift[name], _lift(tree, local, Vector((0., direction, 0.)), .005))
            if 'scarf' in cloth:
                bands = cloth['scarf'].reshape(2, 48, 16, 3) + (0., 0., neck)
                # A narrow lapel can enter between two clear wool sections.
                mids = .5*(bands + np.roll(bands, -1, axis=1))
                for i in range(collar.shape[1]):
                    probes = np.vstack((bands[:, i], mids[:, i], mids[:, i-1]))
                    collar[sample, i] = _lift(tree, probes.reshape(-1, 3), up, .005)
                collar[sample] = _smooth(collar[sample], True)
            if 'strap' in cloth:
                sleeve = BVHTree.FromPolygons(points.tolist(), arms.tolist(), all_triangles=True)
                for i, (row, normal) in enumerate(zip(rows, normals)):
                    if i in (0, len(rows)-1):
                        continue
                    # Include the long edges between rows as well as both faces of the strip.
                    probes = np.vstack((row, .5*(row+rows[i-1]), .5*(row+rows[i+1])))
                    moves[sample, i] = _lift(tree, probes, normal, .004)
                moves[sample, 1:len(rows)-1] = _smooth(moves[sample, :len(rows)])[1:-1]
                # The two edges follow different slopes in a tightly fitted sleeve.
                for j, i in enumerate(underarm):
                    moves[sample, i] = _underarm(tree, sleeve, rows[i, [0, 3]])
                    moves[sample, len(rows)+j] = _underarm(tree, sleeve, rows[i, [1, 2]])
    finally:
        scene.frame_set(saved[0], subframe=saved[1])

    if 'scarf' in cloth:
        _relax(collar, frames)
        cloth['scarf'].reshape(2, 48, 16, 3)[:, :, :, 2] += collar.min(0)[None, :, None]
        if 'tails' in cloth:
            wear['tails'].location.y -= shift['tails']
    if 'strap' in cloth:
        _relax(moves[:, :underarm[0]], frames)
        wear['bag'].location.y += side*shift['bag']
        # A coordinate-wise minimum over moving sections can sink into the
        # unposed coat. Fit the rest mesh separately and key signed corrections.
        base = moves.min(0)
        if len(frames) > 1:
            bind = _points(body.data).tolist()
            jacket = BVHTree.FromPolygons(bind, trunk.tolist(), all_triangles=True)
            sleeve = BVHTree.FromPolygons(bind, arms.tolist(), all_triangles=True)
            for j, i in enumerate(underarm):
                base[i] = _underarm(jacket, sleeve, rows[i, [0, 3]])
                base[len(rows)+j] = _underarm(jacket, sleeve, rows[i, [1, 2]])
        offset = base[:, None]*np.array(normals)
        ends = np.minimum(np.arange(len(rows)), np.arange(len(rows))[::-1])
        offset[:len(rows), 1] += side*shift['bag']*np.maximum(0., 1.-ends/5)
        row_ids = np.arange(len(rows)).repeat(4).reshape(-1, 4)
        row_ids[underarm, 1:3] = np.arange(len(rows), len(moves[0]))[:, None]
        strap_ids = np.r_[row_ids.ravel(), np.repeat([27, 29], 20)]
        cloth['strap'] += offset[strap_ids]
    for key in cloth:
        obj = wear[key]
        obj['ne_winter_layer'] = key
        if key in ('scarf', 'strap'):
            obj.data.vertices.foreach_set('co', cloth[key].ravel())
            obj.data.update()
    if 'strap' in cloth:
        _follow(wear['strap'], frames, moves-base, normals, strap_ids)
    if 'scarf' in cloth:
        ids = np.tile(np.arange(48).repeat(16), 2)
        _follow(wear['scarf'], frames, collar-collar.min(0), [up]*48, ids)
