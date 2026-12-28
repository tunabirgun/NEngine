# SPDX-License-Identifier: MIT
"""Projection, camera drift, landing times, indoor boundaries and native snow replay."""
from pathlib import Path
import sys

import bpy
from bpy_extras.object_utils import world_to_camera_view
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine import api

assert len(set(api.__all__)) == len(api.__all__) and all(hasattr(api, n) for n in api.__all__)
s = bpy.context.scene
api.output.apply_render_format(s, 'post1080')
assert (s.render.resolution_x, s.render.resolution_y, s.render.fps) == (1080,1440,60)
assert api.output.safe_zone_for(2160,2880)[0] == 'portrait_3x4'
assert api.output.resolve_format('portrait_34').width == 2160
s.frame_start, s.frame_end = 8, 28
s.frame_set(11, subframe=.75)
old = s.camera
objects = []
for y, z in ((-9, 1), (6, 5)):
    bpy.ops.mesh.primitive_cube_add(location=(.7*y, y, z))
    ob = bpy.context.object
    ob.scale = (2., 2., z)
    objects.append(ob)
for perspective in (True, False):
    cam = api.frame_diorama(objects, azimuth=-18, elevation=28, margin=.065, perspective=perspective)
    coords = np.array([world_to_camera_view(s, cam, ob.matrix_world @ v.co)
                       for ob in objects for v in ob.data.vertices])
    lo, hi = coords.min(0), coords.max(0)
    np.testing.assert_allclose(lo[:2]+hi[:2], 1., atol=2.e-5)
    np.testing.assert_allclose(min(lo[:2]), .065, atol=2.e-5)
    assert lo[2] > cam.data.clip_start and hi[2] < cam.data.clip_end
    assert old != cam and not cam.animation_data and not s.render.film_transparent
assert not api.check_fixed_camera()
cam.data.keyframe_insert('ortho_scale', frame=9)
cam.data.ortho_scale *= .9
cam.data.keyframe_insert('ortho_scale', frame=10)
assert api.check_fixed_camera()[0] == 10
assert (s.frame_current, s.frame_subframe) == (11, .75)
with np.testing.assert_raises_regex(ValueError, 'Camera changes'):
    api.capture.render_frames('unused', first=8, last=11, fixed_camera=True)
with np.testing.assert_raises(ValueError):
    api.frame_diorama([])

walk = api.Walk(distance=3., pace=.9, seed=2)
events = api.walk_footfalls(walk, origin=(.4, 2.), yaw=np.pi/2, start=1.5,
                            surface=lambda x,y:'snow' if x<2 else 'tile')
assert [h.time for h in events] == sorted(1.5+h.strike/walk.fps for leg in walk.holds
                                         for h in leg if np.isfinite(h.strike))
assert {h.surface for h in events} == {'snow', 'tile'}
assert {h.side for h in events} == {'L', 'R'} and events[-1].x>events[0].x+1
base = np.zeros((65, 87))
depth = np.full_like(base,.022)
depth[:, :6] = 0
hits = [api.Footfall(.10, .42, .62), api.Footfall(.18, 1.4, .66, surface='tile'),
        api.Footfall(.30, .42, .62), api.Footfall(.12,-10.,-9.)]
tracks = api.snow_tracks(base, depth, .02, hits)
np.testing.assert_array_equal(tracks.height(.099), depth)
assert tracks.height(.2)[31,21] == 0 and tracks.height(.2).max() > depth.max()
np.testing.assert_array_equal(tracks.height(1.)[:, 60:], depth[:, 60:])
np.testing.assert_array_equal(tracks.height(.2), tracks.height(.6))
snow = api.bake_snow_tracks(tracks)
for f in (24, 15, 8, 16, 24):
    s.frame_set(f)
    m = snow.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    xyz = np.empty((len(m.vertices),3),'f')
    m.vertices.foreach_get('co',xyz.ravel())
    np.testing.assert_allclose(xyz[:,2], tracks.height((f-s.frame_start)/60).ravel(), atol=1.e-6)
print('PASS framed shots, animated lens rejection, walk contacts, floor mask and snow replay')
