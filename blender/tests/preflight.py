# SPDX-License-Identifier: GPL-3.0-or-later
"""Fault/repair controls for the background preflight, run through tests/installed.py."""
from contextlib import redirect_stdout
import io
import json
import math
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

import bpy

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
from preflight import LEVELS, VERSION, join, run_preflight as check_scene, summary, units, work
from scene_contacts import _box
from gate import SceneIndex, run_gate
from nengine.checks import contacts as geometry
from nengine.checks.contacts import check_scene_contacts


def run_preflight(scene, **options):
    return check_scene(scene, all_checks=False, **options)


def fresh(frames=5):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end = 1, frames
    return scene


def mesh(scene, name, vertices, faces=(), edges=()):
    data = bpy.data.meshes.new(name)
    data.from_pydata(vertices, edges, faces)
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    return obj


def animated(obj, attr, *values):
    for f, value in enumerate(values, 1):
        setattr(obj, attr, value)
        obj.keyframe_insert(data_path=attr, frame=f)


def find(data, text, level='faults', frame=None):
    matches = [r for r in data[level] if text in r['key'] and (frame is None or r['frame'] == frame)]
    assert matches, (text, level, frame, data)
    return matches[0]


def clean(scene, **kw):
    data = run_preflight(scene, **kw)
    assert not data['faults'], data
    return data


def told(data):
    out = io.StringIO()
    with redirect_stdout(out):
        summary(data)
    return out.getvalue()


def camera(scene):
    cam = bpy.data.objects.new('Eye', bpy.data.cameras.new('Eye'))
    scene.collection.objects.link(cam)
    cam.location = (0, -5, 1)
    cam.rotation_euler = (-cam.location).to_track_quat('-Z', 'Y').to_euler()
    scene.camera = cam
    return cam


def rig(scene):
    obj = bpy.data.objects.new('Root', bpy.data.armatures.new('Root'))
    scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode='EDIT')
    bone = obj.data.edit_bones.new('left_hand')
    bone.head, bone.tail = (0, 0, 0), (0, 1, 0)
    bpy.ops.object.mode_set(mode='OBJECT')
    return obj


def obstacles():
    s = fresh()
    body = _box(s, 'A', (0, 0, 0))
    # The armature deforms the body but is not its parent.
    body.modifiers.new('Bind', 'ARMATURE').object = rig(s)
    animated(body, 'location', (-4, 0, 0), (0, 0, 0), (4, 0, 0))
    pot = _box(s, 'Glow', (.5, 0, 0), (.012, .012, .012))
    s.frame_set(4, subframe=.25)
    clean(s, quick=True)
    report = run_preflight(s)
    row = find(report, 'A / Glow', frame=2)
    assert row['frames'] == 1 and s.frame_current == 4 and abs(s.frame_subframe-.25) < .001
    assert check_scene_contacts(s, target_pattern='^A$', step=1)[0]['first_frame'] == 2
    pot.location.y = 2
    clean(s)
    pot.location.y = 0
    pot['ne_check_ignore'] = True
    find(clean(s), 'Glow', 'excluded')
    pet = _box(s, 'Dog', (.6, 0, 0))
    pet['nengine_actor'] = 'dog'
    find(run_preflight(s), 'actors intersect', frame=2)
    pet.location.y = 3
    clean(s)
    pet.location.y = 0
    animated(pet, 'hide_render', True, False, True)
    s.frame_set(1)
    assert pet in SceneIndex(s).visible_objects
    find(run_preflight(s), 'actors intersect', frame=2)
    pet.location.y = 3
    clean(s)


def placement():
    s = fresh()
    person = _box(s, 'Figure', (0, 0, 0))
    person['nengine_actor'] = True
    obstacle = _box(s, 'Prop', (0, 0, 0))
    group = bpy.data.collections.new('Group')
    group.objects.link(obstacle)
    s.collection.objects.unlink(obstacle)
    for index, x in enumerate((3., .75)):
        copy = bpy.data.objects.new(f'Copy {index}', None)
        copy.instance_type, copy.instance_collection = 'COLLECTION', group
        copy.location.x = x
        s.collection.objects.link(copy)
    find(run_preflight(s), 'Copy 1 / Prop')
    copy.hide_render = True
    find(clean(s), 'Copy 1 / Prop', 'excluded')
    copy.hide_render = False
    find(run_preflight(s), 'Copy 1 / Prop')
    copy.location.x = 3
    clean(s)


