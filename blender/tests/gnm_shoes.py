# SPDX-License-Identifier: GPL-3.0-or-later
"""Run in Blender with -- path/to/gnm_body.npz."""
import sys
from pathlib import Path

import bpy
from mathutils import Matrix
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine import api
from nengine.engine.library.footwear import FOOTWEAR_KINDS
from nengine.scene.gnm import _rig, _skin
from nengine.scene.gnm_shoes import SHOE_ITEMS, add_shoes, boot_top
from nengine.scene.rig import C
from nengine.scene.wardrobe import floor_contact
from nengine.solver.footplant import settle, shoe_points
from nengine.solver.gait import ANKLE, BALL, HEEL, TOE
from nengine.solver.rig import matrix, rx, rz

path = sys.argv[sys.argv.index('--')+1]
model = api.GNMBody(path, api.Walk(distance=1).pose(0).joints)
collection = bpy.context.collection
rig = _rig(model, collection)
assert {item[0] for item in SHOE_ITEMS} == set(vars(FOOTWEAR_KINDS))
assert 0 < boot_top('chelsea') < boot_top('workBoot') < boot_top('longBoot')
assert boot_top(None) == boot_top('loafer') == 0
for kind, _, _ in SHOE_ITEMS:
    shoes = add_shoes(model, rig, collection, kind)
    assert shoes and all(o.modifiers[0].object == rig for o in shoes)
    for side, short in (('right', 'R'), ('left', 'L')):
        parts = [o for o in shoes if o.name.lower().startswith(side)]
        vertices = [v for o in parts for v in o.data.vertices]
        points = np.array([v.co[:] for v in vertices])@C
        local = (points-model.rest[side+'_foot'])@model.soles[short].T
        assert np.isfinite(local).all()
        np.testing.assert_allclose(local[:, 1].min(), -ANKLE, atol=1e-6)
        # The solver outline must cover the banked and pitched sole without much float.
        for pitch in np.radians(range(-60, 61, 20)):
            for bank in np.radians(range(-30, 31, 10)):
                turn = rx(pitch)@rz(bank)
                ankle = matrix(np.zeros(3), turn)
                gap = (local@turn.T)[:, 1].min()-shoe_points(ankle, ankle, short)[:, 1].min()
                assert -.0013 < gap < .010, (kind, side, pitch, bank, gap)
        # A pull tab can extend behind the heel. Measure the lower shoe only.
        base = local[local[:, 1] < -.04, 2]
        np.testing.assert_allclose([base.min(), base.max()], [-HEEL, BALL+TOE], atol=.00025)
        weights = np.zeros((len(vertices), 3))
        names = [side+'_'+suffix for suffix in ('foot', 'toe_base', 'knee')]
        i = 0
        for obj in parts:
            for vertex in obj.data.vertices:
                for g in vertex.groups:
                    weights[i, names.index(obj.vertex_groups[g.group].name)] = g.weight
                i += 1
        np.testing.assert_allclose(weights.sum(axis=1), 1., atol=1e-6)
        assert np.any((weights[:, 1] > .05) & (weights[:, 1] < .95))
        assert np.all(weights[local[:, 2] > BALL+.05, 1] == 1.)
        assert np.all(weights[local[:, 1] < -.065, 2] == 0.)
        if boot_top(kind):
            rim = local[:, 1] > boot_top(kind)-.003
            assert rim.any() and np.all(weights[rim, 2] == 1.)
            assert np.any((weights[:, 2] > .05) & (weights[:, 2] < .95))
    print(kind, len(shoes), 'parts verified')

body = _skin(model, rig, collection)
add_shoes(model, rig, collection, 'longBoot')
assert body.data.shape_keys.key_blocks['Shoe fit'].value == 1.
base = np.array([v.co[:] for v in body.data.vertices])@C
np.testing.assert_allclose(base, model.vertices, atol=1e-6)
bpy.context.view_layer.update()
bound = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
fitted = np.array([v.co[:] for v in bound.data.vertices])@C
assert fitted[:, 1].min() > base[:, 1].min()
np.testing.assert_allclose(fitted[base[:, 1] > .2], base[base[:, 1] > .2], atol=1e-6)

gaps = np.linspace(-.02, .04, 601)
closed = np.array([settle(g) for g in gaps])
assert closed.min() == 0 and np.all(np.diff(closed) >= 0) and np.diff(closed).max() < 2.2e-4
np.testing.assert_array_equal(closed[gaps > .030], gaps[gaps > .030])

shoes = add_shoes(model, rig, collection, 'workBoot')
floor_contact(shoes)


def points(evaluated=True):
    graph = bpy.context.evaluated_depsgraph_get()
    return np.array([v.co[:] for o in shoes
                     for v in (o.evaluated_get(graph) if evaluated else o).data.vertices])


for obj in shoes:
    obj.modifiers['Shoe skin'].show_viewport = False
base = points(evaluated=False)[:, 2].min()
for depth, kept in ((.003, False), (.03, True), (-.002, True)):
    # Slight compression is flattened. Deep parts, such as feet on lower ground, keep their shape.
    for obj in shoes:
        obj.data.transform(Matrix.Translation((0, 0, -depth-base)))
        obj.data.update()
    base = -depth
    before, after = points(evaluated=False), points()
    np.testing.assert_array_equal(before[:, :2], after[:, :2])
    if kept:
        np.testing.assert_allclose(before[before[:, 2] < -.02], after[before[:, 2] < -.02], atol=1e-7)
        assert abs(after-before).max() <= (.0041 if depth > 0 else 1e-7)
    else:
        assert abs(after[:, 2].min()) < 1e-7
        np.testing.assert_allclose(after[:, 2], np.maximum(before[:, 2], 0), atol=1e-7)
print('GNM shoes passed')
