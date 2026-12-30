# SPDX-License-Identifier: GPL-3.0-or-later
"""Check source rotations, queued playback and DIMOS interchange with -- LIBRARY."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(1, str(Path(__file__).resolve().parent))
import nengine
from nengine import api
from nengine.scene.motion_library import _recording
from nengine.solver.cmu import _world, load_cmu_motion
from nengine.solver.footplant import shoe_points, stabilize_contacts
from nengine.solver.sequence import MotionSequence
from nengine.solver.rig import along, matrix, two_bone
from nengine.solver.gait import ANKLE, SHIN, THIGH
from dimos import skeleton, zup


def peak(rotations):
    rotations = np.array(rotations)
    dots = (rotations[:-1]*rotations[1:]).sum(axis=(-2, -1))
    return np.degrees(np.arccos(np.clip((dots-1)/2, -1, 1))).max()


root = Path(sys.argv[sys.argv.index('--')+1]).resolve()
nengine.register()
scene = bpy.context.scene
scene.render.fps = 30
settings = scene.ne_motion_library
settings.folder = str(root)
settings.blend = .47
rows = {r['id']: r for r in api.search_motions(root)}
clips = []
for key, start, duration in [('02_01', 0, 2.4), ('09_01', 0, 1.25), ('02_02', 0, 2.4), ('136_09', 1, 2)]:
    settings.query = 'CMU:'+key
    settings.start, settings.seconds = start, duration
    assert bpy.ops.nengine.search_motions() == {'FINISHED'}
    assert bpy.ops.nengine.queue_motion(key=settings.query) == {'FINISHED'}
    clip = _recording(root, rows[settings.query], 30, start, duration)
    clips.append(clip)
    for side in ['Right', 'Left']:
        source, converted = [], []
        for t in range(int(clip.end)+1):
            frame = round(clip.first+t/clip.step)
            source.append(_world(clip.nodes, frame)[side+'Foot'][:3, :3])
            pose = clip.pose(t)
            assert pose.feet[:, :, 1].min() >= -1e-6
            converted.append(pose.joints['ankle'+side[0]][:3, :3])
        assert abs(peak(source)-peak(converted)) < 1., key
assert len(settings.clips) == 4

# A planted foot that drifts while its leg straightens must stay on a continuous path.
samples = []
for t in range(31):
    joints = {'hips': matrix((0, .9, 0))}
    for side, x in (('R', -.1), ('L', .1)):
        ankle = np.array((x, ANKLE, .010*np.sin(t/5)))
        reach = THIGH+SHIN-.004*(1-t/15)**2-1e-5
        hip = np.array((x, ANKLE+np.sqrt(reach**2-(.1+ankle[2])**2), -.1))
        knee, ankle = two_bone(hip, ankle, THIGH, SHIN, np.array((0, 0, 1.)), soft_k=1e-6)
        joints |= {'thigh'+side: matrix(hip, along(knee-hip, np.array((1., 0, 0)))), 'knee'+side: matrix(knee),
                   'shin'+side: matrix(knee, along(ankle-knee, np.array((1., 0, 0)))),
                   'ankle'+side: matrix(ankle), 'toe'+side: matrix(ankle)}
    samples.append(joints)
stabilize_contacts(samples, 30)
track = np.array([s['ankleR'][:3, 3] for s in samples])
print('Straight leg foot step', np.linalg.norm(np.diff(track, axis=0), axis=1).max())
assert np.linalg.norm(np.diff(track, axis=0), axis=1).max() < .004
sequence = MotionSequence(clips, blend=.47)
assert len(sequence.joins) == 3
for start, end in sequence.joins:
    for t in np.arange(start, end, .5):
        pose = sequence.pose(t)
        for side in 'RL':
            sole = shoe_points(pose.joints['ankle'+side], pose.joints['toe'+side], side)
            assert sole[:, 1].min() >= -1e-6


def foot_heights(clip, times):
    return np.array([[clip.pose(t).joints['ankle'+s][1, 3] for s in 'RL'] for t in times])


# Refine the largest steps. A continuous path shrinks with the interval; a snap does not.
for clip in clips:
    times = np.arange(0, clip.end, .1)
    steps = abs(np.diff(foot_heights(clip, times), axis=0)).max(axis=1)
    for i in np.argsort(steps)[-5:]:
        assert abs(np.diff(foot_heights(clip, np.linspace(times[i], times[i+1], 6)), axis=0)).max() < .004


class Lowered:
    """Offset a capture below zero, as on a lower landing."""
    def __init__(self, clip):
        self.clip, self.fps, self.end = clip, clip.fps, clip.end

    def pose(self, frame):
        pose = self.clip.pose(frame)
        for m in pose.joints.values():
            m[1, 3] -= .5
        return pose


path = root/rows['CMU:09_01']['file']
raw = load_cmu_motion(path, start=0, seconds=1.25, flat_floor=False)
level = load_cmu_motion(path, start=0, seconds=1.25)
assert raw.pose(6).feet[:, :, 1].min() != level.pose(6).feet[:, :, 1].min()
low = MotionSequence([Lowered(raw), Lowered(raw)], flat_floor=False)
for t in (0, 3.5, low.end):
    soles = low.pose(t).feet[:, :, 1]
    assert soles.min() < -.4
np.testing.assert_allclose(low.pose(3).joints['ankleR'][1, 3], raw.pose(3).joints['ankleR'][1, 3]-.5, atol=1e-9)
for t in (sequence.end, 42.5, 0, 107.25):
    pose = sequence.pose(t)
    np.testing.assert_array_equal(pose.joints['hips'], sequence.pose(t).joints['hips'])
assert bpy.ops.nengine.motion_sequence() == {'FINISHED'}
rig = bpy.data.objects['Motion sequence']
locations, rotation = [], []
for t in range(1, int(rig.animation_data.action.frame_range[1])+1):
    scene.frame_set(t)
    locations.append(rig.pose.bones['hips'].head[:])
    rotation.append([np.array(rig.pose.bones[n].matrix.to_3x3()) for n in
                     ('hips', 'head', 'right_foot', 'left_foot', 'right_knee', 'left_knee')])
assert peak(rotation) < 36., peak(rotation)
shoes = [o for o in rig.children if ' Shoe ' in o.name]
assert shoes
turns, local, heights = [], [], {True: [], False: []}
for t in np.arange(1., len(locations)+.01, .5):
    scene.frame_set(int(t), subframe=float(t % 1))
    bones = [rig.pose.bones[n] for n in ('left_foot', 'right_foot', 'left_knee', 'right_knee')]
    turns.append([np.array(b.matrix.to_3x3()) for b in bones])
    local.append([np.array(b.matrix_basis.to_3x3()) for b in bones])
    for clamp, lowest in heights.items():
        for obj in shoes:
            for modifier in obj.modifiers:
                if modifier.type == 'NODES':
                    modifier.show_viewport = clamp
        graph = bpy.context.evaluated_depsgraph_get()
        for obj in shoes:
            data = obj.evaluated_get(graph).data
            points = np.empty(3*len(data.vertices), 'f')
            data.vertices.foreach_get('co', points)
            lowest.append(points[2::3].min()+rig.matrix_world.translation.z)
print('Half-frame angles and lowest shoe', peak(turns), peak(local), {k: min(v) for k, v in heights.items()})
assert peak(turns) < 22. and peak(local) < 35.
assert min(heights[True]) >= -1e-6 and min(heights[False]) > -.0015
for start, end in sequence.joins:
    positions = np.asarray(locations[start-1:end+2])
    assert np.linalg.norm(np.diff(positions, n=2, axis=0), axis=1).max() < .026
    assert peak(np.array(rotation)[start-1:end+2, :2]) < 9.
print('Blended frames', len(locations), 'peak turn', peak(rotation))
assert bpy.ops.nengine.queue_motion(remove=3) == {'FINISHED'} and len(settings.clips) == 3

with TemporaryDirectory() as tmp:
    folder = Path(tmp).resolve()
    (folder/'DIMOS').mkdir()
    np.save(folder/'DIMOS/walking.npy', np.array([[1., 0., 0.], [1., -2., 0.]]), allow_pickle=False)
    joints = np.stack([zup(skeleton()+np.array([0., 0., t*.02])) for t in range(41)])
    np.savez(folder/'DIMOS/reaching.npz', joints=joints, fps=40.)
    takes = api.search_motions(folder, 'DIMOS')
    assert len(takes) == 2
    local = [_recording(folder, r, 30., .1, .8) for r in takes]
    assert all(c.fps == 30 and abs(c.end-24.) < 1e-5 for c in local)
    mixed = MotionSequence([clips[0], *local])
    assert np.isfinite(mixed.pose(mixed.end).joints['hips']).all()
nengine.unregister()
print('Sequence and DIMOS interchange passed')
