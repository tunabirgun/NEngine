# SPDX-License-Identifier: GPL-3.0-or-later
"""The translated engine's own figure as one object with bones: body, hands with fingers, hair and clothes.

The engine calculates cloth and skin anew for every pose. Here bones carry each point as far as they can, with
weights fitted to poses of the engine, and shape keys do the rest. Both play without the add-on.
"""
import re
from uuid import uuid4

import bpy
from bpy_extras.anim_utils import action_ensure_channelbag_for_slot
import numpy as np

from .. import own
from ..engine.js import Obj, undefined
from .rig import C, frames, material, object_in, skeleton
from .translated import FINGERS, bound, joints, perform, rest_pose, size

NEAR = 0.001  # m between a point in Blender and in the engine that the shape keys may leave
STIFF = 1e-5  # m by which a part may move against its bone and still count as rigid
# Bones that may carry a point together. Only neighbours: bones turned half a circle against each other blend badly.
CHAINS = {'sleeve': (('thoracic', 'upper'), ('upper', 'forearm')),
          'trouser': (('hips', 'thigh'), ('thigh', 'shin'), ('shin', 'ankle')),
          'coat': (('hips', 'lumbar', 'thoracic', 'cervical'), ('lumbar', 'hips', 'thigh'), ('thoracic', 'upper'))}


def parts(figure):
    """Visible meshes with the name of the bone that carries them."""
    bones = {id(getattr(figure, n)): n for n in ('root', 'hips', 'lumbar', 'thoracic', 'cervical', 'head')}
    for side, leg, arm in zip('RL', figure.legs, figure.arms):
        bones |= {id(leg.end): 'ankle'+side, id(leg.toePivot): 'toe'+side, id(arm.end): 'wrist'+side, id(arm.rig.root): 'hand'+side}
    found = []

    def add(node):
        if getattr(node, 'isMesh', False):
            at = node.parent
            while id(at) not in bones:
                at = at.parent
            found.append((node, bones[id(at)]))

    figure.root.traverseVisible(add)
    return found


def shape(figure, meshes):
    """All points in the space of the joints: the engine's axes, on the 1.72 m body."""
    figure.root.updateWorldMatrix(True, True)
    out = []
    for mesh, _ in meshes:
        m = np.array(mesh.matrixWorld.elements).reshape(4, 4).T
        out.append(np.array(mesh.geometry.attributes.position.array, float).reshape(-1, 3) @ m[:3, :3].T + m[:3, 3])
    return np.concatenate(out)/size(figure)


def moves(poses, rest, names):
    """Matrices that carry a point from rest to each pose, one for each of the bones."""
    return np.array([[pose[n] for n in names] for pose in poses]) @ np.linalg.inv([rest[n] for n in names])


def simplex(w):
    """The nearest weights that are not negative and add up to 1."""
    order = -np.sort(-w, axis=1)
    level = (np.cumsum(order, axis=1)-1)/np.arange(1, w.shape[1]+1)
    last = (order > level).sum(axis=1)-1
    return np.maximum(w-level[np.arange(len(w)), last][:, None], 0)


def weights(rest, target, move, most=4):
    """Weights of the bones that bring `rest` closest to `target` in all samples, and what remains.

    At most four bones a point.
    """
    gap = np.einsum('sbij,pj->psbi', move[..., :3, :3], rest) + move[..., :3, 3] - target.swapaxes(0, 1)[:, :, None]
    cost = np.einsum('psbi,psci->pbc', gap, gap)  # the weights add up to 1, so |sum w gap| is the distance
    step = 1/np.maximum(np.linalg.norm(cost, axis=(1, 2)), 1e-12)[:, None]

    def solve(w, free):
        ahead, t = w, 1
        for _ in range(400):  # projected gradient with momentum
            new = simplex(np.where(free, ahead-step*np.einsum('pbc,pc->pb', cost, ahead), -1e9))
            t, before = (1+(1+4*t*t)**0.5)/2, t
            ahead, w = new+(before-1)/t*(new-w), new
        return w

    w = solve(np.full(rest.shape[:1]+move.shape[1:2], 1/move.shape[1]), True)
    if w.shape[1] > most:
        free = w >= np.partition(w, -most, axis=1)[:, -most, None]
        w = solve(simplex(np.where(free, w, -1e9)), free)
    return w, np.einsum('pb,pbc,pc->p', w, cost, w)


