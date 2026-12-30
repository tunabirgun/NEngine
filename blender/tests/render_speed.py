# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify EEVEE shadow caching, redraw checks, and animation-run frame capture."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

import bpy
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine import api  # noqa: E402


def read_pixels(path):
    img = bpy.data.images.load(str(path))
    try:
        img.colorspace_settings.name = 'Non-Color'
        px = np.empty(len(img.pixels), 'f')
        img.pixels.foreach_get(px)
        return px.reshape(img.size[1], img.size[0], 4)
    finally:
        bpy.data.images.remove(img)


def add_box(name, location, scale, materials):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    for mat in materials:
        obj.data.materials.append(mat)
    if len(materials) > 1:
        for i, poly in enumerate(obj.data.polygons):
            poly.material_index = 1 if i in (1, 3) else 0
    return obj


def make_linked_library(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mat = bpy.data.materials.new('LinkedGlass')
    mat.node_tree.nodes['Principled BSDF'].inputs['Alpha'].default_value = 0.35
    mat.use_transparent_shadow = True
    mesh = bpy.data.meshes.new('LinkedPaneMesh')
    mesh.from_pydata([(-0.4, -0.4, 0), (0.4, -0.4, 0), (0.4, 0.4, 0), (-0.4, 0.4, 0)], [], [(0, 1, 2, 3)])
    mesh.materials.append(mat)
    obj = bpy.data.objects.new('LinkedPane', mesh)
    obj.location = (0.0, 2.0, 1.0)
    bpy.context.scene.collection.objects.link(obj)
    bpy.ops.wm.save_as_mainfile(filepath=str(path))


def build_scene(lib_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_EEVEE'
    scene.eevee.use_shadows = True
    scene.eevee.taa_render_samples = 8
    scene.render.resolution_x, scene.render.resolution_y = 64, 48
    scene.render.resolution_percentage = 100
    scene.render.use_compositing = False
    scene.render.threads_mode = 'FIXED'
    scene.render.threads = 1

    cam_data = bpy.data.cameras.new('Cam')
    cam_data.type = 'ORTHO'
    cam_data.ortho_scale = 7.0
    cam_data.clip_end = 30.0
    cam = bpy.data.objects.new('Cam', cam_data)
    cam.location = (0.0, 0.0, 8.0)
    scene.collection.objects.link(cam)
    scene.camera = cam

    sun_data = bpy.data.lights.new('Sun', 'SUN')
    sun_data.energy = 4.0
    sun_data.use_shadow = True
    sun_data.use_shadow_jitter = True
    sun = bpy.data.objects.new('Sun', sun_data)
    sun.location = (0.0, 0.0, 6.0)
    sun.rotation_euler = (0.0, 0.55, 0.0)
    scene.collection.objects.link(sun)

    floor_mat = bpy.data.materials.new('FloorMat')
    floor_mat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.8, 0.8, 0.8, 1.0)

    opaque_mat = bpy.data.materials.new('OpaqueMat')
    opaque_mat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.2, 0.35, 0.6, 1.0)
    muted = opaque_mat.node_tree.nodes.new('ShaderNodeBsdfTransparent')
    muted.mute = True

    glass_mat = bpy.data.materials.new('GlassMat')
    glass_mat.node_tree.nodes['Principled BSDF'].inputs['Alpha'].default_value = 0.25

    inner_group = bpy.data.node_groups.new('InnerGlass', 'ShaderNodeTree')
    inner_group.interface.new_socket('Shader', in_out='OUTPUT', socket_type='NodeSocketShader')
    ig_tr = inner_group.nodes.new('ShaderNodeBsdfTransparent')
    ig_out = inner_group.nodes.new('NodeGroupOutput')
    inner_group.links.new(ig_tr.outputs[0], ig_out.inputs[0])

    outer_group = bpy.data.node_groups.new('OuterGlass', 'ShaderNodeTree')
    outer_group.interface.new_socket('Shader', in_out='OUTPUT', socket_type='NodeSocketShader')
    og_sub = outer_group.nodes.new('ShaderNodeGroup')
    og_sub.node_tree = inner_group
    og_out = outer_group.nodes.new('NodeGroupOutput')
    outer_group.links.new(og_sub.outputs[0], og_out.inputs[0])

    group_mat = bpy.data.materials.new('GroupGlassMat')
    gn = group_mat.node_tree.nodes.new('ShaderNodeGroup')
    gn.node_tree = outer_group
    group_mat.node_tree.links.new(gn.outputs[0], group_mat.node_tree.nodes['Material Output'].inputs['Surface'])

    kept_mat = bpy.data.materials.new('StainedGlass')
    kept_tr = kept_mat.node_tree.nodes.new('ShaderNodeBsdfTransparent')
    kept_mix = kept_mat.node_tree.nodes.new('ShaderNodeMixShader')
    kept_mix.inputs[0].default_value = 0.5
    kept_bsdf = kept_mat.node_tree.nodes['Principled BSDF']
    kept_out = kept_mat.node_tree.nodes['Material Output']
    kept_mat.node_tree.links.new(kept_bsdf.outputs[0], kept_mix.inputs[1])
    kept_mat.node_tree.links.new(kept_tr.outputs[0], kept_mix.inputs[2])
    kept_mat.node_tree.links.new(kept_mix.outputs[0], kept_out.inputs['Surface'])

    add_box('Floor', (0.0, 0.0, -0.1), (10.0, 10.0, 0.2), [floor_mat])
    opaque = add_box('OpaqueBox', (-1.8, 0.0, 1.0), (0.9, 0.9, 0.9), [opaque_mat])
    glass = add_box('GlassPane', (0.0, 0.0, 1.0), (1.0, 1.0, 0.05), [glass_mat])
    group_pane = add_box('GroupPane', (1.8, -1.3, 1.0), (0.8, 0.8, 0.05), [group_mat])
    mixed = add_box('MixedPost', (1.8, 0.6, 1.0), (0.9, 0.9, 0.9), [opaque_mat, glass_mat])
    kept_pane = add_box('KeptPane', (-1.8, -1.5, 1.0), (0.7, 0.7, 0.05), [kept_mat])
    no_shadow = add_box('NoShadowGlass', (0.0, -1.5, 1.0), (0.7, 0.7, 0.05), [glass_mat])
    no_shadow.visible_shadow = False

    with bpy.data.libraries.load(str(lib_path), link=True) as (_src, dst):
        dst.objects = ['LinkedPane']
    linked = bpy.data.objects['LinkedPane']
    scene.collection.objects.link(linked)

    return scene, sun, {
        'opaque': opaque,
        'glass': glass,
        'group': group_pane,
        'mixed': mixed,
        'kept': kept_pane,
        'no_shadow': no_shadow,
        'linked': linked,
    }


