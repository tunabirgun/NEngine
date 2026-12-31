# SPDX-License-Identifier: GPL-3.0-or-later
"""Bake solver, JavaScript or existing NEngine armature motion onto a GNM mannequin."""
from contextlib import contextmanager
from pathlib import Path

import bpy
from mathutils import Matrix
import numpy as np

from ..solver.gnm import GNMBody, REQUIRED, motion_frames
from .rig import C, CONVERT, material, object_in, write_keys
from .outfit import OUTFITS, cut_allowances, dress_body
from .gnm_shoes import add_shoes, SHOE_ITEMS
from .headwear import add_headwear, validate_headwear
from .body_bags import BAG_ITEMS, add_body_bag
from .wardrobe import floor_contact

HEAD_SCALE = .90


def _rig(model, collection):
    rig = object_in(collection, 'GNM Body', bpy.data.armatures.new('GNM Body'))
    rig.data.display_type = 'STICK'
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    try:
        bones = rig.data.edit_bones
        points = model.origins @ C.T
        for i, name in enumerate(model.names):
            bone = bones.new(name)
            bone.head = points[i]
            children = np.flatnonzero(model.parents[:64] == i)
            if len(children):
                bone.tail = points[children[0]]
            elif i >= 64:
                base = int(model.control[i])
                direction = C@model.axes[base]
                f = next(t for k, _, _, t in model.twists if k == i)
                bone.head = points[i]+direction*(0.10*f)
                bone.tail = np.array(bone.head)+direction*0.02
                bone.hide = True
            else:
                bone.tail = points[i]+(0, 0, 0.015)
            if i:
                bone.parent = bones[model.names[model.parents[i]]]
    finally:
        bpy.ops.object.mode_set(mode='OBJECT')
    return rig


def _skin(model, rig, collection):
    mesh = bpy.data.meshes.new('GNM Body')
    obj = object_in(collection, 'Motion Study', mesh)
    obj['ne_gnm_body'] = True
    obj['ne_layer'] = 'body'
    mesh.from_pydata(model.vertices@C.T, [], model.faces)
    mesh.uv_layers.new(name='UVMap').data.foreach_set('uv', model.uvs.ravel())
    mesh.shade_smooth()
    mesh.materials.append(material('Warm clay', (0.53, 0.30, 0.18), 0.73))
    for name, weights in zip(model.names, model.weights):
        group = obj.vertex_groups.new(name=name)
        for index in np.flatnonzero(weights > 0):
            group.add([int(index)], float(weights[index]), 'REPLACE')
    obj.parent = rig
    obj.modifiers.new('GNM Body', 'ARMATURE').object = rig
    _plain_head(model, rig, collection, mesh.materials[0])
    return obj


def _plain_head(model, rig, collection, look):
    """Use the same smooth oval as createFigure, without any face geometry."""
    import bmesh
    from ..engine.characters.figures import RIG

    mesh = bpy.data.meshes.new('Skull')
    bm = bmesh.new()
    try:
        centre = C@model.centre
        axes = HEAD_SCALE*np.array((.1, .11, RIG.headR))
        bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=16, radius=1)
        for v in bm.verts:
            v.co = centre+axes*np.array(v.co)
        bm.to_mesh(mesh)
    finally:
        bm.free()
    mesh.shade_smooth()
    mesh.materials.append(look)
    head = object_in(collection, 'Plain Head', mesh)
    head['ne_layer'] = 'head'
    head.vertex_groups.new(name='head').add(list(range(len(mesh.vertices))), 1., 'REPLACE')
    head.parent = rig
    head.modifiers.new('Head', 'ARMATURE').object = rig


def _sample_rig(rig, scene, first, last):
    """Invert NEngine's bind offsets, including bone roll and object movement."""
    rest = rig.data.get('ne_rest')
    if not rest or any(n not in rest or n not in rig.pose.bones for n in REQUIRED):
        raise ValueError('Select a native NEngine armature with stored rest frames')
    names = [n for n in rest if n in REQUIRED or n.startswith(('handL_', 'handR_'))]
    bind = {n: rig.data.bones[n].matrix_local.inverted() @ CONVERT @ Matrix(np.reshape(rest[n], (4, 4)))
            for n in names}
    old = scene.frame_current, scene.frame_subframe
    samples = []
    try:
        for t in range(first, last+1):
            scene.frame_set(t)
            if not samples:
                origin = rig.matrix_world.copy()
            world = CONVERT.inverted()@origin.inverted()@rig.matrix_world
            samples.append({n: np.array(world@rig.pose.bones[n].matrix@bind[n]) for n in names})
    finally:
        scene.frame_set(old[0], subframe=old[1])
    return origin, samples


