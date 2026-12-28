# SPDX-License-Identifier: GPL-3.0-or-later
"""Verification and old-vs-new comparison suite for `nengine.checks.motion` (`nengine.check_motion`).

Run one lightweight case at a time in headless Blender 5.3.1:
    BLENDER_USER_RESOURCES=<local_profile> blender --background --factory-startup \
        --offline-mode --disable-autoexec -t 1 --python-exit-code 1 \
        --python tests/motion_checks.py -- <out_dir> <case>

Cases:
    walk_clean | overlap_faults | contact_support | continuity_loop |
    incremental_multi | incomplete_guards | compare
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import sys
from time import perf_counter

import bpy
from mathutils import Euler, Matrix, Vector
import numpy as np

BLENDER_ROOT = Path(__file__).resolve().parents[1]
if str(BLENDER_ROOT) not in sys.path:
    sys.path.insert(0, str(BLENDER_ROOT))
TESTS_ROOT = Path(__file__).resolve().parent
if str(TESTS_ROOT) not in sys.path:
    sys.path.insert(0, str(TESTS_ROOT))

from nengine.checks import check_walk as legacy_check_walk
from nengine.checks.motion import (
    ClearanceRule,
    ContinuityConfig,
    FootConfig,
    IntentionalContact,
    REPORT_TEXT_NAME,
    SCENE_REPORT_PROP,
    StaticGeometryCache,
    SupportContactSpec,
    check_motion,
    register as register_motion,
    unregister as unregister_motion,
)
from nengine.scene.rig import C as RIG_C, bake, object_in, skeleton
from nengine.solver import Walk

_BODY_JSON_CACHE: dict[str, dict] = {}


def _load_nengine_body_data(out_dir: Path) -> dict:
    """Export (once into `out_dir/body.json`) and load the real NEngine stand-in figure geometry."""
    path = out_dir / "body.json"
    key = str(path)
    if key in _BODY_JSON_CACHE:
        return _BODY_JSON_CACHE[key]
    if not path.is_file():
        from nengine.engine.characters.figures import createFigure
        from nengine.engine.characters.motions import planWalk
        from nengine.engine.core.atelier import createAtelier
        from nengine.engine.core.three import Group, Matrix4, Vector3
        from nengine.engine.js import Obj

        height, distance, pace, fps = 1.72, 5, 1.3, 60
        f = createFigure(createAtelier(), Group(), Obj(height=height, coat="shirt", garments="panels"))
        plan = planWalk(f, Obj(waypoints=[[0, 0], [0, distance]], startFrame=0, pace=pace, fps=fps))
        joints, bindings = {}, {}

        def bind(name, origin, rotation=None):
            rot = origin if rotation is None else rotation
            joints[name] = (origin, rot)
            bindings[rot] = name

        for k in ("root", "hips", "lumbar", "thoracic", "cervical", "head"):
            bind(k, f[k])
        for i, side in enumerate("RL"):
            leg, arm = f.legs[i], f.arms[i]
            for chain, upper, lower, base in ((leg, "thigh", "shin", "hip"), (arm, "upper", "forearm", "shoulder")):
                bind(upper + side, chain.start, chain.a)
                bind(lower + side, chain.joint, chain.b)
                bind(base + side, chain.shoulder)
                bind(("elbow" if getattr(chain, "arm", False) else "knee") + side, chain.joint)
            bind("ankle" + side, leg.end)
            bind("toe" + side, leg.toePivot)
            bind("wrist" + side, arm.end)
            bind("hand" + side, arm.rig.root)

        f.applyPose(plan.pose(0))
        f.root.updateWorldMatrix(True, True)
        bind_pose = {}
        for name, (origin, axis) in joints.items():
            m = Matrix4().extractRotation(axis.matrixWorld)
            m.elements[12] = origin.matrixWorld.elements[12]
            m.elements[13] = origin.matrixWorld.elements[13]
            m.elements[14] = origin.matrixWorld.elements[14]
            bind_pose[name] = m

        parts = []

        def visit(mesh):
            if not getattr(mesh, "isMesh", False):
                return
            node = mesh
            while node not in bindings:
                node = node.parent
            bone = bindings[node]
            relative = bind_pose[bone].clone().invert().multiply(mesh.matrixWorld)
            attrs = mesh.geometry.attributes
            pos = attrs.position
            vertices = [Vector3().fromBufferAttribute(pos, j).applyMatrix4(relative).toArray() for j in range(pos.count)]
            idx = mesh.geometry.index
            parts.append({
                "bone": bone,
                "vertices": vertices,
                "triangles": list(idx.array) if idx else None,
            })

        f.root.traverseVisible(visit)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"height": height, "parts": parts}), encoding="utf-8")
    data = json.loads(path.read_text(encoding="utf-8"))
    _BODY_JSON_CACHE[key] = data
    return data


def _skin_person(collection: bpy.types.Collection, rig: bpy.types.Object, pose, out_dir: Path):
    """Skin `rig` with the real NEngine stand-in body mesh + 6 loose sole landmarks (matching scene/rig.py)."""
    data = _load_nengine_body_data(out_dir)
    mesh = bpy.data.meshes.new(f"{rig.name}_Mesh")
    obj = object_in(collection, f"{rig.name}_Body", mesh)
    vertices, faces, groups = [], [], {}
    for part in data["parts"]:
        bone = part["bone"]
        start = len(vertices)
        local = np.asarray(part["vertices"], dtype=np.float64)
        m = pose.joints[bone]
        vertices.extend((local @ m[:3, :3].T + m[:3, 3]) @ RIG_C.T)
        groups.setdefault(bone, []).extend(range(start, len(vertices)))
        tri = part["triangles"] or list(range(len(local)))
        triangles = np.asarray(tri, dtype=np.int32).reshape(-1, 3)
        faces.extend((triangles + start).tolist())
    # Loose sole vertices deformed by ankle & toe groups (exact scene/rig.py convention).
    for side, points in zip("RL", pose.feet):
        for bone, point in zip(("ankle", "ankle", "toe"), points):
            groups[bone + side].append(len(vertices))
            vertices.append((RIG_C @ point).tolist())
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    bounds = {}
    pts_arr = np.asarray(vertices, dtype=np.float64)
    for bone, indices in groups.items():
        rest_m = np.array(rig.data.bones[bone].matrix_local, dtype=np.float64)
        local_p = (pts_arr[indices] - rest_m[:3, 3]) @ rest_m[:3, :3]
        bounds[bone] = tuple(np.abs(local_p).max(axis=0))
        obj.vertex_groups.new(name=bone).add(indices, 1.0, "REPLACE")
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = rig
    mod.use_deform_preserve_volume = True
    obj.parent = rig
    obj["ne_body"] = True
    return obj, bounds


# ── Scene Construction Helpers ───────────────────────────────────────────────

def _fresh_scene(name: str = "TestScene", fps: int = 60, frame_start: int = 1, frame_end: int = 30) -> bpy.types.Scene:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = name
    scene.render.fps = fps
    scene.render.fps_base = 1.0
    scene.frame_start = frame_start
    scene.frame_end = frame_end
    return scene


def _make_box(
    name: str,
    location: tuple[float, float, float],
    size: tuple[float, float, float],
    *,
    collection: bpy.types.Collection | None = None,
    pivot_offset: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> bpy.types.Object:
    """Create a closed manifold box mesh with outward-pointing normals."""
    col = collection or bpy.context.scene.collection
    mesh = bpy.data.meshes.new(name)
    hx, hy, hz = size[0] * 0.5, size[1] * 0.5, size[2] * 0.5
    ox, oy, oz = pivot_offset
    verts = [
        (-hx + ox, -hy + oy, -hz + oz),
        ( hx + ox, -hy + oy, -hz + oz),
        ( hx + ox,  hy + oy, -hz + oz),
        (-hx + ox,  hy + oy, -hz + oz),
        (-hx + ox, -hy + oy,  hz + oz),
        ( hx + ox, -hy + oy,  hz + oz),
        ( hx + ox,  hy + oy,  hz + oz),
        (-hx + ox,  hy + oy,  hz + oz),
    ]
    # Outward CCW faces
    faces = [
        (0, 3, 2, 1),  # -Z
        (4, 5, 6, 7),  # +Z
        (0, 1, 5, 4),  # -Y
        (2, 3, 7, 6),  # +Y
        (0, 4, 7, 3),  # -X
        (1, 2, 6, 5),  # +X
    ]
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = object_in(col, name, mesh)
    obj.location = location
    return obj


def _make_sheet(
    name: str,
    location: tuple[float, float, float],
    width_x: float,
    height_z: float,
    *,
    collection: bpy.types.Collection | None = None,
) -> bpy.types.Object:
    """Create a 0-thickness single-quad open glass sheet in the XZ plane (normal along Y)."""
    col = collection or bpy.context.scene.collection
    mesh = bpy.data.meshes.new(name)
    hx, hz = width_x * 0.5, height_z * 0.5
    verts = [(-hx, 0.0, -hz), (hx, 0.0, -hz), (hx, 0.0, hz), (-hx, 0.0, hz)]
    faces = [(0, 1, 2, 3)]
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = object_in(col, name, mesh)
    obj.location = location
    return obj


def _make_static_room_props(col: bpy.types.Collection, count: int = 8) -> list[bpy.types.Object]:
    """Place static floor + walls + surrounding furniture props for broad-phase/caching tests."""
    made = [
        _make_box("Floor", (0.0, -2.5, -0.05), (8.0, 9.0, 0.10), collection=col),
        # End at the inner planes of the two 120 mm side walls.
        _make_box("BackWall", (2.2, -2.5, 1.5), (0.12, 8.88, 3.0), collection=col),
        _make_box("SideWallA", (0.0, 2.0, 1.5), (5.0, 0.12, 3.0), collection=col),
        _make_box("SideWallB", (0.0, -7.0, 1.5), (5.0, 0.12, 3.0), collection=col),
    ]
    for i in range(count):
        y = 0.5 - i * 0.85
        made.append(_make_box(f"Furniture_{i:02d}", (1.55, y, 0.45), (0.55, 0.45, 0.90), collection=col))
        made.append(_make_box(f"Column_{i:02d}", (-1.65, y, 1.0), (0.30, 0.30, 2.0), collection=col))
    return made


def _build_walk_person(
    scene: bpy.types.Scene,
    out_dir: Path,
    name: str = "Walker",
    distance: float = 1.6,
    speed: float = 1.15,
    offset_xy: tuple[float, float] = (0.0, 0.0),
) -> tuple[bpy.types.Object, bpy.types.Object, Walk]:
    """Build a genuine NEngine stand-in person baked with `Walk(distance, speed)`."""
    col = scene.collection
    plan = Walk(distance, speed)
    rest = plan.pose(0)
    rig = skeleton(bpy.context, col, rest.joints)
    rig.name = name
    body, bounds = _skin_person(col, rig, rest, out_dir)
    rig["ne_kind"] = "person"
    bake(rig, plan, rest.joints, bounds)
    rig.location = (offset_xy[0], offset_xy[1], 0.0)
    scene.frame_start = 1
    scene.frame_end = max(scene.frame_end, plan.end + 1)
    return rig, body, plan


def _build_standing_person(
    scene: bpy.types.Scene,
    out_dir: Path,
    name: str = "Person",
    location: tuple[float, float, float] = (0.0, 0.0, 0.0),
    yaw: float = 0.0,
) -> tuple[bpy.types.Object, bpy.types.Object]:
    """Build a standing NEngine person at rest pose."""
    col = scene.collection
    rest = Walk().pose(0)
    rig = skeleton(bpy.context, col, rest.joints)
    rig.name = name
    body, _ = _skin_person(col, rig, rest, out_dir)
    rig["ne_kind"] = "person"
    rig.location = location
    rig.rotation_euler = (0.0, 0.0, yaw)
    for b in rig.pose.bones:
        b.rotation_mode = "QUATERNION"
    return rig, body


def _set_linear_interp(obj: bpy.types.Object) -> None:
    """Force LINEAR interpolation on all keyframes of `obj` for exact deterministic test trajectories."""
    anim = obj.animation_data
    if not anim or not anim.action:
        return
    for layer in anim.action.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                for fc in bag.fcurves:
                    for kp in fc.keyframe_points:
                        kp.interpolation = "LINEAR"


def _key_loc_rot(obj: bpy.types.Object, frame: float, loc=None, euler_xyz=None) -> None:
    if loc is not None:
        obj.location = loc
        obj.keyframe_insert("location", frame=frame)
    if euler_xyz is not None:
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = euler_xyz
        obj.keyframe_insert("rotation_euler", frame=frame)


def _key_bone_loc_rot(rig: bpy.types.Object, bone_name: str, frame: float, loc=None, quat=None) -> None:
    pb = rig.pose.bones[bone_name]
    pb.rotation_mode = "QUATERNION"
    if loc is not None:
        pb.location = loc
        pb.keyframe_insert("location", frame=frame)
    if quat is not None:
        pb.rotation_quaternion = quat
        pb.keyframe_insert("rotation_quaternion", frame=frame)


def _codes(report, cat: str | None = None) -> set[str]:
    if cat is not None:
        return {f.code for f in report.categories[cat].findings}
    return {f.code for c in report.categories.values() for f in c.findings}


def _incomplete_codes(report, cat: str | None = None) -> set[str]:
    if cat is not None:
        return {r["code"] for r in report.categories[cat].incomplete_reasons}
    return {r["code"] for c in report.categories.values() for r in c.incomplete_reasons}


# ── Case 1: Clean Real NEngine Walk + Operator Lifecycle ─────────────────────

def case_walk_clean(out_dir: Path) -> dict:
    scene = _fresh_scene("CleanWalk", fps=60, frame_start=1, frame_end=1)
    _make_static_room_props(scene.collection, count=4)
    rig, body, plan = _build_walk_person(scene, out_dir, name="Walker", distance=1.6, speed=1.15)

    # Verify register / operator execution / Text datablock / scene property / unregister.
    register_motion()
    try:
        assert hasattr(bpy.ops.nengine, "check_motion"), "Operator nengine.check_motion not registered"
        res = bpy.ops.nengine.check_motion(step=0.5, write_report_text=True)
        assert res == {"FINISHED"}, f"Operator returned {res}"
        assert SCENE_REPORT_PROP in scene, "Missing scene report property"
        op_data = json.loads(scene[SCENE_REPORT_PROP])
        assert REPORT_TEXT_NAME in bpy.data.texts, "Missing Check Motion text datablock"
        txt = bpy.data.texts[REPORT_TEXT_NAME].as_string()
        assert "No unintended overlap" in txt and "Contact and support" in txt and "Continuity" in txt

        assert op_data["status"] == "pass", f"Clean walk failed: {op_data}"
        assert op_data["passed"] is True and op_data["complete"] is True and op_data["blocks_completion"] is False
        for ck in ("no_unintended_overlap", "contact_and_support", "continuity"):
            assert op_data["categories"][ck]["decision"] == "pass", op_data["categories"][ck]
        gait = op_data["categories"]["contact_and_support"]["metrics"]["people"]["Walker"]
        assert gait["strides"] >= 1, gait
        assert gait["slip_mm"] <= 2.0 and gait["sole_depth_mm"] <= 2.0, gait
        # Verify static caching reused static room objects.
        assert op_data["diagnostics"]["stats"]["static_bvh_builds"] <= len(op_data["coverage"]["static_objects"]) + 1
        assert op_data["diagnostics"]["stats"]["broad_phase_culled"] + op_data["diagnostics"]["stats"]["slack_culled"] > 0
    finally:
        unregister_motion()
        assert not hasattr(bpy.types, "NENGINE_OT_check_motion"), "Failed to unregister operator"

    print(
        f"PASS walk_clean: frames 1..{scene.frame_end}, strides={gait['strides']}, "
        f"slip={gait['slip_mm']:.3f} mm, depth={gait['sole_depth_mm']:.3f} mm, "
        f"time={op_data['diagnostics']['stats']['wall_seconds']:.3f}s"
    )
    return op_data


# ── Case 2: Overlap, Clearance, Thin Glass, Enclosed, Between-Frame & Curved ─

def case_overlap_faults(out_dir: Path) -> dict:
    results = {}

    # 2a. Rejected hand path (right hand + forearm pushed into trunk & thigh, modeled on SENT_BACK.md)
    scene = _fresh_scene("RejectedHandPath", fps=60, frame_start=1, frame_end=21)
    _make_box("Floor", (0.0, 0.0, -0.05), (4.0, 4.0, 0.10))
    rig, body = _build_standing_person(scene, out_dir, "Walker")
    # Smoothly move handR/forearmR inward into trunk across frames 8..14 and back out.
    _key_bone_loc_rot(rig, "forearmR", 1, loc=(0.0, 0.0, 0.0))
    _key_bone_loc_rot(rig, "forearmR", 8, loc=(0.0, 0.0, 0.0))
    _key_bone_loc_rot(rig, "forearmR", 11, loc=(0.24, 0.0, 0.0))
    _key_bone_loc_rot(rig, "forearmR", 14, loc=(0.0, 0.0, 0.0))
    _key_bone_loc_rot(rig, "forearmR", 21, loc=(0.0, 0.0, 0.0))
    _set_linear_interp(rig)
    r_hand = check_motion(scene, foot_config=FootConfig(allow_in_place=True), write_text=False, store_on_scene=False)
    assert r_hand.categories["no_unintended_overlap"].decision == "fail", r_hand.to_dict()
    assert "BODY_THROUGH_SELF" in _codes(r_hand, "no_unintended_overlap"), _codes(r_hand, "no_unintended_overlap")
    f_hand = [f for f in r_hand.categories["no_unintended_overlap"].findings if f.code == "BODY_THROUGH_SELF"]
    assert any(f.start_frame <= 11.0 <= f.end_frame and f.measured > 0.02 for f in f_hand), [f.to_dict() for f in f_hand]
    results["rejected_hand_path"] = {
        "decision": r_hand.categories["no_unintended_overlap"].decision,
        "findings": [f.to_dict() for f in f_hand[:3]],
    }

    # 2b. Wing against chimney (~9 mm penetration) AND wing tip losing 15 mm back-wall clearance
    scene = _fresh_scene("WingChimney", fps=60, frame_start=1, frame_end=21)
    _make_box("ChimneyBreast", (0.0, 0.0, 1.0), (0.40, 0.40, 2.0))   # X in [-0.20, 0.20]
    _make_box("BackWall", (0.0, 0.80, 1.0), (3.0, 0.10, 2.0))       # Y face at 0.75
    # Wing box: X size 0.40 -> half 0.20. At x=0.40, touches x=0.20. At x=0.391 -> 9 mm penetration!
    wing = _make_box("RavenWing", (0.46, 0.0, 1.0), (0.40, 0.12, 0.04))
    _key_loc_rot(wing, 1, loc=(0.46, 0.0, 1.0))
    _key_loc_rot(wing, 6, loc=(0.391, 0.0, 1.0))   # 9 mm into ChimneyBreast
    _key_loc_rot(wing, 11, loc=(0.48, 0.0, 1.0))   # clear of chimney
    _key_loc_rot(wing, 16, loc=(0.48, 0.687, 1.0)) # back face at 0.687+0.06=0.747 -> 3 mm from BackWall (< 15 mm!)
    _key_loc_rot(wing, 21, loc=(0.48, 0.50, 1.0))
    _set_linear_interp(wing)
    r_wing = check_motion(
        scene,
        clearance_rules=[ClearanceRule(subject="RavenWing", target="BackWall", min_clearance_m=0.015, reason="back wall clearance")],
        write_text=False, store_on_scene=False,
    )
    codes_w = _codes(r_wing, "no_unintended_overlap")
    assert "PROP_OVERLAP" in codes_w, r_wing.to_dict()
    assert "CLEARANCE_LOST" in codes_w, r_wing.to_dict()
    pen_f = next(f for f in r_wing.categories["no_unintended_overlap"].findings if f.code == "PROP_OVERLAP")
    clr_f = next(f for f in r_wing.categories["no_unintended_overlap"].findings if f.code == "CLEARANCE_LOST")
    assert 0.007 <= pen_f.measured <= 0.011, pen_f.to_dict()
    assert 0.001 <= clr_f.measured <= 0.005, clr_f.to_dict()
    results["wing_chimney_and_clearance"] = {
        "penetration_mm": round(pen_f.measured * 1000.0, 2),
        "clearance_mm": round(clr_f.measured * 1000.0, 2),
        "pen_span": [pen_f.start_frame, pen_f.end_frame, pen_f.worst_frame],
        "clr_span": [clr_f.start_frame, clr_f.end_frame, clr_f.worst_frame],
    }

    # 2c. Hand through thin solid glass (3 mm) AND 0-thickness open glass sheet
    for mode in ("solid_3mm", "open_sheet"):
        scene = _fresh_scene(f"HandThroughGlass_{mode}", fps=60, frame_start=1, frame_end=15)
        _make_box("Floor", (0.0, 0.0, -0.05), (4.0, 4.0, 0.10))
        rig, body = _build_standing_person(scene, out_dir, "Person")
        bpy.context.view_layer.update()
        graph = bpy.context.evaluated_depsgraph_get()
        ev_r = rig.evaluated_get(graph)
        hand_pos = ev_r.matrix_world @ ev_r.pose.bones["handR"].head
        glass_y = float(hand_pos.y) - 0.08
        if mode == "solid_3mm":
            _make_box("GlassPane", (float(hand_pos.x), glass_y, float(hand_pos.z)), (0.60, 0.003, 0.60))
        else:
            _make_sheet("GlassPane", (float(hand_pos.x), glass_y, float(hand_pos.z)), 0.60, 0.60)
        # Push handR smoothly 14 cm forward through glass (from -0.00 to -0.14 along world Y)
        # Note: in bone local axes, move via world delta converted to forearmR local space or simply animate GlassPane across hand!
        # Animate handR via bone local translation computed from bone rest matrix so hand truly moves forward through glass.
        bm_inv = rig.data.bones["forearmR"].matrix_local.inverted().to_3x3()
        delta_local = bm_inv @ Vector((0.0, -0.14, 0.0))
        _key_bone_loc_rot(rig, "forearmR", 1, loc=(0.0, 0.0, 0.0))
        _key_bone_loc_rot(rig, "forearmR", 8, loc=tuple(delta_local))
        _key_bone_loc_rot(rig, "forearmR", 15, loc=(0.0, 0.0, 0.0))
        _set_linear_interp(rig)
        r_glass = check_motion(scene, foot_config=FootConfig(allow_in_place=True), write_text=False, store_on_scene=False)
        assert r_glass.categories["no_unintended_overlap"].decision == "fail", f"{mode}: {r_glass.to_dict()}"
        g_hits = [f for f in r_glass.categories["no_unintended_overlap"].findings if "GlassPane" in f.parts]
        assert g_hits and max(f.measured for f in g_hits) > 0.01, f"{mode}: {[f.to_dict() for f in g_hits]}"
        results[f"hand_through_glass_{mode}"] = {
            "decision": r_glass.categories["no_unintended_overlap"].decision,
            "max_depth_mm": round(max(f.measured for f in g_hits) * 1000.0, 2),
            "through_pierce": any(f.details.get("through_pierce") for f in g_hits),
        }

    # 2d. Enclosed geometry (zero intersecting triangles: small cube totally inside large box)
    scene = _fresh_scene("EnclosedGeometry", fps=60, frame_start=1, frame_end=10)
    _make_box("OuterCabinet", (0.0, 0.0, 0.5), (0.80, 0.80, 0.80))
    inner = _make_box("EnclosedProp", (0.0, 0.0, 0.5), (0.10, 0.10, 0.10))
    _key_loc_rot(inner, 1, loc=(0.0, 0.0, 0.5))
    _key_loc_rot(inner, 10, loc=(0.05, 0.0, 0.5))
    _set_linear_interp(inner)
    r_enc = check_motion(scene, write_text=False, store_on_scene=False)
    assert "ENCLOSED_OVERLAP" in _codes(r_enc, "no_unintended_overlap"), r_enc.to_dict()
    enc_f = next(f for f in r_enc.categories["no_unintended_overlap"].findings if f.code == "ENCLOSED_OVERLAP")
    assert enc_f.details.get("enclosed") is True and enc_f.measured > 0.30, enc_f.to_dict()
    results["enclosed_geometry"] = {
        "code": enc_f.code,
        "depth_mm": round(enc_f.measured * 1000.0, 2),
        "enclosed": enc_f.details.get("enclosed"),
    }

    # 2e. Between-frame crossing: LINEAR (clean at frame 5.0 and 5.5, crosses thin 3 mm glass at 5.25)
    scene = _fresh_scene("BetweenFrameLinear", fps=60, frame_start=1, frame_end=10)
    _make_box("ThinGlass", (0.0, 0.0, 1.0), (0.80, 0.003, 0.80))
    dart = _make_box("FastProp", (0.0, -0.10, 1.0), (0.04, 0.04, 0.04))
    _key_loc_rot(dart, 1, loc=(0.0, -0.10, 1.0))
    _key_loc_rot(dart, 5, loc=(0.0, -0.05, 1.0))
    _key_loc_rot(dart, 5.5, loc=(0.0, +0.05, 1.0))
    _key_loc_rot(dart, 10, loc=(0.0, +0.10, 1.0))
    _set_linear_interp(dart)
    # Without subdivision, both frame 5.0 (y=-0.05, max=-0.03) and frame 5.5 (y=+0.05, min=+0.03) miss ThinGlass!
    r_no_sub = check_motion(scene, enable_subdivision=False, write_text=False, store_on_scene=False)
    r_with_sub = check_motion(scene, enable_subdivision=True, write_text=False, store_on_scene=False)
    assert r_no_sub.categories["no_unintended_overlap"].decision == "incomplete"
    assert "SAMPLE_ONLY" in _incomplete_codes(r_no_sub) and not _codes(r_no_sub, "no_unintended_overlap")
    assert r_with_sub.categories["no_unintended_overlap"].decision == "fail", r_with_sub.to_dict()
    assert "BETWEEN_FRAME_CROSSING" in _codes(r_with_sub, "no_unintended_overlap"), r_with_sub.to_dict()
    results["between_frame_linear"] = {
        "without_subdiv": r_no_sub.categories["no_unintended_overlap"].decision,
        "with_subdiv": r_with_sub.categories["no_unintended_overlap"].decision,
        "subdiv_evals": r_with_sub.diagnostics["stats"]["subdivision_evaluations"],
    }

    # 2f. Between-frame crossing: CURVED ROTATION (both endpoints clear in front of post, circular arc clips post!)
    scene = _fresh_scene("BetweenFrameCurved", fps=60, frame_start=1, frame_end=10)
    # Rotating boom of radius R=0.80 m pivoted at origin.
    # At angle -25 deg: tip at (0.80*cos25, -0.80*sin25) = (0.725, -0.338)
    # At angle +25 deg: tip at (0.80*cos25, +0.80*sin25) = (0.725, +0.338)
    # At angle   0 deg (frame 5.25): tip at (0.800, 0.0)!
    # Place Post at X in [0.76, 0.84], Y in [-0.04, 0.04] -> chord stays at X=0.725 (35 mm CLEAR of Post!),
    # while true circular arc reaches X=0.800 (40 mm INSIDE Post)!
    _make_box("Post", (0.80, 0.0, 1.0), (0.08, 0.08, 0.40))
    boom = _make_box("SwingArm", (0.0, 0.0, 1.0), (0.10, 0.04, 0.04), pivot_offset=(0.75, 0.0, 0.0))
    a_rad = math.radians(25.0)
    _key_loc_rot(boom, 1, euler_xyz=(0.0, 0.0, -a_rad))
    _key_loc_rot(boom, 5, euler_xyz=(0.0, 0.0, -a_rad))
    _key_loc_rot(boom, 5.5, euler_xyz=(0.0, 0.0, +a_rad))
    _key_loc_rot(boom, 10, euler_xyz=(0.0, 0.0, +a_rad))
    _set_linear_interp(boom)
    r_curved = check_motion(scene, enable_subdivision=True, write_text=False, store_on_scene=False)
    assert r_curved.categories["no_unintended_overlap"].decision == "fail", r_curved.to_dict()
    assert "BETWEEN_FRAME_CROSSING" in _codes(r_curved, "no_unintended_overlap"), r_curved.to_dict()
    results["between_frame_curved"] = {
        "decision": r_curved.categories["no_unintended_overlap"].decision,
        "subdiv_evals": r_curved.diagnostics["stats"]["subdivision_evaluations"],
        "findings": [f.to_dict() for f in r_curved.categories["no_unintended_overlap"].findings],
    }

    # 2g. Precision near contact far from origin (x=120 m): 0.3 mm clear -> PASS; 4.3 mm penetration -> FAIL
    for offset_mm, expect_pass in ((0.3, True), (-4.3, False)):
        scene = _fresh_scene(f"Precision_{offset_mm}", fps=60, frame_start=1, frame_end=5)
        _make_box("AnchorBlock", (120.0, 0.0, 1.0), (0.20, 0.20, 0.20))  # max X = 120.10
        x_b = 120.20 + offset_mm / 1000.0  # min X = 120.10 + offset_mm/1000
        mover = _make_box("NearBlock", (x_b, 0.0, 1.0), (0.20, 0.20, 0.20))
        _key_loc_rot(mover, 1, loc=(x_b, 0.0, 1.0))
        _key_loc_rot(mover, 5, loc=(x_b, 0.01, 1.0))
        _set_linear_interp(mover)
        r_p = check_motion(scene, overlap_limit_m=0.004, write_text=False, store_on_scene=False)
        got_pass = r_p.categories["no_unintended_overlap"].decision == "pass"
        assert got_pass == expect_pass, f"offset={offset_mm}mm: {r_p.to_dict()}"
        if not expect_pass:
            pf = r_p.categories["no_unintended_overlap"].findings[0]
            assert abs(pf.measured * 1000.0 - 4.3) < 0.15, pf.to_dict()
            results["precision_near_contact"] = {"target_mm": 4.3, "measured_mm": round(pf.measured * 1000.0, 3)}

    print("PASS overlap_faults:", json.dumps(results))
    return results


# ── Case 3: Contact, Support, Legitimate Grip, Foot Slip, Seat/Kneel/Handover ─

def case_contact_support(out_dir: Path) -> dict:
    results = {}

    # 3a. Valid legitimate grip vs exceeded tolerance vs outside window vs broken grip
    def _grip_scene(pen_mm: float = 1.5, drop_at_mid: bool = False, extra_touch_outside: bool = False):
        scene = _fresh_scene("LegitGrip", fps=60, frame_start=1, frame_end=25)
        _make_box("Floor", (0.0, 0.0, -0.05), (4.0, 4.0, 0.10))
        rig, body = _build_standing_person(scene, out_dir, "Person")
        bpy.context.view_layer.update()
        graph = bpy.context.evaluated_depsgraph_get()
        ev_b = body.evaluated_get(graph)
        # Find exact handR AABB center & min-X surface in world space.
        gidx_r = [g.index for g in body.vertex_groups if g.name.startswith("handR")]
        pts_hr = np.array([
            ev_b.matrix_world @ v.co
            for v in ev_b.data.vertices
            if v.groups and max(v.groups, key=lambda g: g.weight).group in gidx_r
        ])
        h_min, h_max = pts_hr.min(axis=0), pts_hr.max(axis=0)
        hc = 0.5 * (h_min + h_max)
        # Keep candle compact at palm/finger height (below wristR) so ONLY handR touches it!
        candle_w, candle_h = 0.030, 0.055
        cz = float(h_min[2]) + candle_h * 0.5 + 0.005
        band = pts_hr[(pts_hr[:, 2] >= cz - candle_h * 0.45) & (pts_hr[:, 2] <= cz + candle_h * 0.45)]
        band_x_min = float(band[:, 0].min()) if len(band) else float(h_min[0])
        band_y_mid = float(0.5 * (band[:, 1].min() + band[:, 1].max())) if len(band) else float(hc[1])
        x_grip = band_x_min - candle_w * 0.5 + pen_mm / 1000.0
        x_clear = band_x_min - candle_w * 0.5 - 0.035
        candle = _make_box("Candle", (x_clear, band_y_mid, cz), (candle_w, 0.030, candle_h))
        # Smooth ease approach [1..5], hold [5..20], smooth release [20..25] (zero velocity corners).
        for f in range(1, 26):
            if f < 5:
                u = (f - 1) / 4.0
                s = 0.5 * (1.0 - math.cos(math.pi * u))
                x = x_grip if extra_touch_outside else (x_clear + s * (x_grip - x_clear))
                z = cz
            elif f <= 20:
                x = x_grip
                if drop_at_mid and 9 <= f <= 17:
                    u = (f - 9) / 8.0
                    z = cz - 0.05 * math.sin(math.pi * u)
                else:
                    z = cz
            else:
                u = (f - 20) / 5.0
                s = 0.5 * (1.0 - math.cos(math.pi * u))
                x = x_grip + s * (x_clear - x_grip)
                z = cz
            _key_loc_rot(candle, f, loc=(x, band_y_mid, z))
        _set_linear_interp(candle)
        return scene

    ic = [IntentionalContact(subject="Person", part="handR", target="Candle", start_frame=5, end_frame=20, depth_limit_m=0.003, reason="grasping candle")]
    sc = [SupportContactSpec(kind="grip", subject="Person", part="handR", target="Candle", start_frame=5, end_frame=20, max_gap_m=0.006, max_slip_m=0.004)]

    # Valid grip (1.5 mm touch inside [5, 20]): MUST PASS!
    r_valid = check_motion(
        _grip_scene(pen_mm=1.5), intentional_contacts=ic, support_contacts=sc,
        foot_config=FootConfig(allow_in_place=True), overlap_limit_m=0.0008,
        write_text=False, store_on_scene=False,
    )
    assert r_valid.passed is True, r_valid.to_dict()
    assert r_valid.diagnostics["accepted_contacts"][0]["used"] is True, r_valid.diagnostics["accepted_contacts"]

    # Exceeding intentional depth (8 mm > 3 mm): MUST FAIL overlap!
    r_deep = check_motion(
        _grip_scene(pen_mm=8.0), intentional_contacts=ic, support_contacts=sc,
        foot_config=FootConfig(allow_in_place=True), overlap_limit_m=0.0008,
        write_text=False, store_on_scene=False,
    )
    assert r_deep.categories["no_unintended_overlap"].decision == "fail", r_deep.to_dict()

    # Touching outside intentional window (frame 1 < 5): MUST FAIL overlap!
    r_outside = check_motion(
        _grip_scene(pen_mm=2.0, extra_touch_outside=True), intentional_contacts=ic, support_contacts=sc,
        foot_config=FootConfig(allow_in_place=True), overlap_limit_m=0.0008,
        write_text=False, store_on_scene=False,
    )
    assert r_outside.categories["no_unintended_overlap"].decision == "fail", r_outside.to_dict()

    # Broken grip (candle drops 50 mm at frame 13): MUST FAIL contact_and_support!
    r_broken = check_motion(
        _grip_scene(pen_mm=1.5, drop_at_mid=True), intentional_contacts=ic, support_contacts=sc,
        foot_config=FootConfig(allow_in_place=True), overlap_limit_m=0.0008,
        write_text=False, store_on_scene=False,
    )
    assert r_broken.categories["contact_and_support"].decision == "fail", r_broken.to_dict()
    assert {"GRIP_BROKEN", "GRIP_SLIP"} & _codes(r_broken, "contact_and_support"), _codes(r_broken, "contact_and_support")

    results["legitimate_grip"] = {
        "valid_pass": r_valid.passed,
        "accepted_used": r_valid.diagnostics["accepted_contacts"][0]["used"],
        "deep_caught": r_deep.categories["no_unintended_overlap"].decision == "fail",
        "outside_window_caught": r_outside.categories["no_unintended_overlap"].decision == "fail",
        "broken_grip_caught": r_broken.categories["contact_and_support"].decision == "fail",
    }

    # 3b. Planted foot slip & sole sink on real NEngine walk
    scene = _fresh_scene("FootSlip", fps=60, frame_start=1, frame_end=1)
    _make_box("Floor", (0.0, -2.5, -0.05), (8.0, 9.0, 0.10))
    rig, _, _ = _build_walk_person(scene, out_dir, "Walker", distance=1.4, speed=1.15)
    # Plant horizontal rig slide of +5 mm/frame on object location!
    _key_loc_rot(rig, 1, loc=(0.0, 0.0, 0.0))
    _key_loc_rot(rig, scene.frame_end, loc=(0.0, -0.005 * (scene.frame_end - 1), 0.0))
    _set_linear_interp(rig)
    r_slip = check_motion(scene, write_text=False, store_on_scene=False)
    assert "GAIT_SLIP" in _codes(r_slip, "contact_and_support"), r_slip.to_dict()
    results["planted_foot_slip"] = {
        "decision": r_slip.categories["contact_and_support"].decision,
        "slip_mm": r_slip.categories["contact_and_support"].metrics["people"]["Walker"]["slip_mm"],
    }

    # Sole sink (-6 mm into floor)
    scene = _fresh_scene("SoleSink", fps=60, frame_start=1, frame_end=1)
    _make_box("Floor", (0.0, -2.5, -0.05), (8.0, 9.0, 0.10))
    rig, _, _ = _build_walk_person(scene, out_dir, "Walker", distance=1.4, speed=1.15)
    rig.location.z = -0.006
    r_sink = check_motion(scene, write_text=False, store_on_scene=False)
    assert "GAIT_SOLE_DEPTH" in _codes(r_sink, "contact_and_support"), r_sink.to_dict()
    results["planted_sole_sink"] = {
        "decision": r_sink.categories["contact_and_support"].decision,
        "sole_depth_mm": r_sink.categories["contact_and_support"].metrics["people"]["Walker"]["sole_depth_mm"],
    }

    # 3c. Floating object + broken seat + broken kneel + broken handover
    scene = _fresh_scene("SupportFaults", fps=60, frame_start=1, frame_end=15)
    _make_box("Floor", (0.0, 0.0, -0.05), (6.0, 6.0, 0.10))
    _make_box("Table", (1.2, 0.0, 0.35), (0.8, 0.8, 0.70))     # top at Z = 0.70
    mug = _make_box("Mug", (1.2, 0.0, 0.765), (0.08, 0.08, 0.10))  # bottom at Z = 0.715 -> floats 15 mm!
    _key_loc_rot(mug, 1, loc=(1.2, 0.0, 0.765))
    _key_loc_rot(mug, 15, loc=(1.2, 0.02, 0.765))
    _set_linear_interp(mug)

    chair = _make_box("Chair", (0.0, 0.0, 0.22), (0.50, 0.50, 0.44))  # top at Z = 0.44
    chair["ne_seat"] = True
    p_a, _ = _build_standing_person(scene, out_dir, "Alice", location=(0.0, -0.10, 0.0))  # standing: hips ~0.92 m, far off seat!
    p_b, _ = _build_standing_person(scene, out_dir, "Bob", location=(0.0, -1.20, 0.0), yaw=math.pi)

    r_sup = check_motion(
        scene,
        support_contacts=[
            SupportContactSpec(kind="support", subject="Mug", target="Table", start_frame=1, end_frame=15, max_gap_m=0.004),
            SupportContactSpec(kind="seat", subject="Alice", target="Chair", start_frame=5, end_frame=12, max_gap_m=0.006),
            SupportContactSpec(kind="kneel", subject="Alice", target="Floor", start_frame=5, end_frame=12, max_gap_m=0.006),
            SupportContactSpec(kind="handover", subject="Alice", part="handR", target="Bob", target_part="handL", start_frame=5, end_frame=12, max_gap_m=0.008),
        ],
        foot_config=FootConfig(allow_in_place=True),
        write_text=False, store_on_scene=False,
    )
    scodes = _codes(r_sup, "contact_and_support")
    for expected in ("OBJECT_FLOATS", "SEAT_CONTACT_LOST", "KNEEL_CONTACT_LOST", "HANDOVER_CONTACT_LOST"):
        assert expected in scodes, f"Missing {expected} in {scodes}"
    results["support_faults"] = sorted(scodes)

    print("PASS contact_support:", json.dumps(results))
    return results


# ── Case 4: Continuity (Knee Jump, Limb Spin, Prop Flip, Loop Seam & Cuts) ──

def case_continuity_loop(out_dir: Path) -> dict:
    results = {}

    # 4a. Planted knee jump (half-frame spike) AND planted limb axial spin on real walk
    scene = _fresh_scene("KneeJumpAndSpin", fps=60, frame_start=1, frame_end=1)
    _make_box("Floor", (0.0, -2.5, -0.05), (8.0, 9.0, 0.10))
    rig, _, _ = _build_walk_person(scene, out_dir, "Walker", distance=1.4, speed=1.15)
    # Inject a 30 mm single-half-frame jump on shinR at frame 30.5 AND a 40 deg axial twist on forearmL at frame 45.
    scene.frame_set(30, subframe=0.0)
    bpy.context.view_layer.update()
    pb_shin = rig.pose.bones["shinR"]
    orig_loc = pb_shin.location.copy()
    pb_shin.keyframe_insert("location", frame=30.0)
    pb_shin.location = orig_loc + Vector((0.035, 0.0, 0.0))
    pb_shin.keyframe_insert("location", frame=30.5)
    pb_shin.location = orig_loc
    pb_shin.keyframe_insert("location", frame=31.0)

    scene.frame_set(45, subframe=0.0)
    bpy.context.view_layer.update()
    pb_arm = rig.pose.bones["forearmL"]
    orig_q = pb_arm.rotation_quaternion.copy()
    pb_arm.keyframe_insert("rotation_quaternion", frame=44.5)
    twist = Euler((0.0, math.radians(45.0), 0.0), "XYZ").to_quaternion()
    pb_arm.rotation_quaternion = orig_q @ twist
    pb_arm.keyframe_insert("rotation_quaternion", frame=45.0)
    pb_arm.rotation_quaternion = orig_q
    pb_arm.keyframe_insert("rotation_quaternion", frame=45.5)
    _set_linear_interp(rig)

    r_cont = check_motion(scene, write_text=False, store_on_scene=False)
    ccodes = _codes(r_cont, "continuity")
    assert "JOINT_JUMP" in ccodes or "JOINT_JERK" in ccodes, r_cont.to_dict()
    assert "LIMB_SPIN" in ccodes, r_cont.to_dict()
    results["knee_jump_and_spin"] = {
        "codes": sorted(ccodes),
        "max_joint_jump_mm": r_cont.categories["continuity"].metrics["max_joint_jump_mm"],
        "max_limb_spin_deg": r_cont.categories["continuity"].metrics["max_limb_spin_deg"],
    }

    # 4b. Loop continuity: clean smooth cyclic loop vs broken loop seam (`last -> first`) vs shot cut
    def _pendulum_scene(seam_drift_m: float = 0.0, cut_jump_at: float | None = None):
        scene = _fresh_scene("PendulumLoop", fps=60, frame_start=1, frame_end=24)
        bob = _make_box("Bob", (0.0, 0.0, 1.0), (0.08, 0.08, 0.08))
        # Wrap loop of period 24 frames (frames 1..24, wrapping smoothly from 24 -> 1).
        # Smooth linear drift `seam_drift_m * k/23` leaves zero mid-clip jump, ONLY a loop seam jump at 24 -> 1!
        for k in range(24):
            f = 1.0 + k
            theta = 2.0 * math.pi * k / 24.0
            x = 0.06 * math.sin(theta) + seam_drift_m * (k / 23.0)
            if cut_jump_at is not None and f >= cut_jump_at:
                x += 0.20
            _key_loc_rot(bob, f, loc=(x, 0.0, 1.0))
        _set_linear_interp(bob)
        return scene

    r_loop_ok = check_motion(_pendulum_scene(0.0), loop=True, step=0.5, write_text=False, store_on_scene=False)
    assert r_loop_ok.passed is True and r_loop_ok.coverage["loop_seam_checked"] is True, r_loop_ok.to_dict()

    r_loop_bad = check_motion(_pendulum_scene(seam_drift_m=0.05), loop=True, step=0.5, write_text=False, store_on_scene=False)
    assert "LOOP_SEAM_JUMP" in _codes(r_loop_bad, "continuity"), r_loop_bad.to_dict()

    # Intentional shot cut at frame 12 excuses jump at frame 12
    r_cut_no = check_motion(_pendulum_scene(cut_jump_at=12.0), loop=False, step=1.0, write_text=False, store_on_scene=False)
    r_cut_yes = check_motion(_pendulum_scene(cut_jump_at=12.0), loop=False, step=1.0, cuts=[12.0], write_text=False, store_on_scene=False)
    assert "PROP_JUMP" in _codes(r_cut_no, "continuity"), r_cut_no.to_dict()
    assert r_cut_yes.categories["continuity"].decision == "pass", r_cut_yes.to_dict()

    results["loop_and_cuts"] = {
        "clean_loop_pass": r_loop_ok.passed,
        "broken_seam_caught": "LOOP_SEAM_JUMP" in _codes(r_loop_bad, "continuity"),
        "cut_without_excuse_fails": "PROP_JUMP" in _codes(r_cut_no, "continuity"),
        "cut_with_excuse_passes": r_cut_yes.categories["continuity"].decision == "pass",
    }

    print("PASS continuity_loop:", json.dumps(results))
    return results


# ── Case 5: Multiple People & Incremental Changed Spans ──────────────────────

def case_incremental_multi(out_dir: Path) -> dict:
    results = {}

    # 5a. Two people: clean separation vs person-through-person collision
    scene = _fresh_scene("TwoPeopleClean", fps=60, frame_start=1, frame_end=15)
    _make_box("Floor", (0.0, 0.0, -0.05), (6.0, 6.0, 0.10))
    pa, _ = _build_standing_person(scene, out_dir, "Alice", location=(0.0, 0.0, 0.0))
    pb, _ = _build_standing_person(scene, out_dir, "Bob", location=(0.90, 0.0, 0.0))
    r_two_ok = check_motion(scene, foot_config=FootConfig(allow_in_place=True), write_text=False, store_on_scene=False)
    assert r_two_ok.passed is True and set(r_two_ok.coverage["people_checked"]) == {"Alice", "Bob"}, r_two_ok.to_dict()

    # Slide Bob right through Alice at frames 6..10
    _key_loc_rot(pb, 1, loc=(0.90, 0.0, 0.0))
    _key_loc_rot(pb, 8, loc=(0.05, 0.0, 0.0))
    _key_loc_rot(pb, 15, loc=(0.90, 0.0, 0.0))
    _set_linear_interp(pb)
    r_two_bad = check_motion(scene, foot_config=FootConfig(allow_in_place=True), write_text=False, store_on_scene=False)
    assert "BODY_THROUGH_OTHER" in _codes(r_two_bad, "no_unintended_overlap"), r_two_bad.to_dict()
    results["multi_person"] = {
        "clean_pass": r_two_ok.passed,
        "collision_caught": "BODY_THROUGH_OTHER" in _codes(r_two_bad, "no_unintended_overlap"),
        "people_checked": r_two_bad.coverage["people_checked"],
    }

    # 5b. Incremental changed spans: 100-frame walk with local prop edit at frames [45, 55]
    scene = _fresh_scene("IncrementalEdit", fps=60, frame_start=1, frame_end=100)
    _make_static_room_props(scene.collection, count=4)
    rig, _, _ = _build_walk_person(scene, out_dir, "Walker", distance=1.6, speed=1.15)
    scene.frame_end = max(scene.frame_end, 100)
    # Plant a local prop penetrating BackWall ONLY at frames 48..52
    prop = _make_box("EditedProp", (1.60, -1.0, 1.0), (0.20, 0.20, 0.20))  # BackWall min X is 2.14
    _key_loc_rot(prop, 1, loc=(1.60, -1.0, 1.0))
    _key_loc_rot(prop, 46, loc=(1.60, -1.0, 1.0))
    _key_loc_rot(prop, 50, loc=(2.08, -1.0, 1.0))  # max X = 2.18 -> 40 mm inside BackWall!
    _key_loc_rot(prop, 54, loc=(1.60, -1.0, 1.0))
    _key_loc_rot(prop, scene.frame_end, loc=(1.60, -1.0, 1.0))
    _set_linear_interp(prop)

    cache = StaticGeometryCache()
    r_full = check_motion(scene, static_cache=cache, write_text=False, store_on_scene=False)
    r_inc = check_motion(
        scene,
        changed_spans=[(45, 55)],
        padding_frames=6.0,
        static_cache=cache,
        write_text=False,
        store_on_scene=False,
    )
    assert "PROP_OVERLAP" in _codes(r_full, "no_unintended_overlap")
    assert "PROP_OVERLAP" in _codes(r_inc, "no_unintended_overlap")
    assert r_inc.coverage["mode"] == "incremental"
    assert r_inc.diagnostics["stats"]["scene_evaluations"] < r_full.diagnostics["stats"]["scene_evaluations"] * 0.45
    assert cache.hits > 0, "Expected static cache hits on second pass"

    # Loop boundary coupling: editing near frame_end with loop=True pulls in frame_start and checks seam!
    r_loop_inc = check_motion(
        scene,
        changed_spans=[(scene.frame_end - 3, scene.frame_end)],
        padding_frames=5.0,
        loop=True,
        static_cache=cache,
        write_text=False,
        store_on_scene=False,
    )
    assert r_loop_inc.coverage["loop_seam_checked"] is True, r_loop_inc.coverage
    assert r_loop_inc.coverage["sample_count"] < r_loop_inc.coverage["full_sample_count"] * 0.40

    results["incremental"] = {
        "full_evals": r_full.diagnostics["stats"]["scene_evaluations"],
        "inc_evals": r_inc.diagnostics["stats"]["scene_evaluations"],
        "full_sec": r_full.diagnostics["stats"]["wall_seconds"],
        "inc_sec": r_inc.diagnostics["stats"]["wall_seconds"],
        "static_cache_hits": cache.hits,
        "loop_seam_auto_included": r_loop_inc.coverage["loop_seam_checked"],
    }

    print("PASS incremental_multi:", json.dumps(results))
    return results


# ── Case 6: No Silent Skipped Geometry / Incomplete Guards ───────────────────

def case_incomplete_guards(out_dir: Path) -> dict:
    results = {}

    # 6a. Missing body mesh on person rig
    scene = _fresh_scene("MissingBody", fps=60, frame_start=1, frame_end=5)
    rig, body = _build_standing_person(scene, out_dir, "Ghost")
    bpy.data.objects.remove(body, do_unlink=True)
    r1 = check_motion(scene, write_text=False, store_on_scene=False)
    assert r1.status == "incomplete" and not r1.complete and r1.blocks_completion
    assert "MISSING_BODY_MESH" in _incomplete_codes(r1)
    results["missing_body"] = sorted(_incomplete_codes(r1))

    # 6b. Empty mesh (0 polygons) is NEVER silently skipped
    scene = _fresh_scene("EmptyMesh", fps=60, frame_start=1, frame_end=5)
    _make_box("SolidProp", (0.0, 0.0, 0.5), (0.2, 0.2, 0.2))
    empty_m = bpy.data.meshes.new("BrokenMesh")
    object_in(scene.collection, "BrokenMesh", empty_m)
    r2 = check_motion(scene, write_text=False, store_on_scene=False)
    assert r2.status == "incomplete" and "EMPTY_MESH" in _incomplete_codes(r2, "no_unintended_overlap")
    results["empty_mesh"] = sorted(_incomplete_codes(r2))

    # 6c. Disabled Armature modifier on rigged person
    scene = _fresh_scene("BrokenArmature", fps=60, frame_start=1, frame_end=5)
    rig, body = _build_standing_person(scene, out_dir, "Unbound")
    for m in body.modifiers:
        if m.type == "ARMATURE":
            m.show_render = False
    r3 = check_motion(scene, foot_config=FootConfig(allow_in_place=True), write_text=False, store_on_scene=False)
    assert r3.status == "incomplete" and "MISSING_ARMATURE_MODIFIER" in _incomplete_codes(r3)
    results["disabled_armature"] = sorted(_incomplete_codes(r3))

    # 6d. Unknown intentional contact / missing support target / wildcard rejection
    scene = _fresh_scene("BadSpecs", fps=60, frame_start=1, frame_end=5)
    _make_box("Cup", (0.0, 0.0, 0.5), (0.1, 0.1, 0.1))
    wildcard_rejected = False
    try:
        IntentionalContact(subject="Person", part="hand*", target="Cup")
    except ValueError:
        wildcard_rejected = True
    assert wildcard_rejected
    r4 = check_motion(
        scene,
        intentional_contacts=[IntentionalContact(subject="NoSuchPerson", part="handR", target="Cup")],
        support_contacts=[SupportContactSpec(kind="support", subject="Cup", target="NoSuchTable")],
        write_text=False, store_on_scene=False,
    )
    assert not r4.complete
    assert "INTENTIONAL_CONTACT_UNKNOWN" in _incomplete_codes(r4, "no_unintended_overlap")
    assert "MISSING_CONTACT_TARGET" in _incomplete_codes(r4, "contact_and_support")
    results["bad_specs"] = {"wildcard_rejected": wildcard_rejected, "codes": sorted(_incomplete_codes(r4))}

    # 6e. Unresolved ultra-fast interval when subdivision depth cap is exhausted
    scene = _fresh_scene("UnresolvedFast", fps=60, frame_start=1, frame_end=6)
    _make_box("ThinWall", (0.0, 0.0, 1.0), (1.0, 0.002, 1.0))
    bullet = _make_box("HyperFast", (0.0, -0.50, 1.0), (0.01, 0.01, 0.01))
    _key_loc_rot(bullet, 1, loc=(0.0, -0.50, 1.0))
    _key_loc_rot(bullet, 3, loc=(0.0, -0.50, 1.0))
    _key_loc_rot(bullet, 3.5, loc=(0.0, +0.40, 1.0))  # 90 cm in 0.5 frame; midpoint is -0.05 (misses wall at 0!)
    _key_loc_rot(bullet, 6, loc=(0.0, +0.40, 1.0))
    _set_linear_interp(bullet)
    r5 = check_motion(scene, max_subdiv_depth=1, write_text=False, store_on_scene=False)
    assert "UNRESOLVED_INTERVAL" in _incomplete_codes(r5, "no_unintended_overlap"), r5.to_dict()
    assert r5.categories['no_unintended_overlap'].decision == 'incomplete'
    assert r5.categories['continuity'].decision == 'fail' and 'PROP_JUMP' in _codes(r5)
    assert r5.status == 'fail' and not r5.passed and not r5.complete and r5.blocks_completion
    results["unresolved_interval"] = sorted(_incomplete_codes(r5))

    # A steady pass through the barrier has no jump to override the unresolved result.
    scene = _fresh_scene('UniformFast', fps=60, frame_start=1, frame_end=6)
    _make_box('ThinWall', (0.,0.,1.), (1.,.002,1.))
    moving = _make_box('Fast', (0.,-4.1,1.), (.01,.01,.01))
    for frame in (1,6):
        _key_loc_rot(moving,frame,loc=(0.,1.8*(frame-3)-.5,1.))
    _set_linear_interp(moving)
    uniform = check_motion(scene,max_subdiv_depth=1,write_text=False,store_on_scene=False)
    assert uniform.status == 'incomplete' and uniform.blocks_completion and not uniform.passed
    assert 'UNRESOLVED_INTERVAL' in _incomplete_codes(uniform,'no_unintended_overlap')
    assert 'PROP_JUMP' not in _codes(uniform)

    # 6f. Empty scene guard (callable returns incomplete, operator poll returns False)
    scene = _fresh_scene("Empty", fps=60, frame_start=1, frame_end=5)
    r6 = check_motion(scene, write_text=False, store_on_scene=False)
    assert r6.status == "incomplete" and "NO_CHECKABLE_GEOMETRY" in _incomplete_codes(r6)
    register_motion()
    try:
        assert not bpy.ops.nengine.check_motion.poll(), "Operator poll should be False on empty scene"
    finally:
        unregister_motion()
    results["empty_scene"] = True

    print("PASS incomplete_guards:", json.dumps(results))
    return results


# ── Case 7: Old / Unoptimized vs New / Optimized Timing & Coverage Comparison ─

def case_compare(out_dir: Path) -> dict:
    """Compare legacy checks + unoptimized brute-force vs new unified single-pass + incremental."""
    from jumps import jumps as legacy_jumps

    rows = []

    # 1. Clean furnished walk scene (real NEngine Walk + 20 static room/furniture meshes)
    scene = _fresh_scene("CompareWalk", fps=60, frame_start=1, frame_end=1)
    _make_static_room_props(scene.collection, count=8)  # 4 room + 16 furniture = 20 static meshes!
    rig, body, _ = _build_walk_person(scene, out_dir, "Walker", distance=1.4, speed=1.15)
    f_end = scene.frame_end

    # 1A. Legacy check_walk + legacy jumps(rig) + legacy jumps(body) (3 separate scene passes!)
    t0 = perf_counter()
    leg_walk = legacy_check_walk(bpy.context, rig, body)
    leg_j_rig = legacy_jumps(rig)
    leg_j_body = legacy_jumps(body)
    leg_time = perf_counter() - t0
    leg_evals = (2 * (f_end - 1) + 1) * 3  # check_walk + jumps(rig) + jumps(body)
    leg_false_alarms = int(bool(leg_walk["codes"]) or bool(leg_j_rig) or bool(leg_j_body))

    # 1B. Unoptimized pass (broad-phase OFF, static cache OFF) on same scene
    r_unopt = check_motion(
        scene, enable_broad_phase=False, use_static_cache=False,
        write_text=False, store_on_scene=False,
    )

    # 1C. Optimized unified single-pass (broad-phase ON, static cache ON)
    r_opt = check_motion(
        scene, enable_broad_phase=True, use_static_cache=True,
        write_text=False, store_on_scene=False,
    )

    # 1D. Incremental changed-span pass (10-frame local edit window)
    r_inc = check_motion(
        scene, changed_spans=[(35, 45)], padding_frames=6.0,
        enable_broad_phase=True, use_static_cache=True,
        write_text=False, store_on_scene=False,
    )

    assert r_opt.passed and r_unopt.passed and r_inc.coverage['local_pass']
    assert not r_inc.passed and r_inc.blocks_completion and r_inc.coverage['reason']=='PARTIAL_COVERAGE'
    # Count entries to the geometry routine separately from detailed tests after its own AABB guard.
    assert r_opt.diagnostics["stats"]["pair_queries"] < r_unopt.diagnostics["stats"]["pair_queries"] * 0.15
    assert r_opt.diagnostics["stats"]["narrow_phase_pair_tests"] < r_unopt.diagnostics["stats"]["narrow_phase_pair_tests"]
    assert r_opt.diagnostics["stats"]["static_bvh_builds"] < r_unopt.diagnostics["stats"]["static_bvh_builds"] or r_unopt.diagnostics["stats"]["dynamic_bvh_builds"] > r_opt.diagnostics["stats"]["dynamic_bvh_builds"]
    assert r_opt.diagnostics["stats"]["wall_seconds"] < r_unopt.diagnostics["stats"]["wall_seconds"]

    rows.append({
        "scenario": "clean_furnished_walk",
        "frames": [1, f_end],
        "legacy_walk_plus_jumps": {
            "passed": leg_false_alarms == 0,
            "false_alarms": leg_false_alarms,
            "scene_evaluations_est": leg_evals,
            "wall_seconds": round(leg_time, 4),
            "checks_props_or_env": False,
        },
        "unoptimized_no_bp_no_cache": {
            "passed": r_unopt.passed,
            "false_alarms": 0 if r_unopt.passed else 1,
            **r_unopt.diagnostics["stats"],
        },
        "optimized_unified_single_pass": {
            "passed": r_opt.passed,
            "false_alarms": 0 if r_opt.passed else 1,
            **r_opt.diagnostics["stats"],
        },
        "incremental_10f_span": {
            "local_pass": r_inc.coverage["local_pass"],
            "whole_scene_pass": r_inc.passed,
            "false_alarms": int(not r_inc.coverage["local_pass"]),
            **r_inc.diagnostics["stats"],
        },
    })

    # 2. Fault detection parity matrix across all 8 required scenarios (unoptimized vs optimized)
    parity = []

    def _run_pair(label: str, builder, kwargs=None, expect_pass: bool = False, expect_code: str | None = None):
        kw = dict(kwargs or {})
        sc = builder()
        ru = check_motion(sc, enable_broad_phase=False, use_static_cache=False, write_text=False, store_on_scene=False, **kw)
        ro = check_motion(sc, enable_broad_phase=True, use_static_cache=True, write_text=False, store_on_scene=False, **kw)
        ok_u = ru.passed if expect_pass else (not ru.passed and (expect_code is None or expect_code in _codes(ru)))
        ok_o = ro.passed if expect_pass else (not ro.passed and (expect_code is None or expect_code in _codes(ro)))
        def finding_keys(report):
            return {(cat,f.code,f.subject,tuple(f.parts)) for cat, item in report.categories.items()
                    for f in item.findings}
        missed = finding_keys(ru)-finding_keys(ro)
        added = finding_keys(ro)-finding_keys(ru)
        matched = (ok_o and ok_u and not missed and not added and ru.status == ro.status
                   and _incomplete_codes(ro) == _incomplete_codes(ru))
        parity.append({
            "scenario": label,
            "expect_pass": expect_pass,
            "expect_code": expect_code,
            "unopt_status": ru.status,
            "opt_status": ro.status,
            "opt_codes": sorted(_codes(ro)),
            "unopt_codes": sorted(_codes(ru)),
            "matches": bool(matched),
            "miss": bool(missed or (not expect_pass and not ok_o)),
            "false_alarm": bool(added or (expect_pass and not ok_o)),
            "unopt_narrow_pairs": ru.diagnostics["stats"]["narrow_phase_pair_tests"],
            "opt_narrow_pairs": ro.diagnostics["stats"]["narrow_phase_pair_tests"],
            "opt_culled": ro.diagnostics["stats"]["broad_phase_culled"] + ro.diagnostics["stats"]["slack_culled"],
            "unopt_sec": ru.diagnostics["stats"]["wall_seconds"],
            "opt_sec": ro.diagnostics["stats"]["wall_seconds"],
        })

    # 2.1 Rejected hand path
    def _b_hand():
        s = _fresh_scene("CmpHand", 60, 1, 15)
        _make_static_room_props(s.collection, count=3)
        r, _ = _build_standing_person(s, out_dir, "Walker")
        _key_bone_loc_rot(r, "forearmR", 1, loc=(0, 0, 0))
        _key_bone_loc_rot(r, "forearmR", 8, loc=(0.24, 0, 0))
        _key_bone_loc_rot(r, "forearmR", 15, loc=(0, 0, 0))
        _set_linear_interp(r)
        return s

    _run_pair("rejected_hand_path", _b_hand, {"foot_config": FootConfig(allow_in_place=True)}, False, "BODY_THROUGH_SELF")

    # 2.2 Wing vs chimney
    def _b_wing():
        s = _fresh_scene("CmpWing", 60, 1, 15)
        _make_static_room_props(s.collection, count=3)
        _make_box("Chimney", (0.0, 0.0, 1.0), (0.40, 0.40, 2.0))
        w = _make_box("Wing", (0.46, 0.0, 1.0), (0.40, 0.12, 0.04))
        _key_loc_rot(w, 1, loc=(0.46, 0.0, 1.0))
        _key_loc_rot(w, 8, loc=(0.391, 0.0, 1.0))
        _key_loc_rot(w, 15, loc=(0.46, 0.0, 1.0))
        _set_linear_interp(w)
        return s

    _run_pair("wing_against_chimney", _b_wing, {}, False, "PROP_OVERLAP")

    # 2.3 Hand through glass
    def _b_glass():
        s = _fresh_scene("CmpGlass", 60, 1, 11)
        _make_box("Floor", (0, 0, -0.05), (4, 4, 0.1))
        r, _ = _build_standing_person(s, out_dir, "Person")
        bpy.context.view_layer.update()
        hp = r.evaluated_get(bpy.context.evaluated_depsgraph_get()).matrix_world @ r.pose.bones["handR"].head
        _make_box("Glass", (float(hp.x), float(hp.y) - 0.08, float(hp.z)), (0.5, 0.003, 0.5))
        d_loc = r.data.bones["forearmR"].matrix_local.inverted().to_3x3() @ Vector((0, -0.14, 0))
        _key_bone_loc_rot(r, "forearmR", 1, loc=(0, 0, 0))
        _key_bone_loc_rot(r, "forearmR", 6, loc=tuple(d_loc))
        _key_bone_loc_rot(r, "forearmR", 11, loc=(0, 0, 0))
        _set_linear_interp(r)
        return s

    _run_pair("hand_through_glass", _b_glass, {"foot_config": FootConfig(allow_in_place=True)}, False, "BODY_THROUGH_THING")

    # 2.4 Enclosed geometry
    def _b_enc():
        s = _fresh_scene("CmpEnc", 60, 1, 8)
        _make_box("Outer", (0, 0, 0.5), (0.8, 0.8, 0.8))
        inn = _make_box("Inner", (0, 0, 0.5), (0.1, 0.1, 0.1))
        _key_loc_rot(inn, 1, loc=(0, 0, 0.5))
        _key_loc_rot(inn, 8, loc=(0.04, 0, 0.5))
        _set_linear_interp(inn)
        return s

    _run_pair("enclosed_geometry", _b_enc, {}, False, "ENCLOSED_OVERLAP")

    # 2.5 Between-frame crossing
    def _b_btw():
        s = _fresh_scene("CmpBtw", 60, 1, 8)
        _make_box("Pane", (0, 0, 1.0), (0.8, 0.003, 0.8))
        p = _make_box("Fast", (0, -0.06, 1.0), (0.04, 0.04, 0.04))
        _key_loc_rot(p, 1, loc=(0, -0.06, 1.0))
        _key_loc_rot(p, 4, loc=(0, -0.05, 1.0))
        _key_loc_rot(p, 4.5, loc=(0, +0.05, 1.0))
        _key_loc_rot(p, 8, loc=(0, +0.06, 1.0))
        _set_linear_interp(p)
        return s

    _run_pair("between_frame_crossing", _b_btw, {}, False, "BETWEEN_FRAME_CROSSING")

    # 2.6 Planted foot slip
    def _b_slip():
        s = _fresh_scene("CmpSlip", 60, 1, 1)
        _make_box("Floor", (0, -2.5, -0.05), (8, 9, 0.1))
        r, _, _ = _build_walk_person(s, out_dir, "Walker", distance=1.0, speed=1.15)
        _key_loc_rot(r, 1, loc=(0, 0, 0))
        _key_loc_rot(r, s.frame_end, loc=(0, -0.005 * (s.frame_end - 1), 0))
        _set_linear_interp(r)
        return s

    _run_pair("planted_foot_slip", _b_slip, {}, False, "GAIT_SLIP")

    # 2.7 Knee jump
    def _b_knee():
        s = _fresh_scene("CmpKnee", 60, 1, 1)
        _make_box("Floor", (0, -2.5, -0.05), (8, 9, 0.1))
        r, _, _ = _build_walk_person(s, out_dir, "Walker", distance=1.0, speed=1.15)
        s.frame_set(25, subframe=0.0)
        bpy.context.view_layer.update()
        pb = r.pose.bones["shinR"]
        ol = pb.location.copy()
        pb.keyframe_insert("location", frame=25.0)
        pb.location = ol + Vector((0.035, 0, 0))
        pb.keyframe_insert("location", frame=25.5)
        pb.location = ol
        pb.keyframe_insert("location", frame=26.0)
        _set_linear_interp(r)
        return s

    _run_pair("knee_jump", _b_knee, {}, False, "JOINT_JUMP")

    # 2.8 Valid legitimate grip
    def _b_grip():
        s = _fresh_scene("CmpGrip", 60, 1, 15)
        _make_box("Floor", (0, 0, -0.05), (4, 4, 0.1))
        r, b = _build_standing_person(s, out_dir, "Person")
        bpy.context.view_layer.update()
        ev_b = b.evaluated_get(bpy.context.evaluated_depsgraph_get())
        gidx = [g.index for g in b.vertex_groups if g.name.startswith("handR")]
        pts = np.array([ev_b.matrix_world @ v.co for v in ev_b.data.vertices if v.groups and max(v.groups, key=lambda g: g.weight).group in gidx])
        h_min, hc = pts.min(axis=0), 0.5 * (pts.min(axis=0) + pts.max(axis=0))
        cz = float(h_min[2]) + 0.0325
        band = pts[(pts[:, 2] >= cz - 0.025) & (pts[:, 2] <= cz + 0.025)]
        bx = float(band[:, 0].min()) if len(band) else float(h_min[0])
        by = float(0.5 * (band[:, 1].min() + band[:, 1].max())) if len(band) else float(hc[1])
        c = _make_box("Candle", (bx - 0.015 + 0.0015, by, cz), (0.03, 0.03, 0.055))
        _key_loc_rot(c, 1, loc=tuple(c.location))
        _key_loc_rot(c, 15, loc=tuple(c.location))
        _set_linear_interp(c)
        return s

    _run_pair(
        "valid_grip", _b_grip,
        {
            "intentional_contacts": [IntentionalContact(subject="Person", part="handR", target="Candle", start_frame=1, end_frame=15, depth_limit_m=0.003, reason="grip")],
            "support_contacts": [SupportContactSpec(kind="grip", subject="Person", part="handR", target="Candle", start_frame=1, end_frame=15, max_gap_m=0.006, max_slip_m=0.004)],
            "foot_config": FootConfig(allow_in_place=True),
            "overlap_limit_m": 0.0008,
        },
        True, None,
    )

    summary = {
        "clean_walk_benchmark": rows[0],
        "fault_parity_matrix": parity,
        "missed_faults": sum(row['miss'] for row in parity),
        "false_alarms": sum(row['false_alarm'] for row in parity),
        "parity_cases_passed": sum(row['matches'] for row in parity),
    }
    (out_dir / "comparison_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    assert all(row['matches'] for row in parity), [row for row in parity if not row['matches']]
    print("PASS compare:", json.dumps(summary["clean_walk_benchmark"], indent=2))
    print(f"PASS parity matrix: {summary['parity_cases_passed']}/{len(parity)} scenarios matched with "
          f"{summary['missed_faults']} missed faults, {summary['false_alarms']} false alarms")
    return summary


CASES = {
    "walk_clean": case_walk_clean,
    "overlap_faults": case_overlap_faults,
    "contact_support": case_contact_support,
    "continuity_loop": case_continuity_loop,
    "incremental_multi": case_incremental_multi,
    "incomplete_guards": case_incomplete_guards,
    "compare": case_compare,
}


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(argv) < 2:
        raise SystemExit(f"Usage: motion_checks.py -- <out_dir> <{'|'.join(CASES)}>")
    out_dir = Path(argv[0]).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    case_name = argv[1]
    if case_name not in CASES:
        raise SystemExit(f"Unknown case {case_name!r}; expected one of {sorted(CASES)}")
    result = CASES[case_name](out_dir)
    (out_dir / f"result_{case_name}.json").write_text(json.dumps(result, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