def broad_phase():
    s = fresh(2)
    person = _box(s, 'Traveller', (0, 0, 0))
    person['nengine_actor'] = True
    # Both sides belong to one static object. The first frame's crop misses the far side.
    points = [(p.co.x+x, p.co.y, p.co.z) for x in (-4, 4) for p in person.data.vertices]
    faces = [tuple(i+base for i in poly.vertices) for base in (0, 8) for poly in person.data.polygons]
    wall = mesh(s, 'Joined', points, faces)
    animated(person, 'location', (-3.25, 0, 0), (3.25, 0, 0))
    assert check_scene_contacts(s, target_pattern='Traveller', step=1)[0]['frames'] == 2
    assert find(run_preflight(s), 'Traveller / Joined')['frames'] == 2
    wall.location.y = 2
    assert not check_scene_contacts(s, target_pattern='Traveller', step=1)
    clean(s)
    # Boxes meet in empty space between the two sides.
    wall.location.y = 0
    animated(person, 'location', (0, 0, 0), (0, 0, 0))
    clean(s)
    # A zero-thickness partition still crosses the actor.
    panel = mesh(s, 'Sheet', [(0, -1, -1), (0, 1, -1), (0, 1, 1), (0, -1, 1)], [(0, 1, 2, 3)])
    find(run_preflight(s), 'Traveller / Sheet')
    panel.location.x = 2
    clean(s)
    tiny = _box(s, 'Inset', (0, 0, 0), (.02, .02, .02))
    find(run_preflight(s), 'contained mesh')
    tiny.location.x = 1
    clean(s)
    # A measured empty region can be reused only until the body leaves it.
    panel.hide_render = True
    tiny.hide_render = True
    animated(person, 'location', (0, 0, 0), (3.25, 0, 0))
    find(run_preflight(s), 'Traveller / Joined', frame=2)
    animated(person, 'location', (0, 0, 0), (0, 0, 0))
    clean(s)


def broken_instance():
    s = fresh()
    actor = _box(s, 'Figure', (0, 0, 0))
    actor['nengine_actor'] = True
    bad = _box(s, 'Unavailable', (.6, 0, 0))
    _box(s, 'Real obstacle', (-.6, 0, 0))
    empty = bpy.data.objects.new('No geometry', None)
    s.collection.objects.link(empty)
    extract = geometry._eval_world_triangles

    def unavailable(surface):
        # Exercise Blender's own conversion failure for one invalid evaluated source.
        if surface.object.original == bad:
            surface.object = empty
        return extract(surface)

    with patch.object(geometry.Surface.mesh, 'func', unavailable):
        data = run_preflight(s)
        failure = find(data, 'Object does not have geometry data', 'unmeasured')
        assert 'Unavailable' in failure['key'] and failure['frames'] == 5
        find(data, 'Figure / Real obstacle')
    repaired = run_preflight(s)
    assert not any('geometry unavailable' in r['key'] for r in repaired['unmeasured'])
    find(repaired, 'Figure / Unavailable')


def humanoid(scene, seated=False):
    owner = rig(scene)
    owner.hide_render = True
    bpy.ops.object.mode_set(mode='EDIT')
    for name, head in [('hips', (0, 0, .56 if seated else .9)), ('head', (0, 0, 1.3)), ('spine_2', (0, 0, 1.15)),
                       ('left_knee', (.1, .1, .48)), ('right_knee', (-.1, .1, .48)),
                       ('left_foot', (.1, 0, .09)), ('right_foot', (-.1, 0, .09)), ('right_hand', (.25, 0, .95))]:
        bone = owner.data.edit_bones.new(name)
        bone.head, bone.tail = head, (head[0], head[1]+.1, head[2])
    bpy.ops.object.mode_set(mode='OBJECT')
    body = _box(scene, 'Figure', (0, 0, .75), (.5, .5, 1.5))
    body.parent = owner
    return body


def contact_intent():
    for name, position, size in [('Table', (0, 0, .56), (.8, .8, .03)), ('Post', (.24, 0, .35), (.04, .04, .7)),
                                 ('Pot', (.2, 0, .045), (.3, .3, .09)), ('Wall', (.25, 0, .95), (.02, .2, .2))]:
        s = fresh(2)
        camera(s).rotation_euler = (math.pi/2, 0, 0)
        s.camera.location.z = .75
        body = humanoid(s, seated=name in ('Table', 'Post'))
        prop = _box(s, name, position, size)
        find(run_preflight(s), f'Figure / {name}')
        prop.location.x = 2
        clean(s)
    prop.location = (.25, 0, .95)
    mat = bpy.data.materials.new('Mist')
    mat.use_nodes = True
    mat.node_tree.nodes.get('Principled BSDF').inputs['Alpha'].default_value = .15
    prop.data.materials.append(mat)
    prop.visible_shadow = False
    find(clean(s), 'transparent effect', 'notes')
    prop.visible_shadow = True
    find(run_preflight(s), 'Figure / Wall')
    prop.scale = (.5, .03, .03)
    find(clean(s), 'small or off camera', 'notes')
    prop.scale = (1, 1, 1)
    screen = _box(s, 'Screen', (0, -2, 1), (3, .1, 3))
    find(clean(s), 'occluded', 'notes')
    screen.hide_render = True
    find(run_preflight(s), 'Figure / Wall')
    body.parent.location.x = 10
    find(clean(s), 'actor off camera', 'excluded')
    body.parent.location.x = 0
    prop.location.x = 3
    floor = _box(s, 'Ground', (0, 0, -.08), (5, 5, .2))
    find(run_preflight(s), 'Figure / Ground')
    floor['ne_ground'] = True
    data = clean(s)
    find(data, 'declared contact | Figure / Ground', 'notes')
    assert 'Figure / Ground' not in told(data)
    crate = _box(s, 'Crate', (.449, 0, .8), (.4, .4, .4))
    data = clean(s)
    assert find(data, 'shallow contact | Figure / Crate', 'notes')['value'] >= 30
    assert 'shallow contact | Figure / Crate' in told(data)
    crate.location.z = .08
    crate.scale.z = .5
    assert 'Figure / Crate' not in told(clean(s))
    crate.hide_render = True
    body.parent.location.z = -.3
    find(run_preflight(s), 'Figure / Ground')
    body.parent.location.z = 0
    clean(s)


