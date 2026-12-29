# SPDX-License-Identifier: GPL-3.0-or-later
"""Blender integration test. Pass the indexed library directory after --."""
from pathlib import Path
from tempfile import TemporaryDirectory
import shutil
import sys

import bpy
import numpy as np
from mathutils.bvhtree import BVHTree

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import nengine
from nengine import api
from nengine.solver.cmu import clear_free_wrists
from nengine.solver.rig import matrix, rx


def palm_direction(offset):
    joints = dict(hips=np.eye(4), thoracic=np.eye(4))
    for side, sign in (('L', 1), ('R', -1)):
        for name, x, y, z in [('hand', .12, .04, .28), ('wrist', .12, .04, .28),
                              ('thigh', .10, 0., 0.), ('shin', .10, 0., .42),
                              ('upper', .21, .46, 0.), ('forearm', .25, .17, .06)]:
            joints[name+side] = matrix([sign*x, y, z], rx(np.pi/2+offset))
    clear_free_wrists(joints)
    assert joints['handL'][1, 3] > .1
    return joints['handL'][:3, 2]


assert np.linalg.norm(palm_direction(.0001)-palm_direction(-.0001)) < .001

folder = Path(sys.argv[sys.argv.index('--')+1])
native = api.search_motions()
all_rows = api.search_motions(folder)
assert len(all_rows) == len(set(x['id'] for x in all_rows)) > len(native)
assert any(r['id'] == 'NEngine:door' for r in api.search_motions(folder, 'door'))
assert any(r['partner'] == 'CMU:19_01' for r in api.search_motions(folder, '18_01', 'paired'))
assert any(r['id'] == 'CMU:18_01' for r in api.search_motions(folder, 'handshake'))
assert not api.search_motions(folder, 'not-a-motion-000')
print(len(native), 'native activities and', len(all_rows)-len(native), 'local recordings')
nengine.register()
scene = bpy.context.scene
scene.render.fps = 30
settings = scene.ne_motion_library
with TemporaryDirectory() as temporary:
    from nengine.motion_index import index
    root = Path(temporary)
    (root/'CMU').mkdir()
    for key in ('CMU:18_01', 'CMU:19_01'):
        source = folder/next(r['file'] for r in all_rows if r['id'] == key)
        shutil.copyfile(source, root/'CMU'/source.name)
    settings.folder = str(root)
    assert bpy.ops.nengine.index_motions() == {'FINISHED'}
    assert len(api.search_motions(root, category='paired')) == 2
    snapshot = (root/'motions.json').read_bytes()
    try:
        index(root)
    except FileExistsError:
        pass
    else:
        raise AssertionError('Existing motion index replaced')
    assert snapshot == (root/'motions.json').read_bytes()
settings.folder = str(folder)
settings.query = 'CMU:18_01'
settings.chest = settings.hips = 1.
assert bpy.ops.nengine.search_motions() == {'FINISHED'}
assert bpy.ops.nengine.add_library_motion(key='CMU:18_01', source='CMU') == {'FINISHED'}
rigs = [o for o in scene.objects if o.type == 'ARMATURE']
assert len(rigs) == 2
assert bpy.ops.nengine.check_outfit() == {'FINISHED'}
for rig in rigs:
    for fit in api.check_fit(rig, [1, 20, 27, 38, 57, 66]):
        assert fit['skin_pairs'] == fit['inside'] == fit['underarm_self'] == 0, (rig.name, fit)


def surface(rig):
    body, = [c for c in rig.children if c.get('ne_gnm_body')]
    groups = {g.index for g in body.vertex_groups if g.name.startswith('right_hand')}
    ids = [v.index for v in body.data.vertices if sum(g.weight for g in v.groups if g.group in groups) > .3]
    index = {i: k for k, i in enumerate(ids)}
    faces = [[index[v] for v in poly.vertices] for poly in body.data.polygons if all(v in index for v in poly.vertices)]
    assert len(faces) > 200

    def at():
        ev = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
        pts = [ev.matrix_world @ ev.data.vertices[i].co for i in ids]
        return BVHTree.FromPolygons(pts, faces), pts
    return at


hands = [surface(o) for o in rigs]
gaps = []
for frame in range(12, 61):
    scene.frame_set(frame)
    (a, pts), (b, _) = [hand() for hand in hands]
    assert not a.overlap(b), frame
    if 24 <= frame <= 46:
        gaps.append(min(b.find_nearest(pt)[3] for pt in pts))
