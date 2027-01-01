"""Compare Blender's evaluated animated skins with native OBJ samples."""

import math
from pathlib import Path
import sys

import bpy
from mathutils import Vector
from mathutils.kdtree import KDTree


def read_obj(path):
    groups = {}
    with path.open(encoding="utf-8") as stream:
        for line in stream:
            if line.startswith("o "):
                group = line[2:].strip()
                if group in groups:
                    raise ValueError(f"Duplicate object {group}")
                groups[group] = []
            elif line.startswith("v "):
                x, y, z = map(float, line.split()[1:])
                groups[group].append(Vector((x, -z, y)))
    return groups


def check_mesh(obj, expected):
    points = obj.data.vertices
    if len(points) != len(expected) or not expected:
        raise ValueError(f"Vertex count changed on {obj.name}")
    # Importers can reorder vertices. Require a one-to-one match.
    tree = KDTree(len(expected))
    for i, pos in enumerate(expected):
        tree.insert(pos, i)
    tree.balance()
    seen = set()
    peak = 0.0
    for point in points:
        _, index, error = tree.find(obj.matrix_world @ point.co)
        if not math.isfinite(error) or error > 5e-5 or index in seen:
            raise ValueError(f"Displaced or duplicate vertex on {obj.name}, distance {error}")
        seen.add(index)
        peak = max(peak, error)
    return peak


def main():
    args = sys.argv[sys.argv.index("--") + 1:]
    fixtures = {"--drift": (30, 8, 4), "--koi": (30, 1, 4), "--manta": (30, 1, 16)}
    fps, skin_count, bones = fixtures[args.pop(0)] if args and args[0] in fixtures else (24, 17, 4)
    if not args:
        raise ValueError("Supply a GLB path")
    glb, *samples = args
    if len(samples) < 4 or len(samples) % 2:
        raise ValueError("Supply a GLB and at least two frame and OBJ pairs")
    scene = bpy.context.scene
    scene.render.fps, scene.render.fps_base = fps, 1.0
    before = set(bpy.data.objects)
    result = bpy.ops.import_scene.gltf(filepath=str(Path(glb).resolve()), merge_vertices=False)
    if "FINISHED" not in result:
        raise RuntimeError("GLB import failed")
    created = set(bpy.data.objects) - before
    skins = [o for o in created if o.type == "MESH" and o.find_armature()]
    if len(skins) != skin_count or any(len(o.find_armature().data.bones) != bones for o in skins):
        raise ValueError(f"Expected {skin_count} meshes with {bones} joints each")
    if bones == 16:
        skeleton = skins[0].find_armature().data.bones
        if len([b for b in skeleton if not b.parent]) != 1 or max(len(b.children) for b in skeleton) != 3:
            raise ValueError("Expected two wing chains and a tail from one root")
    peak = 0.0
    count = 0
    for frame, source in zip(samples[::2], samples[1::2], strict=True):
        scene.frame_set(int(frame) - 1)
        graph = bpy.context.evaluated_depsgraph_get()
        groups = read_obj(Path(source))
        for mesh in skins:
            expected = groups[mesh.name]
            peak = max(peak, check_mesh(mesh.evaluated_get(graph), expected))
            count += len(expected)
    print(f"Blender {bpy.app.version_string} verified {len(skins)} skins, "
          f"{len(samples) // 2} poses, {count} vertex samples. Peak distance {peak:.6g}")


if __name__ == "__main__":
    main()
