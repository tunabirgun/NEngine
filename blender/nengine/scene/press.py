# SPDX-License-Identifier: GPL-3.0-or-later
"""Flatten a baked body where it rests on something hard, as shape keys that play without the add-on."""
import bpy
from bpy_extras.anim_utils import action_ensure_channelbag_for_slot
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np

from .. import own

PARTS = ('hips', 'lumbar', 'hipR', 'hipL', 'thighR', 'thighL')
AIR = 0.0004  # m between cloth and seat
REACH = 0.06  # m below the surface that still counts as resting on it
SLOPE = 0.6  # flesh rises beside the contact at most this steeply
EXACT = 0.001  # m between a shape and the straight line between its neighbours in time
UP = Vector((0, 0, 1))
HIGH = np.array(UP)


def surface(objects):
    """Points and faces of all objects in the world, with their search tree."""
    graph = bpy.context.evaluated_depsgraph_get()
    points, faces = [], []
    for obj in objects:
        mesh = obj.evaluated_get(graph).data
        n = len(points)
        points += [obj.matrix_world @ v.co for v in mesh.vertices]
        faces += [[n+i for i in p.vertices] for p in mesh.polygons]
    return points, BVHTree.FromPolygons(points, faces)


class Body:
    """The rest shape of the parts that may be pressed, and how the bones move it."""

    def __init__(self, rig, obj):
        self.rig = rig
        names = [g.name for g in obj.vertex_groups]
        weights = {v.index: [(names[g.group], g.weight) for g in v.groups] for v in obj.data.vertices}
        self.index = np.array([i for i, w in weights.items() if w and max(w, key=lambda x: x[1])[0] in PARTS])
        place = {int(i): k for k, i in enumerate(self.index)}
        self.weights = [weights[i] for i in self.index]
        self.main = [max(w, key=lambda x: x[1])[0] for w in self.weights]
        self.rest = np.array([obj.data.vertices[i].co for i in self.index])
        obj.data.calc_loop_triangles()
        self.faces = np.array([[place[i] for i in t.vertices] for t in obj.data.loop_triangles
                               if all(i in place for i in t.vertices)])

    def pose(self, frame):
        """World points and their matrices at a frame."""
        scene = bpy.context.scene
        scene.frame_set(int(frame), subframe=frame % 1)
        rig = self.rig.evaluated_get(bpy.context.evaluated_depsgraph_get())
        bones = {n: np.array(rig.matrix_world @ rig.pose.bones[n].matrix @ rig.data.bones[n].matrix_local.inverted())
                 for n in {n for w in self.weights for n, _ in w}}
        m = np.array([sum(bones[n]*w for n, w in ws)/sum(w for _, w in ws) for ws in self.weights])
        heads = {n: (rig.matrix_world @ rig.pose.bones[n].head, rig.matrix_world.to_3x3() @ rig.pose.bones[n].vector) for n in PARTS}
        side = np.array(rig.matrix_world.to_3x3() @ rig.pose.bones['hips'].x_axis)
        return np.einsum('nij,nj->ni', m[:, :3, :3], self.rest) + m[:, :3, 3], m, heads, side

    def volume(self, points):
        a, b, c = (points[self.faces[:, k]] for k in range(3))
        return np.einsum('ni,ni->', a, np.cross(b, c))/6


def rise(points, faces, corners, tree):
    """Height by which each point must rise so that neither it nor its faces lie below the top of the seat."""
    low = np.zeros(len(points))
    for i, p in enumerate(points):
        hit, normal, _, _ = tree.ray_cast(Vector(p) + REACH*UP, -UP, REACH + AIR)
        if hit and normal.z > 0.3:
            low[i] = hit.z + AIR - p[2]
    if not low.any():
        return low
    flat = np.linalg.norm(points[:, None, :2] - points[None, :, :2], axis=-1)
    for _ in range(4):  # corners of the seat between the points of the body
        low = np.maximum(low, (low - SLOPE*flat).max(axis=1))
        skin = BVHTree.FromPolygons((points + low[:, None]*HIGH).tolist(), faces.tolist())
        more = np.zeros(len(points))
        for q in corners:
            hit, normal, face, _ = skin.ray_cast(q - REACH*UP, UP, REACH + AIR)
            if hit and normal.z < 0:
                more[faces[face]] = np.maximum(more[faces[face]], q.z + AIR - hit.z)
        if more.max() < 1e-5:
            break
        low += more
    return low


