# SPDX-License-Identifier: GPL-3.0-or-later
"""Compare swept crowd bounds with exhaustive checks. Add --hundred for the full walking grid."""
from math import radians
import signal
import sys
from time import perf_counter

import bpy
import numpy as np

import motion_checks as fixtures
from nengine.checks.geometry import project_points, world_points
from nengine.checks.motion import ClearanceRule, check_motion
from nengine.scene.rig import frames, object_in, sample_keys, skeleton, skin, write_keys
from nengine.solver import Walk


def actor(scene, name, x):
    """Two closed body sections on a real armature, plus six loose sole landmarks."""
    rig = skeleton(bpy.context, scene.collection, Walk().pose(0).joints)
    rig.name = name
    rig.location.x = x
    rig.select_set(False)
    verts, faces = [], []
    for height in (1., 1.4):
        start = len(verts)
        verts.extend((i, j, height + z) for i in (-.12, .12) for j in (-.12, .12) for z in (-.12, .12))
        faces.extend(tuple(start + i for i in face) for face in (
            (0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)))
    verts.extend((i, j, 0.) for i in (-.1, .1) for j in (-.1, 0., .1))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    obj = object_in(scene.collection, name + ' body', mesh)
    obj.parent = rig
    obj.modifiers.new('Armature', 'ARMATURE').object = rig
    for i, bone in enumerate(('hips', 'handR')):
        obj.vertex_groups.new(name=bone).add(list(range(8*i, 8*i+8)), 1., 'REPLACE')
    return rig, obj


def compare(scene, fault=None, **options):
    def inspect(broad):
        return check_motion(scene, enable_broad_phase=broad, write_text=False, store_on_scene=False, **options)

    slow, fast = inspect(False), inspect(True)
    assert slow.coverage == fast.coverage
    assert (slow.status, slow.complete) == (fast.status, fast.complete)
    for key, result in fast.categories.items():
        ref = slow.categories[key]
        assert result.findings == ref.findings, (key, result.findings, ref.findings)
        assert result.incomplete_reasons == ref.incomplete_reasons
    category = 'no_unintended_overlap'
    assert fast.categories[category].metrics['pair_count'] == slow.categories[category].metrics['pair_count']
    codes = fixtures._codes(fast) | fixtures._incomplete_codes(fast)
    if fault:
        assert fault in codes, (scene.name, codes)
    else:
        assert fast.passed, (scene.name, codes)
    print(scene.name, fast.status, sorted(codes), flush=True)
    return fast


def pair(name, x):
    scene = fixtures._fresh_scene(name, frame_end=2)
    actor(scene, 'Left', 0.)
    return scene, *actor(scene, 'Right', x)


for distance in (.5, 12.):
    scene, rig, body = pair('Between samples', -distance)
    for y in (.02, 1.):
        for frame, x in ((1, -distance), (2, 3*distance)):
            fixtures._key_loc_rot(rig, frame, loc=(x, y, 0))
        fixtures._set_linear_interp(rig)
        result = compare(scene, 'BETWEEN_FRAME_CROSSING' if y < 1 else None)
        if y < 1:
            assert any(1 < issue.worst_frame < 1.5
                       for issue in result.categories['no_unintended_overlap'].findings)
        else:
            assert result.diagnostics['stats']['actor_pairs_culled'] == 3

scene, rig, body = pair('Deforming hand', 1.)
body.shape_key_add(name='Basis')
reach = body.shape_key_add(name='Reach')
for i in range(8, 16):
    reach.data[i].co.x -= 1.1
for t, value in ((1, 0.), (1.25, 1.), (2, 0.)):
    reach.value = value
    reach.keyframe_insert('value', frame=t)
compare(scene, 'BETWEEN_FRAME_CROSSING')
rig.location.x = 3.
compare(scene)

# At both ends even the nearest hand corner misses the other actor along X.
# Its arc reaches the other hand halfway through the first half-frame.
scene, rig, body = pair('Rotating arm', 2.06)
scene.render.fps = 4
for i in range(8, 16):
    body.data.vertices[i].co.x -= 2.
for t, angle in ((1., -45.), (1.5, 45.), (2., 135.)):
    fixtures._key_loc_rot(rig, t, euler_xyz=(0., 0., radians(angle)))
fixtures._set_linear_interp(rig)
compare(scene, 'BETWEEN_FRAME_CROSSING')
rig.location.x = 4.
compare(scene)

scene, rig, body = pair('Changing mesh', 3.)
array = body.modifiers.new('Extra section', 'ARRAY')
for frame, count in ((1, 1), (2, 2)):
    array.count = count
    array.keyframe_insert('count', frame=frame)
compare(scene, 'BODY_TOPOLOGY_CHANGE')
array.show_render = array.show_viewport = False
compare(scene)

scene, rig, body = pair('Clearance', 1.)
rules = [ClearanceRule('Left', 'Right', .9, part='hips', target_part='hips')]
compare(scene, 'CLEARANCE_LOST', clearance_rules=rules)
rig.location.x = 2.
compare(scene, clearance_rules=rules)

