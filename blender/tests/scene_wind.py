# SPDX-License-Identifier: GPL-3.0-or-later
"""One front passes pinned cloth, foliage, loose leaves, a coat and two plumes."""
import json
from math import pi
from pathlib import Path
import sys
import tomllib

import bpy
from mathutils import Vector
import numpy as np

sys.path.append(str(Path(__file__).resolve().parents[1]))
from nengine.scene import foliage, lighting, made, render_speed, sea
from nengine.scene.rig import object_in
from nengine.scene.washing import hang_washing
from nengine.scene.wind import Wind, blow, drift_leaf, hem_air, plume
from nengine.solver import hem, snow


def rejected(fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except ValueError:
        return
    raise AssertionError(fn.__name__)


def mesh(name, x=0.):
    data = bpy.data.meshes.new(name)
    data.from_pydata([(0., 0., 0.), (.5, 0., 0.), (.5, 0., 1.), (0., 0., 1.)], [], [(0, 1, 2, 3)])
    o = object_in(scene.collection, name, data)
    o.location.x = x
    return o


def points(obj, frame):
    scene.frame_set(frame)
    live = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    p = np.empty((len(live.data.vertices), 3), 'f4')
    live.data.vertices.foreach_get('co', p.ravel())
    assert np.isfinite(p).all()
    return p


def inputs(obj):
    record = json.loads(obj['nengine_made'])
    assert record['engine'] == made.VERSION and obj['nengine_hash']
    return record['from']


def front():
    cfg = dict(speed=4., toward=90., gustiness=0., hour='afternoon',
               fronts=[dict(at=1., duration=.8, strength=1.)])
    wind = Wind(**cfg)
    assert wind.sources == Wind(**cfg).sources != Wind(**dict(cfg, fronts=[])).sources
    assert Wind(**dict(cfg, seed=3)).sources != wind.sources
    assert Wind(**dict(cfg, speed=4)).sources == wind.sources
    rejected(wind.velocity, (0., np.nan, 1.), first)
    assert np.allclose(Wind(3., 0., gustiness=0.).velocity((0., 0., 10.), first), (0., -3., 0.))
    peak, later = first + 24, first + 48
    assert np.allclose(wind.velocity((0., 0., 10.), peak), (8., 0., 0.))
    assert np.allclose(wind.velocity((4., 0., 10.), peak), (4., 0., 0.))
    assert np.allclose(wind.velocity((4., 0., 10.), later), (8., 0., 0.))
    assert np.allclose(wind.velocity((0., 0., 10.), peak), (8., 0., 0.))
    return wind


def cloth(wind):
    # An unconstrained sheet visibly moves its seam. A weighted one keeps it fixed.
    pins = [0., 0., 1., 1.]
    wrong = blow(mesh('Free'), wind, [1.] * 4, seconds=3.)
    assert np.linalg.norm(points(wrong, first)[0]) > .01
    for kind in ('flag', 'awning', 'tree', 'hair'):
        a, b = mesh(kind), mesh(kind, 4.)
        rejected(blow, a, wind, pins[:-1])
        blow(a, wind, pins, kind=kind, seconds=3., moving=kind == 'hair')
        blow(b, wind, pins, kind=kind, seconds=3.)
        assert inputs(a) == inputs(b) == wind.sources
        before, near, far = points(a, first), points(a, first + 31), points(b, first + 55)
        assert np.allclose(near[:2], [(0., 0., 0.), (.5, 0., 0.)])
        assert np.linalg.norm(near[2:] - before[2:]) > .001
        assert np.allclose(near, far, atol=2e-6), (kind, near, far)
        assert np.array_equal(near, points(a, first + 31))
        assert np.max(abs(near - points(a, first + 32))) < .1
        rejected(blow, a, wind, pins)
    # The native leaf and twig modifiers can use the same retarded arrival time.
    trees = [mesh('Canopy', x) for x in (0., 4.)]
    for o in trees:
        o.location.z = 2.
    stone = mesh('Stone')
    rig = foliage.apply_tree_foliage([*trees, stone], density=1., detail='Far', wind=wind)
    assert rig['lobes'] == trees and set(rig['skipped']) == {stone.name}
    mod = trees[0].modifiers['NE_LeafCanopy']
    ident = foliage._mod_sockets(mod.node_group)['Wind Strength']
    def strength(o, f):
        scene.frame_set(f)
        return getattr(o.modifiers['NE_LeafCanopy'].properties.inputs, ident).value
    assert strength(trees[0], first+26) > strength(trees[1], first+26)
    assert abs(strength(trees[0], first+26) - strength(trees[1], first+50)) < 1e-5
    phase = foliage._mod_sockets(mod.node_group)['Wind Phase']
    # Wind travels the extra four metres in one second. Remove the intentional
    # offset between adjacent crowns before comparing the two leaf phases.
    scene.frame_set(first+26)
    a, b = (getattr(o.modifiers[0].properties.inputs, phase).value for o in trees)
    assert abs(a - b + .45 - 2*pi/6) < 1e-5, (a, b)
    assert all(inputs(o) == wind.sources for o in trees)
    foliage.update_tree_foliage(rig, wind=0.)
    assert strength(trees[0], first+19) == 0.
    foliage.apply_tree_foliage(trees, wind=20., density=1., detail='Far')
    assert abs(strength(trees[1], first+20) - .2) < 1e-6
    calm = Wind(0., 90.)
    foliage.update_tree_foliage(rig, wind=calm)
    assert strength(trees[0], first+26) == 0. and inputs(trees[0]) == calm.sources
    print('PASS moving front, stationary seams, fabric, hair, trees and foliage')


def foliage_directions():
    crown = mesh('Canopy direction')
    crown.location.z = 3.
    rig = foliage.apply_tree_foliage([crown], density=30., wind=Wind(5., 0., gustiness=0.))
    def rotations(angle):
        foliage.update_tree_foliage(rig, wind=Wind(5., angle, gustiness=0.))
        scene.frame_set(first+15)
        return np.array([np.array(i.matrix_world)[:3, :3] for i in bpy.context.evaluated_depsgraph_get().object_instances
                         if i.is_instance and i.parent.original == crown])
    # Centre the wind probe on the origin so its clock cannot give away heading.
    crown.location.x = -.25
    bpy.context.view_layer.update()
    a, b, c = map(rotations, (0., 90., 180.))
    assert len(a) and a.shape == b.shape == c.shape
    assert not np.allclose(a, b) and not np.allclose(a, c)
    assert np.allclose(a, rotations(0.))


def shared_inputs(wind):
    def flakes(field):
        return snow.snowfall(((-1., -1., 0.), (1., 1., 4.)), 1., 12., wind=field).velocity
    assert np.array_equal(flakes(wind), flakes(wind.field))
    assert not np.allclose(flakes(wind), flakes(None))
    flag = blow(mesh('Floating flag'), wind, [0., 0., 1., 1.], seconds=.5)
    water = sea.bake_sea(seconds=.5, wind=Wind(3., 5.), resolution=24)
    sea.float_on(flag, water)
    assert inputs(flag)['sea'] == inputs(water)['sea'] and inputs(flag)['wind'] == wind.sources['wind']
    sea.float_on(flag, water)
    assert inputs(flag)['wind'] == wind.sources['wind']
    print('PASS snow and retained wind on a floating flag')


def animated():
    wind = Wind(4., 90., gustiness=0.)
    parent = object_in(scene.collection, 'Head', None)
    parent.rotation_euler.z = 0.
    parent.keyframe_insert('rotation_euler', frame=first)
    parent.rotation_euler.z = pi / 2
    parent.keyframe_insert('rotation_euler', frame=first+24)
    scene.frame_set(first+11, subframe=.5)
    hair = mesh('Hair ends')
    hair.parent = parent
    rest = np.array([v.co[:] for v in hair.data.vertices])
    blow(hair, wind, [0., 0., 1., 1.], kind='hair', seconds=1., moving=True)
    assert (scene.frame_current, scene.frame_subframe) == (first+11, .5)
    sample = points(hair, first+24)
    shift = (sample - rest) @ np.array(hair.matrix_world.to_3x3()).T
    assert np.allclose(shift[:2], 0.) and np.all(shift[2:, 0] > 0.)
    assert abs(shift[2, 1] - shift[3, 1]) > .001, shift
    assert abs(shift[2, 0] - shift[3, 0]) < 1e-6
    print('PASS world direction on a turning head')


def washing(wind):
    fixed = [object_in(scene.collection, tag, None) for tag in ('Left', 'Right')]
    fixed[0].rotation_euler.z = pi / 2
    fixed[1].scale = (1., 2., 1.)
    fixed[0].location.x, fixed[1].location.y = 1., 2.
    cloth = [bpy.data.materials.new('Linen')]
    a, b = (0., 0., 3.), (0., 3., 3.)
    still = hang_washing(scene.collection, a, b, cloth, seconds=2., wind=0.)
    obj = hang_washing(scene.collection, a, b, cloth, seconds=2., wind=wind, anchors=fixed)
    assert inputs(obj) == wind.sources
    expected = points(still, first)
    delta = points(obj, first+31) - expected
    assert delta[:, 0].max() > .03 and delta[:, 0].min() > -1e-6
    line, = [o for o in scene.objects if o.type == 'CURVE']
    cord = np.array([p.co.xyz for p in line.data.splines[0].points])
    pins = np.interp(expected[:, 1], cord[:, 1], cord[:, 2]) - expected[:, 2] < .023
    assert pins.sum() > 20 and np.max(abs(delta[pins])) < .003
    ties = json.loads(line['nengine_tied'])
    assert [t['end'] for t in ties] == ['start', 'end'] and 'nengine_made' in line
    for target, tie, world, i in zip(fixed, ties, (a, b), (0, -1)):
        assert tie['to'] == target.name and not tie['bone']
        assert not np.allclose(tie['at'], world)
        assert np.allclose(target.matrix_world @ Vector(tie['at']), world, atol=1e-6)
        assert np.allclose(line.data.splines[0].points[i].co.xyz, world)
    rejected(made.tied, line, (fixed[0], a), (fixed[1], b, 'missing'))
    rejected(made.tied, line, (fixed[0], (0., 0., np.nan)), (fixed[1], b))
    assert json.loads(line['nengine_tied']) == ties
    bpy.ops.object.armature_add()
    rig = bpy.context.object
    bone = rig.pose.bones[0]
    hook = mesh('Lead')
    made.tied(hook, (rig, (.1, .2, .3), bone.name), (fixed[1], (0., 0., 0.)))
    start = json.loads(hook['nengine_tied'])[0]
    assert start == dict(end='start', to=rig.name, bone=bone.name, at=[.1, .2, .3])
    print('PASS washing pins and two local line anchors')


def leaves_and_hems(wind):
    a, b, c = [mesh('Leaf') for _ in range(3)]
    ground = lambda x, y: .2 * x
    drift_leaf(a, wind, seconds=2., threshold=0., ground=ground)
    drift_leaf(b, wind, seconds=2., threshold=0., ground=ground, blocked=lambda x, y, f: x > .15)
    drift_leaf(c, wind, seconds=2., threshold=20.)
    scene.frame_set(first+48)
    assert a.location.x > .3 and 0 < b.location.x <= .15 and c.location.length == 0.
    assert abs(b.location.z - ground(*b.location.xy)) < 1e-5
    assert all(inputs(o) == wind.sources for o in (a, b, c))
    scene.frame_set(first+8)
    assert a.location.z > ground(*a.location.xy)
    scene.frame_set(first+48)
    assert b.location.x <= .15
    ring = np.arange(8) * pi / 4
    rest = np.zeros((8, 4, 3))
    rest[:, :, 0], rest[:, :, 2] = .24*np.cos(ring[:, None]), .24*np.sin(ring[:, None])
    rest[:, :, 1] = np.linspace(1., .6, 4)
    air = hem_air(wind)
    pressure = air(2.5, rest, np.zeros_like(rest))
    assert pressure[..., 0].mean() > 1. and np.max(abs(pressure)) <= 5.
    assert air(2.5, rest, np.full_like(rest, 12.))[0, 0, 0] < 0.
    hips = np.tile(np.eye(4), (6, 1, 1))
    legs = np.zeros((6, 2, 3, 3))
    legs[..., 1] = (.9, .45, .02)
    legs[:, :, :, 0] = np.array([-.08, .08])[:, None]
    no_air = hem.swing(rest, hips, legs, 1/24, warm=1)
    breeze = hem.swing(rest, hips, legs, 1/24, warm=1, air=air)
    assert np.isfinite(breeze).all() and np.max(abs(no_air - breeze)) > .001
    print('PASS leaf threshold, kerb, ground contact and hem acceleration')


def plumes():
    origin = (2., -1., 1.)
    wind = Wind(4., 207., gustiness=2., roughness='suburb', seed=42)
    rejected(plume, wind, origin, hold=.5)
    raw = np.array([wind.velocity((2., -1., 2.), f) for f in range(first, first+49)])
    assert np.any(raw @ wind.direction < np.sqrt(.75) * np.linalg.norm(raw, axis=1))
    for steam in (False, True):
        o = plume(wind, origin, seconds=2., count=20, steam=steam)
        assert inputs(o) == wind.sources
        series = np.array([points(o, f).reshape(-1, 4, 3).mean(1) for f in range(first, first+49)])
        p = series[:, 1:, :2]
        length = np.linalg.norm(p, axis=-1)
        assert length.max() > 1.
        assert np.all(p @ wind.direction[:2] >= np.sqrt(.75) * length - 1e-5)
        assert np.all(np.diff(series[..., 2], axis=1) > 0.)
        assert np.array_equal(series[13], points(o, first+13).reshape(-1, 4, 3).mean(1))
        assert np.abs(np.diff(series, axis=0)).max() < 1.
    still = plume(Wind(0., 90.), origin, seconds=.2, count=10)
    assert np.max(abs(points(still, first).reshape(-1, 4, 3).mean(1)[:, :2])) < 1e-6
    # Convert the fog grid to a temporary surface to check it without a render.
    volume = plume(wind, origin, seconds=.5, count=20, volume=True)
    tree = volume.modifiers[-1].node_group
    surface = tree.nodes.new('GeometryNodeVolumeToMesh')
    result = next(n for n in tree.nodes if n.type == 'GROUP_OUTPUT')
    tree.links.new(tree.nodes['Smoke volume'].outputs[0], surface.inputs['Volume'])
    tree.links.new(surface.outputs['Mesh'], result.inputs[0])
    vertices = points(volume, first + 7)
    assert len(vertices) > 0 and np.ptp(vertices[:, 2]) > .25
    print('PASS smoke and steam hold within 30 degrees, vertical in calm air')


def lamps():
    def lamp(name, kind='AREA', collection=None):
        o = object_in(collection or scene.collection, name, bpy.data.lights.new(name, kind))
        o.data.use_shadow_jitter = False
        o.data.use_shadow = True
        return o

    # A material supplied only through a modifier input must reach the cache check.
    crown = next(o for o in scene.objects if o.get('ne_foliage_kind'))
    mod = crown.modifiers['NE_LeafCanopy']
    slot = getattr(mod.properties.inputs, foliage._mod_sockets(mod.node_group)['Material'])
    leaf = bpy.data.materials.new('Clear leaf')
    leaf.use_transparent_shadow = True
    slot.value = leaf
    alpha = leaf.node_tree.nodes['Principled BSDF'].inputs['Alpha']
    alpha.default_value = .2
    assert leaf.name in render_speed.check_shadow_cache(scene)['transparent_materials']
    alpha.default_value = 1.
    assert leaf.name not in render_speed.check_shadow_cache(scene)['transparent_materials']
    lit = lighting.mark_practical(lamp('Lantern', 'POINT'))
    hidden, off, sun, glint = lamp('Hidden'), lamp('Off'), lamp('Sun', 'SUN'), lamp('Glint')
    hidden.hide_render, off.data.energy, glint.data.use_shadow = True, 0., False
    outside = lamp('Both scenes')
    bpy.data.scenes.new('Elsewhere').collection.objects.link(outside)
    col = bpy.data.collections.new('Light source')
    instance = object_in(scene.collection, 'Fixture', None)
    instance.instance_type, instance.instance_collection = 'COLLECTION', col
    spot = lamp('Nested spot', 'SPOT', col)
    excluded = lamp('Excluded')
    shared = object_in(scene.collection, 'Linked copy', excluded.data)
    edited = lighting.mark_practical(lamp('Edited'))
    edited.data.energy *= 2.
    assert render_speed.check_shadow_cache(scene)['jittered_lights'] == []
    rejected(lighting.night_shadows, radius=-1.)
    report = lighting.night_shadows(scene, select=lambda o: o != excluded, hour='night')
    assert report['changed'] == sorted([lit.name, spot.name]), report
    excluded_lamps = (hidden, off, sun, glint, outside, excluded, shared, edited)
    assert set(report['skipped']) == {o.name for o in excluded_lamps}
    assert not any(o.data.use_shadow_jitter for o in excluded_lamps)
    assert all(o.data.shadow_filter_radius == 2. and inputs(o)['hour'] == 'night' for o in (lit, spot))
    assert render_speed.check_shadow_cache(scene)['jittered_lights'] == report['changed']
    assert not lighting._lamp_edited(lit.data)
    print('PASS night shadows', report)


if __name__ == '__main__':
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.frame_start, scene.frame_end, scene.render.fps = 5, 78, 24
    first = scene.frame_start
    scene.camera = object_in(scene.collection, 'Camera', bpy.data.cameras.new('Camera'))
    scene.camera.location = (0., -9., 5.)
    with (Path(made.__file__).parents[1] / 'blender_manifest.toml').open('rb') as f:
        assert made.VERSION == tomllib.load(f)['version']
    wind = front()
    shared_inputs(wind)
    foliage_directions()
    animated()
    cloth(wind)
    washing(wind)
    leaves_and_hems(wind)
    plumes()
    lamps()