def support():
    from seated_check import run_seated_check
    for seated in (True, False):
        s = fresh(4)
        camera(s)
        body = humanoid(s, seated)
        if seated:
            body.location.z, body.scale.z = .9, 2/3
        _box(s, 'Support', (0, 0, .3 if seated else -.1), (5, 5, .2))
        body.parent.location.z = .1 if seated else .2
        find(run_preflight(s), 'above seat' if seated else 'floating')
        if seated:
            assert run_seated_check(s)['faults']
        body.parent.location.z = 0
        clean(s)
        if seated:
            assert not run_seated_check(s)['faults']
    animated(body, 'hide_render', True, True, False, False)
    find(run_preflight(s), 'appears | Figure', frame=3)
    split = [work(u) for u in units(1, 4, 2)]
    find(join(split[::-1]), 'appears | Figure', frame=3)
    animated(body, 'hide_render', False, False, False, False)
    clean(s)
    s.frame_end, s.render.fps = 19, 6
    animated(body.parent, 'location', *((f*.07, 0, 0) for f in range(19)))
    short = run_preflight(s, end=8)
    find(short, 'sliding feet')
    assert not any('frozen' in r['key'] for r in short['faults'])
    data = run_preflight(s)
    find(data, 'sliding feet')
    find(data, 'frozen')
    # Vary foot motion relative to the travelling pelvis.
    animated(body.parent.pose.bones['left_foot'], 'location', *((math.sin(i)*.1, 0, 0) for i in range(19)))
    clean(s)


def carried_passengers():
    s = fresh(19)
    s.render.fps = 6
    body = humanoid(s)
    rig = body.parent
    group = bpy.data.collections.new('Moving deck')
    for o in (body, rig):
        group.objects.link(o)
        s.collection.objects.unlink(o)
    deck = bpy.data.objects.new('Carrier', None)
    deck.instance_type, deck.instance_collection = 'COLLECTION', group
    s.collection.objects.link(deck)
    animated(deck, 'location', *((n*.08, 0, 0) for n in range(19)))
    data = run_preflight(s)
    find(data, 'frozen')
    assert not any('sliding' in r['key'] for r in data['faults'])
    animated(rig, 'location', *((n*.08, 0, 0) for n in range(19)))
    find(run_preflight(s), 'sliding')
    animated(rig.pose.bones['left_foot'], 'location', *((math.sin(i)*.1, 0, 0) for i in range(19)))
    clean(s)


def seat_and_arms():
    s = fresh(2)
    camera(s)
    body = humanoid(s, True)
    body.location.z, body.scale.z = .88, 2/3
    plank = _box(s, 'Plank', (0, 0, .3), (1., 1., .2))
    data = clean(s)
    find(data, 'level seat', 'notes')
    assert 'level seat | Figure / Plank' in told(data)
    plank['ne_seat'] = True
    assert 'Figure / Plank' not in told(clean(s))
    del plank['ne_seat']
    plank.location.z += .1
    find(run_preflight(s), 'Figure / Plank')
    plank.location.z -= .1
    body.parent.pose.bones['left_foot'].location.z = .3
    body.parent.pose.bones['right_foot'].location.z = .3
    find(run_preflight(s), 'Figure / Plank')

    s = fresh(2)
    figures = [_box(s, f'Part {i}', (i*.15, 0, 0), (.2, .2, .2)) for i in range(2)]
    for o in figures:
        o['nengine_actor'] = True
        o.vertex_groups.new(name='left_hand').add(list(range(8)), 1., 'REPLACE')
    find(clean(s), 'linked hands', 'notes')
    figures[0].vertex_groups[0].name = 'left_knee'
    find(run_preflight(s), 'actors intersect')

    # Linked arms do not excuse trunks, legs or whole skirts that cut each other.
    def person(name, *parts):
        corners = ((0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1))
        faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
        obj = mesh(s, name, [tuple(l+c*(h-l) for l, h, c in zip(lo, hi, k)) for _, lo, hi in parts for k in corners],
                   [tuple(v+8*n for v in f) for n in range(len(parts)) for f in faces])
        for n, (group, *_) in enumerate(parts):
            obj.vertex_groups.new(name=group).add(list(range(8*n, 8*n+8)), 1., 'REPLACE')
        obj['nengine_actor'] = True
        return obj
    s = fresh(2)
    person('First', ('spine_1', (0, 0, 1), (.3, .2, 1.5)), ('left_hand', (.3, .05, 1.2), (.42, .1, 1.3)), ('hem_3', (0, 0, .5), (.35, .2, .9)))
    other = person('Second', ('spine_1', (.5, 0, 1), (.8, .2, 1.5)), ('right_elbow', (.38, .02, 1.22), (.5, .08, 1.28)),
                   ('right_hand', (.41, .06, 1.24), (.44, .12, 1.27)), ('hem_9', (.45, .1, .5), (.8, .3, .9)))
    find(clean(s), 'linked hands', 'notes')
    other.location.x = -.25
    find(run_preflight(s), 'actors intersect')
    other.location.x = -.12
    find(run_preflight(s), 'actors intersect')  # The skirts meet over 40 cm.
    for v in other.data.vertices[-8:]: v.co.z = min(v.co.z, .6)
    find(clean(s), 'linked hands', 'notes')