def product(a, b):
    """Quaternions a·b, as w, x, y, z."""
    (aw, ax, ay, az), (bw, bx, by, bz) = np.moveaxis(a, -1, 0), np.moveaxis(b, -1, 0)
    return np.stack([aw*bw-ax*bx-ay*by-az*bz, aw*bx+ax*bw+ay*bz-az*by, aw*by-ax*bz+ay*bw+az*bx, aw*bz+ax*by-ay*bx+az*bw], -1)


def quaternions(r):
    """Quaternions of rotation matrices, from the largest of their four parts."""
    x, y, z = r[..., 0, 0], r[..., 1, 1], r[..., 2, 2]
    a, b, c = r[..., 2, 1]-r[..., 1, 2], r[..., 0, 2]-r[..., 2, 0], r[..., 1, 0]-r[..., 0, 1]
    d, e, f = r[..., 1, 0]+r[..., 0, 1], r[..., 0, 2]+r[..., 2, 0], r[..., 2, 1]+r[..., 1, 2]
    table = np.stack([1+x+y+z, a, b, c, a, 1+x-y-z, d, e, b, d, 1-x+y-z, f, c, e, f, 1-x-y+z], -1).reshape(*x.shape, 4, 4)
    best = np.diagonal(table, axis1=-2, axis2=-1).argmax(axis=-1)
    q = np.take_along_axis(table, best[..., None, None], -2)[..., 0, :]
    return q/np.linalg.norm(q, axis=-1, keepdims=True)


def blend(move, w):
    """Rotation and shift of every point in every sample, as the armature with Preserve Volume blends its bones."""
    turn = quaternions(move[..., :3, :3])
    shift = product(np.concatenate([np.zeros((*move.shape[:2], 1)), move[..., :3, 3]], -1), turn)/2
    q, d = np.zeros((2, len(move), len(w), 4))
    for b, share in enumerate(w.T[..., None]):  # bone after bone, each turned the way of the sum so far
        way = np.where(np.einsum('spi,si->sp', q, turn[:, b]) < 0, -1, 1)[..., None]*share
        q += way*turn[:, b, None]
        d += way*shift[:, b, None]
    n = np.linalg.norm(q, axis=-1, keepdims=True)
    q, d = q/n, d/n
    a, x, y, z = np.moveaxis(q, -1, 0)
    r = np.stack([1-2*(y*y+z*z), 2*(x*y-a*z), 2*(x*z+a*y), 2*(x*y+a*z), 1-2*(x*x+z*z), 2*(y*z-a*x),
                  2*(x*z-a*y), 2*(y*z+a*x), 1-2*(x*x+y*y)], -1).reshape(*a.shape, 3, 3)
    return r, 2*product(d, q*(1, -1, -1, -1))[..., 1:]