def pressed(body, corners, tree, frame):
    """Offsets of the rest shape at a frame. What is pressed up goes sideways, so the volume stays."""
    points, m, heads, side = body.pose(frame)
    low = rise(points, body.faces, corners, tree)
    if not low.any():
        return np.zeros_like(points)
    side[2] = 0
    side /= np.linalg.norm(side)
    along = np.cross(side, HIGH)
    moved = points + low[:, None]*HIGH
    widen = np.zeros(len(points))
    for name in PARTS:
        own = np.flatnonzero([n == name for n in body.main])
        head, vector = (np.array(x) for x in heads[name])
        # Distance to the axis of the bone, to the side only.
        flat = vector - (vector @ side)*side
        step = (points[own]-head) @ flat/(flat @ flat)
        off = (points[own]-head - step[:, None]*vector) @ side
        gap = np.abs((points[own] @ along)[:, None] - (points[own] @ along)[None])
        near = (low[own][None] - SLOPE*gap).max(axis=1)
        floor = moved[own][:, 2].min()
        widen[own] = off*np.maximum(near, 0)*np.clip(1-(moved[own][:, 2]-floor)/0.12, 0, 1)
    full = moved + widen[:, None]*side
    before, after, wide = (body.volume(p) for p in (points, moved, full))
    if abs(wide-after) > 1e-12:
        moved = moved + widen[:, None]*side*(before-after)/(wide-after)
    return np.linalg.solve(m[:, :3, :3], (moved-points)[..., None])[..., 0]


def curves(keys):
    """The channels of these shape keys, in their present Action if there is one."""
    data = keys.animation_data_create()
    if not data.action:
        data.action = bpy.data.actions.new('Pressed')
    elif not data.action.is_editable or data.action.users - data.action.use_fake_user > 1:
        slot = data.action_slot and data.action_slot.identifier
        data.action = data.action.copy()
        data.action_slot = data.action.slots.get(slot) if slot else None
    if not data.action_slot:
        data.action_slot = data.action.slots.new('KEY', keys.name)
    return action_ensure_channelbag_for_slot(data.action, data.action_slot)


def press(rig, obj, seat, first, last):
    """Shape keys and their curves for the frames where the body rests on the objects of `seat`.

    Run again, it replaces its own earlier keys. Other keys and curves, and those edited since, stay.
    """
    body = Body(rig, obj)
    corners, tree = surface(seat)
    frames = np.arange(first, last+1)
    shapes = np.array([pressed(body, corners, tree, f) for f in frames])
    keep = [0]
    while keep[-1] < len(frames)-1:  # the longest straight piece that stays exact
        a = keep[-1]
        for b in range(len(frames)-1, a, -1):
            u = (np.arange(a, b+1)-a)/(b-a)
            line = shapes[a] + u[:, None, None]*(shapes[b]-shapes[a])
            if np.linalg.norm(line-shapes[a:b+1], axis=-1).max() <= EXACT or b == a+1:
                break
        keep.append(b)
    contact, keys = np.abs(shapes[keep]).max() > 1e-6, obj.data.shape_keys
    before = keys['ne_pressed'].to_dict() if keys and keys.get('ne_pressed') else {}
    if not contact and not before:
        return keep
    if obj.data.users - obj.data.use_fake_user > 1:
        obj.data = obj.data.copy()
        keys = obj.data.shape_keys
    for name, made in before.items():
        key, bag = keys.key_blocks.get(name), curves(keys)
        curve = key and bag.fcurves.find(key.path_from_id('value'))
        if curve and own.digest(key, curve) == made:
            bag.fcurves.remove(curve)
            obj.shape_key_remove(key)
    if not contact:
        return keep
    if not obj.data.shape_keys:
        obj.shape_key_add(name='Basis')
    keys = obj.data.shape_keys
    bag, made = curves(keys), {}
    rest = np.array([v.co for v in obj.data.vertices], 'f')
    for n, k in enumerate(keep):
        if not np.abs(shapes[k]).max() > 1e-6:
            continue
        key = obj.shape_key_add(name=f'Pressed {n}', from_mix=False)
        points = rest.copy()
        points[body.index] += shapes[k]
        key.points.foreach_set('co', points.ravel())
        curve = bag.fcurves.new(key.path_from_id('value'))
        around = [keep[i] for i in (n-1, n, n+1) if 0 <= i < len(keep)]
        curve.keyframe_points.add(len(around))
        for point, i in zip(curve.keyframe_points, around):
            point.co = frames[i], i == k
            point.interpolation = 'LINEAR'
        made[key.name] = own.digest(key, curve)
    keys['ne_pressed'] = made
    return keep