def pop_size():
    s = fresh(4)
    camera(s)
    obj = _box(s, 'Part', (0, 0, 0))
    animated(obj, 'hide_render', True, True, False, False)
    assert find(run_preflight(s), 'appears | Part', frame=3)['value'] > 5
    obj.scale = (.005,)*3
    assert find(clean(s), 'appears | Part', 'notes', 3)['value'] < 5
    obj.scale = (1,)*3
    mat = bpy.data.materials.new('Vapour')
    mat.use_nodes = True
    mat.node_tree.nodes.get('Principled BSDF').inputs['Alpha'].default_value = .15
    obj.data.materials.append(mat)
    obj.visible_shadow = False
    find(clean(s), 'appears | Part', 'notes')
    obj.visible_shadow = True
    find(run_preflight(s), 'appears | Part')


def open_hull():
    s = fresh(2)
    camera(s)
    gull = _box(s, 'Glider', (0, 0, 0), (.1, .4, .2))
    gull['nengine_actor'] = 'animal'
    hull = _box(s, 'Hull', (0, 0, 0), (3, 1.4, .9))
    vertices = [v.co[:] for v in hull.data.vertices]
    faces = [p.vertices[:] for p in hull.data.polygons][:-1]
    hull.hide_render = True
    mesh(s, 'Open hull', vertices, faces)
    find(run_preflight(s), 'contained mesh | Glider / Open hull')
    gull.location.z = .7
    clean(s)


def anchor_checks():
    s = fresh(2)
    wrist = rig(s)
    cup = _box(s, 'Cup', (0, -.16, 0), (.05, .05, .09))
    clean(s)
    start = dict(end='start', to=wrist.name, bone='left_hand', at=[0, 0, 0])
    cup['nengine_tied'] = json.dumps([start])
    find(run_preflight(s), 'detached start | Cup')
    cup.location.y = 0
    clean(s)
    cup.hide_render = True
    near = _box(s, 'Moss', (1, 0, 0), (.4, .2, .4))
    far = _box(s, 'Tide', (4, 0, 0), (.4, .2, .4))
    near['nengine_actor'] = far['nengine_actor'] = 'dog'
    leash = mesh(s, 'Cord', [(0, 0, 0), (4, 0, 0)], edges=[(0, 1)])
    end = dict(end='end', to=far.name, bone='', at=[0, 0, 0])
    leash['nengine_tied'] = json.dumps([start, end])
    find(run_preflight(s), 'wrong lead target')
    leash.data.vertices[1].co.x = 1
    end['to'] = near.name
    leash['nengine_tied'] = json.dumps([start, end])
    clean(s)
    near['nengine_owner'] = 'Elsewhere'
    find(run_preflight(s), 'wrong lead target')
    near['nengine_owner'] = wrist.name
    clean(s)
    near.location.x = 6
    assert find(run_preflight(s), 'detached end')['value'] == 5000
    near.location.x = 1
    clean(s)
    pot = _box(s, 'Pot', (.9, 0, 0), (.3, .3, .5))
    find(run_preflight(s), 'Moss / Pot')
    pot.location.y = 2
    clean(s)