assert max(gaps) < .002, max(gaps)
print('Held palm maximum sampled surface gap (mm)', max(gaps)*1000)
path = folder/next(r['file'] for r in all_rows if r['id'] == 'CMU:18_01')
whole = api.load_cmu_motion(path)
partner_path = folder/next(r['file'] for r in all_rows if r['id'] == 'CMU:19_01')
for performance in api.handshake_pair(whole, api.load_cmu_motion(partner_path)):
    # A skipped sleeve correction must not cause a jump during approach or release.
    for rate in (24, 30, 60):
        positions = []
        for tick in range(int(performance.end*rate/performance.fps)+1):
            joints = performance.pose(tick*performance.fps/rate).joints
            positions.append([joints[name+side][:3, 3] for name in ('upper', 'forearm') for side in 'RL'])
        speed = np.linalg.norm(np.diff(positions, axis=0), axis=2)*rate
        assert speed.max() < 2.1, (rate, speed.max())
cut = api.load_cmu_motion(path, start=.417, seconds=.53)
assert cut.count < whole.count and abs(cut.end-.53*cut.fps) < 1e-6
for t in (cut.end, 0., 3.8):
    expected = whole.pose(.417*cut.fps+t).all_joints()
    for bone, actual in cut.pose(t).all_joints().items():
        np.testing.assert_allclose(actual, expected[bone], atol=1e-6)
for start, seconds in [(-1, 1), (0, 121), (5, 1)]:
    try:
        api.load_cmu_motion(path, start=start, seconds=seconds)
    except ValueError:
        pass
    else:
        raise AssertionError('Invalid time range accepted')
for row in all_rows:
    if row['source'] == 'HOLD':
        clip = api.load_hold_motion(folder/row['file'], seconds=1)
        for t in (clip.end, 0, .5):
            pose = clip.pose(t)
            assert np.isfinite(pose.feet).all() and pose.feet[:, :, 1].min() >= -1e-6
reach = api.load_hold_motion(folder/'HOLD/BimanualARStepAndReach_001.bvh', start=11, seconds=5)
assert np.linalg.norm(reach.pose(0).joints['handR'][:3, 3]-reach.pose(75).joints['handR'][:3, 3]) > .5
assert len(api.add_motion(folder, 'HOLD:BimanualARStepAndReach_001', start=11, seconds=3)) == 1

# A failed fit on the second person must leave neither actor behind.
from unittest.mock import patch
from nengine.scene import gnm

with patch('nengine.solver.footplant.stabilize_contacts', side_effect=AssertionError('Unexpected foot lock')):
    raw, = api.add_motion(folder, 'HOLD:BimanualARStepAndReach_001', seconds=.25, flat_floor=False)
    assert not any(m.name == 'Floor contact' for o in raw.children for m in o.modifiers)
    api.bake_gnm_body(folder/'gnm_body.npz', cut, stabilize_feet=True, flat_floor=False,
                      outfit=None, shoes=None, hair='none')

def actor_data():
    return {name: set(getattr(bpy.data, name))
            for name in ('objects', 'armatures', 'meshes', 'node_groups', 'actions', 'materials')}


before = actor_data()
active = bpy.context.view_layer.objects.active
with patch.object(gnm, 'add_body_bag', side_effect=[None, ValueError('No strap clearance')]):
    try:
        api.add_motion(folder, 'CMU:18_01', seconds=.2, bag='compact')
    except ValueError as exc:
        assert 'No strap clearance' in str(exc)
    else:
        raise AssertionError('Missing bag refusal')
assert actor_data() == before
assert bpy.context.view_layer.objects.active == active

# The runner folds the left elbow tightly. The seated actor rests both
# wrists on raised thighs. Inspect the fitted mesh, including hidden faces.
for key, offset, style, frames in [('09_01', 0., 'field', [1., 9., 29.875, 30., 32.5]),
                                    ('14_27', 7., 'varsity', [1., 13., 26.5, 43.]),
                                    ('136_09', 2., 'crew', [18.14, 43.86, 52.43]),
                                    ('13_33', 2., 'mariner', [26.71])]:
    scene.frame_set(1)
    actor, = api.add_motion(folder, 'CMU:'+key, start=offset, seconds=2., chest=.95, hips=.97, outfit=style)
    for fit in api.check_fit(actor, frames):
        assert not (fit['skin_pairs'] or fit['garment_self']), (key, fit)
    if key == '14_27':
        assert not api.check_outfit(actor, frames)
        raw, = api.add_motion(folder, 'CMU:'+key, start=offset, seconds=2., chest=.95, hips=.97,
                              outfit=style, free_wrists=False)
        assert any('Trousers' in a+b for _, a, b, _ in api.check_outfit(raw, frames))
nengine.unregister()
print('Library integration passed')
