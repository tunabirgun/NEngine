# SPDX-License-Identifier: GPL-3.0-or-later
"""Compare independent water samples with the live mesh and its attached objects."""
import json
from math import pi, radians
from pathlib import Path
import sys

import bpy
from mathutils import Vector
import numpy as np

sys.path.append(str(Path(__file__).resolve().parents[1]))
sys.path.append(str(Path(__file__).resolve().parent))
from nengine.scene import sea
from nengine.scene.made import VERSION
from nengine.scene.rig import object_in
from nengine.scene.wind import Wind
from night_sea import _eval_shader_socket
from sea_spectrum import directions, filtered, looped, pixels, shader, shelter, spectrum


def rejected(fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except ValueError:
        return
    raise AssertionError(f'{fn.__name__} accepted invalid input')


def hulls(scene):
    water = sea.bake_sea(preset='harbour', wind=5.2, toward=282., depth=20., fetch=4000.,
                         spectrum='jonswap', width=60., length=60., resolution=192,
                         swell=(.13, 10., 205.), start=1, seconds=2.)
    boat, ship, buoy = [object_in(scene.collection, n, None) for n in ('Boat', 'Ship', 'Marker')]
    boat.scale = (1.3, 2., .7)
    ship.location.x = 28.
    rejected(sea.float_on, ship, water, length=40., beam=10.)
    assert not ship.constraints
    ship.location.x = 0.
    for obj, length, beam in ((boat, 6.5, 2.), (ship, 40., 10.)):
        rejected(sea.float_on, obj, water, length=length)
        sea.float_on(obj, water, length=length, beam=beam)
    buoy.location.xy = .143, .289
    sea.float_on(buoy, water)
    tilts, errors = [], []
    for f in range(1, 49, 3):
        scene.frame_set(f)
        row = []
        for obj, length, beam in ((boat, 6.5, 2.), (ship, 40., 10.)):
            x, y = np.meshgrid(np.linspace(-beam/2, beam/2, 7), np.linspace(-length/2, length/2, 21))
            design = np.column_stack((x.ravel(), y.ravel(), np.ones(x.size)))
            z = sea.sea_surface(water, x, y)[..., 0].ravel()
            fit = np.linalg.lstsq(design, z, rcond=None)[0]
            n = obj.matrix_world.col[2]
            seen = (-n.x/n.z, -n.y/n.z, obj.matrix_world.translation.z)
            assert np.allclose(seen, fit, atol=8e-6), (seen, fit)
            row.append(seen[:2])
        for step in range(4):
            scene.frame_set(f, subframe=step/4)
            n = buoy.matrix_world.col[2]
            level, a, b = sea.sea_surface(water, *buoy.location.xy)
            errors.append(abs(buoy.matrix_world.translation.z - level))
            assert np.allclose((a, b), (-n.x/n.z, -n.y/n.z), atol=2e-6)
        tilts.append([*row, (a,b)])
    swings = np.ptp(np.degrees(np.arctan(tilts)), axis=0)
    assert swings[1].max() < swings[0].max() < swings[2].max(), swings
    assert max(errors) < .0000002, max(errors)
    print('PASS hull ranges (degrees) boat, ship, buoy', swings.round(3), 'worst buoy error', max(errors))
    buoy.location.x = 40.
    assert sea.check_floats(water, [1, 3.5]) == [(buoy.name,1), (buoy.name,3.5)]
    buoy.location.x = 0.
    assert not sea.check_floats(water, [1, 3.5])
    con = boat.constraints['Sea surface']
    plane = con.target
    assert plane.users > 0, 'The waterplane will be lost on save'
    con.target = None
    assert sea.check_floats(water, [1]) == [(boat.name, 1)]
    con.target = plane
    assert not sea.check_floats(water, [1])
    boat.location.x = 0.
    boat.keyframe_insert('location', frame=1)
    boat.location.x = 29.5
    boat.keyframe_insert('location', frame=9)
    scene.frame_set(1)
    sea.float_on(boat, water, length=6.5, beam=2.)
    assert sea.check_floats(water, [1, 9]) == [(boat.name, 9)]
    assert scene.frame_current == 1


def rings(scene):
    """Ray-cast through the actual ring surface, including between projected vertices."""
    w = sea.bake_sea(preset='harbour', wind=5.2, toward=282., depth=20., fetch=4000., start=1,
                     spectrum='jonswap', width=2000., length=2000., resolution=192,
                     swell=(.13,10.,205.), fine=(55.,-10.,290.,120.), seconds=.75, tile_size=192)
    route = object_in(scene.collection, 'Route', None)
    for f in (1, 19):
        route.location.xy = (120.+f/3., -8.+f/8.)
        route.rotation_euler.z = radians(f*4.)
        route.keyframe_insert('location', frame=f)
        route.keyframe_insert('rotation_euler', frame=f)
    scene.frame_set(1)
    assert sea.sea_surface(w,190.,-65.,contact=True).shape == (3,)
    try:
        sea.sea_surface(w,-170.,0.,contact=True)
    except ValueError as error:
        assert 'fine=' in str(error) and 'limits' in str(error)
    else:
        raise AssertionError('Missing detailed grid limit')
    gaps = []
    for length, beam in ((6.5,2.), (42.,10.)):
        boat = object_in(scene.collection, 'Crossing', None)
        boat.parent = route
        boat.scale = (1.2,1.5,.8)
        scene.frame_set(1)
        sea.float_on(boat, w, length=length, beam=beam, rings=(length,beam))
        ring, = boat.children
        for frame in (1,7,13,19):
            scene.frame_set(frame)
            live = ring.evaluated_get(bpy.context.evaluated_depsgraph_get())
            assert np.allclose(live.matrix_world.to_scale(), 1., atol=1e-5)
            points = []
            for a in np.linspace(.022,2*pi+.022,96,endpoint=False):
                x, y = .5*beam*np.sin(a), .5*length*np.cos(a)
                hit, p, _, _ = live.ray_cast(Vector((x,y,2.)), Vector((0.,0.,-1.)))
                assert hit, (ring.name, a)
                points.append(live.matrix_world @ p)
            x, y, z = np.array(points).T
            gaps.extend(z - sea.sea_surface(w, x, y)[:,0])
        assert not sea.check_floats(w, [1,7,13,19])
    print('Ring clearance in mm', np.round(np.array([min(gaps), max(gaps)])*1000., 3))
    assert min(gaps) > 0. and max(gaps) < .01
    bpy.ops.mesh.primitive_plane_add(size=20.)
    plain = bpy.context.object
    marker = object_in(scene.collection, 'Plain marker', None)
    marker.scale = (2.,2.,2.)
    ring = sea.ripple(plain,marker,.4,.18)
    scene.frame_set(1)
    assert ring.modifiers['Water'].target == plain and records(ring) == {}
    assert np.allclose(ring.matrix_world.to_scale(),1.)


def records(obj):
    record = json.loads(obj['nengine_made'])
    assert record['engine'] == VERSION and obj['nengine_hash']
    return record['from']


def sources(scene):
    wind = Wind(6., 90., hour='evening', gustiness=0., fronts=[dict(at=.5, strength=1., duration=.5)])
    cfg = dict(wind=wind, fetch=4600., depth=20., spectrum='jonswap', swell=False, resolution=32,
               width=10., length=9., start=3, seconds=.25, seed=1, tile_size=192)
    a = sea.bake_sea(**cfg)
    b = sea.bake_sea(**cfg)
    assert records(a) == records(b) and a['nengine_hash'] == b['nengine_hash']
    assert records(a)['wind'] == wind.sources['wind'] and records(a)['hour'] == 'evening'
    marker = object_in(scene.collection, 'Floating', None)
    sea.float_on(marker, a)
    assert records(marker) == {'sea':records(a)['sea']}
    for extra in (dict(swell=(1.,100.,0.)), dict(fine=(0.,0.,15.,8.)), dict(fine=(0.,0.)),
                  dict(reflection=.1), dict(current=(.1,)), dict(slicks=2.),
                  dict(hulls=[(marker,1.,.4,1.,-.1)])):
        rejected(sea.bake_sea, **dict(cfg, **extra))
    rejected(sea.bake_sea, **cfg, toward=15.)
    rejected(sea.bake_sea, **cfg, hour='midday')
    rejected(sea.bake_sea, spectrum='wrong')
    rejected(sea.bake_sea, slicks=.3)
    rejected(sea.bake_sea, fetch=-1)
    rejected(sea.bake_sea, **dict(cfg, resolution=8))
    rejected(sea.bake_sea, **dict(cfg, wind=.5, fetch=1.))
    calm = sea.bake_sea(**dict(cfg, wind=0.))
    assert np.array_equal(sea.sea_surface(calm, 0., 0., 7), (0., 0., 0.))
    assert records(calm)['sea'] != records(a)['sea']
    def images(obj):
        return [n.image for n in obj.active_material.node_tree.nodes if n.type == 'TEX_IMAGE']
    for i, j in zip(images(a), images(b)):
        assert i.packed_file and np.array_equal(pixels(i), pixels(j))
    gust, = [i for i in images(a) if i.size[1] == 1]
    samples = np.array(gust.pixels[::4])
    times = np.linspace(-5./6, .25 + 5./6, len(samples)) + wind.seconds(3)
    assert samples.max() > 1.97 and samples.min() == 1.
    assert np.allclose(samples, [wind.velocity((0., 0., 10.), f)[0]/6.
                                 for f in wind.start + times * wind.fps], atol=2e-6)
    pixels.cache_clear()
    print('PASS packed reproducible tiles, source changes, still water and travelling gusts')


def floating(scene):
    # A changed sea makes every pre-existing fixed waterline wrong.
    obj = object_in(scene.collection, 'Buoy', None)
    water = sea.bake_sea(resolution=48, seed=4, start=3, seconds=2., shore_depth=1., choppiness=1.4,
                         location=(1., -.5, 2.))
    water.rotation_euler.z = radians(17.)
    water.scale = (1.1, .9, 1.2)
    x, y = .317, -.134
    obj.location = (x, y, 2.)
    scene.frame_set(4, subframe=.25)
    heights = np.array([sea.sea_surface(water, x, y, f)[0] for f in range(3, 52)])
    assert max(abs(heights - obj.location.z)) > .1
    assert (scene.frame_current, scene.frame_subframe) == (4, .25)
    rejected(sea.sea_surface, water, 900., 0., 17)
    assert (scene.frame_current, scene.frame_subframe) == (4, .25)
    rejected(sea.sea_surface, water, np.nan, y)
    rejected(sea.float_on, water, water)
    obj.location.x = 900.
    rejected(sea.float_on, obj, water)
    obj.location.x = x
    rejected(sea.float_on, obj, water, rings=(.4, -.2))
    assert not obj.constraints
    sea.float_on(obj, water)
    assert records(obj) == records(water)
    repeat = []
    for f in (4, 33, 19, 13, 4):
        scene.frame_set(f)
        level, dx, dy = sea.sea_surface(water, x, y)
        assert np.allclose(obj.matrix_world.translation, (x, y, level), atol=3e-6)
        assert obj.matrix_world.col[2].z > .8
        repeat.append(np.array(obj.matrix_world))
        n = obj.matrix_world.col[2]
        assert np.allclose((dx, dy), (-n.x/n.z, -n.y/n.z), atol=2e-5)
    assert np.array_equal(repeat[0], repeat[-1]) and not np.allclose(repeat[0][:3, 2], (0., 0., 1.))
    # Changing the actual shape keys after attachment still moves the buoy.
    for key in list(water.data.shape_keys.key_blocks)[1:]:
        key.mute = True
    scene.frame_set(19)
    assert abs(obj.matrix_world.translation.z - 2.) < 3e-6
    assert np.allclose(sea.sea_surface(water, x, y), (2., 0., 0.), atol=3e-6)
    new = sea.bake_sea(resolution=48, seed=7, start=3, seconds=2., location=(1., -.5, 2.))
    assert records(obj)['sea'] != records(new)['sea']
    sea.float_on(obj, new, tilt=False)
    scene.frame_set(4)
    assert len(obj.constraints) == 1 and records(obj) == records(new)
    assert np.allclose(obj.matrix_world.col[2].xyz, (0., 0., 1.))
    assert abs(obj.matrix_world.translation.z - sea.sea_surface(new, x, y)[0]) < 3e-6
    other = object_in(scene.collection, 'Drifting object', None)
    existing = other.constraints.new('LIMIT_SCALE')
    existing.name = 'Sea surface'
    sea.float_on(other, new, rings=(.45, .18))
    assert len(other.constraints) == 2 and existing.type == 'LIMIT_SCALE'
    assert len(other.children) == 1
    print('PASS height, tilt, slopes, shuffled frames, edits and rebinding')


def shore(scene):
    wall = object_in(scene.collection, 'Wall', None)
    hull = object_in(scene.collection, 'Boat', None)
    wall.location.y = 4.
    water = sea.bake_sea(walls=[(wall, 6.)], hulls=[(hull, 3., 1., 2.)], resolution=32,
                         seconds=2., patches=[(0., 0., 0., 1.)])
    tree = water.active_material.node_tree
    assert all(n in tree.nodes for n in ('Submerged stones', 'Wall foam', 'Hull foam and wake', 'Splash Foam Mix'))
    assert any(n.type == 'VECT_MATH' and n.operation == 'REFRACT' for n in tree.nodes)
    assert any(n.type == 'TEX_VORONOI' and n.feature == 'DISTANCE_TO_EDGE' for n in tree.nodes)
    rejected(sea.footing, water, wall, -1.)
    rejected(sea.hull_foam, water, hull, 3., 1., speed=-.1)
    rejected(sea.ripple, water, hull, 0., 1.)
    stopped = sea.hull_foam(water, hull, 3., 1.)
    moving = tree.nodes['Hull foam and wake'].inputs[0].links[0].from_socket
    wall_band = tree.nodes['Wall foam'].inputs[0].links[0].from_socket
    count = len(tree.nodes)
    patch = sea.ripple(water, hull, 3., 1.)
    assert sea.ripple(water, hull, 3., 1.) == patch and len(hull.children) == 1
    for _ in range(50):
        buoy = object_in(scene.collection, 'Ring', None)
        assert sea.ripple(water, buoy, 3., 1.).data == patch.data
    assert len(tree.nodes) == count
    rings = patch.active_material.node_tree
    line = rings.nodes['Dark waterline'].inputs[0].links[0].from_socket
    phase = next(n for n in rings.nodes if n.type == 'MATH' and n.operation == 'SINE').inputs[0].links[0].from_socket
    alpha = rings.nodes['Principled BSDF'].inputs['Alpha'].links[0].from_socket
    def ring(socket, x, y, distance=1.):
        return shader(rings, (x, y, 0.), distance, 1.)(socket)
    def value(socket, x, y):
        live = tree.evaluated_get(bpy.context.evaluated_depsgraph_get())
        return _eval_shader_socket(live, socket, (x, y, 0.), noise_val=1., lace_val=1.)
    scene.frame_set(5)
    assert value(wall_band, 0., 3.99) > .3 and value(wall_band, 4., 3.99) == 0.
    assert value(stopped, 0., 3.) == 0. and value(moving, 0., 3.) > .8
    assert value(moving, 0., -3.) == 0. and value(stopped, .5, 0.) > .6
    assert ring(line, .5, 0.) > .7 and ring(line, .65, 0.) == 0.
    assert ring(alpha, .5, 0.) > .7 and ring(alpha, .5, 0., 2000.) == 0.
    a = ring(phase, .65, 0.)
    assert ring(phase, .68, 0.) > a
    scene.frame_set(6)
    assert ring(phase, .65, 0.) < a
    hull.rotation_euler.z = pi / 2
    hull.location.x = 4.
    bpy.context.view_layer.update()
    assert value(moving, 0., 3.) == 0. and value(moving, 1., 0.) > .7
    assert np.allclose(patch.matrix_world.translation.xy, (4., 0.))
    assert np.allclose(patch.matrix_world.col[0].xy, (0., 1.), atol=1e-6)
    sea.keep_dry(water, [hull])
    assert tree.nodes['Material Output'].inputs[0].links[0].from_node.type == 'MIX_SHADER'
    print('PASS refracted ledge graph, wall, waterline, outward rings, turning wake and dry hull')


if __name__ == '__main__':
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = 24
    spectrum()
    directions()
    filtered(scene)
    shelter(scene)
    looped(scene)
    sources(scene)
    floating(scene)
    shore(scene)
    hulls(scene)
    rings(scene)
