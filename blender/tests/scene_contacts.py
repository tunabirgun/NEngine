# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify scene contact checks (`check_scene_contacts`, `check_solid_contacts`) and `tools/gate.py`."""
import json
from pathlib import Path
import sys
import tempfile

import bpy
from mathutils import Vector
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))
if str(ROOT / 'tools') not in sys.path:
    sys.path.append(str(ROOT / 'tools'))

import clear_check as clear_mod
import gate as gate_mod
import moving_check as moving_mod
import people_cloth_check as cloth_mod
import people_moves_check as moves_mod
import people_touch_check as touch_mod
import popping_check as pop_mod
import seated_check as seated_mod
import solid_check as solid_mod
from nengine.checks.contacts import check_scene_contacts, check_solid_contacts
from nengine.checks.posture import MOVEMENT_BONES, sample_joints
from nengine.solver.posture import Route


def _box(scene, name, location, size=(1.0, 1.0, 1.0), material=None):
    hx, hy, hz = (s / 2.0 for s in size)
    verts = [(x, y, z) for x in (-hx, hx) for y in (-hy, hy) for z in (-hz, hz)]
    faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1),
             (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    if material is not None:
        me.materials.append(material)
    obj = bpy.data.objects.new(name, me)
    obj.location = location
    scene.collection.objects.link(obj)
    return obj


def main():
    # 1. Scene contact checks: separated solids pass; overlapping solid is caught with depth in mm.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, 13
    mat = bpy.data.materials.new('Oak')
    mat.use_transparent_shadow = False

    bench = _box(scene, 'Bench', (0.0, 0.0, 0.25), (1.4, 0.5, 0.5), mat)
    prop = _box(scene, 'MovingProp', (2.0, 0.0, 0.25), (0.4, 0.4, 0.4), mat)

    clear_scene = check_scene_contacts(scene, target_pattern='MovingProp', step=6)
    assert clear_scene == [], clear_scene
    clear_solid = check_solid_contacts(scene, actors=[prop], solid_objects=[bench], step=6)
    assert clear_solid == [], clear_solid

    # Plant a 100 mm overlap on frame 1..13.
    prop.location = (0.8, 0.0, 0.25)  # bench X ends at +0.70, prop X starts at +0.60 -> 100 mm overlap
    hits_scene = check_scene_contacts(scene, target_pattern='MovingProp', step=6)
    assert len(hits_scene) == 1 and hits_scene[0]['a'] == 'MovingProp' and hits_scene[0]['b'] == 'Bench', hits_scene
    assert hits_scene[0]['frames'] == 3 and hits_scene[0]['max_triangles'] > 0

    hits_solid = check_solid_contacts(scene, actors=[prop], solid_objects=[bench], step=6)
    assert len(hits_solid) == 1 and hits_solid[0]['who'] == 'MovingProp' and hits_solid[0]['with_what'] == 'Bench', hits_solid
    # Corners at x=0.60, y=+-0.20, z=0.05/0.45 lie 100 mm past bench +X and 50 mm inside bench Y/Z faces.
    assert abs(hits_solid[0]['depth_mm'] - 50.0) < 2.0, hits_solid

    # 2. Pre-render gate (`tools/gate.py`): passes on valid temp workspace, fails on planted scene/check faults.
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        (root / 'engine_repo').mkdir()
        (root / 'engine_repo' / 'mod_a.py').write_text('# ok\n')
        (root / 'engine_copy').mkdir()
        (root / 'engine_copy' / 'mod_a.py').write_text('# ok\n')
        (root / 'stage').mkdir()
        (root / 'stage' / 'build.py').write_text('apply_light_preset()\n')
        (root / 'checks').mkdir()
        (root / 'checks' / 'solid-day.json').write_text(json.dumps({
            'time': 2e9,
            'faults': [],
        }))
        cap_path = root / 'capabilities.json'
        cap_path.write_text(json.dumps([
            {
                'ability': 'Bench staging',
                'modules': ['mod_a.py'],
                'hours': ['day'],
                'state': 'USED',
                'evidence': {
                    'source': 'stage/build.py :: apply_light_preset',
                    'scene': 'object:^Bench$ && material:^Oak$',
                },
            }
        ]))
        allowed_path = root / 'allowed.json'
        allowed_path.write_text(json.dumps({
            'hours': ['day'],
            'paths': {
                'engine_repo': 'engine_repo',
                'engine_copy': 'engine_copy',
                'checks_dir': 'checks',
                'source_roots': {'stage': 'stage'},
            },
            'ignore_modules': [],
            'checks': [{'name': 'solid', 'parts': []}],
            'allowed_faults': {},
            'own_files': [],
        }))
        assert gate_mod.run_gate('day', cap_path, allowed_path) == 0

        # Planted negative control 1: unallowed fault in check result fails gate.
        (root / 'checks' / 'solid-day.json').write_text(json.dumps({
            'time': 2e9,
            'faults': [{'key': 'MovingProp | Bench'}],
        }))
        assert gate_mod.run_gate('day', cap_path, allowed_path) == 1

        # Restore clean check, plant negative control 2: object without material fails gate.
        (root / 'checks' / 'solid-day.json').write_text(json.dumps({'time': 2e9, 'faults': []}))
        _box(scene, 'BareMesh', (5.0, 0.0, 0.5), (0.3, 0.3, 0.3), material=None)
        assert gate_mod.run_gate('day', cap_path, allowed_path) == 1

    # 3. CLI tools: solid_check and clear_check feed directly into gate.py schema.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, 13
    mat = bpy.data.materials.new('Oak')
    mat.use_transparent_shadow = False
    _box(scene, 'Bench', (0.0, 0.0, 0.25), (1.4, 0.5, 0.5), mat)
    prop = _box(scene, 'MovingProp', (0.8, 0.0, 0.25), (0.4, 0.4, 0.4), mat)
    solid_rep = solid_mod.run_solid_check(scene, frame=1, least_cm=2.0, min_px=25.0, check_floating=True)
    assert len(solid_rep['faults']) == 1 and solid_rep['faults'][0]['key'] == 'Bench | MovingProp', solid_rep
    assert abs(solid_rep['faults'][0]['cm'] - 10.0) < 0.5, solid_rep['faults'][0]
    clear_rows = clear_mod.run_clear_check(scene, 'MovingProp', step=6, near=0.8)
    assert len(clear_rows) == 1 and clear_rows[0]['a'] == 'MovingProp' and clear_rows[0]['b'] == 'Bench', clear_rows
    assert clear_rows[0]['max_triangles'] > 0 and clear_rows[0]['crossing_frames'] == 3, clear_rows[0]

    # Animate MovingProp from clear (x=2.0 at frame 1) into Bench (x=0.8 at frame 13) for auto moving_check.
    prop.location = (2.0, 0.0, 0.25)
    prop.keyframe_insert('location', frame=1)
    prop.location = (0.8, 0.0, 0.25)
    prop.keyframe_insert('location', frame=13)
    mov_rep = moving_mod.run_moving_check(scene, pattern='auto', step=6, least_cm=2.0, min_px=25.0)
    assert mov_rep['moving_objects'] == 1, mov_rep
    assert len(mov_rep['faults']) == 1 and mov_rep['faults'][0]['key'] == 'Bench | MovingProp', mov_rep
    assert mov_rep['faults'][0]['frame'] == 13 and abs(mov_rep['faults'][0]['cm'] - 10.0) < 0.5, mov_rep

    # 4. Popping check: visible hide_render toggle is caught; same toggle behind an opaque wall is hidden.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, 12
    cam_data = bpy.data.cameras.new('Cam')
    cam = bpy.data.objects.new('Cam', cam_data)
    cam.location = (0.0, -5.0, 1.0)
    cam.rotation_euler = (Vector((0.0, 0.0, 1.0)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
    scene.collection.objects.link(cam)
    scene.camera = cam
    mat = bpy.data.materials.new('Paint')
    pop_obj = _box(scene, 'PopBox', (0.0, 0.0, 1.0), (0.6, 0.6, 0.6), mat)
    pop_obj.hide_render = True
    pop_obj.keyframe_insert('hide_render', frame=1)
    pop_obj.hide_render = False
    pop_obj.keyframe_insert('hide_render', frame=6)
    pop_seen = pop_mod.run_popping_check(scene)
    assert len(pop_seen['faults']) == 1 and pop_seen['faults'][0]['object'] == 'PopBox', pop_seen
    _box(scene, 'BlockerWall', (0.0, -2.5, 1.0), (4.0, 0.2, 4.0), mat)
    pop_hidden = pop_mod.run_popping_check(scene)
    assert len(pop_hidden['faults']) == 0 and pop_hidden['hidden'] == 1, pop_hidden

    # 5. Seated check & people_touch_check: seated rig on bench passes; removing bench flags unsupported.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, 3
    mat = bpy.data.materials.new('SeatMat')
    seat = _box(scene, 'BenchTop', (0.0, 0.0, 0.40), (1.0, 0.5, 0.10), mat)  # top at z=0.45
    arm = bpy.data.armatures.new('ActorRig')
    rig = bpy.data.objects.new('Actor rig', arm)
    scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode='EDIT')
    for b_name, head in (('hips', (0.0, 0.0, 0.55)), ('left_knee', (0.1, 0.3, 0.45)),
                         ('right_knee', (-0.1, 0.3, 0.45)), ('left_hand', (0.55, 0.0, 0.40))):
        eb = arm.edit_bones.new(b_name)
        eb.head = head
        eb.tail = (head[0], head[1], head[2] + 0.06)
    bpy.ops.object.mode_set(mode='OBJECT')
    actor = _box(scene, 'Actor', (0.55, 0.0, 0.40), (0.3, 0.3, 0.3), mat)
    actor.parent = rig
    vg = actor.vertex_groups.new(name='left_hand')
    vg.add(list(range(len(actor.data.vertices))), 1.0, 'REPLACE')
    assert len(seated_mod.run_seated_check(scene, frames=[1])['faults']) == 0
    touch_rep = touch_mod.run_people_touch_check(scene, step=2)
    assert len(touch_rep['faults']) == 1 and touch_rep['faults'][0]['who'] == 'Actor: hand', touch_rep
    bpy.data.objects.remove(seat, do_unlink=True)
    seated_bad = seated_mod.run_seated_check(scene, frames=[1])
    assert len(seated_bad['faults']) == 1 and seated_bad['faults'][0]['actor'] == 'Actor', seated_bad

    # 5b. A person's own hand in the own shoulder bag is caught with its depth; beside the bag it passes.
    bpy.data.objects.remove(actor, do_unlink=True)
    solids = (('hips', (0.0, 0.0, 0.0), (0.30, 0.20, 0.30), 0.6),       # skinned hips: blended weights
              ('hips', (0.25, 0.0, 0.0), (0.10, 0.30, 0.22), 1.0),      # the bag, rigid on the hips
              ('left_hand', (0.30, 0.0, 0.0), (0.06, 0.06, 0.10), 1.0))  # reaches 30 mm into its side
    box_faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    v_all, f_all, w_all = [], [], []
    for b_name, at, size, w in solids:
        f_all += [tuple(i + len(v_all) for i in f) for f in box_faces]
        v_all += [tuple(c + s * k for c, s, k in zip(at, size, (x, y, z)))
                  for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5)]
        w_all += [(b_name, w)] * 8
    me = bpy.data.meshes.new('BagWearer')
    me.from_pydata(v_all, [], f_all)
    wearer = bpy.data.objects.new('BagWearer', me)
    wearer.parent = rig
    scene.collection.objects.link(wearer)
    for b_name in ('hips', 'left_hand', 'left_knee'):
        wearer.vertex_groups.new(name=b_name)
    for i, (b_name, w) in enumerate(w_all):
        wearer.vertex_groups[b_name].add([i], w, 'REPLACE')
        if w < 1.0:
            wearer.vertex_groups['left_knee'].add([i], 1.0 - w, 'REPLACE')
    own = touch_mod.run_people_touch_check(scene, actors=[wearer], step=2)['faults']
    assert [r['key'] for r in own] == ['BagWearer: hand | self: worn on hips'], own
    assert own[0]['frames'] == 2 and abs(own[0]['depth_mm'] - 30.0) < 2.0, own
    for i in range(16, 24):
        me.vertices[i].co.x += 0.05
    assert touch_mod.run_people_touch_check(scene, actors=[wearer], step=2)['faults'] == []

    # 6. People cloth check: inner layer poking outside outer layer facing camera is caught.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, 2
    cam = bpy.data.objects.new('Cam', bpy.data.cameras.new('Cam'))
    cam.location = (0.0, -3.0, 0.0)
    scene.collection.objects.link(cam)
    scene.camera = cam
    rig = bpy.data.objects.new('Rig', bpy.data.armatures.new('Rig'))
    scene.collection.objects.link(rig)
    # Concentric boxes: layer 0 inner (0.40), layer 1 outer (0.44).
    me = bpy.data.meshes.new('Dressed')
    v_in = [(x, y, z) for x in (-0.20, 0.20) for y in (-0.20, 0.20) for z in (-0.20, 0.20)]
    v_out = [(x, y, z) for x in (-0.22, 0.22) for y in (-0.22, 0.22) for z in (-0.22, 0.22)]
    f_box = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    faces_all = f_box + [tuple(i + 8 for i in f) for f in f_box]
    me.from_pydata(v_in + v_out, [], faces_all)
    me.attributes.new('layer', 'INT', 'FACE').data.foreach_set('value', [0] * 6 + [1] * 6)
    ob = bpy.data.objects.new('Dressed', me)
    ob.parent = rig
    scene.collection.objects.link(ob)
    ob.vertex_groups.new(name='spine_2').add(list(range(len(me.vertices))), 1.0, 'REPLACE')
    clean_cloth = cloth_mod.run_people_cloth_check(scene, frames=[1])
    assert clean_cloth['faults'] == [], clean_cloth
    # Now poke inner front (-Y) face 10 mm outside outer front (-Y = -0.22 -> -0.23) via shape key at frame 2.
    ob.shape_key_add(name='Basis')
    sk = ob.shape_key_add(name='Poke')
    for idx in range(8):
        if sk.data[idx].co.y < 0:
            sk.data[idx].co.y = -0.23
    sk.value = 0.0
    sk.keyframe_insert('value', frame=1)
    sk.value = 1.0
    sk.keyframe_insert('value', frame=2)
    bad_cloth = cloth_mod.run_people_cloth_check(scene, frames=[2])
    assert any(r['kind'] == 'cloth' and r['detail'] == '0>1' for r in bad_cloth['faults']), bad_cloth

    # 7. People moves check: calibrated forearm turn (25 deg) and elbow jump (9 cm) limits.
    route = Route([([(0.0, 0.0), (0.0, 2.5)], 1.15, 0.0)], seed=5)
    ts_m = np.arange(0.0, route.end, 1.0 / 24.0)
    idx_map = [MOVEMENT_BONES.index(b) for b in moves_mod.BONES]
    mat_m = sample_joints(route, ts_m, MOVEMENT_BONES)[:, idx_map]
    f_clean, _ = moves_mod.judge_skeleton(mat_m, np.arange(1, len(ts_m) + 1))
    assert 'elbow jump R' not in f_clean and 'turn forearmR' not in f_clean, f_clean
    mat_bad = mat_m.copy()
    mat_bad[10, moves_mod.BONE_IDX['forearmR'], :, 3] += np.array((0.0, 0.14, 0.0))
    f_bad, _ = moves_mod.judge_skeleton(mat_bad, np.arange(1, len(ts_m) + 1))
    assert 'elbow jump R' in f_bad and f_bad['elbow jump R'][0] > 0.09, f_bad

    print(f'PASS scene_contacts, solid_check, moving_check, clear_check, popping_check, seated_check, '
          f'people_touch/cloth/moves and gate: overlap_depth={hits_solid[0]["depth_mm"]:.1f} mm')


if __name__ == '__main__':
    main()
