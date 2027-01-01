"""Verify motion studies and grouped 30 fps shots in Blender. Pass -- source.noetic shot.glb."""

import json
import math
from pathlib import Path
import struct
import sys

import bpy
from mathutils import Euler, Matrix, Vector


# The glTF importer changes the basis of both the mesh and its transform.
Y_TO_Z = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
Z_TO_Y = Y_TO_Z.transposed()
CHANNELS = {"translation": ("location", 3), "rotation": ("rotation_quaternion", 4),
            "scale": ("scale", 3)}


def check_names(label, expected, actual):
    missing, extra = set(expected) - set(actual), set(actual) - set(expected)
    if missing or extra:
        raise ValueError(f"{label} missing {sorted(missing)}, unexpected {sorted(extra)}")


def check_branches(glb, objects):
    """Check GLB identities before Blender makes object names unique."""
    nodes = glb["nodes"]
    pending = [(i, ()) for i in glb["scenes"][glb["scene"]]["nodes"]]
    seen = set()
    found = set()
    while pending:
        index, parents = pending.pop()
        if index in seen:
            raise ValueError("GLB branch contains a repeated node")
        seen.add(index)
        node = nodes[index]
        name = node["name"]
        if "mesh" in node:
            if name in found or name not in objects:
                raise ValueError(f"Unexpected mesh node {name}")
            if "/".join(parents) != objects[name].get("collection", ""):
                raise ValueError(f"GLB collection path changed for {name}")
            found.add(name)
        pending.extend((child, (*parents, name)) for child in node.get("children", []))
    check_names("Grouped meshes", objects, found)


def read_tracks(path, animated, frames, camera=True, grouped_objects=None):
    with path.open("rb") as stream:
        magic, version, size, length, kind = struct.unpack("<4sIII4s", stream.read(20))
        if (magic, version, kind) != (b"glTF", 2, b"JSON") or size != path.stat().st_size:
            raise ValueError("Expected a complete GLB 2.0 file")
        if not 0 < length <= min(size - 20, 16 << 20):
            raise ValueError("Invalid GLB JSON chunk length")
        glb = json.loads(stream.read(length))
    if len(glb["buffers"]) != 1 or "uri" in glb["buffers"][0] or glb.get("images"):
        raise ValueError("Expected a self-contained motion fixture without external assets")
    if grouped_objects is not None:
        check_branches(glb, grouped_objects)
    animations = glb.get("animations", [])
    if len(animations) != 1:
        raise ValueError(f"Expected one motion clip, got {len(animations)}")
    clip = animations[0]
    tracks = {}
    for channel in clip["channels"]:
        target = channel["target"]
        name = glb["nodes"][target["node"]]["name"]
        field = target["path"]
        paths = tracks.setdefault(name, set())
        if field not in CHANNELS or field in paths:
            raise ValueError(f"{name} has an unsupported or duplicate {field} channel")
        paths.add(field)
        sampler = clip["samplers"][channel["sampler"]]
        for key in ("input", "output"):
            count = glb["accessors"][sampler[key]]["count"]
            if count != frames:
                raise ValueError(f"{name} {field} has {count} {key} samples, expected {frames}")
    check_names("GLB animation targets", animated | ({"Camera"} if camera else set()), tracks)
    for name, paths in tracks.items():
        required = {"translation", "rotation"} if name == "Camera" else set(CHANNELS)
        check_names(f"{name} GLB channels", required, paths)
    return tracks


def check_curves(obj, paths, frames):
    data = obj.animation_data
    if not data or not data.action or not data.action_slot:
        raise ValueError(f"{obj.name} has no active Blender action slot")
    strip = data.action.layers[0].strips[0]
    bag = strip.channelbag(data.action_slot)
    if not bag:
        raise ValueError(f"{obj.name} has no animated channels")
    expected = {(CHANNELS[path][0], i) for path in paths for i in range(CHANNELS[path][1])}
    check_names(f"{obj.name} Blender curves", expected, {(c.data_path, c.array_index) for c in bag.fcurves})
    for curve in bag.fcurves:
        label = f"{obj.name} {curve.data_path}[{curve.array_index}]"
        if len(curve.keyframe_points) != frames:
            raise ValueError(f"{label} has {len(curve.keyframe_points)} keys, expected {frames}")
        for index, point in enumerate(curve.keyframe_points):
            t, value = point.co
            if not math.isfinite(value) or not math.isclose(t, index, abs_tol=5e-5):
                raise ValueError(f"{label} key {index} has time {t}, value {value}")