def links():
    s = fresh()
    wrist = rig(s)
    wrist.location = (0, 1, 0)
    collar = bpy.data.objects.new('Anchor', None)
    s.collection.objects.link(collar)
    collar.location = (2, 0, 0)
    data = bpy.data.curves.new('Path', 'CURVE')
    data.dimensions = '3D'
    spline = data.splines.new('POLY')
    spline.points.add(1)
    spline.points[0].co, spline.points[1].co = (0, 1, 0, 1), (2, 0, 0, 1)
    line = bpy.data.objects.new('Path', data)
    s.collection.objects.link(line)
    find(clean(s), 'line without nengine_tied', 'unmeasured')
    rows = [dict(end='end', to=collar.name, bone='', at=[0, 0, 0]),
            dict(end='start', to=wrist.name, bone='left_hand', at=[0, 0, 0])]
    line['nengine_tied'] = json.dumps(rows)
    animated(collar, 'location', (2, 0, 0), (7, 0, 0), (2, 0, 0))
    assert find(run_preflight(s), 'detached end', frame=2)['value'] == 5000
    collar.animation_data_clear()
    collar.location.x = 2
    clean(s)
    wrist.location.z = 1
    find(run_preflight(s), 'detached start')
    wrist.location.z = 0
    clean(s)
    line['nengine_tied'] = json.dumps(rows[:1])
    find(run_preflight(s), 'invalid tie')
    line['nengine_tied'] = json.dumps(rows)
    wire = mesh(s, 'Mesh line', [(0, 1, 0), (2, 0, 0)], edges=[(0, 1)])
    wire['nengine_tied'] = json.dumps(rows)
    wire.location.y = .1
    find(run_preflight(s), 'detached start | Mesh line')
    wire.location.y = 0
    clean(s)
    rows[1]['bone'] = 'missing'
    wire['nengine_tied'] = json.dumps(rows)
    find(run_preflight(s), 'invalid tie')
    rows[1]['bone'] = 'left_hand'
    wire['nengine_tied'] = json.dumps(rows)
    clean(s)
    tube = mesh(s, 'Tube', [(x, y+dy, dz) for x, y in ((0, 1), (2, 0))
                           for dy, dz in ((-.01, -.01), (.01, -.01), (.01, .01), (-.01, .01))],
                [(i, (i+1)%4, 4+(i+1)%4, 4+i) for i in range(4)])
    tube['nengine_tied'] = json.dumps(rows)
    tube.location.y = 1
    find(run_preflight(s), 'detached end | Tube')
    tube.location.y = 0
    clean(s)


def waves():
    s = fresh()
    sea = mesh(s, 'Surface', [(-2, -2, 0), (2, -2, 0), (2, 2, 0), (-2, 2, 0)], [(0, 1, 2, 3)])
    sea['nengine_sea'] = True
    sea.shape_key_add(name='Basis')
    key = sea.shape_key_add(name='Crest')
    for p in key.data:
        p.co.z = .4
    animated(key, 'value', 0., 1., 0.)
    rider = _box(s, 'Hull', (0, 0, .1), (.2, .2, .2))
    rider['nengine_float'] = .1
    data = run_preflight(s)
    find(data, 'below wave', frame=2)
    find(data, 'submerged', frame=2)
    animated(rider, 'location', (0, 0, .1), (0, 0, .5), (0, 0, .1))
    clean(s)
    rider['nengine_float'] = -.1
    find(run_preflight(s), 'above wave')
    rider['nengine_float'] = .1
    clean(s)


def builds():
    s = fresh()
    part = bpy.data.collections.new('Part')
    s.collection.children.link(part)
    for key in ('sea', 'wind', 'people', 'hour'):
        s['nengine_made'] = json.dumps({'what': 'scene', 'from': {key: 'a'*64}, 'engine': VERSION})
        part['nengine_made'] = json.dumps({'what': 'part', 'from': {key: 'b'*64}, 'engine': VERSION})
        find(run_preflight(s), f'conflicting {key} source | Part')
        part['nengine_made'] = s['nengine_made']
        clean(s)
    part['nengine_made'] = json.dumps({'what': 'part', 'from': {}, 'engine': '0.0.0'})
    find(run_preflight(s), 'engine 0.0.0')
    part['nengine_made'] = '{'
    find(run_preflight(s), 'invalid nengine_made')
    part['nengine_made'] = s['nengine_made']
    clean(s)


def air():
    s = fresh()
    camera(s)
    s['nengine_wind'] = (1., 0., 0.)
    for i, name in enumerate(('Smoke', 'Flag', 'Leaves', 'Awning')):
        obj = mesh(s, name, [(0, 0, 0), (1, 0, 0), (.5, 0, .1)], [(0, 1, 2)])
        obj['nengine_wind'] = (-1., 0., 0.)
        obj['nengine_wind_points'] = (0, 1)
        find(run_preflight(s), f'opposes wind data | {name}')
        obj['nengine_wind'] = s['nengine_wind']
        clean(s)
        animated(obj, 'scale', (1, 1, 1), (-1, 1, 1), (1, 1, 1))
        data = run_preflight(s)
        find(data, f'geometry opposes wind | {name}', frame=2)
        find(data, f'opposes wind on camera | {name}', frame=2)
        obj.animation_data_clear()
        obj.scale.x = 1
        clean(s)
    # The projected rise reverses the apparent direction despite a positive world-space dot product.
    s.camera.location = (5, -5, 5)
    s.camera.rotation_euler = (-s.camera.location).to_track_quat('-Z', 'Y').to_euler()
    s.camera.data.type, s.camera.data.ortho_scale = 'ORTHO', 25
    obj.data.vertices[1].co.z = 6
    obj.data.update()
    data = run_preflight(s)
    find(data, 'opposes wind on camera | Awning')
    assert not any('geometry opposes' in r['key'] for r in data['faults'])
    obj.data.vertices[1].co.z = 0
    obj.data.update()
    clean(s)


