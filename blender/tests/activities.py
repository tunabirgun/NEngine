# SPDX-License-Identifier: MIT
"""Verify activity planners across endpoints, intermediate poses, seek repeatability, geometry bounds,
and representative 3-frame native Blender take bakes."""
import gc
import json
from pathlib import Path
import sys
from time import perf_counter
import traceback

import bpy
from mathutils import Vector
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.scene.activities import GROUPS, TITLES, activity
from nengine.scene.take import bake_take


def _stage_bounds(root):
    """Return finite world-space (min, max) bounding corners and mesh count for visible meshes."""
    lo = np.array([np.inf, np.inf, np.inf], dtype=float)
    hi = np.array([-np.inf, -np.inf, -np.inf], dtype=float)
    meshes = 0
    for node in _traverse(root):
        if not getattr(node, 'isMesh', False) or not getattr(node, 'visible', True):
            continue
        geom = getattr(node, 'geometry', None)
        pos_attr = getattr(getattr(geom, 'attributes', None), 'position', None)
        if pos_attr is None or pos_attr.count == 0:
            continue
        pts = np.asarray(pos_attr.array, dtype=float).reshape(-1, 3)
        assert np.isfinite(pts).all(), f'non-finite vertices on {node.name}'
        m = np.asarray(node.matrixWorld.elements, dtype=float).reshape(4, 4).T
        assert np.isfinite(m).all(), f'non-finite world matrix on {node.name}'
        world = pts @ m[:3, :3].T + m[:3, 3]
        lo = np.minimum(lo, world.min(axis=0))
        hi = np.maximum(hi, world.max(axis=0))
        meshes += 1
    assert meshes > 0, 'no visible meshes in stage'
    extent = hi - lo
    assert np.isfinite(extent).all(), ('non-finite stage bounds', lo, hi)
    assert float(extent.max()) > 0.15 and float(extent.max()) < 500.0, ('degenerate stage span', extent.tolist())
    assert float(extent[1]) > 0.10, ('collapsed vertical extent', extent.tolist())
    return lo, hi, extent, meshes


def _traverse(root):
    nodes = []
    root.traverse(lambda n, *_: nodes.append(n))
    return nodes


def _blender_snapshot(collection):
    """Capture evaluated Blender object world matrices and shape key weights for timeline verification."""
    deps = bpy.context.evaluated_depsgraph_get()
    mats = []
    keys = []
    for obj in collection.objects:
        ev = obj.evaluated_get(deps)
        mat = np.asarray(ev.matrix_world, dtype=float)
        assert np.isfinite(mat).all(), f'non-finite Blender matrix on {obj.name}'
        mats.append(mat.ravel())
        if obj.type == 'MESH' and obj.data.shape_keys:
            keys.extend(float(kb.value) for kb in ev.data.shape_keys.key_blocks[1:])
    return np.concatenate(mats) if mats else np.zeros(0), np.asarray(keys, dtype=float)


def _check_blender_bake(collection):
    """Verify native Blender objects, actions, finite bounds, timeline motion, and seek repeatability."""
    objs = list(collection.objects)
    assert objs, 'empty baked collection'
    meshes = [o for o in objs if o.type == 'MESH']
    assert meshes, 'no baked MESH objects'
    assert any(o.animation_data and o.animation_data.action for o in objs), 'no baked object animations'
    assert not bpy.utils.blend_paths(), 'baked take references external paths'

    # Check non-degenerate mesh geometry and finite bounds on native Blender meshes.
    lo = np.array([np.inf, np.inf, np.inf], dtype=float)
    hi = np.array([-np.inf, -np.inf, -np.inf], dtype=float)
    verts = 0
    for obj in meshes:
        n_v = len(obj.data.vertices)
        verts += n_v
        if n_v == 0:
            continue
        bb = np.asarray([obj.matrix_world @ Vector(c) for c in obj.bound_box], dtype=float)
        assert np.isfinite(bb).all(), f'non-finite Blender bound_box on {obj.name}'
        lo = np.minimum(lo, bb.min(axis=0))
        hi = np.maximum(hi, bb.max(axis=0))
    assert verts > 0, 'baked meshes have zero vertices'
    span = hi - lo
    assert float(span.max()) > 0.15 and float(span.max()) < 500.0, ('degenerate baked bounds', span.tolist())

    # Evaluate frames 1, 2, 3, and seek back to 2 to verify native Blender animation & repeatability.
    scene = bpy.context.scene
    scene.frame_set(1)
    m1, k1 = _blender_snapshot(collection)
    scene.frame_set(2)
    m2, k2 = _blender_snapshot(collection)
    scene.frame_set(3)
    m3, k3 = _blender_snapshot(collection)
    scene.frame_set(2)
    m2_again, k2_again = _blender_snapshot(collection)

    bake_seek = float(np.max(np.abs(m2 - m2_again))) if len(m2) else 0.0
    if len(k2):
        bake_seek = max(bake_seek, float(np.max(np.abs(k2 - k2_again))))
    assert bake_seek <= 1e-6, ('Blender timeline seek mismatch', bake_seek)

    bake_delta = float(np.max(np.abs(m3 - m1))) if len(m1) else 0.0
    if len(k1):
        bake_delta = max(bake_delta, float(np.max(np.abs(k3 - k1))))
    assert bake_delta > 1e-7, ('baked Blender objects did not move across 3 frames', bake_delta)

    anim_count = sum(1 for o in objs if o.animation_data and o.animation_data.action)
    sk_count = sum(1 for o in meshes if o.data.shape_keys)
    return dict(
        baked_objects=len(objs),
        baked_meshes=len(meshes),
        baked_animated=anim_count,
        baked_shape_keys=sk_count,
        baked_seek_error=bake_seek,
        baked_delta=bake_delta,
        baked_span=[round(float(x), 4) for x in span],
    )


