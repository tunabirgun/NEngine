# SPDX-License-Identifier: GPL-3.0-or-later
"""Run in Blender with -- LIBRARY. Check common movement filters and baked trajectories."""
from pathlib import Path
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import nengine
from nengine import api

folder = Path(sys.argv[sys.argv.index('--')+1])
nengine.register()
scene = bpy.context.scene
scene.render.fps = 30
settings = scene.ne_motion_library
settings.folder = str(folder)
for group, key, start in [('Walking', '02_01', 0), ('Running', '09_01', 0),
                          ('Climbing', '13_33', 2), ('Crouching', '136_09', 2),
                          ('Sitting', '14_27', 7)]:
    rows = api.search_motions(folder, movement=group)
    settings.movement = group
    assert bpy.ops.nengine.search_motions() == {'FINISHED'}
    assert 'CMU:'+key in {r['id'] for r in rows}
    rig, = api.add_motion(folder, 'CMU:'+key, start=start, seconds=4)
    bounds = rig.animation_data.action.frame_range
    hips = []
    for frame in range(1, int(bounds[1])+1):
        scene.frame_set(frame)
        hips.append(rig.pose.bones['hips'].head[:])
    hips = np.array(hips)
    span = np.ptp(hips, axis=0)
    speed = np.linalg.norm(hips[-1, :2]-hips[0, :2])*30/(len(hips)-1)
    print(group, len(rows), 'span', span, 'speed', round(speed, 2), 'hips', hips[:, 2].min(), flush=True)
    assert np.isfinite(hips).all() and span.max() > .08
    if group == 'Walking':
        walk_speed = speed
    elif group == 'Running':
        assert speed > 1.5*walk_speed
    elif group == 'Climbing':
        assert span[2] > .4
    elif group in ('Crouching', 'Sitting'):
        assert hips[:, 2].min() < .85
    scene.frame_set(1)
for down in [False, True]:
    settings.height = 1.72 if down else 1.62
    scene.cursor.location = (3, -1, .42)
    assert bpy.ops.nengine.stair_walk(descending=down) == {'FINISHED'}
    rig = bpy.data.objects['Descend stairs' if down else 'Climb stairs']
    z = []
    for frame in (1, round(rig.animation_data.action.frame_range[1])):
        scene.frame_set(frame)
        z.append((rig.matrix_world @ rig.pose.bones['left_foot'].head).z)
    print('Stair endpoints', z, flush=True)
    assert abs(z[1]-z[0]-(-.8 if down else .8)) < .01
    scene.frame_set(1)
nengine.unregister()
print('Movement checks passed')
