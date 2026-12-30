# SPDX-License-Identifier: GPL-3.0-or-later
"""Fit a two-strap pack to the moving GNM torso."""
from itertools import product
from math import ceil, cos, floor, sin, tau

import bmesh
import bpy
from bpy_extras.anim_utils import action_get_channelbag_for_slot
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
import numpy as np

from .rig import material
from .wear_fit import swept_hit
from .winter_wear import _Sew

BAG_ITEMS = (
    ('none', 'None', 'Leave the shoulders free'),
    ('backpack', 'Backpack', 'Canvas daypack with a zipped outer pocket'),
    ('rucksack', 'Trail rucksack', 'Tall pack with a storm flap and twin fastenings'),
    ('compact', 'Compact pack', 'Short, rounded pack with a single zip'),
)

# Half width, depth, height and canvas colour in the reference body space.
_STYLES = {
    'backpack': (.139, .126, .337, (.054, .104, .155)),
    'rucksack': (.144, .159, .387, (.109, .146, .071)),
    'compact': (.119, .088, .263, (.305, .088, .048)),
}
_BONE = 'spine_3'
_SWING = .047
_GAP = .003       # Least distance to an arm, leg, neck, head, hat or load.
_TRAVEL = .05     # Joint travel between samples, measured from the chest.
_STEPS = 96       # Most samples between two keys.
_LIFT = .06       # Furthest the body may push the harness from its rest fit.
_NARROW = 1., .92, .84
_INWARD = 0., .005, .010, .015
_WEBBING = .014, .010  # Half width of the straps, in order of preference.


def _swing(seconds, positions, axes):
    """Damp the fore-aft and vertical acceleration at the shoulder pivot."""
    angle = np.zeros(len(seconds))
    if len(seconds) < 3:
        return angle
    dt = np.diff(seconds)
    velocity = np.diff(positions, axis=0)/dt[:, None]
    accel = 2*np.diff(velocity, axis=0)/(dt[:-1]+dt[1:])[:, None]
    load = (axes[1:-1]*accel).sum(axis=1)
    # A soft stop keeps the pack outside the spine when the wearer brakes.
    target = _SWING*np.tanh(-load/5)
    for i, step in enumerate(dt, 1):
        angle[i] = angle[i-1]+(target[min(i-1, len(target)-1)]-angle[i-1])*(1-np.exp(-step/.075))
    return angle


def _parts(rig, top, height):
    """Pair each solid layer with its mask of torso vertices, without the neck."""
    parts = []
    for obj in rig.children:
        if obj.get('ne_layer') in ('body', 'top', 'bottom', 'head', 'hair', 'hat') or obj.name.startswith('Load'):
            rest = np.empty(3*len(obj.data.vertices), 'f')
            obj.data.vertices.foreach_get('co', rest)
            rest = rest.reshape(-1, 3)
            torso = (abs(rest[:, 0]) < .20) & (rest[:, 2] > top-height-.14) & (rest[:, 2] < top+.108)
            parts.append((obj, rest, torso & (obj.get('ne_layer') in ('body', 'top', 'bottom'))))
    return parts


def _with_rim(torso, count, faces):
    """Extend the mask to vertices a modifier appends, following the faces that join them."""
    mask = np.zeros(count, bool)
    mask[:len(torso)] = torso
    joined = faces[mask[faces].any(1)]
    mask[joined[joined >= len(torso)]] = True
    return mask


def _support(points, top, height, width, straps, arch):
    """Return the torso's rear, shoulder and chest limits, the last two for each strap position."""
    x, y, z = points.T
    x = abs(x)
    rear = y[(x < width+.016) & (z > top-height-.02) & (z < top+.045)].max(initial=-np.inf)
    shoulder = (z > top-.163) & (z < top+.108)
    chest = abs(z-(top-.136)) < .046
    upper = [(points[shoulder & (abs(x-s) < .020), 1:]@arch).max(0, initial=-np.inf) for s in straps]
    return np.r_[rear, np.ravel(upper), [-y[chest & (x < s+.025)].min(initial=np.inf) for s in straps]]


def _sample_steps(sample, times):
    """Sample every key, then divide each step until no joint travels too far, even along a curve."""
    poses = [sample(frame) for frame in times]
    for a, b, (_, p), (_, q) in zip(times, times[1:], poses, poses[1:]):
        key, spent, steps = a, 0, [(a, p, b, q)]
        while steps:
            a, p, b, q = steps.pop()
            count = ceil(np.linalg.norm(q-p, axis=1).max()/_TRAVEL)
            if count < 2:
                continue
            spent += count-1
            if spent > _STEPS:
                raise ValueError(f'The motion is too fast for a pack after frame {key:g}. Add keys or choose another motion')
            frames = np.linspace(a, b, count+1)
            joints = [p, *(sample(frame)[1] for frame in frames[1:-1]), q]
            steps += zip(frames, joints, frames[1:], joints[1:])
    return poses


