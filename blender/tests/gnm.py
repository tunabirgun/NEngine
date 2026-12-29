# SPDX-License-Identifier: GPL-3.0-or-later
"""Run in Blender with -- gnm_body.npz [motion.json]."""
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from numpy.testing import assert_allclose

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import nengine
from nengine import api
from nengine.scene.rig import C, skeleton
from nengine.solver.gnm import motion_frames
from nengine.solver.rig import classic_rest


def rejects(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError('Invalid input accepted')


args = sys.argv[sys.argv.index('--')+1:]
path = args[0]
scene = bpy.context.scene
scene.render.fps = 60
walk = api.Walk(distance=1)
model = api.GNMBody(path, walk.pose(0).joints)
assert len(model.names) == 88 and len(model.twists) == 28


def steered_elbow(y):
    rotation = {k: np.eye(3) for k in ('hips', 'spine_1', 'spine_2', 'spine_3')}
    pos = {'hips': model.rest['hips']-model.rest['spine_3'], 'left_arm': np.array([.2, 0., 0.]),
           'left_elbow': np.array([.18, y, .324384032]), 'left_hand': np.array([.30452156, 0., .57517156])}
    model._sleeve(pos, rotation, 'left_', 1)
    return pos['left_elbow']


# The sleeve correction nearly cancels the original pole here.
assert np.linalg.norm(steered_elbow(.0001)-steered_elbow(-.0001)) < .001
for side, sign in [('left_', 1), ('right_', -1)]:
    rotation = {k: np.eye(3) for k in ('hips', 'spine_1', 'spine_2', 'spine_3')}
    elbows = []
    for delta in (-.000045, -.000040, 0., .000040):
        pos = {'hips': model.rest['hips']-model.rest['spine_3'], side+'arm': np.array([sign*.19, 0., 0.]),
               side+'elbow': np.array([sign*(.1815+delta), -.31, 0.]), side+'hand': np.array([sign*.19, -.62, 0.])}
        model._sleeve(pos, rotation, side, sign)
        elbows.append(pos[side+'elbow'])
        assert_allclose(pos[side+'hand'], [sign*.19, -.62, 0.])
    assert np.linalg.norm(np.diff(elbows, axis=0), axis=1).max() < .001
other = api.GNMBody(path, walk.pose(0).joints, chest=.9, reach=.95)
assert not np.shares_memory(model.weights, other.weights)
assert not np.array_equal(model.vertices, other.vertices)
again = api.GNMBody(path, walk.pose(0).joints)
np.testing.assert_array_equal(model.vertices, again.vertices)
np.testing.assert_array_equal(model.weights, again.weights)
poses = {}
for i in (0, 41, walk.end, 41, 0):
    src = walk.pose(i)
    out = model.pose(src)
    mats = np.stack(list(out.values()))
    if i in poses:
        np.testing.assert_array_equal(mats, poses[i])
    poses[i] = mats
    assert_allclose(np.linalg.det(mats[:, :3, :3]), 1., atol=1e-6)
    for sid, short in [('left', 'L'), ('right', 'R')]:
        for joint, bone in [('hand', 'hand'), ('foot', 'ankle'), ('elbow', 'forearm'), ('knee', 'shin')]:
            assert_allclose(out[sid+'_'+joint][:3, 3], src.joints[bone+short][:3, 3])
assert not np.allclose(poses[0], poses[41])
for bad in (None, {}, dict(format='nengine-motion-1', fps=30, frames=[{}])):
    rejects(lambda: motion_frames(bad))
for kg in (.2, 2., 8.):
    motion = api.MassCarry(walk, kg)
    for t in (0, 54, walk.end):
        src = motion.pose(t)
        assert_allclose(src.feet, walk.pose(t).feet)
        for s in 'RL':
            assert_allclose(np.linalg.inv(src.carry)@src.joints['hand'+s], motion.grips[s], atol=1e-7)
            m = motion.contacts[s]
            assert m['final_loss'] < m['initial_loss'] and m['final_penetration'] < m['initial_penetration']
    print('Verified both grips', kg)
rejects(lambda: api.MassCarry(walk, -1))
rejects(lambda: api.MassCarry(walk, 2, trajectory=lambda t: np.eye(4), refine=False).pose(0))

nengine.register()
assert bpy.ops.nengine.gnm_body.get_rna_type().properties['pace'].unit == 'VELOCITY'
from unittest.mock import patch
for height in (1.4, 1.72, 2.15):
    with patch('nengine.scene.gnm.bake_gnm_body', return_value=bpy.context.object) as bake:
        assert bpy.ops.nengine.gnm_body(filepath=path, source='WALK', height=height) == {'FINISHED'}
        assert bake.call_args.kwargs['height'] == height
assert bpy.ops.nengine.gnm_body(filepath=path, source='CARRY', mass=8, distance=1, pace=1.12,
                               chest=1., hips=1., hair='sidePart', face='moustache', glasses=True) == {'FINISHED'}
rig = bpy.context.object
body, = [o for o in rig.children if o.get('ne_gnm_body')]
box, = [o for o in rig.children if o.name.startswith('Load')]
head, = [o for o in rig.children if o.name.startswith('Plain Head')]
assert len(body.data.vertices) == len(model.vertices) < 25000 and len(rig.data.bones) == 88
assert len(head.data.vertices) < 500 and len(head.vertex_groups) == 1
assert model.centre[1]-.09 < model.vertices[:, 1].max() < model.centre[1]-.03
assert model.centre[1]-.136*.90 > model.rest['neck'][1]+.06
assert rig.animation_data.action and box.animation_data.action
assert_allclose(np.mean([v.co[:] for v in box.data.vertices], axis=0), 0., atol=1e-6)
rest = model.vertices
indices = [np.flatnonzero((rest[:, 1] < .035) & (sign*rest[:, 0] > 0)) for sign in (-1, 1)]
previous = None
held = []
seen = {}
for i in [*range(0, 65), 41, 0]:
    scene.frame_set(1+i)
    sample = motion.pose(i)
    assert_allclose(box.location[:], C@sample.carry[:3, 3], atol=1e-5)
    for side, suffix in [('right', 'R'), ('left', 'L')]:
        for name, bone in [('hand', 'hand'), ('foot', 'ankle')]:
            assert_allclose(rig.pose.bones[side+'_'+name].head[:], C@sample.joints[bone+suffix][:3, 3], atol=1e-5)
    evaluated = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
    vertices = np.empty(3*len(rest), 'f')
    evaluated.data.vertices.foreach_get('co', vertices)
    feet = [vertices.reshape(-1, 3)[idx] for idx in indices]
    assert min(f[:, 2].min() for f in feet) > -.002
    if i in seen:
        assert_allclose(vertices, seen[i], atol=1e-6)
    if i in (0, 41):
        seen[i] = vertices.copy()
    if previous and previous[0]+1 == i:
        for index in range(2):
            if np.max(abs(previous[1][index]-sample.feet[index])) < 1e-6:
                held.append(np.linalg.norm(previous[2][index]-feet[index], axis=1).max())
    previous = i, sample.feet, feet
assert len(held) > 20 and max(held) < .002
print('Planted sole samples', len(held), 'maximum movement (mm)', 1000*max(held))
native = skeleton(bpy.context, bpy.context.collection, classic_rest().joints)
scene.frame_set(7, subframe=.25)
native.pose.bones['handR'].location.x += .03
copy = api.bake_gnm_body(path, native, first=1, last=2)
assert scene.frame_current == 7 and scene.frame_subframe == .25
assert_allclose(copy.pose.bones['right_hand'].head[:], native.pose.bones['handR'].head[:], atol=1e-5)
if len(args) > 1:
    clip = json.loads(Path(args[1]).read_text())
    fps, samples = motion_frames(clip)
    scene.render.fps = 30
    imported = api.bake_gnm_body(path, clip, start=5)
    for i in (len(samples)-1, 0, 1):
        frame = 5+i*30/fps
        scene.frame_set(int(frame), subframe=frame-int(frame))
        assert_allclose(imported.pose.bones['right_hand'].head[:], C@samples[i]['handR'][:3, 3], atol=1e-5)
    clip['frames'][0]['handR'][0] = float('nan')
    rejects(lambda: api.bake_gnm_body(path, clip))
nengine.unregister()
print('GNM body playback passed')
