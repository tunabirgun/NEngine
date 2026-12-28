# SPDX-License-Identifier: GPL-3.0-or-later
"""Run in a factory session with the saved file and no extension installed.

Compares clean Blender evaluation (120 Hz forward, quarter-frame midpoints, backwards, and
random order) against the solver's own poses within 0.1 mm, plus catches a planted fault.
"""
import hashlib
import json
from pathlib import Path
import sys
from time import perf_counter

import bpy
import numpy as np

out = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
ref = np.load(out / 'solver_poses.npz')
end = int(ref['end'])
fps = int(ref['fps'])
names = [str(n) for n in ref['names']]
joints_120 = ref['joints']
feet_120 = ref['feet']
contact_120 = ref['contact']
mid_joints = ref['mid_joints']
mid_feet = ref['mid_feet']
shuffled = [int(k) for k in ref['shuffled']]
parts = json.loads((out / 'body.json').read_text())['parts']

assert not any(m.endswith('.nengine') or m == 'nengine' for m in sys.modules)
assert not hasattr(bpy.types, "NENGINE_PT_walk")
scene = bpy.context.scene
rig, = [o for o in scene.objects if o.type == 'ARMATURE']
body, = rig.children
assert rig.animation_data.action and not rig.animation_data.drivers
assert scene.frame_end == end + 1 and scene.frame_start == 1 and scene.render.fps == fps
assert not bpy.data.libraries and not bpy.data.cache_files and not bpy.utils.blend_paths()
assert scene.render.fps_base == 1
axis = np.array(((1, 0, 0), (0, 0, -1), (0, 1, 0)))
local = np.vstack([p["vertices"] for p in parts])
indices = np.repeat([names.index(p["bone"]) for p in parts], [len(p["vertices"]) for p in parts])
xyz = np.empty((len(local) + 6, 3), dtype=np.float32)
assert len(body.data.vertices) == len(xyz) and len(local) > 0
assert len(joints_120) == (scene.frame_end - 1) * 2 + 1


def evaluate(k):
    scene.frame_set(1 + int(k // 2), subframe=(k % 2) / 2)
    graph = bpy.context.evaluated_depsgraph_get()
    obj, arm = body.evaluated_get(graph), rig.evaluated_get(graph)
    obj.data.vertices.foreach_get('co', xyz.ravel())
    assert np.isfinite(xyz).all()
    heads = np.array([arm.matrix_world @ arm.pose.bones[name].head for name in names])
    return heads, np.array(obj.matrix_world)


def fingerprint(heads, matrix):
    digest = hashlib.sha256(xyz)
    digest.update(heads)
    digest.update(matrix.tobytes())
    return digest.digest()


def worst(a, b):
    d = np.linalg.norm(a - b, axis=-1)
    assert np.isfinite(d).all()
    return float(d.max())


def geometry(js_arr, feet_arr, offset, contact_arr=None):
    errors = np.zeros(3)
    hashes = []
    for k in range(len(js_arr)):
        heads, matrix = evaluate(k + offset)
        hashes.append(fingerprint(heads, matrix))
        js = js_arr[k]
        expected = np.einsum('nij,nj->ni', js[indices, :, :3], local) + js[indices, :, 3]
        live = (xyz @ matrix[:3, :3].T + matrix[:3, 3]) @ axis
        feet = live[-6:].reshape(2, 3, 3)
        errors = np.maximum(errors, [
            worst(heads @ axis, js[:, :, 3]),
            worst(live[:-6], expected),
            worst(feet, feet_arr[k]),
        ])
        if contact_arr is not None:
            assert (feet[..., 1] < 0.003).tolist() == contact_arr[k].tolist(), k
    print(f"{len(js_arr)} samples x {len(local)} vertices, max mm (joints, mesh, soles)", errors * 1000)
    assert errors.max() <= 0.0001
    return hashes


def replay():
    hashes = geometry(joints_120, feet_120, 0.0, contact_arr=contact_120)
    assert len(mid_joints) == len(joints_120) - 1
    geometry(mid_joints, mid_feet, 0.5)
    for k in [*reversed(range(len(joints_120))), *shuffled]:
        assert fingerprint(*evaluate(k)) == hashes[k], k

    # Planted fault: shift the rig by 2 mm and verify geometry() rejects it (> 0.1 mm).
    rig.location.x += 0.002
    try:
        geometry(joints_120[:4], feet_120[:4], 0.0)
    except AssertionError:
        print("Planted playback fault caught (2 mm rig shift rejected)")
    else:
        raise AssertionError("Planted 2 mm playback fault was not caught")
    finally:
        rig.location.x -= 0.002

    times = []
    for frame in range(scene.frame_start, scene.frame_end + 1):
        start = perf_counter()
        scene.frame_set(frame)
        bpy.context.evaluated_depsgraph_get()
        times.append((perf_counter() - start) * 1000)
    p95 = np.percentile(times, 95)
    print(f"All orders identical, {len(times)} baked frames p95 {p95:.3f} ms")
    assert p95 < 16.7


def render(worker):
    # Exercise Blender's renderer for every output frame, keeping the smoke renders small.
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.color_type = 'MATERIAL'
    scene.display.render_aa = 'OFF'
    scene.render.resolution_x, scene.render.resolution_y = 80, 45
    frames = range(1, scene.frame_end + 1)
    if worker != "single":
        frames = frames[{"odd": 0, "even": 1}[worker]::2]
    results = {}
    for frame in frames:
        k = 2 * (frame - 1)
        scene.frame_set(frame)
        assert bpy.ops.render.render() == {'FINISHED'}
        assert scene.frame_current == frame
        heads, matrix = evaluate(k)
        feet = (xyz[-6:] @ matrix[:3, :3].T + matrix[:3, 3]) @ axis
        assert worst(feet.reshape(2, 3, 3), feet_120[k]) <= 0.0001
        results[frame] = [fingerprint(heads, matrix).hex(), feet.tolist()]
    (out / f'{worker}.json').write_text(json.dumps(results))
    print(worker, len(results), "rendered")


mode = sys.argv[-1]
if mode == "replay":
    replay()
else:
    render(mode)