def main():
    assert {'ShadowCache', 'cache_shadows', 'check_shadow_cache'} <= set(api.__all__)
    assert len(set(api.__all__)) == len(api.__all__)

    base = Path(sys.argv[sys.argv.index('--') + 1]).resolve() if '--' in sys.argv else None
    with TemporaryDirectory() as tmp:
        root = base if base is not None else Path(tmp)
        root.mkdir(parents=True, exist_ok=True)
        lib_path = root / 'lib.blend'
        make_linked_library(lib_path)

        # 1. Shadow caching, node groups, keep option, linked libraries, restore, and redraw checks.
        scene, sun, objs = build_scene(lib_path)
        before_check = api.check_shadow_cache(scene)
        assert not before_check['ok'] and before_check['engine'] == 'BLENDER_EEVEE'
        assert set(before_check['transparent_materials']) == {
            'GlassMat', 'GroupGlassMat', 'StainedGlass', 'LinkedGlass',
        }, before_check
        assert before_check['jittered_lights'] == [sun.name], before_check

        report = api.cache_shadows(scene, keep=('StainedGlass',))
        assert report.applied and report.engine == 'BLENDER_EEVEE'
        assert {'FloorMat', 'OpaqueMat', 'GlassMat', 'GroupGlassMat'} <= set(report.materials)
        assert report.kept == ('StainedGlass',)
        assert bpy.data.materials['StainedGlass'].use_transparent_shadow is True
        assert bpy.data.materials['GlassMat'].use_transparent_shadow is False
        assert bpy.data.materials['GroupGlassMat'].use_transparent_shadow is False
        assert bpy.data.materials['OpaqueMat'].use_transparent_shadow is False
        assert set(report.objects) == {'GlassPane', 'GroupPane'}, report.objects
        assert report.mixed == ('MixedPost',), report.mixed
        assert not objs['glass'].visible_shadow and not objs['group'].visible_shadow
        assert objs['opaque'].visible_shadow and objs['mixed'].visible_shadow and objs['kept'].visible_shadow
        assert not objs['no_shadow'].visible_shadow
        assert 'LinkedGlass' in report.uneditable_materials
        assert 'LinkedPane' in report.uneditable_objects

        mid_check = api.check_shadow_cache(scene)
        assert not mid_check['ok']
        assert set(mid_check['transparent_materials']) == {'StainedGlass', 'LinkedGlass'}, mid_check
        assert mid_check['jittered_lights'] == [sun.name]

        report.restore()
        report.restore()  # idempotent
        assert bpy.data.materials['GlassMat'].use_transparent_shadow is True
        assert bpy.data.materials['GroupGlassMat'].use_transparent_shadow is True
        assert bpy.data.materials['OpaqueMat'].use_transparent_shadow is True
        assert objs['glass'].visible_shadow and objs['group'].visible_shadow
        assert not objs['no_shadow'].visible_shadow

        # Remove linked object and turn off light jitter so cache_shadows makes the check pass cleanly.
        scene.collection.objects.unlink(objs['linked'])
        bpy.data.objects.remove(objs['linked'])
        sun.data.use_shadow_jitter = False

        with api.cache_shadows(scene) as active:
            assert set(active.objects) == {'GlassPane', 'GroupPane', 'KeptPane'}, active.objects
            assert active.mixed == ('MixedPost',)
            assert api.check_shadow_cache(scene) == {
                'ok': True,
                'engine': 'BLENDER_EEVEE',
                'transparent_materials': [],
                'jittered_lights': [],
            }
            # Render one frame to confirm GlassPane casts no shadow while OpaqueBox and MixedPost do.
            probe = api.capture.render_still(root / 'shadow_probe', frame=1, depth=8)
            px = read_pixels(probe)
            h, w = px.shape[:2]

            def floor_luma(wx, wy):
                ix = int(round((wx / 7.0 + 0.5) * w))
                iy = int(round((wy / (7.0 * h / w) + 0.5) * h))
                return float(px[iy, ix, :3].mean())

            sunlit = floor_luma(0.0, 1.8)
            glass_shadow = floor_luma(-0.65, 0.0)
            opaque_shadow = floor_luma(-2.45, 0.0)
            mixed_shadow = floor_luma(1.15, 0.6)
            assert abs(glass_shadow - sunlit) < 0.03, (glass_shadow, sunlit)
            assert opaque_shadow < sunlit - 0.15, (opaque_shadow, sunlit)
            assert mixed_shadow < sunlit - 0.15, (mixed_shadow, sunlit)

        assert bpy.data.materials['GlassMat'].use_transparent_shadow is True
        assert objs['glass'].visible_shadow is True
        assert not api.check_shadow_cache(scene)['ok']

        # Context manager restores on exception.
        try:
            with api.cache_shadows(scene):
                assert not objs['glass'].visible_shadow
                raise RuntimeError('boom')
        except RuntimeError as exc:
            assert str(exc) == 'boom'
        assert objs['glass'].visible_shadow and bpy.data.materials['GlassMat'].use_transparent_shadow

        # Non-EEVEE engines do nothing.
        for eng in ('CYCLES', 'BLENDER_WORKBENCH'):
            scene.render.engine = eng
            noop = api.cache_shadows(scene)
            assert not noop.applied and noop.engine == eng
            assert not noop.materials and not noop.objects and not noop.mixed
            assert bpy.data.materials['GlassMat'].use_transparent_shadow is True
            assert objs['glass'].visible_shadow is True
            assert api.check_shadow_cache(scene)['ok'] is True
            noop.restore()
        print('PASS shadow cache, node groups, keep, linked library, restore and engine guard', flush=True)

        # 2. Animation runs vs single calls, resume after stop, gaps, never overwrite, error naming frame.
        scene.render.engine = 'BLENDER_EEVEE'
        for frame, x, rz in ((1, -1.8, 0.0), (6, -1.1, 0.6)):
            objs['opaque'].location.x = x
            objs['opaque'].keyframe_insert('location', frame=frame)
            objs['mixed'].rotation_euler.z = rz
            objs['mixed'].keyframe_insert('rotation_euler', frame=frame)

        scene.frame_start, scene.frame_end, scene.frame_step = 3, 15, 2
        scene.use_preview_range = True
        scene.frame_preview_start, scene.frame_preview_end = 4, 9
        scene.frame_set(9, subframe=0.25)
        scene.render.filepath = '//keep_original/'
        scene.render.image_settings.file_format = 'JPEG'
        scene.render.use_stamp = True
        scene.render.use_stamp_note = True
        scene.render.stamp_note_text = 'Do not leak this note'
        bpy.ops.wm.save_as_mainfile(filepath=str(root / 'take.blend'), compress=True)
        assert not bpy.data.is_dirty

        def verify_scene_state():
            assert (scene.frame_start, scene.frame_end, scene.frame_step) == (3, 15, 2)
            assert scene.use_preview_range is True
            assert scene.frame_current == 9 and abs(scene.frame_subframe - 0.25) < 1e-6
            assert scene.render.filepath == '//keep_original/'
            assert scene.render.image_settings.file_format == 'JPEG'
            assert scene.render.use_stamp and scene.render.stamp_note_text == 'Do not leak this note'
            assert not bpy.data.is_dirty

        init_calls = []
        pre_frames = []

        def on_init(_sc, _dg=None):
            init_calls.append(1)

        def on_pre(sc, _dg=None):
            pre_frames.append(sc.frame_current)

        bpy.app.handlers.render_init.append(on_init)
        bpy.app.handlers.render_pre.append(on_pre)
        try:
            with api.cache_shadows(scene):
                # Single-call baseline (run_size=1).
                init_calls.clear()
                pre_frames.clear()
                single = api.capture.render_frames(root / 'eevee_single', first=1, last=6, run_size=1)
                assert len(single) == 6 and len(init_calls) == 6 and pre_frames == [1, 2, 3, 4, 5, 6]
                verify_scene_state()

                # One animation run (run_size=24).
                init_calls.clear()
                pre_frames.clear()
                ticks = []
                batched = api.capture.render_frames(
                    root / 'eevee_run', first=1, last=6, run_size=24,
                    progress=lambda f, p: ticks.append((f, p.name)),
                )
                assert len(batched) == 6 and len(init_calls) == 1 and pre_frames == [1, 2, 3, 4, 5, 6]
                assert ticks == [(f, f'{f:06d}.png') for f in range(1, 7)]
                verify_scene_state()

                # Two animation runs (run_size=3).
                init_calls.clear()
                pre_frames.clear()
                chunked = api.capture.render_frames(root / 'eevee_chunk3', first=1, last=6, run_size=3)
                assert len(chunked) == 6 and len(init_calls) == 2 and pre_frames == [1, 2, 3, 4, 5, 6]
                verify_scene_state()

                max_run_diff = 0.0
                max_chunk_diff = 0.0
                for s_p, b_p, c_p in zip(single, batched, chunked):
                    assert b'Do not leak' not in b_p.read_bytes()
                    assert api.output.inspect_png(b_p)['bit_depth'] == 16
                    ps, pb, pc = read_pixels(s_p), read_pixels(b_p), read_pixels(c_p)
                    max_run_diff = max(max_run_diff, float(np.max(np.abs(ps - pb))))
                    max_chunk_diff = max(max_chunk_diff, float(np.max(np.abs(ps - pc))))
                assert max_run_diff <= 1e-4 and max_chunk_diff <= 1e-4, (max_run_diff, max_chunk_diff)
                print(f'PASS EEVEE single vs run parity (max_diff={max_run_diff:.6f}, chunk3={max_chunk_diff:.6f})', flush=True)

                # Single still still works and matches frame 4.
                init_calls.clear()
                still = api.capture.render_still(root / 'eevee_still', frame=4)
                assert len(init_calls) == 1
                assert float(np.max(np.abs(read_pixels(still) - read_pixels(single[3])))) <= 1e-4
                verify_scene_state()

                # Resume after stop mid-run: frames 3..6 must not render before resuming.
                res_dir = root / 'resume_run'
                init_calls.clear()
                pre_frames.clear()
                seen = []
                part = api.capture.render_frames(
                    res_dir, first=1, last=6, resume=True, run_size=24,
                    stop=lambda: len(seen) == 2,
                    progress=lambda f, p: seen.append(f),
                )
                assert len(part) == 2 and seen == [1, 2] and pre_frames == [1, 2] and len(init_calls) == 1
                assert sorted(p.name for p in res_dir.glob('*.png')) == ['000001.png', '000002.png']
                saved_mtimes = [p.stat().st_mtime_ns for p in part]
                verify_scene_state()

                init_calls.clear()
                pre_frames.clear()
                seen = []
                full = api.capture.render_frames(
                    res_dir, first=1, last=6, resume=True, run_size=24,
                    progress=lambda f, p: seen.append(f),
                )
                assert len(full) == 6 and seen == [1, 2, 3, 4, 5, 6]
                assert pre_frames == [3, 4, 5, 6] and len(init_calls) == 1
                assert [p.stat().st_mtime_ns for p in full[:2]] == saved_mtimes
                for s_p, f_p in zip(single, full):
                    assert float(np.max(np.abs(read_pixels(s_p) - read_pixels(f_p)))) <= 1e-4
                verify_scene_state()

                # Gap in the middle: remove frames 1, 3, 4 -> frame 1 single + frames 3..4 one run.
                for drop in (1, 3, 4):
                    (res_dir / f'{drop:06d}.png').unlink()
                keep_mtimes = {f: (res_dir / f'{f:06d}.png').stat().st_mtime_ns for f in (2, 5, 6)}
                init_calls.clear()
                pre_frames.clear()
                seen = []
                repaired = api.capture.render_frames(
                    res_dir, first=1, last=6, resume=True, run_size=24,
                    progress=lambda f, p: seen.append(f),
                )
                assert len(repaired) == 6 and seen == [1, 2, 3, 4, 5, 6]
                assert pre_frames == [1, 3, 4] and len(init_calls) == 2
                for f, mt in keep_mtimes.items():
                    assert (res_dir / f'{f:06d}.png').stat().st_mtime_ns == mt
                verify_scene_state()

                # Never overwrite: tampered file under resume=True or existing file under resume=False.
                tampered = res_dir / '000002.png'
                original_bytes = tampered.read_bytes()
                tampered.write_bytes(original_bytes + b'x')
                try:
                    api.capture.render_frames(res_dir, first=1, last=6, resume=True)
                    raise AssertionError('Expected tampered frame refusal')
                except FileExistsError:
                    assert tampered.read_bytes() == original_bytes + b'x'
                verify_scene_state()

                # Interrupted animation run names the exact frame that failed.
                real_render = api.capture._render

                def cancel_at_3(**kwargs):
                    if kwargs.get('animation'):
                        scene.frame_end = 2
                        real_render(**kwargs)
                        return {'CANCELLED'}
                    return real_render(**kwargs)

                with patch.object(api.capture, '_render', side_effect=cancel_at_3):
                    try:
                        api.capture.render_frames(root / 'interrupted', first=1, last=5, run_size=24)
                        raise AssertionError('Expected interruption error')
                    except RuntimeError as exc:
                        assert 'frame 3' in str(exc), str(exc)
                assert sorted(p.name for p in (root / 'interrupted').glob('*.png')) == ['000001.png', '000002.png']
                verify_scene_state()
                print('PASS resume after stop, gap runs, never overwrite and interruption frame error', flush=True)

            # EEVEE single vs animation run parity with jittered + transparent shadows active.
            sun.data.use_shadow_jitter = True
            j_single = api.capture.render_frames(root / 'eevee_jitter_single', first=1, last=4, run_size=1, depth=8)
            init_calls.clear()
            j_run = api.capture.render_frames(root / 'eevee_jitter_run', first=1, last=4, run_size=24, depth=8)
            assert len(init_calls) == 1
            j_diff = max(float(np.max(np.abs(read_pixels(a) - read_pixels(b)))) for a, b in zip(j_single, j_run))
            assert j_diff <= 1e-4, j_diff
            sun.data.use_shadow_jitter = False
            print(f'PASS EEVEE jittered single vs run parity (max_diff={j_diff:.6f})', flush=True)

            # 3. Cycles CPU single vs animation run parity.
            scene.render.engine = 'CYCLES'
            scene.cycles.device = 'CPU'
            scene.cycles.use_denoising = False
            scene.cycles.samples = 2
            c_single = api.capture.render_frames(root / 'cycles_single', first=1, last=4, run_size=1, depth=8)
            init_calls.clear()
            c_run = api.capture.render_frames(root / 'cycles_run', first=1, last=4, run_size=24, depth=8)
            assert len(init_calls) == 1
            c_diff = max(float(np.max(np.abs(read_pixels(a) - read_pixels(b)))) for a, b in zip(c_single, c_run))
            assert c_diff <= 1e-4, c_diff
            print(f'PASS Cycles single vs run parity (max_diff={c_diff:.6f})', flush=True)
        finally:
            bpy.app.handlers.render_init.remove(on_init)
            bpy.app.handlers.render_pre.remove(on_pre)

    print('PASS render_speed suite')


if __name__ == '__main__':
    main()