def _pair(limbs, frames):
    """Order the limb surfaces in time and join each to the same surface at the next sample."""
    after = dict(zip(sorted(frames), sorted(frames)[1:]))
    found = {(limb[0], limb[1]): limb for limb in limbs}
    return [(limb, found.get((after.get(limb[0]), limb[1]))) for limb in sorted(limbs, key=lambda v: v[0])]


def _scan(rig, times, top, height, width, straps, arch):
    """Sample the torso limits and nearby limbs, with extra samples wherever a joint moves far."""
    scene = bpy.context.scene
    old = scene.frame_current, scene.frame_subframe
    parts = _parts(rig, top, height)
    limits, limbs = [], []

    low, high = (-width-.05, -.45, top-height-.05), (width+.05, .45, top+.15)

    def sample(frame):
        scene.frame_set(floor(frame), subframe=float(frame-floor(frame)))
        chest = rig.pose.bones[_BONE]
        pose = np.array(chest.matrix @ chest.bone.matrix_local.inverted())
        graph = bpy.context.evaluated_depsgraph_get()
        inverse = rig.evaluated_get(graph).matrix_world.inverted()
        limit = np.full(1+len(straps)*(arch.shape[1]+1), -np.inf)
        for obj, _, torso in parts:
            ev = obj.evaluated_get(graph)
            mesh = ev.data
            points = np.empty(3*len(mesh.vertices), 'f')
            mesh.vertices.foreach_get('co', points)
            local = np.array(inverse @ ev.matrix_world)
            points = points.reshape(-1, 3)@local[:3, :3].T+local[:3, 3]
            points = (points-pose[:3, 3])@pose[:3, :3]
            mesh.calc_loop_triangles()
            faces = np.empty(3*len(mesh.loop_triangles), 'i')
            mesh.loop_triangles.foreach_get('vertices', faces)
            faces = faces.reshape(-1, 3)
            torso = _with_rim(torso, len(points), faces)
            limit = np.maximum(limit, _support(points[torso], top, height, width, straps, arch))
            # Test whole triangles, since a carried box may have no vertex near the pack.
            faces = faces[~torso[faces].all(1)]
            corners = points[faces]
            faces = faces[((corners.max(1) > low) & (corners.min(1) < high)).all(1)]
            if len(faces):
                ids, faces = np.unique(faces, return_inverse=True)
                # Keep only nearby triangles at each key. Local indices usually
                # fit in two bytes, even on a much larger source mesh.
                indices = faces.reshape(-1, 3).astype(np.uint16 if len(ids) <= 65536 else np.uint32)
                limbs.append((frame, obj.name, obj.get('ne_layer', 'load'), ids, points[ids], indices))
        limits.append((frame, limit))
        joints = np.array([b.head for b in rig.pose.bones])
        return pose, (joints-pose[:3, 3])@pose[:3, :3]

    try:
        poses = _sample_steps(sample, times)
    finally:
        scene.frame_set(old[0], subframe=old[1])
    rest = np.max([_support(co[torso], top, height, width, straps, arch) for _, co, torso in parts], axis=0)
    return limits, rest, _pair(limbs, [f for f, _ in limits]), np.array([p for p, _ in poses])


def _solid(web):
    bm = bmesh.new()
    try:
        verts = [bm.verts.new(p) for p in web.vertices]
        for face in web.faces:
            bm.faces.new([verts[i] for i in face])
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        return BVHTree.FromBMesh(bm), np.array(web.vertices)
    finally:
        bm.free()


def _inside(tree, point):
    """Count signed crossings along a ray. A lone nearest normal misleads beside a sharp fold."""
    ray, count = Vector((.83, .37, .42)).normalized(), 0
    hit, normal, _, _ = tree.ray_cast(point, ray)
    while hit:
        count += 1 if normal.dot(ray) > 0 else -1
        hit, normal, _, _ = tree.ray_cast(hit+ray*1e-5, ray)
    return count > 0


def _touches(solid, points, faces, gap):
    tree, shape = solid
    low, high = shape.min(0)-gap, shape.max(0)+gap
    corners = points[faces]
    faces = faces[((corners.max(1) > low) & (corners.min(1) < high)).all(1)]
    if not len(faces):
        return False
    inside = ((points > low) & (points < high)).all(1)
    for p in map(Vector, points[inside]):
        co, normal, _, distance = tree.find_nearest(p)
        if distance < gap or (p-co).dot(normal) < 0 and _inside(tree, p):
            return True
    return bool(tree.overlap(BVHTree.FromPolygons(points.tolist(), faces.tolist())))


