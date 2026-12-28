# SPDX-License-Identifier: GPL-3.0-or-later
from pathlib import Path
import sys

import bpy
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.scene.gnm import bake_gnm_body
from nengine.engine.characters.figures import RIG
from nengine.scene.headwear import HAIR_ITEMS, FACE_ITEMS, EYEWEAR_ITEMS, HAT_ITEMS, add_headwear
from nengine.scene.rig import C
from nengine.solver import Walk
from nengine.solver.gnm import GNMBody

path = sys.argv[sys.argv.index('--') + 1]
walk = Walk(distance=1)
rig = bake_gnm_body(path, walk, hair='none')
model = GNMBody(Path(path), walk.pose(0).all_joints())
centre = model.centre
for items in (HAIR_ITEMS, FACE_ITEMS, EYEWEAR_ITEMS, HAT_ITEMS):
    ids = [key for key, _, _ in items]
    assert ids[0] == 'none' and len(set(ids)) == len(ids)
collection = bpy.context.collection
assert add_headwear(rig, collection, centre, .9, hair='none', face='none', glasses='none', hat='none') == []
for field in ('hair', 'face', 'glasses', 'hat'):
    before = len(collection.objects)
    try:
        add_headwear(rig, collection, centre, .9, **{field: 'missing'})
    except ValueError:
        assert len(collection.objects) == before
    else:
        raise AssertionError(field)

frames = {}
for options in ({'hair': 'crop', 'face': 'moustache', 'glasses': True},
                {'hair': 'bob', 'face': 'fullBeard'},
                {'hair': 'none', 'hat': 'fedora', 'glasses': True},
                {'hair': 'buzz', 'face': 'pencilMoustache', 'glasses': 'round'},
                {'hair': 'skinFade', 'face': 'chevron', 'glasses': 'oval'},
                {'hair': 'fullCurls', 'face': 'boxedBeard', 'glasses': 'sunglasses'},
                {'hair': 'bluntBob', 'glasses': 'rectangle'},
                {'hair': 'lowPonytail'}, {'hair': 'highBun'},
                {'hair': 'capCurls', 'hat': 'flatcap', 'glasses': 'rectangle'}):
    made = add_headwear(rig, collection, centre, 0.9, **options)
    assert made and all(o.parent == rig and o.vertex_groups.get('head') and o.modifiers[-1].object == rig for o in made)
    assert not any('skull' in o.name or 'neck' in o.name for o in made)
    assert any('.hair.beard' in o.name for o in made) == bool(options.get('face'))
    assert any('.hair' in o.name for o in made) == (options['hair'] != 'none')
    if options.get('glasses'):
        style = options['glasses']
        rims = [o for o in made if 'lensFrame' in o.name]
        lenses = [o for o in made if 'tintedLens' in o.name]
        assert len(rims) == 2 and len(lenses) == (2 if style == 'sunglasses' else 0)
        for part in lenses + rims:
            points = (np.array([tuple(v.co) for v in part.data.vertices])-C@centre)/.9
            assert np.linalg.norm(points / (.1, .11, RIG.headR), axis=1).min() > 1.
        frames[style] = points
    bpy.context.scene.frame_set(1)
    deps = bpy.context.evaluated_depsgraph_get()
    first = made[0].evaluated_get(deps).to_mesh().vertices[0].co.copy()
    bpy.context.scene.frame_set(20)
    deps = bpy.context.evaluated_depsgraph_get()
    later = made[0].evaluated_get(deps).to_mesh().vertices[0].co.copy()
    assert (later - first).length > 1e-5
np.testing.assert_allclose(frames[True], frames['round'], atol=1e-6)
assert np.ptp(frames['oval'][:, 2]) < .75*np.ptp(frames['round'][:, 2])
assert len(frames['rectangle']) != len(frames['round'])
print('Headwear tests passed')
