# SPDX-License-Identifier: GPL-3.0-or-later
"""Run with -- gnm_body.npz. Exercise fitting and live cloth in Blender."""
from pathlib import Path
import sys
from unittest.mock import patch

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine import api
from nengine.scene.outfit import OUTFITS
from nengine.scene.headwear import HAIR_ITEMS, FACE_ITEMS, HAT_ITEMS, EYEWEAR_ITEMS
from nengine.scene.gnm_shoes import SHOE_ITEMS
from nengine.scene.wardrobe import check_fit

path = sys.argv[sys.argv.index('--')+1]
scene = bpy.context.scene
scene.render.fps = 30
walk = api.Walk(distance=1.)
walk.end = 12
joints = walk.pose(0).joints
eased = api.GNMBody(path, joints)
with patch.object(api.GNMBody, '_ease_underarms', lambda self: None):
    plain = api.GNMBody(path, joints)
np.testing.assert_array_equal(eased.vertices, plain.vertices)
np.testing.assert_array_equal(eased.faces, plain.faces)
np.testing.assert_allclose(eased.weights.sum(0), 1., atol=1e-5)
changed = (eased.weights != plain.weights).any(axis=0)
assert eased.weights.min() >= 0 and 0 < changed.sum() < .08*len(changed)
# Underarm smoothing stops short of the elbow. Both models include the elbow pass.
assert abs(eased.vertices[changed, 0]).max() < eased.rest['left_elbow'][0]
with patch.object(api.GNMBody, '_smooth_weights', lambda *args: None):
    original = api.GNMBody(path, joints)
for side in ('left', 'right'):
    wrist = eased.rest[side+'_hand']
    hand = np.linalg.norm(eased.vertices-wrist, axis=1) < .14
    assert hand.any()
    np.testing.assert_array_equal(eased.weights[:, hand], original.weights[:, hand])
print('Styles', [len(x) for x in (OUTFITS, HAIR_ITEMS, FACE_ITEMS, HAT_ITEMS, EYEWEAR_ITEMS, SHOE_ITEMS)])
for i, (outfit, shoe, hair, glasses) in enumerate([
        ('varsity', 'workBoot', 'skinFade', 'rectangle'),
        ('track', 'sneaker', 'highBun', 'sunglasses'),
        ('field', 'longBoot', 'buzz', 'oval')]):
    scene.frame_set(1)
    rig = api.bake_gnm_body(path, walk, outfit=outfit, shoes=shoe, hair=hair, glasses=glasses,
                            chest=.90+i*.1, waist=.96+i*.05, height=1.58+i*.14, cloth=i == 2)
    top, = [o for o in rig.children if o.get('ne_layer') == 'top']
    if i == 2:
        cloth, = [m for m in top.modifiers if m.type == 'CLOTH']
        assert cloth.collision_settings.use_self_collision and cloth.settings.use_dynamic_mesh
        for frame in range(1, 5):
            scene.frame_set(frame)
            mesh = top.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
            points = np.empty(len(mesh.vertices)*3, 'f')
            mesh.vertices.foreach_get('co', points)
            assert np.isfinite(points).all() and abs(points).max() < 3.
    hits = api.check_outfit(rig, [1, 3, 4])
    print('Overlap checks', outfit, hits[:12], flush=True)
    assert not hits, hits[:3]
    for row in check_fit(rig, range(1, 8)):
        print('Fit', outfit, row, flush=True)
        assert not row['inside'] and row['clearance'] > 0., row
        assert not (row['skin_pairs'] or row['underarm_self'] or row['garment_self']), row
    body, = [o for o in rig.children if o.get('ne_gnm_body')]
    proxy = top.modifiers['Skin clearance'].target
    graph = bpy.context.evaluated_depsgraph_get()
    surface, full = (o.evaluated_get(graph).data for o in (body, proxy))
    assert len(surface.vertices) == len(full.vertices) == len(body.data.vertices)
    assert len(surface.polygons) < len(full.polygons) == len(body.data.polygons)
    a, b = [np.empty(len(full.vertices)*3, 'f') for _ in range(2)]
    surface.vertices.foreach_get('co', a)
    full.vertices.foreach_get('co', b)
    np.testing.assert_allclose(a, b, atol=1e-6)
    if i == 0:
        # Force an overlap with the covered torso, then undo the test displacement.
        corrections = [m for m in top.modifiers if m.type == 'SHRINKWRAP']
        for mod in corrections:
            mod.show_viewport = False
        offset = top.location.copy()
        try:
            top.location.x += .055
            bad, = check_fit(rig, [1])
            assert bad['skin_pairs'] and bad['inside'] and bad['clearance'] < 0, bad
        finally:
            top.location = offset
            for mod in corrections:
                mod.show_viewport = True
        # Force a collision only between two intact frames, after all fitting.
        move = top.modifiers.new('Cuff test', 'DISPLACE')
        move.direction, move.mid_level = 'X', 0.
        for frame, delta in [(1., 0.), (1.5, .12), (2., 0.)]:
            move.strength = delta
            move.keyframe_insert('strength', frame=frame)
        scene.frame_set(3, subframe=.25)
        first, middle, last = check_fit(rig, [1, 1.5, 2])
        assert middle['skin_pairs'] and not first['skin_pairs'] and not last['skin_pairs']
        assert {hit[0] for hit in api.check_outfit(rig, [1, 1.5, 2])} == {1.5}
        assert scene.frame_current == 3 and scene.frame_subframe == .25
print('Wardrobe passed')