def _contact(solid, limbs, pivot=(0, 0, 0), angle=lambda frame: 0.):
    """Return the first limb crossing, touching or inside a solid that swings about its pivot.

    Between samples, test linearly interpolated surfaces at steps of at most twice the gap.
    """
    low, high = solid[1].min(0)-_GAP, solid[1].max(0)+_GAP

    def local(frame, points):
        a = angle(frame)
        c, s = cos(a), sin(a)
        return (points-pivot)@np.array(((1, 0, 0), (0, c, -s), (0, s, c)))

    for (frame, _, layer, ids, points, faces), after in limbs:
        gap = 0. if layer == 'hair' else _GAP  # Hair may rest on the webbing.
        p = local(frame, points)
        if _touches(solid, p, faces, gap):
            return frame, layer
        if not after:
            continue
        end, _, _, other, points, _ = after
        q = local(end, points)
        if (np.maximum(p.max(0), q.max(0)) < low).any() or (np.minimum(p.min(0), q.min(0)) > high).any():
            continue
        _, i, j = np.intersect1d(ids, other, assume_unique=True, return_indices=True)
        index = np.full(len(ids), -1)
        index[i] = np.arange(len(i))
        faces = index[faces]
        faces = faces[(faces >= 0).all(1)]
        p, q = p[i], q[j]
        crossing = swept_hit(solid[0], low, high, p, q)
        if crossing is not None:
            return frame+crossing*(end-frame), layer
        swept = (np.maximum(p, q)[faces].max(1) > low) & (np.minimum(p, q)[faces].min(1) < high)
        faces = faces[swept.all(1)]
        if not len(faces):
            continue
        used, faces = np.unique(faces, return_inverse=True)
        p, move, faces = p[used], (q-p)[used], faces.reshape(-1, 3)
        steps = ceil(np.linalg.norm(move, axis=1).max()/(2*_GAP))
        for w in np.arange(1, steps)/steps:
            if _touches(solid, p+w*move, faces, gap):
                return frame+w*(end-frame), layer
    return None


def _corners(normals, distances):
    # Intersect adjacent support planes, keeping the entire strip outside the cloth.
    return [np.linalg.solve(normals[:, i:i+2].T, distances[i:i+2]+.013)
            for i in range(len(distances)-1)]


def _harness(strap, rear, top, arch, front, width, height, half):
    web = _Sew()
    sway = _SWING*height
    for side in (-1, 1):
        rows = []
        for i, (y, z) in enumerate(arch):
            a = (i+.5)*np.pi/len(arch)
            rows.append([(side*strap+u*half, y+v*.004*cos(a), z+v*.004*sin(a))
                         for u, v in ((-1,-1), (1,-1), (1,1), (-1,1))])
        rows.insert(0, [(side*width*.70+u*half, rear+.031+v*.004, top-.039)
                        for u, v in ((-1,-1), (1,-1), (1,1), (-1,1))])
        rows.append([(side*strap+u*half, front-v*.004, top-.15)
                     for u, v in ((-1,-1), (1,-1), (1,1), (-1,1))])
        web.loft(rows)
        # An arm hangs against the ribs, so the lower webbing runs behind the back.
        # It enters the pack's bottom corners deeper than the pack can swing away.
        web.loft([[(side*x+u*(half-.002), y+v*.003, z) for u, v in ((-1,-1), (1,-1), (1,1), (-1,1))]
                  for x, y, z in ((strap, *arch[0]), (strap, rear-sway-.0055, min(top-.09, arch[0][1]-.03)),
                                  (.68*width, rear-sway-.0055, top-.62*height),
                                  (.68*width, rear+sway+.014, top-.80*height))])
    # Close the padded yoke across the sternum, clear of the upper arms.
    for wide, thickness, tall, slot in ((strap+half-.003, .005, .013, 1), (.022, .009, .017, 2)):
        web.loft([[(x, front+v*thickness, top-.136+u*tall)
                   for u, v in ((-1,-1), (1,-1), (1,1), (-1,1))]
                  for x in (-wide, wide)], slot)
    return web