def made_air_and_water():
    """What the engine makes carries the marks that this check reads."""
    from nengine.scene.sea import bake_sea, float_on
    from nengine.scene.wind import Wind, blow, plume
    s = fresh(3)
    camera(s)
    wind = Wind(5., 90., scene=s)
    flag = mesh(s, 'Flag', [(0, 0, 0), (0, 0, .5), (1, 0, 0), (1, 0, .5)], [(0, 2, 3, 1)])
    blow(flag, wind, [0, 0, 1, 1], seconds=.1)
    plume(wind, (0, 1, 1), seconds=.1)
    data = clean(s)
    assert not any('wind' in r['key'].replace('window', '') for r in data['unmeasured']), data['unmeasured']
    flag.rotation_euler.z = math.pi
    find(run_preflight(s), 'geometry opposes wind | Flag')
    flag.rotation_euler.z = 0
    plume(Wind(5., 200., scene=s), (0, 2, 1), seconds=.1)
    find(run_preflight(s), 'conflicting wind source | Flag')
    plume(wind, (0, 2, 1), seconds=.1)
    bpy.data.objects.remove(s.objects['Smoke.001'])
    clean(s)
    sea = bake_sea(preset='harbour', width=8, length=8, resolution=16, seconds=.1, start=1, wind=wind)
    gull = _box(s, 'Gull', (1, 1, 0), (.2, .2, .2))
    float_on(gull, sea)
    assert not any('waterline' in r['key'] for r in clean(s)['unmeasured'])
    gull.constraints[0].mute = True
    gull.location.z = 1
    find(run_preflight(s), 'above wave | Gull')
    gull.constraints[0].mute = False
    clean(s)
    animated(gull, 'location', (1, 1, 0), (20, 1, 0), (1, 1, 0))
    find(run_preflight(s), 'outside sea mesh | Gull', frame=2)
    gull.animation_data_clear()
    gull.location = (1, 1, 1)
    float_on(gull, sea, length=.3, beam=.2)
    clean(s)
    gull.constraints[0].influence = 0
    find(run_preflight(s), 'above wave | Gull')
    sea.hide_render = True
    find(clean(s), 'need one evaluated sea | Gull', 'unmeasured')


def motion():
    s = fresh(19)
    s.render.fps = 6
    people = [_box(s, f'Player {i}', (3*i, 0, 0)) for i in range(3)]
    for ob in people:
        ob['nengine_actor'] = True
    find(run_preflight(s), 'frozen | Player 0')
    for i, obj in enumerate(people):
        animated(obj, 'location', *((i*3, 0, math.sin(f*.6)*.05) for f in range(19)))
    data = run_preflight(s)
    find(data, 'crowd in step')
    assert not any('frozen' in r['key'] for r in data['faults'])
    for i, obj in enumerate(people):
        animated(obj, 'location', *((i*3, 0, math.sin(f*.6+i*2)*.05) for f in range(19)))
    clean(s)


def omissions():
    s = fresh(5)
    prop = _box(s, 'Buoy', (0, 0, 0))
    animated(prop, 'location', (0, 0, .2), (0, 0, .3))
    s['nengine_made'] = json.dumps({'what': 'scene', 'from': {}, 'engine': VERSION})
    d = clean(s)
    for key in ('moving without nengine_actor', 'no declared waterline', 'no part trace', 'no actors identified'):
        find(d, key, 'unmeasured')
    assert 'moving without nengine_actor | Buoy' in told(d)
    camera(s)
    for i in range(12):
        animated(_box(s, f'Bush {i}', (i*.2-1, 3, 0), (.1, .1, .1)), 'rotation_euler', (0, 0, 0), (0, 0, .2))
    case = _box(s, 'Suitcase', (-1, 1, 0), (.3, .2, .5))
    animated(case, 'location', (-1, 1, 0), (0, 1, 0))
    text = told(clean(s))
    assert text.index('travelling without nengine_actor: Suitcase') < text.index('| Bush') and 'and 3 more' in text, text
    for o in list(s.objects):
        if o != prop: bpy.data.objects.remove(o)
    prop['nengine_actor'] = True
    prop['nengine_made'] = s['nengine_made']
    prop['nengine_float'] = .2
    d = clean(s)
    for key in ('moving without nengine_actor', 'no declared waterline', 'no part trace', 'no actors identified'):
        assert not any(key in r['key'] for r in d['unmeasured'])
    find(d, 'no garment layers', 'unmeasured')
    find(d, 'need one evaluated sea', 'unmeasured')
    find(d, 'popping_check.py', 'unmeasured')
    for tool in ('clear', 'natural_pose', 'people_touch', 'people_moves', 'people_cloth', 'seated', 'solid', 'moving'):
        find(d, tool+'_check.py', 'unmeasured')
    d['notes'] = [dict(key=f'visible | Actor {i}', frame=3, value=i, unit='px') for i in range(30)]
    text = told(d)
    assert text.startswith('NOT MEASURED:') and '30 visible' in text and text.count('visible | Actor') == 10
    assert 'and 20 more in the report' in text
    assert len(d['notes']) == 30