scene, rig, body = pair('Loop seam', 1.)
scene.render.fps = 4
scene.frame_end = 3
for y in (.02, 1.):
    for frame, x, offset in ((1., -.4, 0.), (2., 0., 1.), (3., .4, 0.)):
        fixtures._key_loc_rot(rig, frame, loc=(x, y + offset, 0.))
    fixtures._set_linear_interp(rig)
    result = compare(scene, 'BETWEEN_FRAME_CROSSING' if y < 1 else None, loop=True)
    if y < 1:
        assert all(f.details['loop_seam'] for f in result.categories['no_unintended_overlap'].findings)

# The hand's 2 m arc runs across the seam. Its two end positions both miss the other actor.
scene, rig, body = pair('Rotating seam', 2.06)
scene.render.fps = 4
scene.frame_end = 3
for i in range(8, 16):
    body.data.vertices[i].co.x -= 2.
for t, angle in ((1., 48.), (3., 312.)):
    fixtures._key_loc_rot(rig, t, euler_xyz=(0., 0., radians(angle)))
fixtures._set_linear_interp(rig)
result = compare(scene, 'BETWEEN_FRAME_CROSSING', loop=True)
assert any(f.details.get('loop_seam') for f in result.categories['no_unintended_overlap'].findings)

# A thing without usable points for one sample must be reported and still be compared afterwards.
scene, rig, body = pair('Broken thing', 3.)
bpy.ops.mesh.primitive_cube_add(size=.3, location=(6., 0., 1.))
box = bpy.context.object
box.shape_key_add(name='Basis')
broken = box.shape_key_add(name='Broken')
broken.data.foreach_set('co', np.full(3*len(broken.data), np.inf, 'f'))  # one point at a time is clamped
for t, value in ((1., 0.), (1.5, 1.), (2., 0.)):
    broken.value = value
    broken.keyframe_insert('value', frame=t)
for t, x in ((1., 6.), (1.5, 6.), (2., 0.)):
    box.location.x = x
    box.keyframe_insert('location', frame=t)
result = compare(scene, 'NON_FINITE_GEOMETRY')
assert any(f.worst_frame == 2. for f in result.categories['no_unintended_overlap'].findings)


def coordinates():
    """A zeroed lane in an interrupted matrix product moves vertices to the origin."""
    points = np.arange(1, 3*20481+1, dtype='f').reshape(-1, 3)
    matrix = np.eye(4)
    matrix[:3, :3] = ((0, 1, 0), (0, 0, -1), (1, 0, 0))
    matrix[:3, 3] = (4, 8, 0)
    expected = np.column_stack((points[:, 1]+4, 8-points[:, 2], points[:, 0]))
    for _ in range(512):
        assert np.array_equal(world_points(points, matrix), expected)
        assert np.array_equal(project_points(points, matrix[2, :3]), points[:, 0])
        assert np.array_equal(project_points(points, matrix[:2, :3].T), expected[:, :2] - (4, 8))


if hasattr(signal, 'ITIMER_VIRTUAL') and signal.getitimer(signal.ITIMER_VIRTUAL) == (0., 0.):
    previous = signal.signal(signal.SIGVTALRM, lambda *_: None)
    try:
        signal.setitimer(signal.ITIMER_VIRTUAL, .0002, .0002)
        coordinates()
    finally:
        signal.setitimer(signal.ITIMER_VIRTUAL, 0)
        signal.signal(signal.SIGVTALRM, previous)
else:
    print('Virtual timer unavailable or in use, checking coordinates without interruptions')
    coordinates()


if '--hundred' in sys.argv:
    scene = fixtures._fresh_scene('Crowd', 60, 61, 65)
    scene.frame_set(61)
    skin_time = 0.
    for i in range(100):
        walk = Walk(seed=i+1)
        rest = walk.pose(0)
        person = skeleton(bpy.context, scene.collection, rest.joints)
        person.select_set(False)
        person.location = (2*(i % 10), 2*(i // 10), 0.)
        start = perf_counter()
        _, bounds = skin(scene.collection, person, rest)
        skin_time += perf_counter() - start
        keys = sample_keys(frames(person), walk, rest.joints, bounds, 60, 64)
        write_keys(person, 'Walk', *keys)
    bpy.context.view_layer.update()
    report = check_motion(scene, write_text=False, store_on_scene=False)
    stats = report.diagnostics['stats']
    pairs = report.categories['no_unintended_overlap'].metrics['pair_count']
    assert report.passed and report.coverage['full_timeline'] and report.coverage['sample_count'] == 9
    assert len(report.categories['contact_and_support'].metrics['people']) == 100
    assert pairs == 4_185_150 and stats['actor_pairs_culled'] >= 9 * 4950
    print('100 walkers, skin seconds', round(skin_time, 3), 'check', stats)
