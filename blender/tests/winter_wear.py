# SPDX-License-Identifier: GPL-3.0-or-later
"""Synthetic Blender checks for attachment, motion and optional face masking."""
from math import sin, tau
from pathlib import Path
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine import api
from nengine.options.engine_figure import create_dressed_figure, engine_body_envelope
from nengine.scene.figure import part_label, parts as visible_parts, person
from nengine.scene.movements import LOOK, _stage
from nengine.scene.winter_wear import attach_winter_wear

scene = bpy.context.scene
dressed, _, _ = create_dressed_figure(coat='overcoat')
labels = {bone: part_label(mesh, bone) for mesh, bone in visible_parts(dressed)}
for side in 'RL':
    assert labels['hand'+side] == side+'.skin' and labels['wrist'+side] == 'cuff'+side
assert engine_body_envelope(dressed).elbow_r > 0
for coat in ('shirt', 'jacket', 'frockCoat', 'cardigan', 'overcoat'):
    figure, _ = _stage(dict(LOOK, coat=coat))
    assert engine_body_envelope(figure).elbow_r > 0
    rig, body = person(figure, bpy.context.collection)
    parts = body.data['ne_parts']
    assert len(parts) == len(visible_parts(figure)) and all(parts.keys())
    at = 0
    for first, count in sorted(map(tuple, parts.values())):
        assert first == at and count > 0
        at += count
    assert at == len(body.data.vertices)
    assert {'sleeve', 'sleeve.2', 'R.skin', 'L.skin'} <= set(parts.keys())
    if coat != 'shirt':
        assert {'cuffL', 'cuffR'} <= set(parts.keys())
    if coat != 'overcoat':
        attach_winter_wear(rig, bag='saddle', scarf='long', seed=3)
        hits = api.check_outfit(rig, [1])
        assert not hits, (coat, hits[:3])
assert 'button.4' in parts
with np.testing.assert_raises(ValueError):
    attach_winter_wear(rig, umbrella='L')
# Two rigid palms on the native skeleton, without an expensive motion fit.
for side in 'LR':
    first, count = parts[side+'.skin']
    body.vertex_groups.new(name='hand'+side).add(list(range(first, first+count)), 1, 'REPLACE')
rig.scale = (.91,)*3
rig.location = (1, 2, .5)
rig.rotation_euler.z = .4
for frame in range(1, 32):
    wave = sin((frame-1)*tau/30)
    for name, amplitude in [('thighL', .33), ('thighR', -.33), ('thoracic', .08)]:
        bone = rig.pose.bones[name]
        bone.rotation_mode = 'XYZ'
        bone.rotation_euler.x = wave*amplitude
        bone.keyframe_insert('rotation_euler', index=0, frame=frame)

scene.frame_set(12, subframe=.25)
for style, scarf, side in [('messenger', 'double', 'L'), ('saddle', 'tucked', 'R')]:
    wear = attach_winter_wear(rig, scarf=scarf, bag=style, umbrella=side, start=1, end=31, seed=7)
    assert scene.frame_current == 12 and scene.frame_subframe == .25
    bag, strap = wear['bag'], wear['strap']
    hits = api.check_outfit(rig, [1, 31])
    assert not hits, (style, hits[:3])
    assert scene.frame_current == 12 and scene.frame_subframe == .25
    # A displaced ribbon must be reported even if the pouch still clears.
    strap.location.x -= .06
    try:
        assert any(name == strap.name for _, name, _, _ in api.check_outfit(rig, [12.25]))
    finally:
        strap.location.x += .06
    for obj in wear.values():
        if obj.type == 'MESH':
            assert len(obj.data.polygons) and not obj.data.validate()
            assert min(p.area for p in obj.data.polygons) > 0
    leather = {i for face in strap.data.polygons if face.material_index == 0 for i in face.vertices}
    points = [v.co for v in strap.data.vertices]
    ends = [sum(row, Vector())/4 for row in (points[:4], points[len(leather)-4:len(leather)])]
    assert max(p.z for p in points) > rig.data.bones['cervical'].head_local.z
    start, count = parts['garment']
    coat = BVHTree.FromPolygons([v.co for v in body.data.vertices],
        [p.vertices[:] for p in body.data.polygons if start <= p.vertices[0] < start+count])
    ribbon = BVHTree.FromPolygons(points, [p.vertices[:] for p in strap.data.polygons])
    assert not ribbon.overlap(coat), style
    assert max(coat.find_nearest(v)[3] for v in points[24:len(leather)-24]) < .04
    pouch = BVHTree.FromPolygons([bag.matrix_world @ v.co for v in bag.data.vertices],
                                   [p.vertices[:] for p in bag.data.polygons])
    assert ends[0].z-ends[1].z > (.05 if style == 'messenger' else 0)
    assert all(p.y > 0 if style == 'messenger' else p.y < 0 for p in ends)
    angles, anchors, sections = [], [], []
    for f in (1, 5, 12, 16, 21, 25, 31, 1):
        scene.frame_set(f)
        grip, canopy = wear['grip'], wear['umbrella']
        palm = rig.matrix_world @ rig.pose.bones['hand'+side].head
        contact = grip.matrix_world.translation
        assert .05 < (palm-contact).length < .06
        assert (canopy.matrix_world.translation-contact).length < 1e-5
        assert (canopy.matrix_world.to_3x3() @ Vector((0, 0, 1))-Vector((0, 0, .91))).length < 1e-5
        assert (rig.matrix_world.inverted() @ contact).y < -.3
        if f == 12:
            assert pouch.find_nearest(contact)[3] > .10
            evaluated = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
            first, count = parts[side+'.skin']
            palm_points = evaluated.data.vertices[first:first+count]
            assert min((body.matrix_world @ v.co-contact).length for v in palm_points) < .03
        local = bag.matrix_world.inverted() @ strap.matrix_world
        anchors.append([local @ end for end in ends])
        evaluated = strap.evaluated_get(bpy.context.evaluated_depsgraph_get())
        vertices = [v.co.copy() for v in evaluated.data.vertices[:len(leather)]]
        sections.append(np.array(vertices))
        np.testing.assert_allclose(vertices[:4]+vertices[-4:], points[:4]+points[len(leather)-4:len(leather)], atol=1e-6)
        angles.append((bag.rotation_euler.x, wear['tails'].rotation_euler.y))
    assert max(abs(np.array(anchors)[:, :, 1:]).ravel()) < 1e-5
    assert np.min(np.ptp(angles, axis=0)) > .01
    assert np.max(np.abs(angles), axis=0)[0] < .36
    np.testing.assert_allclose(angles[0], angles[-1])
    assert np.ptp(sections, axis=0).max() > .001
    np.testing.assert_allclose(sections[0], sections[-1], atol=1e-7)
    scene.frame_set(12, subframe=.25)

for other in ('wrap', 'long'):
    clothing = attach_winter_wear(rig, scarf=other)
    assert ('tails' in clothing) == (other == 'long')
with np.testing.assert_raises(ValueError):
    attach_winter_wear(rig, bag='saddle', start=17, end=3)

# Stand-in ranges identify two removable details and three protected parts.
for name, offset in [('eye.L', 0), ('nose', 4), ('lenses', 8), ('beard', 12)]:
    parts[name] = [offset, 4]
before = len(body.data.vertices)
attach_winter_wear(rig, neutral_face=True)
evaluated = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
assert len(evaluated.data.vertices) == before-8
assert len(body.data.vertices) == before and len(body.vertex_groups) == 2
print('PASS winter wear, shoulder clearance, pinned anchors, upright grip, gait and neutral face')
