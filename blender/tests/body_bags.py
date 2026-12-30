# SPDX-License-Identifier: GPL-3.0-or-later
"""Run in Blender with -- gnm_body.npz. Check pack fit, attachment and refusal on varied motions."""
from dataclasses import replace
from math import floor
from pathlib import Path
import sys
from types import SimpleNamespace

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine import api
from nengine.scene.body_bags import _GAP, _TRAVEL, _contact, _pair, _sample_steps, _solid, _swing, add_body_bag
from nengine.scene.gnm import _animate, _rig, _skin
from nengine.scene.outfit import dress_body
from nengine.solver import Walk
from nengine.solver.gnm import GNMBody
from nengine.solver.load_motion import MassCarry
from nengine.solver.rig import limb, matrix, rx, ry, two_bone

path = sys.argv[sys.argv.index('--')+1]
scene, collection = bpy.context.scene, bpy.context.collection
walk = Walk(distance=1.)


class Reach:
    """Move each hand along a forward arc to a goal beside the chest, in metres."""
    fps, end = 30, 12

    def __init__(self, pole, **goals):
        self.pole, self.goals = np.array(pole), goals

    def pose(self, frame):
        source = walk.pose(0)
        j = source.joints.copy()
        chest = j['thoracic']
        w = frame/self.end
        for side, goal in self.goals.items():
            mirror = np.array((1 if side == 'L' else -1, 1, 1))
            a, b, c = (j[n+side][:3, 3] for n in ('upper', 'forearm', 'hand'))
            aim = chest[:3, :3]@(mirror*goal)+chest[:3, 3]
            aim = (1-w)*c+w*aim+chest[:3, 2]*w*(1-w)*1.1*(goal[2] >= 0)
            elbow, tip = two_bone(a, aim, np.linalg.norm(b-a), np.linalg.norm(c-b),
                                  chest[:3, :3]@(mirror*self.pole), soft_k=.001)
            hand = j['hand'+side].copy()
            limb(j, side, ('upper', 'forearm', 'shoulder', 'elbow'), a, elbow, tip)
            hand[:3, 3] = tip
            j['hand'+side] = hand
        return replace(source, joints=j, fingers={})


class Bend(Reach):
    """Arch the spine backwards above the hips, carrying the arms along."""

    def __init__(self, angle):
        self.angle = angle

    def pose(self, frame):
        source = walk.pose(0)
        j = source.joints.copy()
        pivot, turn = j['lumbar'][:3, 3], rx(-self.angle*frame/self.end)
        lean = matrix(pivot-turn@pivot, turn)
        for bone in j:
            if bone.startswith(('thoracic', 'cervical', 'head', 'upper', 'forearm', 'hand', 'wrist')):
                j[bone] = lean@j[bone]
        return replace(source, joints=j, fingers={})


class Sweep(Reach):
    """Two keys, over the shoulder and out behind. Only the path between them crosses the pack."""

    def __init__(self):
        self.ends = [Reach((1., 0., -.3), L=goal) for goal in ((.12, .45, -.2), (.45, -.1, -.3))]

    def pose(self, frame):
        return self.ends[int(frame >= 6)].pose(12)


class Mesh:
    """An evaluated surface in world space, with quads split for exact crossings."""

    def __init__(self, obj, clip=None):
        ev = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
        mesh = ev.data
        mesh.calc_loop_triangles()
        co = np.empty(3*len(mesh.vertices), 'f')
        mesh.vertices.foreach_get('co', co)
        world = np.array(ev.matrix_world)
        self.points = co.reshape(-1, 3)@world[:3, :3].T+world[:3, 3]
        faces = np.empty(3*len(mesh.loop_triangles), 'i')
        mesh.loop_triangles.foreach_get('vertices', faces)
        faces = faces.reshape(-1, 3)
        if clip:
            low, high = clip
            corners = self.points[faces]
            faces = faces[((corners.max(1) > low) & (corners.min(1) < high)).all(1)]
            self.points = self.points[np.unique(faces)] if len(faces) else self.points[:0]
            ids, faces = np.unique(faces, return_inverse=True)
            faces = faces.reshape(-1, 3)
        self.tree = BVHTree.FromPolygons(self.points.tolist(), faces.tolist())
        self.faces, self.whole = faces, clip is None

    def depth(self, points):
        """Return signed distances to this closed surface, negative inside."""
        out = []
        for p in map(Vector, points):
            co, normal, _, distance = self.tree.find_nearest(p)
            if co is not None:
                # Folded webbing needs the crossing count. The smooth skin, cut open by clip, does not.
                inside = (p-co).dot(normal) < -.1*distance and (not self.whole or self.crossings(p) > 0)
                out.append(-distance if inside else distance)
        return np.array(out)

    def crossings(self, p):
        ray, count = Vector((.91, -.23, -.34)).normalized(), 0
        hit, normal, _, _ = self.tree.ray_cast(p, ray)
        while hit:
            count += 1 if normal.dot(ray) > 0 else -1
            hit, normal, _, _ = self.tree.ray_cast(hit+ray*1e-5, ray)
        return count


