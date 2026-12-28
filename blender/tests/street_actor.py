# SPDX-License-Identifier: MIT
"""Shared street cues. Pass the optional local GNM Body model after -- to exercise both rigs."""
from functools import partial
from pathlib import Path
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine import api
from nengine.scene.rig import skeleton
from nengine.solver.rig import classic_rest

s = bpy.context.scene
s.frame_start, s.frame_end = 8, 92
s.render.fps = 30
s.frame_set(18, subframe=.25)
api.camera(s, distance=12, half_height=3.)
walk = api.Walk(distance=1., pace=1., seed=6)
plan = api.ActingWalk(walk, partial(api.speech_reaction, accent=.8, yaw=.4))
native = skeleton(bpy.context, s.collection, classic_rest().joints)


def verify(rig, motion, left, right, chest):
    rig.rotation_euler.z = np.pi/2
    rig.scale = (1.06,)*3
    rig.location = (1., -.25, 0.)
    bpy.context.view_layer.update()
    s.frame_set(18, subframe=.25)
    actor = api.street_actor(rig, motion, name='Walker', start=11,
                             surface=lambda x,y: 'tile' if x > 1.8 else 'snow')
    assert (s.frame_current, s.frame_subframe) == (18, .25)
    reference = api.walk_footfalls(walk, origin=(1.,-.25), scale=1.06, yaw=np.pi/2, start=.1)
    assert len(actor.strikes) == len(reference) > 1
    assert {h.surface for h in actor.strikes} == {'snow', 'tile'}
    for a, b in zip(actor.strikes, reference, strict=True):
        np.testing.assert_allclose((a.x,a.y,a.time,a.yaw,a.scale), (b.x,b.y,b.time,b.yaw,b.scale), atol=1e-6)
    bank = {'snow': [[.1,.2]], 'tile': [[.3,.2]]}
    cues = actor.footsteps(bank)
    for hit, cue in zip(actor.strikes, cues, strict=True):
        assert cue['source'] == actor.feet[hit.side] and cue['start'] == hit.time
        assert cue['pcm'] == bank[hit.surface][0]
    for frame in (12, 49, 68, 12):
        s.frame_set(frame)
        for mark, bone in [(actor.speaker,'head'), (actor.torso,chest), (actor.feet['L'],left), (actor.feet['R'],right)]:
            np.testing.assert_allclose(mark.matrix_world.translation,
                                       rig.matrix_world @ rig.pose.bones[bone].head, atol=2e-6)
    return actor


verify(native, api.MassCarry(plan, 2., refine=False), 'ankleL','ankleR','thoracic')
if '--' in sys.argv and len(sys.argv) > sys.argv.index('--')+1:
    model = Path(sys.argv[sys.argv.index('--')+1])
    rig = api.bake_gnm_body(model, plan, start=11, height=1.72, chest=.94, reach=.96,
                            hair='crop', glasses=True)
    actor = verify(rig, plan, 'left_foot','right_foot','spine_3')
    live = api.sample_camera_audio([actor.speaker])[actor.speaker]
    assert np.ptp(live['distance']) > .4
    assert api.check_staging({'Walker':actor.torso}, walking=[('Walker',11,74,.65)])['ok']
    print('PASS GNM body, acting, follow markers, camera distance and walking beats')

    # The arm must still pass through the offered crook after retargeting.
    # Measure the segment inside the joint triangle on two different builds.
    pair = [api.GNMBody(model, walk.pose(0).joints, chest=c, reach=r)
            for c, r in ((.94, .96), (1.02, 1.03))]
    shift = np.array((.66, 0., .02))
    for frame in range(60, 121):
        linked, offered = api.arm_in_arm(walk.pose(frame), frame/60, walk.pose(frame+3),
                                         side='L', window=(.25,1.,2.,3.3), offset=shift)
        near, far = pair[0].pose(linked), pair[1].pose(offered)
        a, b, c = [far['right_'+key][:3, 3]+shift for key in ('arm','elbow','hand')]
        e, f = [near['left_'+key][:3, 3] for key in ('elbow','hand')]
        u, v, t = np.linalg.solve(np.column_stack((b-a, c-a, e-f)), e-a)
        assert min(u, v, 1-u-v, t, 1-t) > 0 and e[1] < b[1] < f[1], frame
    print('PASS arm through elbow crook on two GNM builds, 61 frames')
print('PASS actor markers, transformed contacts and timed surface sounds')