def _animate(rig, model, poses, times):
    bones = rig.data.bones
    offsets, local = {}, {}
    for name, pos in zip(model.names, model.origins):
        bone = bones[name]
        offsets[name] = Matrix.Translation(-pos)@CONVERT.inverted()@bone.matrix_local
        local[name] = bone.matrix_local.inverted()
        if bone.parent:
            local[name] = local[name]@bone.parent.matrix_local
    channels = {n: np.empty((len(times), 7), 'f') for n in model.names}
    for i, pose in enumerate(poses):
        inv = {}
        for name in model.names:
            world = CONVERT@Matrix(pose[name])@offsets[name]
            inv[name] = world.inverted()
            parent = bones[name].parent
            delta = local[name]@(inv[parent.name]@world if parent else world)
            channels[name][i] = (*delta.translation, *delta.to_quaternion())
    return write_keys(rig, 'Body Motion', times-1, channels, set())


def _load_box(rig, collection, half, matrices, times):
    from ..options.models import _BOX_FACES, _UNIT_BOX
    from .take import _place

    mesh = bpy.data.meshes.new('Load')
    mesh.from_pydata((_UNIT_BOX-(0, 0, .5)) * (2*half[[0, 2, 1]]), [], _BOX_FACES)
    mesh.materials.append(material('Ochre', (.44, .21, .06), .75))
    obj = object_in(collection, 'Load', mesh)
    obj.parent = rig
    bevel = obj.modifiers.new('Rounded edges', 'BEVEL')
    bevel.width, bevel.segments = .003, 3
    values = []
    for m in matrices:
        pos, rot, size = (CONVERT@Matrix(m)@CONVERT.inverted()).decompose()
        values.append((*pos, *rot, *size))
    _place(obj, values, times)


@contextmanager
def _new_actors():
    """Discard only this bake's own unfinished rigs when fitting fails."""
    layer = bpy.context.view_layer
    active = layer.objects.active
    previous = set(bpy.data.all_ids)
    rigs = []
    try:
        yield rigs
    except Exception:
        for rig in reversed(rigs):
            objects = [o for o in (*rig.children_recursive, rig) if o not in previous]
            data = {o.data for o in objects if o.data}
            extras = {m for obj in objects for m in getattr(obj.data, 'materials', ()) if m}
            extras.update(o.animation_data.action for o in objects if o.animation_data and o.animation_data.action)
            extras.update(mod.node_group for o in objects for mod in o.modifiers if mod.type == 'NODES' and mod.node_group)
            bpy.data.batch_remove(ids=objects)
            for blocks in (data, extras):
                unused = [b for b in blocks if b not in previous and b.users == 0]
                if unused:
                    bpy.data.batch_remove(ids=unused)
        layer.objects.active = active
        raise


