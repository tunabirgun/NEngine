# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercise native drinkware in the installed extension, including the add operator."""
from math import radians
import bmesh
import bpy
from mathutils import Euler, Matrix
from mathutils.bvhtree import BVHTree
import numpy as np

import nengine
from nengine import api
from nengine.scene.drinks import DRINKS
from nengine.scene.drinkware import (
    CavityVolume, add_saucer, attach_level_liquid, bake_level_liquid, solve_liquid_level,
)


def inspect(obj):
    mesh = bmesh.new()
    mesh.from_mesh(obj.data)
    assert all(edge.is_manifold and edge.is_contiguous for edge in mesh.edges), obj.name
    assert all(face.calc_area() > 0 for face in mesh.faces), obj.name
    volume = mesh.calc_volume(signed=True) * 1e6
    assert volume > 0, obj.name
    tree = BVHTree.FromBMesh(mesh)
    mesh.free()
    return volume, tree


def points(obj):
    return np.array([v.co[:] for v in obj.data.vertices])


def check(root, key, fluid, fill):
    assert root['ne_vessel'] == key and root['ne_fluid'] == fluid
    assert abs(root['ne_fill'] - fill) < 1e-6
    assert root['ne_capacity_ml'] == api.capacity_ml(key)
    assert min(points(root)[:, 2]) == 0
    _, shell = inspect(root)
    handles = [child for child in root.children if ' Handle' in child.name]
    assert len(handles) == int(key in ('demitasse', 'teacup', 'mug', 'latte', 'pitcher'))
    if handles:
        handle, = handles
        _, grip = inspect(handle)
        hits = shell.overlap(grip)
        heights = [handle.data.polygons[i].center.z for _, i in hits]
        assert heights and max(heights) - min(heights) > .015
        assert handle.active_material == root.active_material
    liquids = [child for child in root.children if 'ne_volume_ml' in child]
    if not fill:
        assert not liquids
        return
    liquid, = liquids
    volume, contents = inspect(liquid)
    expected = fill * root['ne_capacity_ml']
    assert abs(volume - expected) < .005, (key, volume, expected)
    assert abs(liquid['ne_volume_ml'] - expected) < .001
    assert not shell.overlap(contents), key
    if handles:
        assert not grip.overlap(contents), key
    assert points(liquid)[:, 2].max() < points(root)[:, 2].max()
    assert liquid.data.polygons[-1].normal.z > .9999
    drink = DRINKS[fluid]
    assert len(liquid.data.materials) == 1 + bool(drink.foam)
    assert liquid.data.polygons[-1].material_index == int(bool(drink.foam))
    assert len(liquid.children) == int(bool(drink.gas))
    if drink.gas:
        bubbles, = liquid.children
        _, beads = inspect(bubbles)
        assert not contents.overlap(beads) and not shell.overlap(beads)
    return tuple(liquid.active_material.diffuse_color[:3])


kinds = (
    'demitasse', 'teacup', 'mug', 'teaGlass', 'latte', 'pitcher', 'waterCarafe', 'wineCarafe',
    'rakiGlass', 'waterGlass', 'tumbler', 'beerGlass', 'wineGlass', 'rakiCarafe', 'waterBottle',
    'paperCup', 'plasticCup',
)
assert set(api.VESSELS) == set(kinds)
capacities = [api.capacity_ml(k) for k in kinds]
assert min(capacities) > 60 and max(capacities) < 2000
assert api.capacity_ml('pitcher') > 750 > api.capacity_ml('mug')
assert api.capacity_ml('wineGlass') > 100 and api.capacity_ml('teaGlass') > 90
collection = bpy.data.collections.new('Drinkware')
bpy.context.scene.collection.children.link(collection)
for key in kinds:
    for fill in (0., .01, .5, .975, 1.):
        root = api.add_vessel(key, fluid='beer', fill=fill, collection=collection, location=(1, 2, 3))
        assert tuple(root.location) == (1., 2., 3.)
        assert all(obj.name in collection.objects for obj in (root, *root.children_recursive))
        check(root, key, 'beer', fill)

# Saucer with teaspoon and sugar cubes sits cleanly at z = 0 with a valid seat height.
saucer = add_saucer(location=(0, 0, 0), collection=collection)
assert saucer['ne_seat'] > .003 and len(saucer.children) == 2
assert min(points(saucer)[:, 2]) == 0.