def neighbouring():
    for count, copies in [(2, 2), (11, 4)]:
        s = fresh(19)
        s.render.fps = 6
        actors = [_box(s, f'Subject {i}', (i*2, 0, 0)) for i in range(count)]
        for i, ob in enumerate(actors):
            ob['nengine_actor'] = True
            freq = .6 if i < copies else .6+i*.3
            animated(ob, 'location', *((i*2, 0, math.sin(f*freq)*.05) for f in range(19)))
        row = find(run_preflight(s), 'crowd in step | Subject 0 / Subject 1')
        assert row['frame'] == 1
        for i, ob in enumerate(actors):
            animated(ob, 'location', *((i*2, 0, math.sin(f*.6+i*.6)*.05) for f in range(19)))
        clean(s)


def hidden_rigs():
    from people_moves_check import run_people_moves_check
    from people_touch_check import run_people_touch_check
    from clear_check import run_clear_check
    s = fresh(6)
    body = humanoid(s)
    assert body.parent.hide_render
    assert body.name in run_people_moves_check(s)['by_actor']
    blocker = _box(s, 'Pillar', (.25, 0, .7), (.5, .8, .2))
    assert run_people_touch_check(s, ignore_pattern=None)['faults']
    assert run_clear_check(s, 'Figure')[0]['crossing_frames']
    blocker.location.x = 3
    assert not run_people_touch_check(s, ignore_pattern=None)['faults']
    assert not run_clear_check(s, 'Figure')
    body.hide_render = True
    assert body.name not in run_people_moves_check(s)['by_actor']