def bake_gnm_body(path, motion, *, start=None, first=None, last=None, collection=None, location=None,
                  height=None, chest=1., waist=1., hips=1., reach=1., outfit='knit',
                  shoes='derby', hair='crop', face=None, glasses=False, hat=None,
                  hair_color='#3A2D25', seed=3, stabilize_feet=False, bag=None, cloth=False,
                  flat_floor=False, free_wrists=True):
    """Create a separate, editable GNM Body rig. Source times are converted to scene frames."""
    context = bpy.context
    scene = context.scene
    if context.mode != 'OBJECT':
        raise ValueError('Return to Object Mode before baking a body')
    if height is not None and not 1.40 <= height <= 2.15:
        raise ValueError('Choose a reference height from 1.40 to 2.15 metres')
    if outfit is not None and outfit not in OUTFITS or shoes and shoes not in {i[0] for i in SHOE_ITEMS}:
        raise ValueError('Unknown outfit or shoes')
    validate_headwear(hair, face, glasses, hat)
    if bag is not None and bag not in {i[0] for i in BAG_ITEMS}:
        raise ValueError('Unknown bag')
    rate = scene.render.fps / scene.render.fps_base
    origin = Matrix.Identity(4)
    cargo = []
    if isinstance(motion, dict):
        fps, samples = motion_frames(motion)
        ticks = np.arange(len(samples))
    elif isinstance(motion, bpy.types.Object) and motion.type == 'ARMATURE':
        first = scene.frame_start if first is None else first
        last = scene.frame_end if last is None else last
        if not isinstance(first, int) or not isinstance(last, int) or last < first:
            raise ValueError('Expected an inclusive range of scene frames')
        origin, samples = _sample_rig(motion, scene, first, last)
        fps, ticks = rate, np.arange(len(samples))
        if start is None:
            start = first
    elif callable(getattr(motion, 'joints', None)) and hasattr(motion, 's'):
        fps, end = rate, getattr(motion, 'end', (scene.frame_end-scene.frame_start)/rate)
        ticks = np.append(np.arange(0, end*fps), end*fps)
        samples = [motion.joints(t/fps) for t in ticks]
        height = 1.72*motion.s if height is None else height
    elif callable(getattr(motion, 'pose', None)):
        fps = motion.fps
        if not np.isfinite(fps) or fps <= 0 or not np.isfinite(motion.end) or motion.end < 0:
            raise ValueError('Invalid motion timing')
        ticks = np.append(np.arange(0, motion.end), motion.end)
        samples = []
        for tick in ticks:
            sample = motion.pose(float(tick))
            samples.append(sample.all_joints())
            if sample.carry is not None and hasattr(motion, 'half'):
                cargo.append(sample.carry)
    else:
        raise ValueError('Expected a pose plan, NEngine armature or sampleBodyMotion clip')
    if location is not None:
        origin.translation = location
    times = (scene.frame_start if start is None else start) + ticks*(rate/fps)
    if not np.isfinite(times).all() or not np.isfinite(np.array(origin)).all():
        raise ValueError('Invalid start or placement')
    if outfit and free_wrists:
        from ..solver.cmu import CMUMotion, clear_free_wrists
        if isinstance(motion, CMUMotion):
            for joints in samples:
                clear_free_wrists(joints)
    if stabilize_feet and flat_floor:
        from ..solver.footplant import stabilize_contacts
        stabilize_contacts(samples, fps, flat_floor=flat_floor)
    model = GNMBody(Path(bpy.path.abspath(str(path))), samples[0], chest=chest, waist=waist, hips=hips, reach=reach)
    # Stream retargeted poses into the channel buffers. A long take has thousands
    # of frames, each with 88 independent world matrices.
    poses = model.poses(samples, lock_grip=bool(cargo), sleeves=bool(outfit))
    collection = collection or context.collection
    with _new_actors() as built:
        rig = _rig(model, collection)
        built.append(rig)
        _animate(rig, model, poses, times)
        if outfit:
            cuffs, lift = cut_allowances(samples)
        del samples
        rig.matrix_world = origin
        if height is not None:
            rig.scale = (height/1.72,)*3
        body = _skin(model, rig, collection)
        if outfit:
            dress_body(model, rig, body, collection, outfit, shoes,
                       (times[0], times[-1]) if cloth else None, cuffs=cuffs, lift=lift)
        if shoes:
            parts = add_shoes(model, rig, collection, shoes)
            if flat_floor:
                floor_contact(parts)
        if hair != 'none' or face or glasses or hat:
            parts = add_headwear(rig, collection, model.centre, HEAD_SCALE, hair=hair, face=face,
                                 glasses=glasses, hat=hat, color=hair_color, seed=seed)
            for part in parts:
                part['ne_layer'] = 'hat' if '.hat' in part.name else 'hair' if '.hair' in part.name else 'glasses'
        if cargo:
            _load_box(rig, collection, motion.half, cargo, times)
        if bag and bag != 'none':
            add_body_bag(rig, model, collection, bag, times)
        context.view_layer.update()
        return rig
