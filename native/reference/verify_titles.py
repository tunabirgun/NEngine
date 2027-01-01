"""Check title or motion array fixtures through Blender glTF import."""

import json
from pathlib import Path
import sys

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
from verify_motion import (camera_matrix, check_curves, check_names, check_transform,
                           object_matrix, read_tracks, relay_pose)


def pose(obj, frame):
    keys = obj["keys"]
    if not keys:
        return obj["transform"]
    clamped = max(min(map(int, keys)), min(frame, max(map(int, keys))))
    return relay_pose(obj, clamped)


def camera_pose(doc, frame):
    # Encode camera channels in three vectors to reuse the independent
    # bisection solver without sampling a curve exported by NoeticEngine.
    keys = {k: {"position": p["target"], "rotation": [p["yaw"], p["pitch"], p["distance"]],
                "scale": [1, 1, 1]} for k, p in doc["camera_keys"].items()}
    result = relay_pose({"keys": keys, "interpolation": doc["camera_curve"]}, frame)
    yaw, pitch, distance = result["rotation"]
    return camera_matrix({"target": result["position"], "yaw": yaw,
                          "pitch": pitch, "distance": distance})


def verify(folder, title, count, length):
    path = folder / title
    doc = json.loads(path.with_suffix(".noetic").read_text(encoding="utf-8"))
    glb = path.with_suffix(".glb")
    animated = {obj["name"] for obj in doc["objects"] if obj["keys"]}
    camera = bool(doc["camera_keys"])
    if len(animated) != count or count and (doc["end"], doc["fps"]) != (length, 30):
        raise ValueError(f"Unexpected source motion for {title}")
    tracks = read_tracks(glb, animated, length, camera) if animated else {}
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps, scene.render.fps_base = doc["fps"], 1.0
    bpy.ops.import_scene.gltf(filepath=str(glb), merge_vertices=False, import_shading="NORMALS")
    meshes = {obj.name: obj for obj in scene.objects if obj.type == "MESH"}
    native = {o["name"]: o for o in doc["objects"] if o["visible"]}
    check_names(title, native, meshes)
    for name, obj in meshes.items():
        if len(obj.data.polygons) != len(native[name]["mesh"]["triangles"]):
            raise ValueError(f"Triangle count changed for {name}")
    for name, channels in tracks.items():
        check_curves(scene.objects[name], channels, length)
    peak = 0.0
    for frame in range(1, length + 1):
        scene.frame_set(frame - 1)
        if camera:
            peak = max(peak, check_transform(scene.objects["Camera"], camera_pose(doc, frame), frame))
        for name, obj in meshes.items():
            target = object_matrix(pose(native[name], frame))
            peak = max(peak, check_transform(obj, target, frame))
    print(f"Verified {title}, {len(meshes)} meshes, {length} poses, peak matrix error {peak:.4g}")


if __name__ == "__main__":
    args = sys.argv[sys.argv.index("--") + 1:]
    if len(args) != 1 and args[1:] != ["--ripple"]:
        raise ValueError("Expected an examples directory and optional --ripple")
    root = Path(args[0]).resolve()
    cases = [("Sign", 0, 1), ("Cascade", 4, 44), ("Orbit", 8, 120)]
    if args[1:]:
        cases = [("Ripple", 124, 120)]
    for case in cases:
        verify(root, *case)