def coat():
    s = fresh()
    camera(s)
    points = [(x*r, y, z*r) for r, y in ((.05, 0), (.2, -.02))
              for x, z in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    obj = mesh(s, 'Dressed', points, [(0, 1, 2, 3), (4, 5, 6, 7)])
    obj.data.attributes.new('layer', 'INT', 'FACE').data.foreach_set('value', [0, 1])
    obj.vertex_groups.new(name='left_leg').add(list(range(4)), 1., 'REPLACE')
    obj['nengine_actor'] = True
    obj.shape_key_add(name='Basis')
    key = obj.shape_key_add(name='Step')
    for i in range(4):
        key.data[i].co.y = -.07
    animated(key, 'value', 0., 1., 0.)
    assert find(run_preflight(s), 'leg outside garment', frame=2)['value'] > 5.
    animated(key, 'value', 0., 0., 0.)
    clean(s)

    import numpy as np
    from mathutils.bvhtree import BVHTree
    from people_cloth_check import BodyClothProbe
    probe = BodyClothProbe(obj, legs_only=True)
    assert 1 in probe.slits and len(probe.under) == 4
    p = probe.rest.copy()
    p[:4, 1] -= .07
    front = np.array([0., -5., 0.])
    assert probe.leg_gap(p, front)[0]
    assert probe.leg_gap(p, np.array([50., .2, 0.]))[1] == 0.
    screen = BVHTree.FromPolygons([(x, -.1, z) for x, z in [(-1,-1), (1,-1), (1,1), (-1,1)]], [(0,1,2,3)])
    assert probe.leg_gap(p, front, screen)[1] == 0.
    hem = p.copy()
    hem[:4, 2] -= .26
    assert probe.leg_gap(hem, front)[1] == 0.
    near = p.copy()
    near[:4, 0] += .14
    near[:4, 2] += .14
    assert not probe.leg_gap(near, front)[0]
    del probe.under[3]
    assert probe.leg_gap(p, front)[0]
    del probe.under[2]
    assert not probe.leg_gap(p, front)[0]
    probe.slits.clear()
    assert probe.leg_gap(p, front)[0]


def night():
    s = fresh()
    s.render.engine = 'BLENDER_EEVEE'
    s['ne_light_preset'] = 'Street at Night'
    s.eevee.taa_render_samples = 64
    lamp = bpy.data.lights.new('Lantern', 'AREA')
    s.collection.objects.link(bpy.data.objects.new('Lantern', lamp))
    lamp.energy, lamp.use_shadow, lamp.use_shadow_jitter, lamp.shadow_filter_radius = 100, True, False, 1.
    find(clean(s), 'speckle risk', 'notes')
    lamp.use_shadow_jitter, lamp.shadow_filter_radius = True, 2.
    assert not clean(s)['notes']
    s.eevee.taa_render_samples = 1
    find(clean(s), 'speckle risk', 'notes')
    s.eevee.taa_render_samples = 64
    assert not clean(s)['notes']


def partial_gate():
    s = fresh()
    with TemporaryDirectory() as directory:
        root = Path(directory)
        caps, rules = root/'cap.json', root/'rules.json'
        caps.write_text('[]')
        rules.write_text(json.dumps({'paths': {'engine_repo': '.', 'checks_dir': '.'},
                                     'checks': [{'name': 'preflight'}]}))
        for options in ({'quick': True}, {'end': 2}, {}):
            report = clean(s, **options)
            find(report, 'no build traces', 'unmeasured')
            (root/'preflight-day.json').write_text(json.dumps(report))
            assert run_gate('day', caps, rules) == 1
        config = json.loads(rules.read_text())
        waived = [{'key': 'unmeasured | '+r['key'], 'reason': 'Empty diagnostic scene'} for r in report['unmeasured']]
        for rows, status in ((waived[:-1], 1), (waived, 0), (waived+[{'key': 'invalid', 'reason': ''}], 1),
                             ([dict(r, reason=None) for r in waived], 1)):
            config['allowed_faults'] = {'preflight': rows}
            rules.write_text(json.dumps(config))
            assert run_gate('day', caps, rules) == status
        config['allowed_faults'] = {'preflight': [{'pattern': '^unmeasured', 'reason': 'Empty diagnostic scene'}]}
        rules.write_text(json.dumps(config))
        for missing in (None, 'unknown', [{}], [{'key': True}]):
            data = dict(report, unmeasured=missing)
            (root/'preflight-day.json').write_text(json.dumps(data))
            assert run_gate('day', caps, rules) == 1
        for options in ({'quick': True}, {'end': 2}):
            (root/'preflight-day.json').write_text(json.dumps(clean(s, **options)))
            assert run_gate('day', caps, rules) == 1


def combined():
    import natural_pose_check
    s = fresh(5)
    camera(s)
    s.frame_set(2, subframe=.5)
    actor = _box(s, 'A [1]', (0, 0, 0), (1, .2, 1))
    actor['nengine_actor'] = True
    _box(s, 'Other', (.8, 0, 0), (1, .23, .8))
    expected = {'solid', 'moving', 'people_touch', 'people_moves', 'natural_pose', 'people_cloth', 'clear', 'seated'}
    failure = check_scene(s, all_checks=True)
    find(failure, 'check failed | natural_pose', 'unmeasured')
    assert set(failure['checks']) == expected - {'natural_pose'}
    assert failure['checks']['clear']['pairs'][0]['crossing_frames']
    assert failure['checks']['solid']['faults']
    assert s.frame_current == 2 and s.frame_subframe == .5
    with patch.object(natural_pose_check, 'run', return_value=dict(faults=[], actors=1)) as check:
        result = check_scene(s)
        check.assert_called_once_with(s, first=1, last=5, step=3)
        assert set(result['checks']) == expected
        assert result['checks']['natural_pose']['actors'] == 1
        assert not any('not run' in row['key'] for row in result['unmeasured'])
        json.dumps(result, allow_nan=False)
        assert not check_scene(s, quick=True)['checks']
        assert not check_scene(s, all_checks=False)['checks']
        assert check.call_count == 1


def workers():
    s = fresh(20)
    s.render.fps = 6
    s.frame_set(7, subframe=.5)
    for i in range(3):
        obj = _box(s, f'Figure {i}', (3*i, 0, 0))
        obj['nengine_actor'] = True
        animated(obj, 'location', *((i*3, 0, math.sin(f*.6)*.05) for f in range(20)))
    idle = _box(s, 'Still', (10, 0, 0))
    idle['nengine_actor'] = True
    _box(s, 'Prop', (10.8, 0, 0))
    prop = _box(s, 'Loose', (3.75, 0, 0))
    animated(prop, 'hide_render', True, False, True, True, False)
    baseline = run_preflight(s)
    find(baseline, 'frozen | Still')
    find(baseline, 'crowd in step')
    assert find(baseline, 'Still / Prop')['frames'] == 20
    reference = None
    for size in (20, 5, 3, 1):
        chunks = units(1, 20, size=size)
        results = [json.loads(json.dumps(work(json.loads(json.dumps(u))), allow_nan=False)) for u in reversed(chunks)]
        combined = join(results)
        for key in (*LEVELS, 'actor_by_surface', 'quick', 'partial', 'start', 'end'):
            assert combined[key] == baseline[key], (size, key, combined[key], baseline[key])
        if reference is None:
            reference = combined
        assert combined == reference == join(results[::-1])
        assert results[0] == work(chunks[-1])
        assert s.frame_current == 7 and s.frame_subframe == .5
    for bad in ([], results[1:], results[:-1], results[:7]+results[8:], results+[results[-1]]):
        try:
            join(bad)
        except ValueError:
            continue
        raise AssertionError('Missing or duplicate work accepted')


for test in (obstacles, placement, broad_phase, broken_instance, contact_intent, support, carried_passengers,
             seat_and_arms, pop_size, open_hull, anchor_checks, links, waves, builds, air, made_air_and_water, motion, neighbouring,
             coat, night, omissions, partial_gate, hidden_rigs, combined, workers):
    test()
    print('PASS', test.__name__)