def object_matrix(transform):
    rotation = Euler(tuple(map(math.radians, transform["rotation"])), "XYZ")
    native = Matrix.LocRotScale(Vector(transform["position"]), rotation, Vector(transform["scale"]))
    return Y_TO_Z @ native @ Z_TO_Y


def camera_matrix(camera):
    yaw, pitch = camera["yaw"], camera["pitch"]
    back = Vector((math.cos(pitch) * math.sin(yaw), math.sin(pitch),
                   math.cos(pitch) * math.cos(yaw)))
    right = Vector((0, 1, 0)).cross(back).normalized()
    up = back.cross(right)
    # The imported camera still looks down local -Z. Only its world basis changes.
    world = Matrix((right, up, back)).transposed().to_4x4()
    world.translation = Vector(camera["target"]) + back * camera["distance"]
    return Y_TO_Z @ world


def check_transform(obj, expected, frame):
    actual = obj.matrix_world
    peak = 0.0
    for row in range(3):
        for col in range(4):
            error = abs(expected[row][col] - actual[row][col])
            # Float32 times in seconds can land slightly off a frame after scaling by fps.
            if not math.isfinite(error) or error > 5e-5:
                field = "translation" if col == 3 else "rotation/scale"
                raise ValueError(f"{obj.name} frame {frame} {field}[{row},{col}] "
                                 f"expected {expected[row][col]:.8g}, got {actual[row][col]:.8g}")
            peak = max(peak, error)
    return peak


def camera_sample(doc, frame):
    keys = doc["camera_keys"]
    if str(frame) in keys:
        return keys[str(frame)]
    start, end = keys["1"], keys[str(doc["end"])]
    ratio = (frame - 1) / (doc["end"] - 1)
    weight = ratio * ratio * (3 - 2 * ratio)

    def mix(a, b):
        return a + (b - a) * weight

    pose = {k: mix(start[k], end[k]) for k in ("pitch", "yaw", "distance")}
    pose["target"] = [mix(a, b) for a, b in zip(start["target"], end["target"], strict=True)]
    return pose


def relay_pose(entry, frame):
    """Independently invert cubic time by bisection on the original sparse keys."""
    keys = entry["keys"]
    if str(frame) in keys:
        return keys[str(frame)]
    first = max(k for k in map(int, keys) if k < frame)
    last = min(k for k in map(int, keys) if k > frame)
    handles = entry.get("timing", {}).get(str(first))
    if handles is None:
        curve = entry["interpolation"]
        if curve == "Linear":
            handles = (0, 0, 1, 1)
        elif curve == "Ease":
            handles = (1 / 3, 0, 2 / 3, 1)
        elif isinstance(curve, dict) and "Bezier" in curve:
            handles = curve["Bezier"]
        else:
            raise ValueError(f"Unsupported motion curve at frame {first}")
    x1, y1, x2, y2 = handles
    if not all(0 <= value <= 1 for value in handles):
        raise ValueError("Expected normalized Bézier controls")

    def cubic(t, a, b):
        return 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3

    elapsed = (frame - first) / (last - first)
    lo, hi = 0.0, 1.0
    for _ in range(48):
        mid = (lo + hi) / 2
        if cubic(mid, x1, x2) < elapsed:
            lo = mid
        else:
            hi = mid
    weight = cubic((lo + hi) / 2, y1, y2)
    start, end = keys[str(first)], keys[str(last)]
    return {field: [a + weight * (b - a) for a, b in zip(start[field], end[field], strict=True)]
            for field in ("position", "rotation", "scale")}