# Tilted glass level-liquid check: surface stays horizontal in world space and strictly inside the shell.
scene = bpy.context.scene
scene.render.fps, scene.render.fps_base = 24, 1.
for v_kind, v_fluid, v_fill in (('teaGlass', 'tea', .62), ('wineGlass', 'wine', .45), ('tumbler', 'water', .55)):
    cup = api.add_vessel(v_kind, fluid=v_fluid, fill=v_fill, sides=32, rows=14,
                         location=(0., 0., 1.), collection=collection)
    liq = attach_level_liquid(cup, v_kind, fluid=v_fluid, fill=v_fill, sides=32, rows=14, collection=collection)
    bowl = CavityVolume(v_kind, sides=32, rows=14)
    full_ml = float(bowl.volume(bowl.hi + 1., 0.))
    frames_m = []
    tilts = (0., 15., 28.)
    for tilt_deg in tilts:
        cup.rotation_euler = Euler((radians(tilt_deg), 0., 0.), 'XYZ')
        bpy.context.view_layer.update()
        frames_m.append(np.array(cup.matrix_world, float))
    vols, lvls, sways, _ = bake_level_liquid(liq, frames_m, start=1, fps=24.)
    assert np.all(np.diff(vols) <= 1e-6), ('liquid volume grew during tilt', vols)
    for idx, tilt_deg in enumerate(tilts):
        cup.rotation_euler = Euler((radians(tilt_deg), 0., 0.), 'XYZ')
        scene.frame_set(idx + 1)
        dg = bpy.context.evaluated_depsgraph_get()
        ev_cup = cup.evaluated_get(dg)
        ev_liq = liq.evaluated_get(dg)
        me_cup = ev_cup.to_mesh()
        me_liq = ev_liq.to_mesh()
        try:
            bm_cup = bmesh.new()
            bm_cup.from_mesh(me_cup)
            bm_cup.transform(ev_cup.matrix_world)
            bm_liq = bmesh.new()
            bm_liq.from_mesh(me_liq)
            bm_liq.transform(ev_liq.matrix_world)
            bm_liq.normal_update()
            shell_tree = BVHTree.FromBMesh(bm_cup)
            liq_tree = BVHTree.FromBMesh(bm_liq)
            assert not shell_tree.overlap(liq_tree), (v_kind, tilt_deg, 'liquid touched or left shell')
            vol_ml = bm_liq.calc_volume(signed=True) * 1e6
            assert abs(vol_ml - vols[idx]) < 1.2, (v_kind, tilt_deg, vol_ml, vols[idx])
            # Top-surface polygons (world normal +Z) stay horizontal in world Z even when the glass tilts.
            bm_liq.verts.ensure_lookup_table()
            bm_liq.faces.ensure_lookup_table()
            top_verts = {v.index for f in bm_liq.faces if f.normal.z > 0.99 for v in f.verts}
            assert len(top_verts) >= 8, (v_kind, tilt_deg, 'missing horizontal free surface')
            world_z = np.array([bm_liq.verts[i].co.z for i in top_verts])
            local_inv = ev_cup.matrix_world.inverted()
            local_z = np.array([(local_inv @ bm_liq.verts[i].co).z for i in top_verts])
            assert np.ptp(world_z) < 0.001, (v_kind, tilt_deg, 'free surface not level', float(np.ptp(world_z)))
            if tilt_deg >= 15.:
                assert np.ptp(local_z) > 0.008, (v_kind, tilt_deg, 'liquid rotated rigidly with glass')
            # Every liquid vertex stays below the glass rim in local Z.
            cup_local_max = max(v.co.z for v in cup.data.vertices)
            liq_local_max = max((local_inv @ v.co).z for v in bm_liq.verts)
            assert liq_local_max < cup_local_max, (v_kind, tilt_deg, liq_local_max, cup_local_max)
            bm_cup.free()
            bm_liq.free()
        finally:
            ev_cup.to_mesh_clear()
            ev_liq.to_mesh_clear()
    # Moving + tilting trajectory produces bounded damped sway and valid volumes.
    n_f = 36
    traj = np.repeat(np.eye(4)[None], n_f, axis=0)
    t_s = np.arange(n_f) / 24.
    traj[:, 0, 3] = 0.08 * np.sin(2. * np.pi * t_s)
    ang = radians(22.) * np.sin(np.pi * t_s / t_s[-1])
    traj[:, 1, 1] = np.cos(ang)
    traj[:, 1, 2] = -np.sin(ang)
    traj[:, 2, 1] = np.sin(ang)
    traj[:, 2, 2] = np.cos(ang)
    v_tr, l_tr, s_tr, f_tr = solve_liquid_level(traj, v_kind, v_fluid, v_fill, fps=24., sides=32, rows=14)
    assert abs(f_tr - full_ml) < 0.01 and np.all(np.isfinite(l_tr)) and np.max(np.abs(s_tr)) <= 0.10 + 1e-6

# Light glass vessel uses the edge-weighted thin-glass shader.
light_tea = api.add_vessel('teaGlass', fluid='tea', fill=.75, sides=24, rows=10, location=(1., 0., 0.))
assert light_tea.data.materials[0].name == 'glass.thin', light_tea.data.materials[0].name
for obj in list(light_tea.children_recursive) + [light_tea]:
    bpy.data.objects.remove(obj, do_unlink=True)

before = len(bpy.data.objects), len(bpy.data.meshes), len(bpy.data.materials)
for kwargs in (dict(kind='missing'), dict(fluid='missing'), dict(fill=float('nan')),
               dict(fill=-.01), dict(fill=1.01), dict(location=(0, float('inf'), 0))):
    try:
        api.add_vessel(**kwargs)
    except ValueError:
        pass
    else:
        raise AssertionError(kwargs)
assert before == (len(bpy.data.objects), len(bpy.data.meshes), len(bpy.data.materials))

nengine.register()
try:
    props = bpy.ops.nengine.vessel.get_rna_type().properties
    assert set(props['fluid'].enum_items.keys()) == set(DRINKS)
    assert set(props['kind'].enum_items.keys()) == set(kinds)
    bpy.context.scene.cursor.location = (2, 3, 4)
    colors = set()
    for i, fluid in enumerate(DRINKS):
        key = kinds[i % len(kinds)]
        assert bpy.ops.nengine.vessel(kind=key, fluid=fluid, fill=.875) == {'FINISHED'}
        root = bpy.context.object
        assert root.select_get() and tuple(root.location) == (2., 3., 4.)
        colors.add(check(root, key, fluid, .875))
    assert len(colors) == len(DRINKS) == 33
finally:
    nengine.unregister()
print('PASS 17 vessels, saucer, level liquid in tilted glass, closed meshes, handle clearance, fill volumes and 33 UI drinks')