def _pack(style, width, depth, height):
    bag = _Sew()

    def panel(w, d, y, z, h, slot):
        rows = []
        for t, scale in ((0, .59), (.055, .86), (.16, .98), (.48, 1), (.84, 1), (.96, .94), (1, .78)):
            row = []
            for i in range(40):
                a = tau*i/40
                x, r = np.sign([cos(a), sin(a)])*np.abs([cos(a), sin(a)])**.49
                row.append((w*x*scale, y+d*(1+r*scale)/2, z-h*t))
            rows.append(row)
        bag.loft(rows, slot)

    panel(width, depth, 0, 0, height, 0)
    if style == 'rucksack':
        panel(width*1.02, depth+.019, -.005, .017, .145, 1)
        for x in (-.069, .069):
            bag.rod((x, depth+.012, -.068), (x, depth-.006, -.219), .011, 1)
            bag.rod((x-.016, depth+.012, -.142), (x+.016, depth+.012, -.142), .008, 2)
    else:
        y = depth
        if style == 'backpack':
            panel(width*.82, .046, depth-.013, -.145, .163, 1)
            y += .032
        z = -.18 if style == 'backpack' else -.106
        bag.rod((-.079, y, z), (.079, y, z), .005, 1)
        bag.rod((.068, y+.003, z), (.061, y+.009, z-.026), .004, 2)
    return bag


def add_body_bag(rig, model, collection, style, times):
    """Bake a fitted pack and leave the scene at its original frame.

    A motion that leaves no room raises ValueError before anything is added to the scene.
    """
    if style in (None, 'none'):
        return None
    if style not in _STYLES:
        raise ValueError('Unknown bag style')
    times = np.asarray(times, float)
    if times.ndim != 1 or not len(times) or not np.isfinite(times).all() or (np.diff(times) <= 0).any():
        raise ValueError('Expected increasing bag sample times')
    width, depth, height, colour = _STYLES[style]
    width *= model.chest
    top = model.rest['neck'][1]-.045
    straps = .106+.05*(model.chest-1)-np.array(_INWARD)
    turn = np.linspace(0, np.pi, 21)
    normals = np.stack((np.cos(turn), np.sin(turn)))
    limits, rest, limbs, poses = _scan(rig, times, top, height, width, straps, normals)
    frames, limits = np.array([f for f, _ in limits]), np.array([v for _, v in limits])
    peak = limits.max(0)
    if not np.isfinite([peak, rest]).all():
        raise ValueError('Unable to fit pack to the GNM torso')
    lift = peak-rest
    if lift.max() > _LIFT:
        frame = frames[limits[:, lift.argmax()].argmax()]
        raise ValueError(f'The torso bends too far for a pack at frame {frame:g}')
    rear = peak[0]+.012+_SWING*height
    upper = peak[1:-len(straps)].reshape(len(straps), -1)
    seconds = (times-times[0])*bpy.context.scene.render.fps_base/bpy.context.scene.render.fps
    angles = _swing(seconds, poses[:, :3, 3]+poses[:, :3, 2]*top, poses[:, :3, 1]+.38*poses[:, :3, 2])

    def angle(frame):
        return np.interp(frame, times, angles)

    # Narrow the pack, then bring the straps in, only as far as the limbs require.
    for scale in _NARROW:
        pack = _pack(style, width*scale, depth, height)
        hit = _contact(_solid(pack), limbs, (0, rear, top), angle)
        if not hit:
            break
    else:
        raise ValueError(f'The {hit[1]} meets the pack at frame {hit[0]:g}. Choose another bag, hairstyle or pose')
    for half, (strap, distances, chest) in product(_WEBBING, zip(straps, upper, peak[-len(straps):])):
        web = _harness(strap, rear, top, _corners(normals, distances), -chest-.014, width*scale, height, half)
        hit = _contact(_solid(web), limbs)
        if not hit:
            break
    else:
        raise ValueError(f'The {hit[1]} meets the straps at frame {hit[0]:g}. Choose another bag, hairstyle or pose')
    mats = [material('Canvas', colour, .87), material('Webbing', (.043, .034, .026), .76),
            material('Brass', (.46, .235, .064), .34)]
    harness = web.finish(rig, 'Shoulder straps', [mats[1], mats[0], mats[2]], Matrix.Identity(4), _BONE)
    name = next(label for key, label, _ in BAG_ITEMS if key == style)
    bag = pack.finish(rig, name, mats, Matrix.Translation((0, rear, top)), _BONE)
    bag['ne_body_bag'] = style
    harness['ne_body_straps'] = style
    harness['ne_layer'] = bag['ne_layer'] = 'bag'
    for frame, angle in zip(times, angles):
        bag.rotation_euler.x = angle
        bag.keyframe_insert('rotation_euler', index=0, frame=float(frame))
    # Match the body's straight interpolation, so the fit also holds between keys.
    anim = bag.animation_data
    for curve in action_get_channelbag_for_slot(anim.action, anim.action_slot).fcurves:
        for key in curve.keyframe_points:
            key.interpolation = 'LINEAR'
    return bag