def main():
    source, glb = map(Path, sys.argv[sys.argv.index("--") + 1:])
    doc = json.loads(source.read_text(encoding="utf-8"))
    fps, frames = doc["fps"], doc["end"]
    pendulum = doc["version"] == 6 and any("joint" in o.get("body", {}) for o in doc["objects"])
    physics = pendulum or (doc["version"] == 4 and any("body" in o for o in doc["objects"]))
    relay = doc["version"] == 7 and frames == 120 and not doc["camera_keys"]
    transit = doc["version"] == 15 and frames == 120 and not doc["camera_keys"]
    flux = doc["version"] == 17 and frames == 120 and not doc["camera_keys"]
    grouped = doc["version"] == 18 and any(o.get("collection") for o in doc["objects"])
    static_view = relay or transit or flux
    if (not (physics or static_view or grouped) and doc["version"] not in (1, 2)) or fps != 30 or frames < fps:
        raise ValueError("Expected a 30 fps motion fixture or a grouped shot with a keyed camera")
    if physics and (frames != (150 if pendulum else 120) or doc["camera_curve"] != "Ease"):
        raise ValueError("Expected the original physics shot duration and eased camera")
    visible = [entry for entry in doc["objects"] if entry["visible"]]
    # Blender numbers repeated hardware names on import. Use the distinct
    # mount positions to identify each static part independently of that order.
    mounts = []
    if pendulum:
        mounts = [e for e in visible if e["name"] in ("Ferrule", "Upright")]
        visible = [e for e in visible if e["name"] not in ("Ferrule", "Upright")]
        if len(mounts) != 6 or any(e["keys"] for e in mounts):
            raise ValueError("Expected six static frame fittings")
    objects = {entry["name"]: entry for entry in visible}
    animated = {name for name, entry in objects.items() if entry["keys"]}
    if pendulum:
        check_names("Hinged bodies", {f"Pendulum {i}" for i in range(1, 10)}, animated)
        for name in animated:
            joint = objects[name]["body"]["joint"]
            if joint["kind"] != "HingeX":
                raise ValueError(f"{name} is not attached to its original hinge axis")
    if len(objects) != len(visible) or not animated:
        raise ValueError("Expected distinct visible object names and at least one animated mesh")
    labels = {str(i) for i in range(1, frames + 1)}
    if transit or flux:
        traveler = "Shuttle" if flux else "Surveyor"
        check_names("Path tracks", {traveler}, animated)
        probe = objects[traveler]
        if flux and objects["Rail"]["sweep"]["points"] != probe["flight"]["points"]:
            raise ValueError("The shuttle trajectory differs from the original rail")
        if not probe["flight"]["closed"] or not probe["flight"]["orient"]:
            raise ValueError("Expected a closed, oriented path")
        check_names(f"{traveler} keys", labels | {"121"}, probe["keys"])
        first, last = (object_matrix(probe["keys"][i]) for i in ("1", "121"))
        if any(abs(delta) > 1e-5 for row in first - last for delta in row):
            raise ValueError(f"{traveler} closing pose differs from its starting pose")
    elif relay:
        expected = {f"Vane {i:02d}" for i in range(1, 37)}
        check_names("Relay tracks", expected | {"Timing knob", "Travel indicator", "Changeover switch"},
                    animated)
        for name in animated:
            entry = objects[name]
            if len(entry["keys"]) > 7 or not {"1", "121"} <= entry["keys"].keys():
                raise ValueError(f"Expected sparse loop keys for {name}")
            if name in expected and len(entry.get("timing", {})) != 1:
                raise ValueError(f"Expected one return interval for {name}")
    elif grouped:
        for name, keys in [("Camera", doc["camera_keys"]), *((n, objects[n]["keys"]) for n in animated)]:
            if set(keys) not in (labels, labels | {str(frames + 1)}):
                raise ValueError(f"Expected one key per frame on {name}, with an optional closing key")
    else:
        check_names("Camera source keyframes", {"1", str(frames)} if physics else labels,
                    doc["camera_keys"])
        for name in animated:
            check_names(f"{name} source keyframes", labels, objects[name]["keys"])
    tracks = read_tracks(glb, animated, frames, camera=not static_view,
                         grouped_objects=objects if grouped else None)
    scene = bpy.context.scene
    scene.render.fps, scene.render.fps_base = fps, 1.0
    scene.frame_start, scene.frame_end = 0, frames - 1
    before = set(bpy.data.objects)
    status = bpy.ops.import_scene.gltf(filepath=str(glb.resolve()), merge_vertices=False,
                                       import_shading="NORMALS")
    if "FINISHED" not in status:
        raise RuntimeError("Blender could not import the animation")
    bpy.context.view_layer.update()
    created = set(bpy.data.objects) - before
    imported = {obj.name: obj for obj in created if obj.type == "MESH"}
    if grouped:
        # A mesh and its parent empty can share a GLB name. Only accept
        # Blender's suffix if that exact parent caused the collision.
        for name, obj in list(imported.items()):
            if name in objects:
                continue
            base, _, suffix = name.rpartition(".")
            if (suffix.isdecimal() and len(suffix) >= 3 and base in objects
                    and base not in imported and obj.parent and obj.parent.type == "EMPTY"
                    and obj.parent.name == base):
                imported[base] = imported.pop(name)
    for fitting in mounts:
        position = object_matrix(fitting["transform"]).translation
        matches = [name for name, obj in imported.items()
                   if name.partition(".")[0] == fitting["name"]
                   and (obj.matrix_world.translation - position).length <= 1e-5]
        if len(matches) != 1 or matches[0] in objects:
            raise ValueError(f"Cannot identify {fitting['name']} at {position}")
        objects[matches[0]] = fitting
    cameras = [obj for obj in created if obj.type == "CAMERA"]
    if static_view:
        if cameras:
            raise ValueError("Unexpected camera in object-only animation")
    else:
        if len(cameras) != 1 or cameras[0].data.type != "PERSP":
            raise ValueError(f"Expected one imported perspective camera, got {len(cameras)} cameras")
        camera = cameras[0]
        check_curves(camera, tracks["Camera"], frames)
    lens = math.radians(doc["camera"]["fov"])
    check_names("Imported meshes", objects, imported)
    if grouped:
        for name, obj in imported.items():
            parts = []
            parent = obj.parent
            while parent:
                if parent.type != "EMPTY":
                    raise ValueError(f"Unexpected parent type for {name}")
                parts.append(parent.name)
                parent = parent.parent
            if "/".join(reversed(parts)) != objects[name].get("collection", ""):
                raise ValueError(f"Collection path changed for {name}")
    if flux:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from verify_glb import check_geometry
        check_geometry(imported["Rail"], objects["Rail"])
    check_names("Blender animated meshes", animated,
                {name for name, obj in imported.items() if obj.animation_data and obj.animation_data.action})
    for name, obj in imported.items():
        if obj.hide_render or not obj.visible_get():
            raise ValueError(f"{name} is unexpectedly hidden")
        if name in tracks:
            check_curves(obj, tracks[name], frames)
    # Heel strike, mid-stance, toe-off, swing, stride boundaries and the loop seam.
    samples = sorted({1, 2, 9, 16, 19, 24, fps, min(frames, fps + 1),
                      frames // 4, frames // 2 + 1, 3 * frames // 4, frames - 1, frames})
    if physics or static_view or grouped:
        samples = range(1, frames + 1)
    peak = 0.0
    for frame in samples:
        scene.frame_set(frame - 1)
        if not static_view:
            if not math.isclose(camera.data.angle_y, lens, abs_tol=1e-5):
                raise ValueError(f"Camera frame {frame} expected fixed vertical FOV {lens} rad, "
                                 f"got {camera.data.angle_y}")
            peak = max(peak, check_transform(camera, camera_matrix(camera_sample(doc, frame)), frame))
        for name, obj in imported.items():
            entry = objects[name]
            transform = entry["transform"]
            if name in animated:
                transform = relay_pose(entry, frame) if relay else entry["keys"][str(frame)]
            if pendulum and name in animated:
                x, y, z = entry["body"]["joint"]["anchor"]
                actual = obj.matrix_world
                if (actual.translation - Vector((x, -z, y))).length > 1e-5:
                    raise ValueError(f"{name} moved off its bearing on frame {frame}")
                if (actual.col[0].xyz - Vector((1, 0, 0))).length > 1e-5:
                    raise ValueError(f"{name} tilted its hinge axis on frame {frame}")
            peak = max(peak, check_transform(obj, object_matrix(transform), frame))
    camera_label = "static view" if static_view else "one tracked camera"
    print(f"Blender {bpy.app.version_string} verified {len(imported)} visible meshes, "
          f"{len(animated)} animated meshes, {camera_label}, {sum(map(len, tracks.values()))} channels, "
          f"{frames} keys per channel at {fps} fps, {len(samples)} poses. "
          f"Maximum matrix component error {peak:.3g}")


if __name__ == "__main__":
    main()