def pieces(mesh):
    """Label the connected parts of a mesh."""
    label = np.arange(len(mesh.points))
    while True:
        low = label[mesh.faces].min(1)
        after = label.copy()
        np.minimum.at(after, mesh.faces, low[:, None])
        if (after == label).all():
            return [np.flatnonzero(label == k) for k in np.unique(label)]
        label = after


def inspect(rig, frames):
    """Assert clearance, containment and every attachment. Return the least gap and the pack angles."""
    parts = {o.name: o for o in rig.children
             if o.type == 'MESH' and o.get('ne_layer') != 'bag'}
    bag, = [o for o in rig.children if o.get('ne_body_bag')]
    straps, = [o for o in rig.children if o.get('ne_body_straps')]
    skin, = [name for name in parts if name.startswith('Garment fit surface')]
    scale = rig.scale.x
    least, angles = np.inf, []
    for frame in frames:
        scene.frame_set(floor(frame), subframe=float(frame-floor(frame)))
        angles.append(bag.rotation_euler.x)
        pack, web = Mesh(bag), Mesh(straps)
        both = np.concatenate((pack.points, web.points))
        clip = both.min(0)-.06, both.max(0)+.06
        for name, obj in parts.items():
            other = Mesh(obj, clip)
            if not len(other.faces):
                continue
            for title, item in (('pack', pack), ('straps', web)):
                where = title, name, round(float(frame), 2)
                assert not item.tree.overlap(other.tree), where
                least = min(least, abs(other.depth(item.points)).min())
                low, high = item.points.min(0), item.points.max(0)
                held = other.points[((other.points > low) & (other.points < high)).all(1)]
                assert not len(held) or item.depth(held).min() > 0, (*where, 'inside')
                if name == skin:
                    # The knit is a hollow shell, so only the full skin tells inside from outside.
                    assert other.depth(item.points).min() > 0, (*where, 'under the skin')
        parts_of_web = pieces(web)
        assert len(parts_of_web) == 6, len(parts_of_web)
        trees = []
        for ids in parts_of_web:
            faces = web.faces[np.isin(web.faces[:, 0], ids)]
            trees.append(BVHTree.FromPolygons(web.points.tolist(), faces.tolist()))
        joined = np.array([[a is b or bool(a.overlap(b)) for b in trees] for a in trees])
        assert np.linalg.matrix_power(joined.astype(int), 6).all(), (frame, 'loose webbing')
        # Two shoulder ends and two lower ends must each be buried in the pack.
        chest = rig.matrix_world @ rig.pose.bones['spine_3'].matrix @ rig.data.bones['spine_3'].matrix_local.inverted()
        local = (web.points-np.array(chest.translation))@np.array(chest.to_3x3().normalized())/scale
        ends = 0
        for ids in parts_of_web:
            buried = ids[pack.depth(web.points[ids]) < -.002*scale]
            if len(buried) >= 4:
                sides = np.sign(local[buried, 0])
                assert abs(sides.sum()) == len(sides)
                ends += 1
        assert ends == 4, (frame, ends, 'attached ends')
    return least/scale, angles


def dressed(motion, frames, times, chest=1., waist=1., hips=1., height=1.72, outfit='knit'):
    model = GNMBody(path, motion.pose(0).joints, chest=chest, waist=waist, hips=hips)
    rig = _rig(model, collection)
    rig.location = 1., 2., .1
    rig.scale = (height/1.72,)*3
    body = _skin(model, rig, collection)
    dress_body(model, rig, body, collection, outfit)
    _animate(rig, model, [model.pose(motion.pose(f)) for f in frames], times)
    return model, rig


def clear():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj)


t = np.arange(15)/30
axis = np.tile((0, 1, 0), (len(t), 1))
assert np.max(abs(_swing(t, t[:, None]*axis, axis))) < 1e-10
assert _swing(t, t[:, None]**2*axis, axis)[-1] < -.01
assert add_body_bag(None, None, None, 'none', []) is None
for style, times in (('unknown', []), ('compact', [2., 1.]), ('compact', [1., np.nan])):
    with np.testing.assert_raises(ValueError):
        add_body_bag(None, None, None, style, times)

# A joint that speeds up along a half turn needs more samples than its chord suggests.
seen = {}


def turning(frame):
    a = np.pi*frame**3
    seen[frame] = np.array([(.7*np.cos(a), .7*np.sin(a), 0.)])
    return None, seen[frame]


