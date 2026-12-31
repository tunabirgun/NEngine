# SPDX-License-Identifier: GPL-3.0-or-later
"""Bind the engine's rigid parts to a single editable armature and Action."""
from functools import lru_cache
import json
from pathlib import Path

import bpy
from bpy_extras.anim_utils import action_ensure_channelbag_for_slot
from mathutils import Matrix
import numpy as np

from .. import own
from ..checks import audit
from ..checks.geometry import project_points, world_points

C = np.array(((1, 0, 0), (0, 0, -1), (0, 1, 0)))
CONVERT = Matrix(C.tolist()).to_4x4()


def object_in(collection, name, data):
    obj = bpy.data.objects.new(name, data)
    collection.objects.link(obj)
    return obj


def material(name, rgb, roughness):
    mat = bpy.data.materials.new(name)
    mat['ne_surface'] = name.lower()
    mat.diffuse_color = (*rgb, 1)
    mat.roughness = roughness
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = mat.diffuse_color
    bsdf.inputs["Roughness"].default_value = roughness
    return mat


def skeleton(context, collection, rest):
    parents = dict(root=None, hips='root', lumbar='hips', thoracic='lumbar',
                   cervical='thoracic', head='cervical')
    ends = dict(lumbar='thoracic', thoracic='cervical', cervical='head')
    for s in 'RL':
        for chain in (('hips', 'thigh', 'shin', 'ankle', 'toe'),
                      ('thoracic', 'upper', 'forearm', 'wrist', 'hand')):
            base, *names = chain
            names = [n+s for n in names]
            parents.update(zip(names, [base]+names[:-1]))
            ends.update(zip(names[:3], names[1:]))
        for cap, bone in [('hip', 'thigh'), ('knee', 'shin'), ('shoulder', 'upper'), ('elbow', 'forearm')]:
            parents[cap+s] = bone+s
    rig = object_in(collection, "Person", bpy.data.armatures.new("Person"))
    rig.data.display_type = 'STICK'
    context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    try:
        bones = rig.data.edit_bones
        for name, parent in parents.items():
            bone = bones.new(name)
            head = C @ rest[name][:3, 3]
            tail = C @ rest[ends[name]][:3, 3] if name in ends else head
            if np.linalg.norm(tail-head) < 1e-5:
                delta = (0, -0.08, 0) if name.startswith(('hand', 'toe', 'wrist')) else (0, 0, 0.06)
                tail = head + delta
            bone.head, bone.tail = head, tail
            if parent:
                bone.parent = bones[parent]
    finally:
        bpy.ops.object.mode_set(mode='OBJECT')
    # The frames this body is bound to. A later change of the gait must not move it.
    rig.data['ne_rest'] = {name: rest[name].ravel().tolist() for name in parents}
    return rig


@lru_cache(maxsize=1)
def _body_template(path, modified, size):
    """Cache only read-only source arrays, keyed like the template in solver.gnm."""
    parts = []
    for part in json.loads(path.read_text())["parts"]:
        local = np.asarray(part["vertices"])
        tri = np.asarray(part["triangles"] or range(len(local)))
        uv = np.asarray(part['uv'], 'f').reshape(-1, 2)[tri] if part['uv'] else np.zeros((len(tri), 2), 'f')
        for array in (local, tri, uv):
            array.setflags(write=False)
        parts.append((part["bone"], local, tri.reshape(-1, 3), uv, (*part["color"], part["roughness"])))
    return tuple(parts)


