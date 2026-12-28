# SPDX-License-Identifier: MIT
"""A walker enters a shop, then repeat with a missing door, blocked line, pause and visible jump."""
from pathlib import Path
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine import api

bpy.ops.wm.read_factory_settings(use_empty=True)
s = bpy.context.scene
s.frame_start, s.frame_end = 7, 17
s.render.fps = 10
bpy.ops.object.camera_add(location=(0,0,6))
s.camera = bpy.context.object
s.camera.data.type = 'ORTHO'
s.camera.data.ortho_scale = 8
people = {}
for label, y in [('A',0), ('B',.7)]:
    bpy.ops.object.empty_add(location=(0,y,1.4))
    people[label] = mark = bpy.context.object
    for f in range(7,18):
        mark.location.x = (f-7)*.15
        mark.keyframe_insert('location', frame=f)
bpy.ops.mesh.primitive_cube_add(size=.4, location=(.75,0,3))
wall = bpy.context.object
s.frame_set(11, subframe=.25)
settings = dict(bounds=(-2,-1,1,1), doors=[(1,0,.25), (1,.7,.25)],
                focus=[('A',7,17)], walking=[('A',7,17,1.)], companions=[('A','B',7,17,.85)])
def check(**kw):
    result = api.check_staging(people, **(settings | kw))
    assert result['checked'] == dict(frames=11, actors=2)
    assert result['ok'] == (not result['violations'])
    assert (s.frame_current,s.frame_subframe) == (11,.25)
    return result['violations']

assert not check()
assert [(i['actor'],i['first']) for i in check(doors=[(1,.7,.25)])] == [('A',14)]
hidden = check(blockers=[wall])
# Four of the five rays hit at x=.60 and .90, all five hit at x=.75.
assert hidden == [dict(code='FOCUS_HIDDEN', actor='A', first=11, last=13)]
listener = api.sample_camera_audio([people['A']], blockers=[wall], smoothing=0.)[people['A']]
assert listener['occlusion'][5] < .5 and listener['occlusion'][8] == 1
assert {i['code'] for i in check(max_speed=1., walking=[('B',9,15,2.)],
        companions=[('A','B',7,11,.4)])} == {'WALK_STALLED','MARK_JUMP','COMPANION_GAP'}
with np.testing.assert_raises(ValueError):
    check(focus=[('B',1,4)])
for f in [7,11,13]:
    mark.hide_render = f == 11
    mark.keyframe_insert('hide_render', frame=f)
assert [i['first'] for i in check() if i['code']=='VISIBLE_SWITCH'] == [11,13]
print('PASS street boundaries, visible entrances, occlusion, companions and movement cues')
