"""Check static studio meshes imported by Blender against a saved NoeticEngine scene."""

from collections import Counter
import json
import math
from pathlib import Path
import struct
import sys

import bpy
from mathutils import Euler, Matrix, Vector
from mathutils.kdtree import KDTree


def require_embedded(path):
    with path.open("rb") as stream:
        magic, version, size, length, kind = struct.unpack("<4sIII4s", stream.read(20))
        if (magic, version, kind) != (b"glTF", 2, b"JSON") or size != path.stat().st_size:
            raise ValueError("Expected GLB 2.0")
        if not 0 < length <= min(size - 20, 16 << 20):
            raise ValueError("Invalid GLB JSON length")
        doc = json.loads(stream.read(length))
    buffers = doc["buffers"]
    if len(buffers) != 1 or "uri" in buffers[0] or doc.get("images"):
        raise ValueError("Expected one embedded geometry buffer and no images")


def check_values(name, actual, expected, tolerance):
    for got, want in zip(actual, expected, strict=True):
        if not math.isfinite(got) or not math.isfinite(want) or abs(got - want) > tolerance:
            raise ValueError(f"{name} mismatch, got {got} and expected {want}")


def oriented(face):
    a, b, c = face
    return min((a, b, c), (b, c, a), (c, a, b))


def bounds(points):
    return [f(axis) for axis in zip(*points) for f in (min, max)]


def check_geometry(obj, entry):
    shape, transform = entry["mesh"], entry["transform"]
    mesh = obj.data
    if (len(mesh.vertices), len(mesh.polygons)) != (len(shape["positions"]), len(shape["triangles"])):
        raise ValueError(f"{obj.name} vertex or face count changed")
    rotation = Euler(tuple(map(math.radians, transform["rotation"])), "XYZ")
    world = Matrix.LocRotScale(Vector(transform["position"]), rotation, Vector(transform["scale"]))
    source = [world @ Vector(p) for p in shape["positions"]]
    expected = [(p.x, -p.z, p.y) for p in source]
    actual = [obj.matrix_world @ vertex.co for vertex in mesh.vertices]
    check_values(f"{obj.name} world bounds", bounds(actual), bounds(expected), 1e-5)

    # Remap by position so vertex and polygon reorderings preserve the verdict.
    tree = KDTree(len(expected))
    for index, point in enumerate(expected):
        tree.insert(point, index)
    tree.balance()
    mapping = []
    for point in actual:
        _, index, _ = tree.find(point)
        check_values(f"{obj.name} vertex", point, expected[index], 1e-5)
        mapping.append(index)
    if len(set(mapping)) != len(expected):
        raise ValueError(f"{obj.name} vertex correspondence is ambiguous")
    wanted = Counter(oriented(face) for face in shape["triangles"])
    imported = Counter(oriented(mapping[i] for i in face.vertices) for face in mesh.polygons)
    if imported != wanted:
        raise ValueError(f"{obj.name} triangle connectivity or winding changed")


def check_material(obj, material):
    if len(obj.material_slots) != 1 or not obj.active_material:
        raise ValueError(f"{obj.name} needs exactly one assigned material")
    nodes = obj.active_material.node_tree.nodes
    shader, = [node for node in nodes if node.type == "BSDF_PRINCIPLED"]
    output, = [node for node in nodes if node.type == "OUTPUT_MATERIAL" and node.is_active_output]
    link, = output.inputs["Surface"].links
    if link.from_node != shader:
        raise ValueError(f"{obj.name} material output is disconnected")

    def value(name):
        socket = shader.inputs[name]
        if socket.is_linked:
            raise ValueError(f"{obj.name} expected a constant {name}")
        return socket.default_value

    color = material["color"]
    check_values(f"{obj.name} base color", value("Base Color")[:3], color, 1e-6)
    for name in ("Metallic", "Roughness"):
        check_values(f"{obj.name} {name}", [value(name)], [material[name.lower()]], 1e-6)
    strength = value("Emission Strength")
    emission = [x * strength for x in value("Emission Color")[:3]]
    check_values(f"{obj.name} emission", emission, [x * material["emission"] for x in color], 1e-6)


def main():
    source, glb = map(Path, sys.argv[sys.argv.index("--") + 1:])
    doc = json.loads(source.read_text(encoding="utf-8"))
    visible = [obj for obj in doc["objects"] if obj["visible"]]
    expected = {obj["name"]: obj for obj in visible}
    if doc["version"] != 1 or not expected or len(expected) != len(visible):
        raise ValueError("Expected a version 1 fixture with distinct visible object names")
    require_embedded(glb)
    before = set(bpy.data.objects)
    result = bpy.ops.import_scene.gltf(filepath=str(glb.resolve()), merge_vertices=False,
                                       import_shading="NORMALS")
    if "FINISHED" not in result:
        raise RuntimeError("GLB import failed")
    bpy.context.view_layer.update()
    imported = {obj.name: obj for obj in bpy.data.objects if obj not in before}
    if imported.keys() != expected.keys() or any(obj.type != "MESH" for obj in imported.values()):
        raise ValueError("Imported object names or types differ from the visible meshes")
    triangles = 0
    for name, entry in expected.items():
        obj = imported[name]
        check_geometry(obj, entry)
        check_material(obj, entry["material"])
        triangles += len(obj.data.polygons)
    print(f"Blender {bpy.app.version_string} verified {len(imported)} meshes, "
          f"{triangles} triangles, world bounds and material values")


if __name__ == "__main__":
    main()