def skin(collection, rig, pose):
    path = Path(__file__).parents[1] / "library" / "body.json"
    stat = path.stat()
    parts = _body_template(path, stat.st_mtime_ns, stat.st_size)
    mesh = bpy.data.meshes.new("Person")
    obj = object_in(collection, "Body", mesh)
    vertices, faces, uvs, slots = [], [], [], []
    groups, materials = {}, {}
    for bone, local, triangles, uv, key in parts:
        start = len(vertices)
        vertices.extend(project_points(world_points(local, pose.joints[bone]), C.T))
        groups.setdefault(bone, []).extend(range(start, len(vertices)))
        faces.extend((triangles + start).tolist())
        uvs.append(uv)
        if key not in materials:
            materials[key] = len(materials)
            mesh.materials.append(own.stamp(material(bone, key[:3], key[3])))
        slots.extend([materials[key]]*len(triangles))

    # Loose sole vertices are deformed by the very same ankle and toe groups as the shoes.
    for side, points in zip("RL", pose.feet):
        for bone, point in zip(("ankle", "ankle", "toe"), points):
            groups[bone+side].append(len(vertices))
            vertices.append(C @ point)
    mesh.from_pydata(vertices, [], faces)
    mesh.polygons.foreach_set("material_index", slots)
    mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", np.concatenate(uvs).ravel())
    mesh.shade_smooth()
    mesh.update()
    bounds = {}
    points = np.asarray(vertices)
    for bone, indices in groups.items():
        rest = np.array(rig.data.bones[bone].matrix_local)
        local = project_points(points[indices]-rest[:3, 3], rest[:3, :3])
        bounds[bone] = tuple(np.abs(local).max(axis=0))
        obj.vertex_groups.new(name=bone).add(indices, 1, 'REPLACE')
    obj.modifiers.new(name="Walker", type='ARMATURE').object = rig
    obj.parent = rig
    return own.stamp(obj), bounds


def frames(rig):
    """Parent and rest matrix of every bone, parents first."""
    return {b.name: (b.parent.name if b.parent else None, b.matrix_local.copy()) for b in rig.data.bones}


def sample_keys(bones, plan, bind, bounds, first=0, last=None):
    """Keys of all bones between two frames of a plan: times, seven channels for each bone, and the times of jumps.

    `bones` comes from `frames`, `bounds` tells how far each bone's points reach from it. Needs no scene.
    """
    # Map the engine's local axes onto each Blender rest bone, including its roll.
    axes = {n: Matrix(bind[n]).inverted() @ CONVERT.inverted() @ m for n, (_, m) in bones.items()}
    local = {n: m.inverted() @ bones[parent][1] if parent else m.inverted() for n, (parent, m) in bones.items()}
    rest = {name: m.inverted() for name, m in local.items()}
    parents = {n: parent for n, (parent, _) in bones.items()}
    last = plan.end if last is None else last

    def sample(t):
        pose = plan.pose(t)
        world = {n: CONVERT @ Matrix(m) @ axes[n] for n, m in pose.joints.items()}
        channels = {}
        for name, parent in parents.items():
            rel = world[parent].inverted() @ world[name] if parent else world[name]
            loc, rot, _ = (local[name] @ rel).decompose()
            channels[name] = (loc, rot)
        return channels, world

    def needs_key(left, right, target):
        # Compare the interpolated hierarchy with the true midpoint. Bound each
        # part's displacement over its bounding box in rest bone coordinates.
        predicted = {}
        for name, parent in parents.items():
            a, qa = left[name]
            b, qb = right[name]
            basis = Matrix.LocRotScale(a.lerp(b, 0.5), qa.slerp(qb, 0.5), None)
            m = rest[name] @ basis
            if parent:
                m = predicted[parent] @ m
            predicted[name] = m
            delta = m - target[name]
            error = delta.translation.length
            if name in bounds:
                x, y, z = bounds[name]
                error += x*delta.col[0].length + y*delta.col[1].length + z*delta.col[2].length
            if error > 0.00008:
                return True
        return False

    jumps = set()

    def refine(a, left, b, right):
        t = (a+b)/2
        middle, target = sample(t)
        if needs_key(left, right, target):
            if b-a < 0.0005:
                # heelRise switches on when the hip passes the support foot.
                # Bracket a genuine jump instead of interpolating through it.
                if not needs_key(left, left, target):
                    jumps.add(a)
                    yield b, right
                    return
                if np.float32(t+1) in (np.float32(a+1), np.float32(b+1)):
                    raise ValueError(f"Unresolved subframe motion at {t}")
                if not needs_key(right, right, target):
                    jumps.add(a)
                    yield t, middle
                    yield b, right
                    return
            yield from refine(a, left, t, middle)
            yield from refine(t, middle, b, right)
        else:
            yield b, right

    grid = sorted({k/2 for k in range(round(2*first), round(2*last) + 1)} | {t for t in plan.breaks if first < t < last})
    left, _ = sample(grid[0])
    keys = [(grid[0], left)]
    for a, b in zip(grid, grid[1:]):
        right, _ = sample(b)
        keys.extend(refine(a, left, b, right))
        left = right
    values = {name: np.array([(*loc, *rot) for loc, rot in (c[name] for _, c in keys)], np.float32) for name in parents}
    return np.array([t for t, _ in keys]), values, jumps


