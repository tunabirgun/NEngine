# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify night water light streaks (`trails`), sea-only lamp glints (`glints`), splashes and sea foam patches."""
from math import exp, radians, sqrt
from pathlib import Path
import sys

import bpy
from mathutils import Vector
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine import api
from nengine.scene import sea as sea_mod


def _eval_shader_socket(eval_tree, socket, pos, *, noise_val=0.5, lace_val=0.5):
    """Evaluate a scalar/vector shader subgraph using the depsgraph-evaluated node tree."""
    node = eval_tree.nodes[socket.node.name]
    out_idx = list(socket.node.outputs).index(socket)

    def val(inp):
        if inp.is_linked:
            return _eval_shader_socket(eval_tree, inp.links[0].from_socket, pos,
                                       noise_val=noise_val, lace_val=lace_val)
        dv = inp.default_value
        return tuple(float(v) for v in dv) if hasattr(dv, '__len__') else float(dv)

    if node.type == 'VALUE':
        return float(node.outputs[0].default_value)
    if node.type == 'TEX_COORD' and node.object:
        return tuple(node.object.matrix_world.inverted() @ Vector(pos))
    if node.type == 'CURVE_FLOAT':
        node.mapping.initialize()
        return float(node.mapping.evaluate(node.mapping.curves[0], float(val(node.inputs[1]))))
    if node.type == 'NEW_GEOMETRY':
        return tuple(float(v) for v in pos)
    if node.type in ('SEPXYZ', 'SEPARATE_XYZ'):
        return float(val(node.inputs[0])[out_idx])
    if node.type in ('COMBXYZ', 'COMBINE_XYZ'):
        return (float(val(node.inputs[0])), float(val(node.inputs[1])), float(val(node.inputs[2])))
    if node.type == 'TEX_NOISE':
        return float(lace_val if 'Lace' in node.name else noise_val)
    if node.type == 'MATH':
        op = node.operation
        a = float(val(node.inputs[0]))
        b = float(val(node.inputs[1])) if len(node.inputs) > 1 else 0.0
        if op == 'ADD':
            res = a + b
        elif op == 'SUBTRACT':
            res = a - b
        elif op == 'MULTIPLY':
            res = a * b
        elif op == 'DIVIDE':
            res = a / b if b != 0.0 else 0.0
        elif op == 'POWER':
            res = a ** b
        elif op == 'SQRT':
            res = sqrt(max(a, 0.0))
        elif op == 'EXPONENT':
            res = exp(a)
        elif op == 'MAXIMUM':
            res = max(a, b)
        elif op == 'MINIMUM':
            res = min(a, b)
        elif op == 'ABSOLUTE':
            res = abs(a)
        elif op == 'LESS_THAN':
            res = float(a < b)
        elif op == 'GREATER_THAN':
            res = float(a > b)
        elif op == 'MULTIPLY_ADD':
            res = a * b + float(val(node.inputs[2]))
        else:
            raise AssertionError(f'Unhandled math op {op}')
        return max(0.0, min(1.0, res)) if node.use_clamp else res
    if node.type == 'MAP_RANGE':
        x = float(val(node.inputs['Value']))
        lo_in = float(val(node.inputs['From Min']))
        hi_in = float(val(node.inputs['From Max']))
        lo_out = float(val(node.inputs['To Min']))
        hi_out = float(val(node.inputs['To Max']))
        t = 0.0 if hi_in == lo_in else max(0.0, min(1.0, (x - lo_in) / (hi_in - lo_in)))
        if node.interpolation_type == 'SMOOTHSTEP':
            t = t * t * (3.0 - 2.0 * t)
        return lo_out + t * (hi_out - lo_out)
    raise AssertionError(f'Unhandled shader node {node.type} ({node.name})')


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = 24
    scene.render.resolution_x, scene.render.resolution_y = 640, 480

    # Perspective camera looking across the water patch.
    cam_data = bpy.data.cameras.new('NightCam')
    cam_data.lens = 35.
    cam = bpy.data.objects.new('NightCam', cam_data)
    cam.location = (0., -18., 5.)
    cam.rotation_euler = (radians(75.), 0., 0.)
    scene.collection.objects.link(cam)
    scene.camera = cam

    water = sea_mod.bake_sea(preset='harbour', width=24., length=18., resolution=24, seconds=1., start=1, seed=2)
    wall_mesh = bpy.data.meshes.new('Wall')
    wall_mesh.from_pydata([(-5, 5, 0), (5, 5, 0), (5, 5, 4), (-5, 5, 4)], [], [(0, 1, 2, 3)])
    wall = bpy.data.objects.new('Wall', wall_mesh)
    scene.collection.objects.link(wall)

    # 0. Real deep-water wave dispersion speed: sqrt(g * L / (2 * pi)).
    assert abs(sea_mod.pace(11.0) - 4.144) < 0.01
    assert abs(sea_mod.pace(0.19) - 0.544) < 0.01
    assert sea_mod.pace(2.6) > sea_mod.pace(1.2) > sea_mod.pace(0.19)

    # 1. Horizon profile + trails(): dim windows stay black, strong lamps produce bright streaks.
    profile = sea_mod.horizon_profile([
        (.20, (1.0, .75, .45), 1.8, .012),  # below default threshold 3.2 -> suppressed
        (.50, (1.0, .82, .55), 8.5, .010),  # strong warm lamp -> streak
        (.78, (.65, .85, 1.0), 6.2, .008),  # strong cool lamp -> streak
    ], width=256)
    assert profile.shape == (256, 3) and np.isfinite(profile).all()

    img = sea_mod.trails(water, profile, strength=1.4, camera=cam, threshold=3.2, slope=0.06)
    assert img.packed_file is not None and img.size[0] == 256 and img.size[1] == 1
    px = np.empty(256 * 4, 'f4')
    img.pixels.foreach_get(px)
    rgb = px.reshape(256, 4)[:, :3]
    # Dim lamp around column 51 (u=0.20) is zeroed; bright peaks around 128 and 200 survive.
    assert rgb[40:62].max() < 1e-5, ('dim lamp leaked into streak', float(rgb[40:62].max()))
    assert rgb[120:136].max() > 1.0 and rgb[192:208].max() > 0.5

    mat = water.data.materials[0]
    bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    assert bsdf.inputs['Emission Color'].is_linked
    assert bsdf.inputs['Emission Strength'].is_linked
    # Verify wave advection speed nodes use pace(2.6) and pace(1.2).
    speeds = sorted(
        float(n.inputs[0].default_value[0])
        for n in mat.node_tree.nodes
        if n.type == 'VECT_MATH' and n.operation == 'SCALE'
    )
    assert len(speeds) >= 2 and abs(speeds[0] - sea_mod.pace(1.2)) < 1e-4 and abs(speeds[1] - sea_mod.pace(2.6)) < 1e-4, speeds

    # 2. Explicit half_fov_x on a standalone material with all-dim horizon -> zero emission image.
    dim_mat = bpy.data.materials.new('DimWater')
    dim_profile = sea_mod.horizon_profile([(.5, (1., 1., 1.), 2.0, .02)], width=64)
    dim_img = sea_mod.trails(dim_mat, dim_profile, half_fov_x=0.55, threshold=3.2)
    dim_px = np.empty(64 * 4, 'f4')
    dim_img.pixels.foreach_get(dim_px)
    assert dim_px.reshape(64, 4)[:, :3].max() == 0.0

    # 3. glints(): specular-only twins light ONLY the sea, covering direct and instanced lamps.
    sun_d = bpy.data.lights.new('Sun', 'SUN')
    sun = bpy.data.objects.new('Sun', sun_d)
    scene.collection.objects.link(sun)

    pier_d = bpy.data.lights.new('PierLamp', 'AREA')
    pier_d.energy = 120.
    pier = bpy.data.objects.new('PierLamp', pier_d)
    pier.location = (2., 3., 4.)
    scene.collection.objects.link(pier)

    boat_col = bpy.data.collections.new('BoatLib')
    cabin_d = bpy.data.lights.new('CabinLamp', 'SPOT')
    cabin_d.energy = 60.
    cabin = bpy.data.objects.new('CabinLamp', cabin_d)
    cabin.location = (0., 0., 2.)
    boat_col.objects.link(cabin)
    boat_inst = bpy.data.objects.new('BoatInstance', None)
    boat_inst.instance_type = 'COLLECTION'
    boat_inst.instance_collection = boat_col
    boat_inst.location = (-4., 1., 0.)
    scene.collection.objects.link(boat_inst)

    twins = sea_mod.glints(scene, water, cutoff_distance=160.0)
    assert len(twins) == 2, [t.name for t in twins]
    for twin in twins:
        assert twin.type == 'LIGHT' and twin.data.type == 'POINT'
        assert twin.data.diffuse_factor == 0.0
        assert twin.data.transmission_factor == 0.0
        assert twin.data.volume_factor == 0.0
        assert twin.data.specular_factor == 1.0
        assert twin.data.use_shadow is False
        assert twin.data.use_custom_distance and abs(twin.data.cutoff_distance - 160.0) < 1e-4
        rec = twin.light_linking.receiver_collection
        assert rec is not None and list(rec.objects) == [water] and wall not in list(rec.objects)
    # Instanced lamp twin is parented to the collection instance so it rides with the boat.
    boat_twin = next(t for t in twins if 'CabinLamp' in t.name)
    assert boat_twin.parent is boat_inst

    # Running glints() with a predicate selects only matching lamps and never twins existing glints.
    filtered = sea_mod.glints(scene, water, lights=lambda obj, parent: obj.name == 'PierLamp')
    assert len(filtered) == 1 and 'PierLamp' in filtered[0].name

    # 4. Ballistic splash drops + sea material foam patches (`splash`, `foam_patches`, `bake_sea(patches=...)`).
    assert api.splash is sea_mod.splash and api.foam_patches is sea_mod.foam_patches
    splash_frame = 12
    splash_z0 = 0.15
    sp = sea_mod.splash(
        scene.collection, (2.5, -1.5, splash_z0), splash_frame,
        (1.8, -0.4, 0.0), 1.0, 7, (0.0, -18.0, 5.0), count=400,
    )
    assert 'foam' in sp and len(sp['foam']) == 4
    fx, fy, fborn, fsize = sp['foam']
    assert abs(fx - 2.5) < 1e-6 and abs(fy - (-1.5)) < 1e-6 and abs(fsize - 1.0) < 1e-6
    assert abs(fborn - (splash_frame + 2) / 24.0) < 1e-5
    max_vz = float(sp['ne_splash_max_vz'])
    max_ballistic_z = splash_z0 + (max_vz * max_vz) / (2.0 * 9.81)
    assert max_ballistic_z > splash_z0 + 0.1

    # Check before start: hidden in renders.
    scene.frame_set(splash_frame - 1)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    assert sp.evaluated_get(depsgraph).hide_render is True

    # Check every active frame: drop centres and streak tips never exceed ballistic start-speed height.
    saw_airborne = False
    for f in range(splash_frame, splash_frame + 24):
        scene.frame_set(f)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        sp_eval = sp.evaluated_get(depsgraph)
        me_eval = sp_eval.to_mesh()
        try:
            coords = np.empty(len(me_eval.vertices) * 3, 'f4')
            me_eval.vertices.foreach_get('co', coords)
            quads = coords.reshape(-1, 4, 3)
        finally:
            sp_eval.to_mesh_clear()
        centres_z = 0.5 * (quads[:, 0, 2] + quads[:, 2, 2])
        tips_z = np.maximum(quads[:, 1, 2], quads[:, 3, 2])
        live = centres_z > splash_z0 - 1.0
        if live.any():
            saw_airborne = True
            assert float(centres_z[live].max()) <= max_ballistic_z + 1e-4, (
                float(centres_z[live].max()), max_ballistic_z
            )
            assert float(tips_z[live].max()) <= max_ballistic_z + 1e-4, (
                float(tips_z[live].max()), max_ballistic_z
            )
            # Every quad corner stays within one drop radius (<= 8 mm) of ballistic ceiling.
            assert float(quads[live, :, 2].max()) <= max_ballistic_z + 0.0085
    assert saw_airborne, 'Splash never launched drops above water'

    # Check one second after splash start: hidden and all drops below water.
    scene.frame_set(splash_frame + 24)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    sp_eval = sp.evaluated_get(depsgraph)
    assert sp_eval.hide_render is True
    me_eval = sp_eval.to_mesh()
    try:
        coords = np.empty(len(me_eval.vertices) * 3, 'f4')
        me_eval.vertices.foreach_get('co', coords)
        assert float(coords.reshape(-1, 3)[:, 2].max()) <= splash_z0
    finally:
        sp_eval.to_mesh_clear()

    # Check sea foam patch via bake_sea(..., patches=[sp]) and standalone foam_patches().
    foamy_sea = sea_mod.bake_sea(
        preset='harbour', width=12., length=12., resolution=12, seconds=1., start=1, seed=3,
        patches=[sp],
    )
    foam_mat = foamy_sea.data.materials[0]
    foam_mix = foam_mat.node_tree.nodes['Splash Foam Mix']
    foam_socket = foam_mix.inputs[0].links[0].from_socket

    # Before the splash: foam mask is strictly 0 even at worst-case noise = 1.0.
    scene.frame_set(splash_frame)  # born is at splash_frame + 2
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_tree = foam_mat.evaluated_get(depsgraph).node_tree
    for n_val in (0.0, 0.5, 1.0):
        assert _eval_shader_socket(eval_tree, foam_socket, (fx, fy, 0.0), noise_val=n_val, lace_val=n_val) == 0.0

    # Right after the splash (~0.33 s after born): bright white centre.
    scene.frame_set(splash_frame + 10)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_tree = foam_mat.evaluated_get(depsgraph).node_tree
    early_mask = _eval_shader_socket(eval_tree, foam_socket, (fx, fy, 0.0), noise_val=0.5, lace_val=0.5)
    assert early_mask > 0.7, early_mask

    # After ~1.5 s: lace pattern has both open holes (low noise) and white strands (high noise).
    scene.frame_set(splash_frame + 38)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_tree = foam_mat.evaluated_get(depsgraph).node_tree
    hole_mask = _eval_shader_socket(eval_tree, foam_socket, (fx, fy, 0.0), noise_val=0.2, lace_val=0.2)
    strand_mask = _eval_shader_socket(eval_tree, foam_socket, (fx, fy, 0.0), noise_val=0.8, lace_val=0.8)
    assert hole_mask == 0.0 and strand_mask > 0.5, (hole_mask, strand_mask)

    # Five seconds after the splash: foam mask is strictly 0 even at worst-case noise = 1.0.
    scene.frame_set(splash_frame + 2 + 5 * 24)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_tree = foam_mat.evaluated_get(depsgraph).node_tree
    for n_val in (0.0, 0.5, 1.0):
        assert _eval_shader_socket(eval_tree, foam_socket, (fx, fy, 0.0), noise_val=n_val, lace_val=n_val) == 0.0

    # 5. Open boats stay dry (`keep_dry`): no water inside the hull, water right outside, also when she drifts and rolls.
    assert api.keep_dry is sea_mod.keep_dry
    boat = bpy.data.objects.new('Boat', None)
    scene.collection.objects.link(boat)
    mask = sea_mod.keep_dry(water, [boat])
    for place, turn, roll in (((0., 0., 0.), 0., 0.), ((3., -2., .11), 40., 7.)):
        boat.location, boat.rotation_euler = place, (0., radians(roll), radians(turn))
        bpy.context.view_layer.update()
        tree = water.data.materials[0].evaluated_get(bpy.context.evaluated_depsgraph_get()).node_tree
        for local, dry in (((0., 0., .08), 1.), ((.55, .5, .1), 1.), ((-.55, -.8, -.02), 1.), ((0., -2.4, .1), 1.), ((0., 2.6, .1), 1.),
                           ((.95, 0., .1), 0.), ((-.95, .4, .1), 0.), ((0., -3.1, .1), 0.), ((0., 3.3, .1), 0.), ((.5, -2.4, .1), 0.)):
            got = _eval_shader_socket(tree, mask, tuple(boat.matrix_world @ Vector(local)))
            assert got == dry, (local, place, got)

    # Input validation guards.
    for bad in (
        lambda: sea_mod.pace(0.0),
        lambda: sea_mod.pace(-1.0),
        lambda: sea_mod.trails(water, np.zeros((1, 3))),
        lambda: sea_mod.trails(water, profile, slope=0.0),
        lambda: sea_mod.glints(scene, water, cutoff_distance=-1.0),
        lambda: sea_mod.splash(scene.collection, (0, 0), 10, size=0.0),
        lambda: sea_mod.splash(scene.collection, (0, 0), 10, duration=0.01),
        lambda: sea_mod.foam_patches(water, [(0.0, 0.0, 1.0, 0.0)]),
        lambda: sea_mod.keep_dry(water, []),
        lambda: sea_mod.keep_dry(water, [boat], hull=dict(plan=((1, .1), (-1, .5)), rise=sea_mod.OPEN_HULL['rise'])),
    ):
        try:
            bad()
        except ValueError:
            pass
        else:
            raise AssertionError('Expected ValueError')

    print('PASS night_sea trails, glints, splashes, foam patches and dry boats')


if __name__ == '__main__':
    main()