def _choose_bake_window(take):
    """Pick a 3-frame (2/60 s) bake interval where the take is actively moving, preferring 0.5 * duration."""
    span = min(take.seconds, 2 / 60)
    max_start = max(0.0, take.seconds - span)
    for frac in (0.50, 0.25, 0.75, 0.15, 0.35, 0.65, 0.85, 0.05):
        t0 = min(max_start, frac * take.seconds)
        t1 = min(take.seconds, t0 + span)
        if t1 <= t0:
            continue
        take.evaluate(t0)
        take.root.updateMatrixWorld(True)
        a = np.asarray([n.matrixWorld.elements for n in _traverse(take.root)], dtype=float)
        take.evaluate(t1)
        take.root.updateMatrixWorld(True)
        b = np.asarray([n.matrixWorld.elements for n in _traverse(take.root)], dtype=float)
        if float(np.max(np.abs(b - a))) > 1e-6:
            return t0, t1
    t0 = min(max_start, 0.50 * take.seconds)
    return t0, min(take.seconds, t0 + span)


def main():
    destination, mode, *keys = sys.argv[sys.argv.index('--') + 1:]
    assert mode in ('check', 'bake'), f'Unknown mode {mode!r} (expected check or bake)'
    results = {}
    path = Path(destination)
    path.mkdir(exist_ok=True, parents=True)

    # Sanity-check catalog consistency before exercising takes.
    assert set(TITLES) == {k for g in GROUPS.values() for k in g}

    sample_points = (0.0, 0.25, 0.52, 0.78, 1.0, 0.52)
    for key in keys or TITLES:
        start = perf_counter()
        try:
            bpy.ops.wm.read_factory_settings(use_empty=True)
            take = activity(key)
            assert 0 < take.seconds < 300, (key, 'out-of-range duration', take.seconds)
            frames = []
            bounds_info = None
            for idx, p in enumerate(sample_points):
                take.evaluate(take.seconds * p)
                take.root.updateMatrixWorld(True)
                nodes = _traverse(take.root)
                assert len(nodes) > 1, (key, 'too few stage nodes', len(nodes))
                pos = np.asarray([n.matrixWorld.elements for n in nodes], dtype=float)
                assert np.isfinite(pos).all(), (key, 'non-finite transforms at', p)
                frames.append(pos)
                if idx in (0, 2, 4):
                    _, _, extent, mesh_count = _stage_bounds(take.root)
                    bounds_info = (extent, mesh_count)
            assert len({r.shape for r in frames}) == 1, (key, 'unstable node count across samples')

            # Seek repeatability between first and second visit to p=0.52.
            worst = float(np.max(np.abs(frames[2] - frames[5])))
            assert worst <= 1e-9, (key, 'seek repeatability error', worst)

            # Non-zero movement across the sampled timeline.
            diffs = [np.max(np.abs(f - frames[0]), axis=1) for f in frames[1:5]]
            per_node = np.max(np.stack(diffs, axis=0), axis=0)
            delta = float(np.max(per_node))
            moving_nodes = int(np.sum(per_node > 1e-6))
            assert delta > 1e-8 and moving_nodes >= 1, (key, 'no movement', delta)

            entry = dict(
                ok=True,
                duration=take.seconds,
                nodes=len(nodes),
                meshes=bounds_info[1],
                moving_nodes=moving_nodes,
                seek_error=worst,
                change=delta,
                span=[round(float(x), 4) for x in bounds_info[0]],
            )
            if mode == 'bake':
                t0, t1 = _choose_bake_window(take)
                collection = bake_take(
                    take, location=(0, 0, 0), fps=60,
                    first_second=t0, last_second=t1, start=1,
                )
                entry.update(_check_blender_bake(collection))

            results[key] = entry
            elapsed = round(perf_counter() - start, 2)
            extra = f" bake={entry['baked_objects']}/{entry['baked_animated']}" if mode == 'bake' else ''
            print('PASS', key, round(take.seconds, 2), len(nodes), 'move', moving_nodes,
                  'seek', round(worst, 8), extra, elapsed, 's', flush=True)
        except Exception as err:
            traceback.print_exc()
            results[key] = dict(ok=False, message=str(err))
            print('FAILED', key, type(err).__name__, str(err)[:180], flush=True)
        (path / 'actions.json').write_text(json.dumps(results, indent=2))
        gc.collect()

    fail = [k for k, v in results.items() if not v['ok']]
    print(len(results) - len(fail), 'of', len(results), 'activities, failures', fail, flush=True)
    assert not fail


if __name__ == '__main__':
    main()