def join_keys(shares):
    """The keys of neighbouring shares of a plan as one. The frame that two shares have in common counts once."""
    times, values, jumps = zip(*shares)
    keep = [slice(k > 0, None) for k in range(len(shares))]
    return (np.concatenate([t[s] for t, s in zip(times, keep)]),
            {n: np.concatenate([v[n][s] for v, s in zip(values, keep)]) for n in values[0]}, set().union(*jumps))


def write_keys(rig, name, times, values, jumps):
    """A new Action with these keys, in use on the armature."""
    action = bpy.data.actions.new(name)
    slot = action.slots.new(rig.id_type, rig.name)
    bag = action_ensure_channelbag_for_slot(action, slot)
    modes = bpy.types.Keyframe.bl_rna.properties["interpolation"].enum_items
    interpolation = [modes["CONSTANT" if t in jumps else "LINEAR"].value for t in times]
    times = np.asarray(times+1, np.float32)
    for name, data in values.items():
        data = data.copy()
        same = np.where((data[1:, 3:]*data[:-1, 3:]).sum(axis=1) < 0, -1, 1)
        data[1:, 3:] *= np.cumprod(same)[:, None]  # q and -q are the same turn; no key may go the long way round
        for i, channel in enumerate(data.T):
            prop, index = ('location', i) if i < 3 else ('rotation_quaternion', i-3)
            path = rig.pose.bones[name].path_from_id(prop)
            points = bag.fcurves.new(path, index=index, group_name=name).keyframe_points
            # Constant rest offsets otherwise accumulate thousands of float-noise keys.
            count = 1 if np.ptp(channel) < 1e-6 else len(times)
            points.add(count)
            points.foreach_set("co", np.column_stack((times[:count], channel[:count])).ravel())
            points.foreach_set("interpolation", interpolation[:count])
    anim = rig.animation_data_create()
    old, anim.action = anim.action, own.stamp(action)
    anim.action_slot = slot
    own.let_go(old)
    return action


def bake(rig, plan, bind, bounds):
    return write_keys(rig, 'Walk Through Room', *sample_keys(frames(rig), plan, bind, bounds))


def measure(context, rig, body):
    scene = context.scene
    hips, feet = [], []
    try:
        for k in range(2*(scene.frame_end-scene.frame_start) + 1):
            scene.frame_set(scene.frame_start + k//2, subframe=(k%2)/2)
            graph = context.evaluated_depsgraph_get()
            obj = body.evaluated_get(graph)
            v = obj.data.vertices
            feet.append([obj.matrix_world @ v[j].co for j in range(len(v)-6, len(v))])
            arm = rig.evaluated_get(graph)
            hips.append(arm.matrix_world @ arm.pose.bones['hips'].head)
    finally:
        scene.frame_set(scene.frame_start)
    return audit(project_points(hips, C), project_points(np.reshape(feet, (-1, 3)), C).reshape(-1, 2, 3, 3))
