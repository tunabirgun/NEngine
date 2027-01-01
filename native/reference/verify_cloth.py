"""Verify the native Drape cache against every evaluated Blender shape-key pose."""

import base64
import json
import math
from pathlib import Path
import struct
import sys

import bpy
from mathutils import Vector
from mathutils.kdtree import KDTree


def main():
    source, glb = map(Path, sys.argv[sys.argv.index("--") + 1:])
    doc = json.loads(source.read_text(encoding="utf-8"))
    entry, = (o for o in doc["objects"] if o["name"] == "Silk")
    cache = entry["cloth"]["bake"]
    frames, fps = cache["frames"], cache["fps"]
    transform = entry["transform"]
    if (frames, fps) != (96, 30) or (doc["end"], doc["fps"]) != (frames, fps):
        raise ValueError("Expected the full Drape shot at 30 fps")
    if entry["keys"] or transform != {"position": [0] * 3, "rotation": [0] * 3, "scale": [1] * 3}:
        raise ValueError("Expected an untransformed sheet")
    count = len(entry["base"]["positions"])
    data = base64.b64decode(cache["points"], validate=True)
    if not count or len(data) != frames * count * 12:
        raise ValueError("The cloth cache has the wrong size")
    scene = bpy.context.scene
    scene.render.fps, scene.render.fps_base = fps, 1.0
    before = set(bpy.data.objects)
    result = bpy.ops.import_scene.gltf(filepath=str(glb.resolve()), merge_vertices=False)
    if "FINISHED" not in result:
        raise RuntimeError("GLB import failed")
    mesh, = (o for o in set(bpy.data.objects) - before if o.name == "Silk" and o.type == "MESH")
    if len(mesh.data.shape_keys.key_blocks) != frames + 1:
        raise ValueError("Expected a basis and one morph target per frame")
    # Match once in the rest pose. Keep vertex identities through every fold.
    scene.frame_set(0)
    tree = KDTree(count)
    for i, (x, y, z) in enumerate(struct.iter_unpack("<3f", data[:12 * count])):
        tree.insert((x, -z, y), i)
    tree.balance()
    rest = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
    indices = [tree.find(rest.matrix_world @ v.co)[1] for v in rest.data.vertices]
    if len(indices) != count or len(set(indices)) != count:
        raise ValueError("Imported sheet vertices could not be matched one to one")
    peak = 0.0
    for frame in range(frames):
        scene.frame_set(frame)
        evaluated = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
        if len(evaluated.data.vertices) != count:
            raise ValueError("Animated topology changed")
        world = evaluated.matrix_world
        for v, i in zip(evaluated.data.vertices, indices, strict=True):
            x, y, z = struct.unpack_from("<3f", data, (frame * count + i) * 12)
            delta = (world @ v.co - Vector((x, -z, y))).length
            if not math.isfinite(delta) or delta > 5e-5:
                raise ValueError(f"Frame {frame + 1}, vertex {i}, error {delta}")
            peak = max(peak, delta)
    print(f"Blender {bpy.app.version_string} verified {frames} cloth poses and "
          f"{frames * count} vertex samples. Peak distance {peak:.6g}")


if __name__ == "__main__":
    main()