_sample_steps(turning, np.array((0., 1.)))
path_points = np.concatenate([seen[f] for f in sorted(seen)])
assert np.linalg.norm(np.diff(path_points, axis=0), axis=1).max() <= _TRAVEL+1e-9 and len(seen) < 97
with np.testing.assert_raises_regex(ValueError, 'too fast for a pack after frame 3'):
    _sample_steps(lambda f: (None, np.array([(float(f >= 3.4), 0., 0.)])), np.array((2., 3., 4.)))

# A fingertip crosses thin webbing between two samples, and is clear of it at both.
box = SimpleNamespace(
    vertices=[(x*.05, y*.004, z*.014) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)],
    faces=[(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)])
tip = np.array([(-.005, 0., 0.), (.005, 0., 0.), (0., .008, 0.), (0., .004, .008)], 'f')
sides = np.array([(0, 2, 1), (0, 1, 3), (1, 2, 3), (2, 0, 3)], np.uint16)
# The later sample keeps one more vertex, so the two must be matched by index.
limbs = [(1., 'Hand', 'body', np.arange(5, 9), tip-(0, .029, 0), sides),
         (2., 'Hand', 'body', np.arange(4, 9), np.vstack((tip[:1], tip))+(0, .021, 0), sides+1)]
web = _solid(box)
for sample in limbs:
    assert _contact(web, _pair([sample], sample[:1])) is None
frame, layer = _contact(web, _pair(limbs, [2., 1.]))
assert layer == 'body' and 1 < frame < 2
beside = [(*sample[:4], sample[4]+(0, 0, .014+2*_GAP), sample[5]) for sample in limbs]
assert _contact(web, _pair(beside, [1., 2.])) is None
# A fine strand crosses a half-millimetre ribbon entirely between the
# distance samples. The segment crossing must catch it even at zero padding.
thin = _solid(SimpleNamespace(vertices=np.array(box.vertices)*(1., .0625, 1.), faces=box.faces))
strand = [(f, 'Strand', 'hair', np.arange(4), tip*.01+(0., y, 0.), sides)
          for f, y in ((1., -.008), (2., .012))]
for key in strand:
    assert _contact(thin, _pair([key], key[:1])) is None
frame, layer = _contact(thin, _pair(strand, [1., 2.]))
assert layer == 'hair' and 1.35 < frame < 1.45
print('PASS curved steps, sudden jumps and a crossing between samples', flush=True)

stride = np.arange(12)*4
lift = np.arange(0, 13, 3)
front = Reach((.4, -.8, -.3), L=(.1, .2, .55), R=(.1, .2, .55))
overhead = Reach((1., 0., .4), L=(.16, .75, .12), R=(.16, .75, .12))
sideways = Reach((0., -.6, -.6), L=(.6, .2, 0.), R=(.6, .2, 0.))
cases = [
    ('walk', walk, stride, 'backpack', dict(chest=.85, waist=.9, hips=1.15, height=1.5)),
    ('walk', walk, stride, 'rucksack', dict(chest=1.15, waist=1.15, hips=.9, height=2.)),
    ('front', front, lift, 'compact', dict(chest=.85, outfit='tee')),
    ('overhead', overhead, lift, 'backpack', dict(chest=1.1, waist=.85)),
    ('sideways', sideways, lift, 'rucksack', dict(chest=1., hips=1.1, height=1.8)),
    ('sparse keys', front, np.array((0, 12)), 'backpack', dict(chest=1.)),
]
for name, motion, frames, style, build in cases:
    times = 3.25+frames*.5
    model, rig = dressed(motion, frames, times, **build)
    scene.frame_set(9, subframe=.5)
    bag = add_body_bag(rig, model, collection, style, times)
    assert scene.frame_current == 9 and scene.frame_subframe == .5
    straps, = [o for o in rig.children if o.get('ne_body_straps')]
    assert bag['ne_body_bag'] == style and bag.animation_data.action
    for obj in (bag, straps):
        assert obj['ne_layer'] == 'bag' and obj.parent_bone == 'spine_3' and obj.parent == rig
        assert not obj.data.validate() and min(p.area for p in obj.data.polygons) > 0
    # Keys, uneven points between them, and the first frame again after seeking.
    between = (times[:-1, None]+np.diff(times)[:, None]*(.37, .71)).ravel()
    frames = np.r_[times, between][::1 if len(times) < 9 else 2]
    gap, angles = inspect(rig, np.r_[frames, frames[0]])
    assert angles[0] == angles[-1] and max(map(abs, angles)) < .048 and gap > .003
    if name == 'walk':
        assert np.ptp(angles) > .0001
    # Force both ends of the swing, whatever the motion asked for.
    bag.animation_data_clear()
    for angle in (-.047, .047):
        bag.rotation_euler.x = angle
        inspect(rig, [times[0]])
    print(f'PASS {name} {style}: least gap {1000*gap:.1f} mm', flush=True)
    if name == 'sparse keys':
        # The checker itself must notice a pack swallowed whole, which crosses no surface.
        skin, = [o for o in rig.children if o.name.startswith('Garment fit surface')]
        middle = rig.matrix_world @ rig.pose.bones['spine_3'].head
        near = np.array(middle)-.2, np.array(middle)+.2
        assert Mesh(skin).depth([middle])[0] < -.02 and Mesh(skin, near).depth([middle])[0] < -.02
    clear()

