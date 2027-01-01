"""Compare a saved single Boolean modifier with Blender's Exact solver."""

import json
import math
from pathlib import Path
import sys

import bmesh
import bpy
import numpy as np


def new_object(name, data):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(data["positions"], [], data["triangles"])
    mesh.update()
    if mesh.validate():
        raise ValueError(f"Invalid mesh in {name}")
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def inspect(mesh):
    shell = bmesh.new()
    try:
        shell.from_mesh(mesh)
        if not all(e.is_manifold and e.is_contiguous for e in shell.edges):
            raise ValueError(f"Open or inconsistent winding on {mesh.name}")
        if not all(v.is_manifold for v in shell.verts):
            raise ValueError(f"Non-manifold junction on {mesh.name}")
        volume = shell.calc_volume(signed=True)
        area = sum(face.calc_area() for face in shell.faces)
        euler = len(shell.verts) - len(shell.edges) + len(shell.faces)
    finally:
        shell.free()
    if not math.isfinite(area) or not math.isfinite(volume) or volume <= 0:
        raise ValueError("Expected a finite, positive solid")
    positions = np.array([tuple(v.co) for v in mesh.vertices], dtype=np.float64)
    mesh.calc_loop_triangles()
    faces = np.array([tuple(face.vertices) for face in mesh.loop_triangles], dtype=np.intp)
    triangles = positions[faces]
    midpoints = (triangles + np.roll(triangles, -1, axis=1)) / 2
    probes = np.concatenate((positions, triangles.mean(axis=1), midpoints.reshape(-1, 3)))
    return volume, area, euler, probes, triangles


def dot(a, b):
    return (a * b).sum(axis=-1)


def distances(points, triangles):
    # Each row pairs one point with one triangle. Use the plane projection
    # only when it falls inside all three oriented half-planes.
    q = triangles - points[:, None, :]
    edges = np.roll(q, -1, axis=1) - q
    normal = np.cross(edges[:, 0], -edges[:, 2])
    squared = dot(normal, normal)
    if np.any(squared <= 0):
        raise ValueError("Degenerate triangle in surface comparison")
    inside = (dot(np.cross(q, edges), normal[:, None, :]) >= 0).all(axis=1)
    plane = np.where(inside, dot(q[:, 0], normal) ** 2 / squared, np.inf)
    # Clamping each edge parameter includes the three vertices.
    t = np.clip(-dot(q, edges) / dot(edges, edges), 0, 1)
    delta = q + edges * t[:, :, None]
    return np.sqrt(np.minimum(plane, dot(delta, delta).min(axis=1)))


def gap(triangles, probes, tolerance):
    if (triangles.shape[1:] != (3, 3) or probes.shape[1:] != (3,)
            or not len(triangles) or not len(probes)
            or not np.isfinite(triangles).all() or not np.isfinite(probes).all()):
        raise ValueError("Expected finite surface triangles and probes")
    # Blender's single-precision nearest query can miss even points on
    # its own thin triangles. Keep every face within the tolerance box.
    lower = triangles.min(axis=1) - tolerance
    upper = triangles.max(axis=1) + tolerance
    nearest = np.full(len(probes), np.inf)
    # Bound temporary arrays even when all triangle boxes overlap.
    batch = max(1, min(256, 65536 // len(triangles)))
    for start in range(0, len(probes), batch):
        group = probes[start:start + batch, None, :]
        candidates = (group >= lower).all(axis=2) & (group <= upper).all(axis=2)
        i, j = np.nonzero(candidates)
        i += start
        np.minimum.at(nearest, i, distances(probes[i], triangles[j]))
    # A distance above tolerance can have a closer face outside the box.
    # Recheck those points to report the actual discrepancy on failure.
    for i in np.flatnonzero(nearest > tolerance):
        nearest[i] = distances(probes[i:i + 1], triangles).min()
    if not np.isfinite(nearest).all():
        raise ValueError("Could not locate a surface sample")
    return nearest.max()


def check_distance():
    triangle = np.array([[[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]]])
    tolerance = 1e-5
    for point, expected in [
        ([0.25, 0.25, 0.], 0.),
        ([0.25, 0.25, 2 * tolerance], 2 * tolerance),
        ([0.75, 0.75, 0.], math.sqrt(0.125)),
        ([2., 0., 0.], 1.),
    ]:
        measured = gap(triangle, np.array([point]), tolerance)
        if not math.isclose(measured, expected, rel_tol=1e-12, abs_tol=1e-15):
            raise ValueError(f"Surface distance control expected {expected}, got {measured}")


def verify(path: Path):
    doc = json.loads(path.read_text(encoding="utf-8"))
    targets = [o for o in doc["objects"] if o.get("modifiers") and
               any(m["kind"] == "boolean" for m in o["modifiers"])]
    if len(targets) != 1 or len(targets[0]["modifiers"]) != 1:
        raise ValueError("Expected a single Boolean modifier")
    target = targets[0]
    op = target["modifiers"][0]
    if any(op["rotation"]) or any(op["offset"]) or op["scale"] != [1, 1, 1]:
        raise ValueError("Use the original cutter snapshot before offset, scale or rotation")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    base = new_object("Base", target["base"])
    operand = new_object("Operand", op["cutter"])
    candidate = new_object("Result", target["mesh"])
    modifier = base.modifiers.new(name="Boolean", type="BOOLEAN")
    modifier.solver = "EXACT"
    modifier.operation = {"difference": "DIFFERENCE", "intersection": "INTERSECT",
                          "union": "UNION"}[op["op"]]
    modifier.object = operand
    graph = bpy.context.evaluated_depsgraph_get()
    reference = base.evaluated_get(graph)
    expected_volume, expected_area, expected_euler, probes, triangles = inspect(reference.data)
    volume, area, euler, actual, result_triangles = inspect(candidate.data)
    span = np.linalg.norm(np.ptp(probes, axis=0))
    tolerance = span * 1e-5
    distance = max(gap(triangles, actual, tolerance), gap(result_triangles, probes, tolerance))
    relative_volume = abs(volume - expected_volume) / expected_volume
    relative_area = abs(area - expected_area) / expected_area
    print(f"{path.stem} {op['op']} · Euler {euler}/{expected_euler} · "
          f"volume {volume:.9g} · relative volume error {relative_volume:.6g} · "
          f"relative area error {relative_area:.6g} · {len(probes) + len(actual)} samples · "
          f"max gap {distance:.6g} · diagonal {span:.6g}")
    if (euler != expected_euler or relative_volume > 1e-5 or relative_area > 1e-5
            or distance > tolerance):
        raise ValueError(f"Geometry disagrees with Blender on {path.name}")


if __name__ == "__main__":
    paths = sys.argv[sys.argv.index("--") + 1:]
    if not paths:
        raise ValueError("Provide at least one native project")
    check_distance()
    for filename in paths:
        verify(Path(filename))
