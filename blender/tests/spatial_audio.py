# SPDX-License-Identifier: GPL-3.0-or-later
"""Check the evaluated camera, rays, stereo render and dialogue masking on synthetic PCM."""
from pathlib import Path
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.scene.spatial_audio import footfall_cues, mix_camera_audio, sample_camera_audio
from nengine.solver.footprints import Footfall

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_start, scene.frame_end = 11, 20
scene.render.fps = 10
bpy.ops.object.camera_add(location=(0, 0, 0))
cam = scene.camera = bpy.context.object
cam.data.type = 'ORTHO'
cam.data.ortho_scale = 4
bpy.ops.object.empty_add(location=(-1, 0, -4))
head = bpy.context.object
bpy.ops.mesh.primitive_cube_add(location=(0, 0, -6))
wall = bpy.context.object
wall.scale = (2, 1, .1)
scene.frame_set(17, subframe=.25)
rate = 16000
t = np.arange(rate) / rate
high = .1 * np.sin(2 * np.pi * 6000 * t)
low = .1 * np.sin(2 * np.pi * 400 * t)
events = [Footfall(t, 0, 0, side=side, actor='A', surface=kind)
          for t, side, kind in [(.1,'L','snow'), (.3,'R','snow'), (.5,'L','tile')]]
sounds = footfall_cues(reversed(events), {('A',side): head for side in 'LR'},
                       {'snow':[low[:300],high[:300]], 'tile':[low[:100]]})
assert [row['start'] for row in sounds] == [.1, .3, .5]
assert np.array_equal(sounds[1]['pcm'], high[:300]) and len(sounds[2]['pcm']) == 100
steps = mix_camera_audio(sounds, sample_rate=rate)['rest']
assert not steps[:1600].any() and steps[1600:1900].any() and not steps[8100:].any()
cue = dict(id='main', source=head, kind='dialogue', pcm=high)
clear = mix_camera_audio([cue], blockers=[wall], sample_rate=rate)
track = clear['tracks'][head]
assert not track['occlusion'].any() and np.allclose(track['pan'], -.5)
assert np.allclose(track['gain'], 1 / np.sqrt(17))
assert np.isclose(np.linalg.norm(clear['pcm']), np.linalg.norm(high) / np.sqrt(17))
assert clear['audit']['ok'] and not clear['rest'].any()
wall.location.z = -2
blocked = mix_camera_audio([cue], blockers=[wall], sample_rate=rate)
assert np.allclose(blocked['tracks'][head]['occlusion'], 1)
muffled = mix_camera_audio([dict(cue, pcm=low)], blockers=[wall], sample_rate=rate)
assert np.linalg.norm(blocked['pcm']) < .3 * np.linalg.norm(muffled['pcm']) < .3 * np.linalg.norm(clear['pcm'])
assert not sample_camera_audio([head])[head]['occlusion'].any()
wall.location.x = 1.5
assert 0 < sample_camera_audio([head], blockers=[wall])[head]['occlusion'][0] < 1
wall.location.x = 0
try:
    sample_camera_audio([head], camera=wall)
except ValueError:
    assert scene.frame_current == 17 and scene.frame_subframe == .25
else:
    raise AssertionError('Expected an invalid camera to fail')

for frame, x, z in ((11, -1, -2), (15, 1, -2), (16, 1, -6), (20, -1, -6)):
    head.location.x = x
    head.keyframe_insert('location', frame=frame)
    wall.location.z = z
    wall.keyframe_insert('location', frame=frame)
cam.keyframe_insert('location', frame=11)
cam.location.x = -.5
cam.keyframe_insert('location', frame=20)
bpy.ops.object.empty_add()
mouth = bpy.context.object
mouth.constraints.new('COPY_LOCATION').target = head
animated = mix_camera_audio([dict(cue, source=mouth)], blockers=[wall], sample_rate=rate)
track = animated['tracks'][mouth]
assert track['pan'][0] < 0 < track['pan'][4] and np.isclose(track['pan'][-1], -.25)
assert 0 < track['occlusion'][-1] < track['occlusion'][5] < track['occlusion'][4]
assert np.linalg.norm(animated['pcm'][6400:7200, 1]) > np.linalg.norm(animated['pcm'][6400:7200, 0])
bed = np.array([[.002, .001]], 'f4')
quiet = dict(cue, id='reply', start=.25, gain=.01, pcm=low[:8000])
step = dict(source=head, start=.75, pcm=high[:8000])
result = mix_camera_audio([cue, quiet, dict(step, gain=1.5)], ambience=bed, sample_rate=rate)
assert [v['id'] for v in result['audit']['violations']] == ['main', 'reply']
result = mix_camera_audio([cue, quiet, dict(step, gain=.6)], ambience=bed, sample_rate=rate)
assert result['pcm'].shape == (rate, 2)
assert np.array_equal(result['pcm'], result['voices'] + result['rest'])
assert [v['id'] for v in result['audit']['violations']] == ['reply']
assert np.allclose(result['rest'][:12000], bed * 10**(-2/20))
assert result['rest'][12000:].max() > .01
assert scene.frame_current == 17 and scene.frame_subframe == .25
assert np.allclose(mix_camera_audio([], ambience=low, sample_rate=rate)['pcm'], low[:, None])
street = mix_camera_audio([dict(cue, kind='chatter')], sample_rate=rate)
assert not street['audit']['lines'] and street['rest'].any() and not street['voices'].any()
scene.render.fps_base = 1.001
scene.unit_settings.scale_length = .5
fractional = mix_camera_audio([cue], sample_rate=rate)
assert len(fractional['pcm']) == 16016
assert np.isclose(fractional['tracks'][head]['distance'][0], np.sqrt(17) / 2)
print('PASS evaluated spatial audio, moving blockers, tone and overlapping voices')