# Each of these leaves no room. Nothing may remain of the pack.
for motion, keys, style, reason in (
        (Reach((1., 0., -.5), L=(.05, -.1, -.25)), lift, 'backpack', 'meets the pack at frame'),
        (Reach((.6, -.5, .3), L=(-.25, .15, .35)), lift, 'compact', 'meets the straps at frame'),
        (Bend(.8), lift, 'rucksack', 'bends too far for a pack at frame'),
        (Sweep(), np.array((0, 12)), 'backpack', 'meets the pack at frame')):
    times = 1.+keys
    model, rig = dressed(motion, keys, times)
    before = len(bpy.data.objects), len(bpy.data.meshes)
    scene.frame_set(5, subframe=.25)
    with np.testing.assert_raises_regex(ValueError, reason):
        add_body_bag(rig, model, collection, style, times)
    assert before == (len(bpy.data.objects), len(bpy.data.meshes))
    assert scene.frame_current == 5 and scene.frame_subframe == .25
    if isinstance(motion, Sweep):
        for key in times:
            add_body_bag(rig, model, collection, style, [key])
    clear()
print('PASS refused fits leave the scene untouched, including a collision between keys', flush=True)



class Tilt(Reach):
    """Tip the head back and turn it, bringing long hair down on the pack."""
    end = 4

    def __init__(self, angle, yaw=0.):
        self.angle, self.yaw = angle, yaw

    def pose(self, frame):
        source = walk.pose(0)
        j = source.joints.copy()
        w = frame/self.end
        pivot, turn = j['cervical'][:3, 3], rx(-self.angle*w)@ry(self.yaw*w)
        lean = matrix(pivot-turn@pivot, turn)
        for bone in j:
            if bone.startswith(('cervical', 'head')):
                j[bone] = lean@j[bone]
        return replace(source, joints=j, fingers={})


api.bake_gnm_body(path, Tilt(.6), start=1, hair='lowPonytail', bag='rucksack', shoes=None)
clear()
with np.testing.assert_raises_regex(ValueError, 'The hair meets the pack at frame'):
    api.bake_gnm_body(path, Tilt(.9), start=1, hair='lowPonytail', bag='rucksack', shoes=None)
assert not bpy.data.objects
# A turn may bring hair through the webbing even if it clears the pack itself.
with np.testing.assert_raises_regex(ValueError, 'The hair meets the straps at frame'):
    api.bake_gnm_body(path, Tilt(.5, 1.), start=1, hair='shoulder', bag='rucksack', outfit='tee', shoes=None)
assert not bpy.data.objects
print('PASS long hair clears the pack or refuses it', flush=True)

plan = MassCarry(walk, 6.)
plan.end = 12
rig = api.bake_gnm_body(path, plan, start=1, outfit='field', bag='rucksack', chest=1.05, height=1.85, cloth=True)
frames = np.arange(1, 1+12*scene.render.fps/scene.render.fps_base/plan.fps)
assert not api.check_outfit(rig, frames)
inspect(rig, np.r_[frames[::3], frames[:-1:3]+.4])
print('PASS fitted packs, webbing, containment, attachment, carrying, cloth and seeking')

# Exercise the same extreme poses through the full dressed bake. The overhead
# wrist crosses the signed twist angle boundary between frames 10 and 11.
clear()
scene.render.fps = 30
scene.render.fps_base = 1.
for motion, style, chest in [(front, 'crew', 1.), (overhead, 'field', 1.1),
                             (sideways, 'knit', 1.), (Bend(.85), 'knit', 1.)]:
    rig = api.bake_gnm_body(path, motion, start=1, chest=chest, outfit=style, shoes=None, hair='none')
    rows = api.check_fit(rig, np.arange(1., 13.5, .5))
    for row in rows:
        assert not row['skin_pairs'] and not row['garment_self'], (style, row)
        assert not row['underarm_self'] and not row['inside'], (style, row)
    clear()
print('PASS extreme sleeve poses at keys and half frames')