def fewest(rest, limit=NEAR, rounds=6):
    """Few shapes, and their share in each sample, that rebuild `rest` (samples, numbers) with every point within `limit`.

    Principal components of the samples. Points that stay behind count more in the next round.
    """
    count, best = np.ones(rest.shape[1]//3), None

    def left(u, k):
        return np.linalg.norm((rest-u[:, :k] @ (u[:, :k].T @ rest)).reshape(len(rest), -1, 3), axis=2).max(axis=0)

    for _ in range(rounds):
        own = rest*np.repeat(count, 3)
        u = np.linalg.eigh(own @ own.T)[1][:, ::-1]
        low, high = 0, len(rest)
        while low < high:
            k = (low+high)//2
            low, high = (low, k) if left(u, k).max() <= limit else (k+1, high)
        if best is None or low < best[1]:
            best = u, low
        count *= 1+left(u, best[1]*3//4)/limit
        count /= count.mean()
    u, k = best
    shapes = u[:, :k].T @ rest
    most = np.maximum(np.abs(u[:, :k]).max(axis=0), 1e-12)  # each share between -1 and 1
    return shapes*most[:, None], u[:, :k]/most


def paint(mesh, look):
    """A Blender material with the colour, the image and the colours of the points that the engine gives."""
    coloured = mesh.geometry.attributes.color is not undefined
    mat = material(look.name or mesh.name, look.color.toArray(), float(look.roughness))
    nodes, link = mat.node_tree.nodes, mat.node_tree.links.new
    sources = []
    if look.map:
        data, wide, high = (getattr(look.map.image, n) for n in ('data', 'width', 'height'))
        image = bpy.data.images.new(mat.name, int(wide), int(high))
        image.pixels.foreach_set(np.asarray(data, 'f')/255)
        image.pack()
        picture = nodes.new('ShaderNodeTexImage')
        picture.image = image
        sources.append(picture.outputs['Color'])
    if coloured:
        points = nodes.new('ShaderNodeVertexColor')
        points.layer_name = 'Color'
        sources.append(points.outputs['Color'])
    shader = nodes['Principled BSDF'].inputs['Base Color']
    colour = nodes.new('ShaderNodeRGB').outputs[0] if sources else None
    if sources:
        colour.default_value = shader.default_value
    for source in sources:
        mix = nodes.new('ShaderNodeMix')
        mix.data_type, mix.blend_type, mix.inputs['Factor'].default_value = 'RGBA', 'MULTIPLY', 1
        link(colour, mix.inputs[6])
        link(source, mix.inputs[7])
        colour = mix.outputs[2]
    if sources:
        link(colour, shader)
    return mat


def bones(figure, collection, rest):
    """The add-on's armature in the figure's own rest pose, with a bone for each part of a finger."""
    rig = skeleton(bpy.context, collection, rest)
    hands = [n for n in rest if n.split('_')[-1] in FINGERS]
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    for name in hands:
        bone = rig.data.edit_bones.new(name)
        bone.head = C @ rest[name][:3, 3]
        following = name[:-1]+str(int(name[-1])+1)
        bone.tail = C @ (rest[following][:3, 3] if following in rest else (rest[name] @ (0, 0, 0.022, 1))[:3])
        bone.parent = rig.data.edit_bones[name.split('_')[0] if name[-1] == '1' else name[:-1]+str(int(name[-1])-1)]
    bpy.ops.object.mode_set(mode='OBJECT')
    for name in hands:
        rig.data['ne_rest'][name] = rest[name].ravel().tolist()
    return rig


def part_label(mesh, bone):
    """Keep nested names such as R.skin and label legacy anonymous wrist meshes."""
    label = (mesh.name or '').split('.', 1)[-1]
    return label or ('cuff'+bone[-1] if bone in ('wristR', 'wristL') else bone)


def body(collection, rig, meshes, points):
    """One mesh of all parts at rest, with images, colours and the engine's own normals."""
    data = bpy.data.meshes.new('Figure')
    obj = object_in(collection, 'Figure', data)
    faces, uvs, colours, normals, slots, looks, kept, at = [], [], [], [], [], {}, {}, 0
    for mesh, bone in meshes:
        g = mesh.geometry.attributes
        n = g.position.count
        index = np.array(mesh.geometry.index.array if mesh.geometry.index else range(n), int).reshape(-1, 3)
        faces.append(index+at)
        repeat = mesh.material.map.repeat.toArray() if mesh.material.map else (1, 1)
        uvs.append(np.array(g.uv.array, float).reshape(-1, 2)*repeat if g.uv is not undefined else np.zeros((n, 2)))
        colours.append(np.array(g.color.array, float).reshape(n, -1)[:, :3] if g.color is not undefined else np.ones((n, 3)))
        turn = np.array(mesh.matrixWorld.elements).reshape(4, 4).T[:3, :3]
        normals.append(np.array(g.normal.array, float).reshape(-1, 3) @ np.linalg.inv(turn))
        if id(mesh.material) not in looks:
            looks[id(mesh.material)] = len(looks)
            data.materials.append(paint(mesh, mesh.material))
        slots += [looks[id(mesh.material)]]*len(index)
        base = name = part_label(mesh, bone)
        suffix = 1
        while name in kept:
            suffix += 1
            name = f'{base}.{suffix}'
        kept[name] = at, n
        at += n
    data['ne_parts'] = kept  # first point and number of points of every part
    faces, normals = np.concatenate(faces), np.concatenate(normals) @ C.T
    data.from_pydata(points @ C.T, [], faces)
    data.polygons.foreach_set('material_index', slots)
    data.uv_layers.new(name='UVMap').data.foreach_set('uv', np.concatenate(uvs)[faces].astype('f').ravel())
    rgba = np.column_stack((np.concatenate(colours), np.ones(at)))
    data.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT').data.foreach_set('color', rgba.astype('f').ravel())
    data.shade_smooth()
    data.normals_split_custom_set_from_vertices(normals/np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-9))
    armature = obj.modifiers.new('Figure', 'ARMATURE')
    armature.object, armature.use_deform_preserve_volume = rig, True
    obj.parent, obj['ne_body'] = rig, True
    return obj


def carry(part, bone, rest):
    """Groups of bones that may carry a point of a part that is not rigid. Each point takes the group that fits best."""
    if bone.startswith('hand'):
        return [[bone, *(n for n in rest if n.startswith(bone+'_'))]]
    if bone == 'head':
        return [['head', 'cervical', 'thoracic']]
    chains = CHAINS.get(part.split('.')[-1], CHAINS['coat'])
    return [[n if n in rest else n+side for n in chain] for chain in chains for side in 'RL'
            if side == 'R' or any(n not in rest for n in chain)]


def fit_weights(points, rest, meshes, poses, want):
    """Names of bones, and the weights of every point that bring it closest to `want` in all the poses.

    `meshes` lists name, number of points and bone of every part.
    """
    names, table, at = list(rest), np.zeros((len(points), len(rest))), 0
    for part, n, bone in meshes:
        own_ = slice(at, at+n)

        def fit(group):
            return group, *weights(points[own_], want[:, own_], moves(poses, rest, group))

        fits = [fit([bone if bone != 'root' else 'hips'])]
        if fits[0][2].max() > len(poses)*STIFF**2:
            fits = [fit(group) for group in carry(part, bone, rest)]
        best = np.argmin([left for *_, left in fits], axis=0)
        for k, (group, w, _) in enumerate(fits):
            rows = np.flatnonzero(best == k)
            table[np.ix_(at+rows, [names.index(n) for n in group])] = np.where(w[rows] > 1e-4, w[rows], 0)
        at += n
    used = table.any(axis=0)
    return [n for n, u in zip(names, used) if u], table[:, used]/table.sum(axis=1, keepdims=True)


def unbent(points, w, move, want):
    """What the bones leave of one sample: the way of every point at rest that brings it to `want`."""
    turn, shift = blend(move[None], w)
    return np.einsum('pji,pj->pi', turn[0], want-shift[0]) - points


def fit_shapes(left, known):
    """New shapes, the points they change, and the share of every shape, known ones first, in each sample.

    `left` comes from `unbent`. Shapes of earlier movements are used again; what they leave gets new ones.
    """
    loose = (np.linalg.norm(left, axis=2).max(axis=0) > NEAR/10) | np.any(known, axis=(0, 2))
    left, known = left[:, loose].reshape(len(left), -1), known[:, loose].reshape(len(known), 3*loose.sum()).astype(float)
    # Tiny shapes would get huge shares for a gain nobody sees. Blender cuts a share off at 10.
    calm = (NEAR/10)**2*loose.sum()*np.eye(len(known))
    shares = np.clip(np.linalg.solve(known @ known.T + calm, known @ left.T).T, -10, 10)
    shapes, more = fewest((left-shares @ known).astype(float))
    return shapes.reshape(len(shapes), loose.sum(), 3).astype('f'), loose, np.hstack((shares, more))


def standing(figure):
    """Parts, joints and points of a figure in the pose in which its body is bound."""
    figure.applyPose(figure.restPose(Obj(x=0, y=0, z=0, yaw=0), Obj(posture='standing')))
    meshes = parts(figure)
    return meshes, joints(figure), shape(figure, meshes)


def person(figure, collection):
    """The figure as armature and body in its rest pose, still without weights."""
    meshes, rest, points = standing(figure)
    rig = bones(figure, collection, rest)
    obj = body(collection, rig, meshes, points)
    obj['ne_size'] = size(figure)
    obj.shape_key_add(name='Basis', from_mix=False)
    rig['ne_person'] = uuid4().hex  # its Actions carry the same mark
    rig.scale = (size(figure),)*3
    return rig, obj


def bake_act(act, collection):
    """Bake a dressed actor in memory and return its rig, body and half-frame reference points."""
    figure = act.figure
    rig, obj = person(figure, collection)
    meshes = parts(figure)
    rest = rest_pose(rig)
    points = np.array([v.co for v in obj.data.vertices]) @ C
    times = np.arange(2 * act.end + 1) / 2
    poses = []
    want = np.empty((len(times), *points.shape), dtype='f')
    for k, time in enumerate(times):
        poses.append(act.read(float(time)))
        want[k] = shape(figure, meshes)

    sample = np.linspace(0, len(times) - 1, min(40, len(times))).astype(int)
    listed = [(part_label(mesh, bone), int(mesh.geometry.attributes.position.count), bone) for mesh, bone in meshes]
    names, w = fit_weights(points, rest, listed, [poses[k] for k in sample], want[sample].astype(float))
    add_weights(obj, names, w)
    action = perform(rig, act)
    action['ne_person'] = rig['ne_person']
    left = np.empty_like(want)
    for k, move in enumerate(moves(poses, rest, names)):
        left[k] = unbent(points, w, move, want[k])
    add_cloth(rig, action, times, *fit_shapes(left, left[:0]))
    own.stamp(action)
    return rig, obj, want


def body_of(rig):
    return next((o for o in rig.children if o.get('ne_body')), None)


def cloth(body):
    """Shape keys of the clothes, in the order of the armature's list `cloth`. None stands where one was deleted."""
    keys = body.data.shape_keys
    drivers = keys.animation_data.drivers if keys and keys.animation_data else None
    found = {}
    for key in keys.key_blocks if drivers else ():
        curve = drivers.find(key.path_from_id('value'))
        reads = curve and curve.driver.variables and re.fullmatch(r'\["cloth"\]\[(\d+)\]', curve.driver.variables[0].targets[0].data_path)
        if reads:
            found[int(reads[1])] = key
    return [found.get(i) for i in range(len(body.parent.get('cloth', ())))]


def known(rig):
    """What a background Blender must know of a person to calculate a movement for it."""
    obj = body_of(rig)
    count, first, blocks = len(obj.data.vertices), obj.data.shape_keys.reference_key, cloth(obj)
    co = np.empty((1+len(blocks), 3*count), 'f')
    for key, row in zip([first, *blocks], co):
        (key or first).data.foreach_get('co', row)
    names = [g.name for g in obj.vertex_groups]
    w = np.zeros((count, len(names)))
    for v in obj.data.vertices:
        for g in v.groups:
            w[v.index, g.group] = g.weight
    table = frames(rig)
    rest = rest_pose(rig)
    return dict(points=co[0].reshape(-1, 3) @ C, known=(co[1:]-co[0]).reshape(-1, count, 3) @ C, size=obj['ne_size'],
                names=np.array(names, 'U'), weights=w, bones=np.array(list(table)), parents=np.array([p or '' for p, _ in table.values()]),
                matrices=np.array([m for _, m in table.values()]), rest=np.array([rest[n] for n in table]), engine=np.array(list(bound(rig))))


def add_weights(obj, names, w):
    for name, column in zip(names, w.T):
        group = obj.vertex_groups.new(name=name)
        for i in np.flatnonzero(column):
            group.add((int(i),), float(column[i]), 'REPLACE')


def curve(bag, path, index, times, values):
    """A curve with straight lines between its keys, in place of the one that is there."""
    old = bag.fcurves.find(path, index=index)
    if old:
        bag.fcurves.remove(old)
    points = bag.fcurves.new(path, index=index).keyframe_points
    points.add(len(values))
    points.foreach_set('co', np.column_stack((times[:len(values)], values)).astype('f').ravel())
    linear = bpy.types.Keyframe.bl_rna.properties['interpolation'].enum_items['LINEAR'].value
    points.foreach_set('interpolation', [linear]*len(values))


def quiet_cloth(rig, action, first=0):
    """No shape from number `first` on plays in this Action. Otherwise the cloth of the Action before would stay."""
    bag = action_ensure_channelbag_for_slot(action, action.slots[0])
    for i in range(first, len(rig.get('cloth', ()))):
        curve(bag, '["cloth"]', i, [1], [0])


def add_cloth(rig, action, times, shapes, loose, shares):
    """New shape keys, and in the Action the share of every key at each of the times.

    The shares are the list `cloth` of the armature, so one Action holds everything. Every Action of the person keys all
    of them.
    """
    obj, first = body_of(rig), len(rig.get('cloth', ()))
    base = np.empty(3*len(obj.data.vertices), 'f')
    obj.data.shape_keys.reference_key.data.foreach_get('co', base)
    for i, one in enumerate(shapes, first):
        key = obj.shape_key_add(name=f'Cloth {i+1:02}', from_mix=False)
        place = base.reshape(-1, 3).copy()
        place[loose] += one @ C.T
        key.data.foreach_set('co', place.ravel())
        driver = key.driver_add('value').driver
        driver.type = 'SUM'
        source = driver.variables.new().targets[0]
        source.id, source.data_path = rig, f'["cloth"][{i}]'
    rig['cloth'] = [0.0]*shares.shape[1]
    for key, most in zip(cloth(obj), np.abs(shares).max(axis=0)):
        if key:
            key.slider_min, key.slider_max = min(key.slider_min, -most, -1), max(key.slider_max, most, 1)
    for each in [a for a in bpy.data.actions if a.get('ne_person') == rig['ne_person'] and a.is_editable and a != action]:
        clean = not own.changed(each)
        quiet_cloth(rig, each, first)
        if clean:
            own.stamp(each)
    bag = action_ensure_channelbag_for_slot(action, action.slots[0])
    for i, values in enumerate(shares.T):
        curve(bag, '["cloth"]', i, 1+times, values)
