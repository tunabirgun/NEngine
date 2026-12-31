# SPDX-License-Identifier: GPL-3.0-or-later
"""Unified Blender-native Check Motion pass and operator (`nengine.check_motion`).

Runs ONE chronological evaluated-Depsgraph pass over a Blender scene and produces three
required motion decisions:
  1. `no_unintended_overlap` — body self-overlap, person-vs-person, body/prop vs environment,
     required clearances, robust containment (enclosed geometry), thin-sheet/between-frame
     crossings with curved-motion bounds & adaptive true-subframe bisection, and explicit
     intentional contact windows.
  2. `contact_and_support` — foot slip, sole depth, stair riser penetration & tread hover,
     grip integrity & anchor slip, object support (anti-floating), and seated/kneeling/handover
     contact verification.
  3. `continuity` — joint jumps, body-surface jumps, prop jumps/flips, limb axial spin,
     60/120 Hz joint acceleration, and loop-seam (`last -> first`) transitions.

Any missing/empty mesh, broken armature binding, non-finite transform/vertex, missing contact
target, or unresolved fast-motion interval marks the result `incomplete` (no silent skips).

Callable interface:
    from nengine.checks.motion import (
        check_motion,
        IntentionalContact,
        ClearanceRule,
        SupportContactSpec,
        FootConfig,
        ContinuityConfig,
        StaticGeometryCache,
        register,
        unregister,
    )
    report = check_motion(bpy.context, ...)
    data = report.to_dict()

Operator:
    bpy.ops.nengine.check_motion(...)
"""
from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections import deque
from dataclasses import dataclass, field
from itertools import combinations, islice
import json
import math
import os
import re
from time import perf_counter
from typing import Any, Callable, Sequence

import bpy
from bpy import props
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
import numpy as np

from . import _twist_y_deg
from .events import between_keys
from .geometry import (
    DEFAULT_SAMPLE_SPACE,
    MAX_DYNAMIC_PRE_SAMPLES,
    MAX_STATIC_PRE_SAMPLES,
    OverlapMeasurement,
    SolidInstance,
    SolidTopology,
    StaticGeometryCache,
    box_gap,
    boxes_meet,
    curved_motion_sagitta,
    measure_pair_overlap,
    measure_surface_distance,
    mesh_digest,
    plate_crossing,
    plate_distance,
    opening_sheet_contact,
    rotation_angle_rad,
    swept_segment_crossing,
    project_points,
    world_points,
)

# Keep existing callers, including the discovery helpers used by checks.stage.
from .motion_specs import (
    ACCEL_JOINTS, BODY_LIMITS_M, C_BL_TO_ENG, DEFAULT_SUPPORT_GAPS_M, DYNAMIC_MOD_TYPES,
    GROUND_KINDS, GROUND_NAME, HAND_BONES, LIMB_BONES, PART_HALF_THICKNESS_M,
    REPORT_TEXT_NAME, SCENE_CONFIG_PROP, SCENE_REPORT_PROP, WILDCARD_RE,
    CategoryDecision, ClearanceRule, ContinuityConfig, Finding, FootConfig,
    IntentionalContact, MotionCheckReport, SupportContactSpec,
    _RangeAccumulator, _fmt_span, _validate_no_wildcard,
)
from .motion_schedule import _merge_intervals, _plan_schedule
from .motion_discovery import (
    _Instancers, _build_body_parts, _canonical_part_base, _collection_paths, _connectivity,
    _derive_sole_vertices, _extract_mesh_arrays, _find_body_of_rig, _generates, _ground_candidate,
    _has_animation, _instance_id, _instance_rows, _instance_sources, _is_likely_static,
    _is_person_rig, _part_half_thickness, _part_side, _placement_id, _render_members,
)
from .motion_continuity import (
    _SlidingJumpDetector, _audit_gait_run, _check_joint_accel_run, _check_rotational_continuity,
    _measure_terrain,
)

# ── Internal Runtime Records ─────────────────────────────────────────────────

@dataclass
class _PersonState:
    name: str
    rig: bpy.types.Object
    body: bpy.types.Object
    scale: float
    part_topos: dict[str, SolidTopology]
    self_rules: list[tuple[str, str, float, tuple[str, float] | None, bool]]
    sole_vidx: np.ndarray | None
    vert_part_names: np.ndarray
    connectivity: tuple
    joint_jump: _SlidingJumpDetector
    surface_jump: _SlidingJumpDetector
    tracked_bones: list[str]
    limb_bones: list[str]
    accel_bones: list[str]
    hand_bones: list[str]
    # Per-run time series (cleared on run break / cut)
    run_frames: list[float] = field(default_factory=list)
    run_hips_eng: list[np.ndarray] = field(default_factory=list)
    run_feet_eng: list[np.ndarray] = field(default_factory=list)
    run_ground: list[np.ndarray] = field(default_factory=list)
    terrain: dict[str, float] = field(default_factory=lambda: {'riser_penetration_mm': 0., 'tread_hover_mm': 0.})
    run_hip_pos: dict[str, list[np.ndarray]] = field(default_factory=dict)
    run_limb_rots: dict[str, list[np.ndarray]] = field(default_factory=dict)
    run_hand_rots: dict[str, list[np.ndarray]] = field(default_factory=dict)
    run_joint_pos: dict[str, list[np.ndarray]] = field(default_factory=dict)
    # Loop seam rotation ends
    first_limb_rots: dict[str, np.ndarray] = field(default_factory=dict)
    last_limb_rots: dict[str, np.ndarray] = field(default_factory=dict)
    first_hand_rots: dict[str, np.ndarray] = field(default_factory=dict)
    last_hand_rots: dict[str, np.ndarray] = field(default_factory=dict)
    # Per-sample evaluated state (pure numpy — never hold Blender depsgraph pointers across frame_set)
    solids: dict[str, SolidInstance] = field(default_factory=dict)
    prev_solids: dict[str, SolidInstance] = field(default_factory=dict)
    bone_heads: dict[str, np.ndarray] = field(default_factory=dict)
    bone_mats: dict[str, np.ndarray] = field(default_factory=dict)
    prev_bone_rots: dict[str, np.ndarray] = field(default_factory=dict)
    last_world_verts: np.ndarray | None = None
    last_bone_rots: dict[str, np.ndarray] | None = None
    last_joint_pts: np.ndarray | None = None
    prev_hips_head: np.ndarray | None = None
    gait_metrics: dict[str, Any] = field(default_factory=dict)
    spin_peak: float = 0.0
    accel_60: float = 0.0
    accel_120: float = 0.0
    flip_peak: float = 0.0


@dataclass
class _PropState:
    key: Any
    owner_id: str
    name: str
    obj: bpy.types.Object | None  # Only direct scene objects have a persistent handle.
    is_static: bool
    is_seat: bool
    is_cushion: bool
    is_ground_candidate: bool
    topology: SolidTopology | None = None
    solid: SolidInstance | None = None
    prev_solid: SolidInstance | None = None
    cached_matrix_tuple: tuple[float, ...] | None = None
    move: float = 0.0
    sag: float = 0.0
    dtheta: float = 0.0
    jump_detector: _SlidingJumpDetector | None = None
    run_frames: list[float] = field(default_factory=list)
    run_rots: list[np.ndarray] = field(default_factory=list)
    first_rot: np.ndarray | None = None
    last_rot: np.ndarray | None = None
    flip_peak: float = 0.0
    topology_key: tuple | None = None


@dataclass
class _PairRecord:
    key: tuple[str, str, str, str]  # (owner_a, part_a, owner_b, part_b)
    kind: str  # 'self' | 'person_person' | 'person_prop' | 'prop_prop'
    base_limit_m: float
    exclusion_spec: tuple[str, str, float] | None  # (person_name, bone_name, radius_m)
    both: bool
    slack: float = -1.0
    last_eff_lim: float = -1.0
    last_req_clr: float = -1.0
    prev_violated: bool = False
    fixed_result: tuple | None = None
    touch: tuple | None = None
    exchange: tuple | None = None
    opening_contact: bool | None = None


def _swept_boxes(current, previous, moves):
    """Enclose each part's endpoint boxes and angular excursion over this interval.

    See Collision Handling and its Applications, Eurographics 2006, p. 32, §5.
    Use exactly the motion bounds of the subframe check, including the loop seam.
    """
    boxes = {}
    for key, b in current.items():
        a = previous.get(key)
        if a is None or (a.is_static and b.is_static):
            boxes[key] = b.aabb_min, b.aabb_max
            continue
        if moves is None:  # loop seam
            pivot = a.matrix_world[:3, 3] if a.matrix_world is not None else None
            _, sag = curved_motion_sagitta(a.P[:a.topology.base_nv], b.P[:b.topology.base_nv],
                                           rotation_angle_rad(a.rot3, b.rot3), pivot=pivot)
        else:
            sag = moves[key][2]
        boxes[key] = np.minimum(a.aabb_min, b.aabb_min) - sag, np.maximum(a.aabb_max, b.aabb_max) + sag
    return boxes


def _part_bone_for_rotation(part_name: str, bone_mats: dict[str, np.ndarray]) -> str | None:
    if part_name in bone_mats:
        return part_name
    low = part_name.lower()
    if low == "r.skin":
        return "handR" if "handR" in bone_mats else None
    if low == "l.skin":
        return "handL" if "handL" in bone_mats else None
    if low == "sleeve":
        return "forearmR" if "forearmR" in bone_mats else None
    if low == "sleeve.2":
        return "forearmL" if "forearmL" in bone_mats else None
    if low == "trouser":
        return "thighR" if "thighR" in bone_mats else None
    if low == "trouser.2":
        return "thighL" if "thighL" in bone_mats else None
    if low in ("garment", "pelvis"):
        return "hips" if "hips" in bone_mats else None
    return None


def _resolve_exclusions(
    spec: tuple[str, str, float] | None,
    people_by_name: dict[str, _PersonState],
) -> tuple[tuple[np.ndarray, float], ...]:
    if spec is None:
        return ()
    pname, bname, radius = spec
    p = people_by_name.get(pname)
    if p is None or bname not in p.bone_heads:
        return ()
    return ((p.bone_heads[bname], radius),)


# ── Main Check Motion Entrypoint ─────────────────────────────────────────────

def check_motion(
    context_or_scene: bpy.types.Context | bpy.types.Scene,
    *,
    frame_start: float | None = None,
    frame_end: float | None = None,
    step: float = 0.5,
    changed_spans: Sequence[tuple[float, float]] | None = None,
    padding_frames: float = 6.0,
    transitions: Sequence[float | tuple[float, float]] = (),
    loop: bool = False,
    loop_mode: str = "wrap",
    cuts: Sequence[float] = (),
    people: Sequence[str | bpy.types.Object] | None = None,
    objects: Sequence[str | bpy.types.Object] | None = None,
    ignore_objects: Sequence[str] = (),
    intentional_contacts: Sequence[IntentionalContact | dict[str, Any]] = (),
    clearance_rules: Sequence[ClearanceRule | dict[str, Any]] = (),
    support_contacts: Sequence[SupportContactSpec | dict[str, Any]] = (),
    foot_config: FootConfig | dict[str, Any] | None = None,
    continuity_config: ContinuityConfig | dict[str, Any] | None = None,
    overlap_limit_m: float = 0.004,
    self_overlap_limit_m: float | None = None,
    enable_subdivision: bool = True,
    max_subdiv_depth: int = 6,
    enable_broad_phase: bool = True,
    use_static_cache: bool = True,
    static_cache: StaticGeometryCache | None = None,
    check_static_pairs: bool | None = None,
    fail_on_unused_intentional: bool = False,
    write_text: bool = True,
    store_on_scene: bool = True,
) -> MotionCheckReport:
    """Run unified Check Motion over evaluated Blender geometry in one chronological pass.

    Returns a `MotionCheckReport` with three required decisions (`no_unintended_overlap`,
    `contact_and_support`, `continuity`), range-merged findings, coverage metadata, and
    detailed performance/diagnostic counters.
    """
    t0 = perf_counter()
    if isinstance(context_or_scene, bpy.types.Scene):
        scene = context_or_scene
        context = bpy.context
    else:
        context = context_or_scene
        scene = context.scene

    if scene != context.scene:
        raise ValueError('Activate the scene before checking its evaluated motion')
    if step <= 0.0 or not math.isfinite(step):
        raise ValueError(f"step must be finite and > 0, got {step}")
    step = min(float(step), 0.5)

    f_start = float(scene.frame_start if frame_start is None else frame_start)
    f_end = float(scene.frame_end if frame_end is None else frame_end)
    if f_end < f_start:
        raise ValueError(f"frame_end ({f_end}) < frame_start ({f_start})")
    if not math.isfinite(f_start) or not math.isfinite(f_end):
        raise ValueError('The frame range must be finite')
    requested_range = (f_start, f_end)
    if f_start > scene.frame_start or f_end < scene.frame_end:
        if f_start < scene.frame_start or f_end > scene.frame_end:
            raise ValueError('The requested edit range extends outside the scene')
        if f_end < scene.frame_start or f_start > scene.frame_end:
            raise ValueError('The edit range does not overlap the scene')
        if not changed_spans:
            changed_spans = [(f_start, f_end)]
        else:
            changed_spans = [(max(f_start, min(a, b)), min(f_end, max(a, b))) for a,b in changed_spans
                             if min(a,b) <= f_end and max(a,b) >= f_start]
            changed_spans = changed_spans or [requested_range]
        f_start, f_end = float(scene.frame_start), float(scene.frame_end)
    fps = float(scene.render.fps) / float(scene.render.fps_base or 1.0)

    # Coerce and validate structured inputs upfront.
    ic_list = [IntentionalContact.coerce(c) for c in intentional_contacts]
    cr_list = [ClearanceRule.coerce(r) for r in clearance_rules]
    sc_list = [SupportContactSpec.coerce(s) for s in support_contacts]
    f_cfg = FootConfig.coerce(foot_config)
    c_cfg = ContinuityConfig.coerce(continuity_config)
    if loop:
        c_cfg.loop = True
    if loop_mode:
        c_cfg.loop_mode = loop_mode
    if cuts:
        c_cfg.cuts = tuple(sorted({*c_cfg.cuts, *(float(c) for c in cuts)}))

    stats: dict[str, Any] = {
        "scene_evaluations": 0,
        "subdivision_evaluations": 0,
        "static_bvh_builds": 0,
        "dynamic_bvh_builds": 0,
        "broad_phase_pairs_considered": 0,
        "broad_phase_culled": 0,
        "slack_culled": 0,
        "narrow_phase_pair_tests": 0,
        "pair_queries": 0,
        "fine_refinements": 0,
        "swept_checks": 0,
        "swept_subdivisions": 0,
        "wall_seconds": 0.0,
    }

    incomplete_by_cat: dict[str, list[dict[str, Any]]] = {
        "no_unintended_overlap": [],
        "contact_and_support": [],
        "continuity": [],
    }

    def _mark_incomplete(cat: str, code: str, message: str, **extra: Any) -> None:
        entry = {"code": code, "message": message, **extra}
        if entry not in incomplete_by_cat[cat]:
            incomplete_by_cat[cat].append(entry)

    def _unavailable(name):
        for category in incomplete_by_cat:
            _mark_incomplete(category, 'UNEVALUATED_OBJECT',
                             f'Enable {name} and match its viewport and render geometry before checking motion.',
                             subject=name)
        return False

    def _evaluated(obj, *, instance=False, generated=False):
        if not obj.is_evaluated:
            return _unavailable(obj.name)
        if obj.type == 'MESH' or obj.instance_type == 'COLLECTION':
            if (obj.hide_viewport and not generated) or (not instance and obj.original not in viewport_members):
                return _unavailable(obj.name)
            if any(m.show_viewport != m.show_render and m.type not in {'WEIGHTED_NORMAL', 'NORMAL_EDIT'}
                   for m in obj.modifiers):
                return _unavailable(obj.name)
        return True

    # Dependent time windows for incremental changed-span expansion.
    dep_windows = [
        *((c.start_frame, c.end_frame) for c in ic_list),
        *((r.start_frame, r.end_frame) for r in cr_list),
        *((s.start_frame, s.end_frame) for s in sc_list),
    ]
    schedule, coverage = _plan_schedule(
        f_start, f_end, step,
        changed_spans=changed_spans,
        padding_frames=padding_frames,
        transitions=transitions,
        dependent_windows=dep_windows,
        loop=c_cfg.loop,
        jump_window=c_cfg.jump_window,
    )

    full_timeline = (coverage['sample_count'] == coverage['full_sample_count']
                     and f_start <= scene.frame_start and f_end >= scene.frame_end)
    coverage['full_timeline'] = full_timeline
    coverage['scene_range'] = [int(scene.frame_start), int(scene.frame_end)]
    coverage['requested_range'] = list(requested_range)
    if c_cfg.cuts:
        # A declared cut joins two distinct shots. The interpolated pose between
        # the outgoing and incoming images is never played as a shared pose.
        def on_bridge(frame):
            return any(cut - 1.0 + 1e-6 < frame < cut - 1e-6 for cut in c_cfg.cuts)
        schedule = [(run, t) for run, t in schedule if not on_bridge(t)]
        coverage['cut_bridges'] = list(c_cfg.cuts)
        coverage['sample_count'] = len(schedule)
        if not schedule:
            raise ValueError('No samples remain outside the specified shot cuts')
    extra_times = set(between_keys(scene, f_start, f_end, step))
    for start, end in dep_windows:
        for t in (start, end):
            if t is not None and f_start < t < f_end:
                extra_times.add(round(float(t), 6))
    extra_times = sorted(extra_times)
    # Insert real authored samples into the same pass so they share broad-phase
    # rejection, temporal bounds and the geometry cache with regular poses.
    grid = schedule
    schedule = []
    authored = set()
    for pair in grid:
        run, t = pair
        if schedule and schedule[-1][0] == run:
            prior = schedule[-1][1]
            if not any(prior < c <= t + 1e-6 for c in c_cfg.cuts):
                for knot in extra_times[bisect_right(extra_times,prior+1e-6):bisect_left(extra_times,t-1e-6)]:
                    schedule.append((run,knot))
                    authored.add(knot)
        schedule.append(pair)
    coverage['extra_overlap_samples'] = len(authored)
    coverage['subdivision'] = enable_subdivision
    if not enable_subdivision and len(schedule) > 1:
        _mark_incomplete('no_unintended_overlap', 'SAMPLE_ONLY',
                         'Adaptive motion checks were disabled. Only sampled poses were checked.')
    acc = _RangeAccumulator(step=step)
    cache = static_cache if (static_cache is not None and use_static_cache) else (StaticGeometryCache() if use_static_cache else None)
    ignore_set = set(ignore_objects)
    excluded_logged: list[str] = []

    saved_frame, saved_subframe = scene.frame_current, scene.frame_subframe

    last_graph_frame = None

    def _set_and_depsgraph(frame: float, *, is_subdiv: bool = False) -> bpy.types.Depsgraph:
        nonlocal last_graph_frame
        if frame == last_graph_frame:
            return context.evaluated_depsgraph_get()
        whole = int(math.floor(frame + 1e-9))
        sub = max(0.0, min(0.999999, frame - whole))
        scene.frame_set(whole, subframe=sub)
        last_graph_frame = frame
        stats["scene_evaluations"] += 1
        if is_subdiv:
            stats["subdivision_evaluations"] += 1
        return context.evaluated_depsgraph_get()

    try:
        # ── Initial scene evaluation at first scheduled sample to discover geometry ──
        first_frame = schedule[0][1]
        graph0 = _set_and_depsgraph(first_frame)
        render_members = _render_members(context.view_layer)
        viewport_members = _render_members(context.view_layer, viewport=True)

        def _actor_visible(rig):
            # An armature is a controller. Its bound body can still render
            # when the controller's own collection is hidden.
            if rig in render_members and not rig.hide_render:
                return True
            return _find_body_of_rig(rig, scene) in render_members

        # Resolve target people.
        if people is not None:
            person_rigs = []
            for p_ref in people:
                rig_obj = scene.objects.get(p_ref) if isinstance(p_ref, str) else p_ref
                if rig_obj is None or rig_obj.type != "ARMATURE" or not _actor_visible(rig_obj):
                    _mark_incomplete("no_unintended_overlap", "MISSING_PERSON", f"Requested person {p_ref!r} not found as an Armature.")
                    _mark_incomplete("contact_and_support", "MISSING_PERSON", f"Requested person {p_ref!r} not found as an Armature.")
                    _mark_incomplete("continuity", "MISSING_PERSON", f"Requested person {p_ref!r} not found as an Armature.")
                else:
                    person_rigs.append(rig_obj)
        else:
            person_rigs = [o for o in scene.objects if o.name not in ignore_set and _is_person_rig(o) and _actor_visible(o)]

        # Resolve explicit object filter if given.
        allowed_obj_names: set[str] | None = None
        if objects is not None:
            allowed_obj_names = set()
            for o_ref in objects:
                nm = o_ref if isinstance(o_ref, str) else o_ref.name
                if scene.objects.get(nm) not in render_members:
                    _mark_incomplete("no_unintended_overlap", "MISSING_OBJECT", f"Requested object {nm!r} is absent from the rendered view layer.")
                else:
                    allowed_obj_names.add(nm)

        # Check scene origin from initial visible bounding boxes so all BVHTrees share one coordinate frame.
        bb_centers: list[np.ndarray] = []
        for obj in scene.objects:
            if obj.type == "MESH" and obj in render_members and not obj.hide_render and obj.name not in ignore_set:
                ev = obj.evaluated_get(graph0)
                if ev.is_evaluated and len(ev.data.vertices) > 0:
                    m = np.array(ev.matrix_world, dtype=np.float64)
                    if np.isfinite(m).all():
                        bb_centers.append(m[:3, 3])
        scene_origin = np.mean(bb_centers, axis=0) if bb_centers else np.zeros(3, dtype=np.float64)

        # Discover & validate people.
        body_obj_names: set[str] = set()
        people_states: list[_PersonState] = []
        people_by_name: dict[str, _PersonState] = {}

        for rig in person_rigs:
            body = _find_body_of_rig(rig, scene)
            if body is None or body not in render_members:
                msg = f"{rig.name}: body mesh is missing or hidden from render."
                for cat in incomplete_by_cat:
                    _mark_incomplete(cat, "MISSING_BODY_MESH", msg, subject=rig.name)
                continue
            body_obj_names.add(body.name)

            # Check missing cache files or broken armature binding (no silent skip).
            for mod in body.modifiers:
                if not mod.show_render:
                    continue
                if mod.type == "MESH_CACHE":
                    fp = bpy.path.abspath(mod.filepath, library=body.library)
                    if not os.path.isfile(fp):
                        for cat in incomplete_by_cat:
                            _mark_incomplete(cat, "MISSING_CACHE_FILE", f"{body.name}: mesh cache {fp!r} is missing.", subject=rig.name)
                elif mod.type == "MESH_SEQUENCE_CACHE":
                    fp = mod.cache_file and bpy.path.abspath(mod.cache_file.filepath, library=mod.cache_file.library)
                    if not fp or not os.path.isfile(fp):
                        for cat in incomplete_by_cat:
                            _mark_incomplete(cat, "MISSING_CACHE_FILE", f"{body.name}: sequence cache file is missing.", subject=rig.name)

            if len(body.vertex_groups) > 0:
                has_arm = any(m.type == "ARMATURE" and m.object == rig and m.show_render for m in body.modifiers)
                has_deform_alt = any(m.type in ("MESH_CACHE", "MESH_SEQUENCE_CACHE", "NODES") and m.show_render for m in body.modifiers)
                if not has_arm and not has_deform_alt:
                    msg = f"{rig.name}: body '{body.name}' has no active Armature modifier pointing to '{rig.name}'."
                    for cat in incomplete_by_cat:
                        _mark_incomplete(cat, "MISSING_ARMATURE_MODIFIER", msg, subject=rig.name)
                missing_bones = [g.name for g in body.vertex_groups if g.name not in rig.data.bones]
                if missing_bones:
                    msg = f"{rig.name}: body vertex groups reference missing bones ({', '.join(missing_bones[:4])})."
                    for cat in incomplete_by_cat:
                        _mark_incomplete(cat, "MISSING_RIG_BONES", msg, subject=rig.name)

            ev_body0 = body.evaluated_get(graph0)
            if not _evaluated(ev_body0) or not _evaluated(rig.evaluated_get(graph0)):
                continue
            verts0, tris0 = _extract_mesh_arrays(ev_body0)
            if len(verts0) == 0 or len(tris0) == 0:
                msg = f"{rig.name}: evaluated body mesh '{body.name}' has {len(verts0)} vertices and {len(tris0)} triangles."
                for cat in incomplete_by_cat:
                    _mark_incomplete(cat, "EMPTY_MESH", msg, subject=rig.name)
                continue
            if not np.isfinite(verts0).all():
                msg = f"{rig.name}: evaluated body mesh '{body.name}' contains non-finite vertex coordinates."
                for cat in incomplete_by_cat:
                    _mark_incomplete(cat, "NON_FINITE_GEOMETRY", msg, subject=rig.name)
                continue

            connectivity = _connectivity(ev_body0.data)
            if connectivity != _connectivity(body.data):
                for category in incomplete_by_cat:
                    _mark_incomplete(category,'BODY_TOPOLOGY_CHANGE',
                                     f'{body.name} does not retain its mapped vertex and face layout.',
                                     subject=rig.name)
                continue

            # Figure height scale relative to 1.72 m reference.
            s_vec = np.linalg.norm(np.array(rig.evaluated_get(graph0).matrix_world, dtype=np.float64)[:3, :3], axis=0)
            p_scale = float(np.mean(s_vec)) if np.isfinite(s_vec).all() and float(np.mean(s_vec)) > 1e-4 else 1.0
            part_topos, self_rules, sole_vidx, vert_part_names = _build_body_parts(rig, body, verts0, tris0, p_scale)
            if sole_vidx is None:
                _mark_incomplete('contact_and_support', 'MISSING_SOLE_LANDMARKS',
                                 f'{rig.name} needs sole landmarks for support checks.', subject=rig.name)
            if not self_rules or len(part_topos) < 2:
                _mark_incomplete('no_unintended_overlap', 'UNMAPPED_BODY',
                                 f'{rig.name} has no supported body partitions.', subject=rig.name)

            # Allow caller override of self_overlap_limit_m.
            if self_overlap_limit_m is not None:
                self_rules = [(a, b, float(self_overlap_limit_m), ex, both) for a, b, _, ex, both in self_rules]

            # Tracked bones for jump/spin/accel continuity.
            tracked_bones = [b.name for b in rig.pose.bones if b.parent or not b.children] or [b.name for b in rig.pose.bones]
            joint_names = [n for b in tracked_bones for n in (b, b + " (tip)")]
            limb_bones = [b for b in LIMB_BONES if b in rig.pose.bones]
            accel_bones = [b for b in ACCEL_JOINTS if b in rig.pose.bones]
            hand_bones = [b for b in HAND_BONES if b in rig.pose.bones]

            pstate = _PersonState(
                name=rig.name,
                rig=rig,
                body=body,
                scale=p_scale,
                part_topos=part_topos,
                self_rules=self_rules,
                sole_vidx=sole_vidx,
                vert_part_names=vert_part_names,
                connectivity=connectivity,
                joint_jump=_SlidingJumpDetector(
                    rig.name, "JOINT_JUMP", joint_names,
                    jump_min_m=c_cfg.jump_min_m, jump_ratio=c_cfg.jump_ratio, window=c_cfg.jump_window,
                ),
                surface_jump=_SlidingJumpDetector(
                    rig.name, "SURFACE_JUMP", vert_part_names.tolist(),
                    jump_min_m=c_cfg.jump_min_m, jump_ratio=c_cfg.jump_ratio, window=c_cfg.jump_window,
                ),
                tracked_bones=tracked_bones,
                limb_bones=limb_bones,
                accel_bones=accel_bones,
                hand_bones=hand_bones,
                run_hip_pos={s: [] for s in ("R", "L") if ("hip" + s) in rig.pose.bones},
                run_limb_rots={b: [] for b in limb_bones},
                run_hand_rots={b: [] for b in hand_bones},
                run_joint_pos={b: [] for b in accel_bones},
            )
            people_states.append(pstate)
            people_by_name[rig.name] = pstate

        # Discover all other renderable mesh objects & instanced geometry (no silent skipping!).
        props_by_key: dict[Any, _PropState] = {}
        props_by_name: dict[str, list[_PropState]] = {}
        seen_scene_meshes: set[str] = set()
        source_members, viewport_sources, placements = {}, {}, {}
        generators = {}
        direct_paths, generated_paths = {}, {}
        watch_generated = False
        instanced_floor = False

        def _in_scope(obj):
            return (obj.name not in ignore_set and not obj.get('ne_check_ignore')
                    and (allowed_obj_names is None or obj.name in allowed_obj_names))

        for obj in scene.objects:
            if obj in render_members and _generates(obj):
                watch_generated = True
            if obj.instance_type == 'COLLECTION' and obj.instance_collection and obj.name not in ignore_set:
                root = obj.instance_collection
                if root not in source_members:
                    source_members[root] = _instance_sources(root)
                    viewport_sources[root] = _instance_sources(root, viewport=True)
                sources = {o: paths for o, paths in source_members[root].items() if o.type == 'MESH' and _in_scope(o)}
                instanced_floor |= any(_ground_candidate(o) for o in sources)
                drivers = [(obj, *path, part) for part, paths in source_members[root].items()
                           if _generates(part) and part.name not in ignore_set and not part.get('ne_check_ignore')
                           for path in paths]
                if ((sources or drivers) and obj in render_members and (not obj.hide_render or _has_animation(obj))
                        and not obj.get('ne_check_ignore')):
                    if drivers:
                        watch_generated = True
                        generators[obj.name] = drivers
                    _evaluated(obj.evaluated_get(graph0))
                    # Blender omits collection placements when the instancer's
                    # eye is closed, even if its original meshes are evaluated.
                    if obj.hide_get(view_layer=context.view_layer):
                        _unavailable(obj.name)
                    available = viewport_sources[root]
                    for part, paths in sources.items():
                        if part.hide_render and not _has_animation(part):
                            continue
                        placements[obj.name, part.name] = [(obj, *path, part) for path in paths]
                        if part.hide_viewport or not paths.issubset(available.get(part, set())):
                            _unavailable(part.name)
            if obj not in render_members:
                excluded_logged.append(obj.name)
                continue
            if (obj.type == 'ARMATURE' and obj.name not in people_by_name and obj.name not in ignore_set
                    and (not obj.hide_render or _has_animation(obj)) and (people is None or obj in person_rigs)):
                for category in incomplete_by_cat:
                    _mark_incomplete(category, 'UNMAPPED_RIG',
                                     f'{obj.name} lacks a supported mapping for motion checks.', subject=obj.name)
            if obj.type in {'CURVE','SURFACE','FONT','META','VOLUME','CURVES','POINTCLOUD'} and not obj.hide_render:
                excluded_logged.append(obj.name)
                if obj.name not in ignore_set and not obj.get('ne_check_ignore') and (
                        allowed_obj_names is None or obj.name in allowed_obj_names):
                    if obj.type != 'CURVE' or obj.data.bevel_depth or obj.data.extrude or obj.data.bevel_object:
                        _mark_incomplete('no_unintended_overlap', 'NON_MESH_SURFACE',
                                         f'Convert a copy of {obj.name} to mesh to include its surface.', subject=obj.name)
            if obj.type != "MESH" or obj.name in body_obj_names or (obj.hide_render and not _has_animation(obj)):
                continue
            if obj.name in ignore_set or obj.get("ne_check_ignore"):
                excluded_logged.append(obj.name)
                continue
            if allowed_obj_names is not None and obj.name not in allowed_obj_names:
                excluded_logged.append(obj.name)
                continue
            if obj.get('ne_body') or any(m.type == 'ARMATURE' and m.show_render for m in obj.modifiers):
                for category in incomplete_by_cat:
                    _mark_incomplete(category, 'UNMAPPED_BODY',
                                     f'{obj.name} is a body without a recognized, mapped armature.', subject=obj.name)
            seen_scene_meshes.add(obj.name)
            ev = obj.evaluated_get(graph0)
            if not _evaluated(ev):
                continue
            verts_l, tris_l = _extract_mesh_arrays(ev)
            if len(verts_l) == 0 or len(tris_l) == 0:
                _mark_incomplete(
                    "no_unintended_overlap", "EMPTY_MESH",
                    f"Mesh object '{obj.name}' is render-visible but has {len(verts_l)} vertices and {len(tris_l)} triangles.",
                    subject=obj.name,
                )
                continue
            if not np.isfinite(verts_l).all() or not np.isfinite(np.array(ev.matrix_world, dtype=np.float64)).all():
                _mark_incomplete(
                    "no_unintended_overlap", "NON_FINITE_GEOMETRY",
                    f"Mesh object '{obj.name}' has non-finite geometry or transform.",
                    subject=obj.name,
                )
                continue

            is_static = _is_likely_static(obj)
            low_name = obj.name.lower()
            is_seat = bool(obj.get("ne_seat") or low_name.endswith(".seat"))
            is_cushion = bool(obj.get("ne_seat_cushion") or (obj.get("ne_seat_sink", 0.0) or 0.0) > 0.0)
            is_ground_cand = _ground_candidate(obj)
            pstate_o = _PropState(
                key=obj.name,
                owner_id=obj.name,
                name=obj.name,
                obj=obj,
                is_static=is_static,
                is_seat=is_seat,
                is_cushion=is_cushion,
                is_ground_candidate=is_ground_cand,
            )
            props_by_key[obj.name] = pstate_o
            props_by_name.setdefault(obj.name, []).append(pstate_o)

        # A single source can be mounted several times. Seeing one copy does
        # not account for another that is hidden in both graphs until later.
        inst_seq = 0
        pending_paths = {path for routes in placements.values() for path in routes}

        def _discover_instance(inst, key, owners, *, late=False):
            nonlocal inst_seq
            parent = inst.parent.original if inst.parent else None
            if parent and (parent not in render_members or parent.name in ignore_set or parent.get('ne_check_ignore')
                           or (inst.parent.hide_render and not _has_animation(parent))):
                return None
            ev = inst.object
            source = ev.original
            if ev.type != 'MESH' or not _in_scope(source) or source.name in body_obj_names:
                return None
            slot = (key[1], key[0])
            paths = placements.get(slot, ())
            generated = False
            if parent and parent.instance_type == 'COLLECTION' and parent.instance_collection:
                root = parent.instance_collection
                paths, generated = _collection_paths(key, paths, generators.get(parent.name, ()),
                                                      viewport_sources[root].get(source, ()), owners)
                if paths is None:
                    _unavailable(source.name)
                if not paths:
                    return None
            elif parent and (_generates(parent) or inst.particle_system):
                generated = True
                paths = [(parent,)]
            if generated:
                # A hidden prototype is still drawn at its generated placements.
                generated_paths[key] = paths
            elif source.hide_render and not _has_animation(source):
                return None
            if ev.data is None:
                _unavailable(source.name)
                return None
            if not len(ev.data.polygons):
                return None
            if not generated:
                direct_paths[key] = paths
                pending_paths.difference_update(paths)
            inst_seq += 1
            name = source.name
            owner_id = name if name not in props_by_name else f'{name}#{inst_seq}'
            stationary = (all(_is_likely_static(o) for path in paths for o in path) if paths else
                          _is_likely_static(source) and (not parent or _is_likely_static(parent)))
            prop = _PropState(
                key=key, owner_id=owner_id, name=name, obj=None,
                is_static=not (late or generated) and stationary,
                is_seat=bool(source.get('ne_seat') or name.lower().endswith('.seat')),
                is_cushion=bool(source.get('ne_seat_cushion')),
                is_ground_candidate=_ground_candidate(source),
            )
            props_by_key[key] = prop
            props_by_name.setdefault(name, []).append(prop)
            return prop

        initial_owners = _Instancers()
        for inst in _instance_rows(graph0, initial_owners):
            key = _instance_id(inst)
            if key not in props_by_key:
                _discover_instance(inst, key, initial_owners)

        def _instance_active(key, graph):
            paths = generated_paths.get(key) or direct_paths.get(key)
            if not paths:
                return True
            # A duplicate can disappear from the viewport graph even while
            # it remains enabled for render. Check the complete path first.
            visible = []
            for path in paths:
                nodes = [o.evaluated_get(graph) for o in path]
                enabled = not any(o.hide_render for o in nodes)
                if enabled and any(o.hide_viewport for o in nodes):
                    _unavailable(key[0])
                visible.append(enabled)
            if any(visible) and not all(visible):
                return _unavailable(key[0])
            return any(visible)

        if not people_states and not props_by_key:
            for cat in incomplete_by_cat:
                _mark_incomplete(cat, "NO_CHECKABLE_GEOMETRY", "Scene contains no checkable render-visible mesh or person geometry.")

        # Validate IntentionalContact / ClearanceRule / SupportContactSpec names against discovered scene entities.
        known_owners = set(people_by_name.keys()) | set(props_by_name.keys())
        known_parts_by_owner: dict[str, set[str]] = {
            pname: set(p.part_topos.keys()) for pname, p in people_by_name.items()
        }
        for oname in props_by_name:
            known_parts_by_owner[oname] = {oname}

        ic_tracking: list[dict[str, Any]] = []
        for ic in ic_list:
            ok_sub = ic.subject in known_owners and ic.part in known_parts_by_owner.get(ic.subject, set())
            ok_tgt = ic.target in known_owners and (ic.target_part is None or ic.target_part in known_parts_by_owner.get(ic.target, set()))
            if not ok_sub or not ok_tgt:
                _mark_incomplete(
                    "no_unintended_overlap", "INTENTIONAL_CONTACT_UNKNOWN",
                    f"Intentional contact references unknown entity/part: {ic.subject}.{ic.part} <-> {ic.target}"
                    f"{'.' + ic.target_part if ic.target_part else ''}.",
                )
            ic_tracking.append({
                "spec": ic,
                "used": False,
                "used_samples": 0,
                "max_measured_m": 0.0,
                "exceeded": False,
            })

        for cr in cr_list:
            ok_sub = cr.subject in known_owners and (cr.part is None or cr.part in known_parts_by_owner.get(cr.subject, set()))
            ok_tgt = cr.target in known_owners and (cr.target_part is None or cr.target_part in known_parts_by_owner.get(cr.target, set()))
            if not ok_sub or not ok_tgt:
                _mark_incomplete(
                    "no_unintended_overlap", "CLEARANCE_RULE_UNKNOWN",
                    f"Clearance rule references unknown entity/part: {cr.subject} <-> {cr.target}.",
                )

        # Auto-add carried crates (`ne_carry`) as support/grip contacts if user didn't supply one already.
        effective_support_specs = list(sc_list)
        verified_supports = {p.name:set() for p in people_states}
        support_metrics: list[dict[str, Any]] = []
        for idx, spec in enumerate(effective_support_specs):
            ok_sub = spec.subject in known_owners and (spec.part is None or spec.part in known_parts_by_owner.get(spec.subject, set()))
            ok_tgt = spec.target in known_owners and (spec.target_part is None or spec.target_part in known_parts_by_owner.get(spec.target, set()))
            if not ok_sub or not ok_tgt:
                _mark_incomplete(
                    "contact_and_support", "MISSING_CONTACT_TARGET",
                    f"Support/contact spec ({spec.kind}) references missing entity/part: {spec.subject} -> {spec.target}.",
                )
            support_metrics.append({
                "index": idx,
                "kind": spec.kind,
                "subject": spec.subject,
                "part": spec.part,
                "target": spec.target,
                "target_part": spec.target_part,
                "samples": 0,
                "unavailable": 0,
                "max_depth_mm": 0.0,
                "max_gap_mm": 0.0,
                "max_slip_mm": 0.0,
                "prev_local_pos": None,
                "prev_frame": None,
            })

        # ── Helper to evaluate all scene entities from an already-updated Depsgraph ──
        promoted = set()
        topology_changes = set()

        invalid_bodies = set()

        def _valid_body(p, mesh, frame):
            if p.name in invalid_bodies:
                return False
            if _connectivity(mesh) == p.connectivity:
                return True
            invalid_bodies.add(p.name)
            p.last_world_verts = None
            p.solids = {}
            for category in incomplete_by_cat:
                _mark_incomplete(category, 'BODY_TOPOLOGY_CHANGE',
                                 f'{p.name} changes its mapped body mesh at frame {frame:g}.',
                                 subject=p.name, frame=frame)
            return False

        instance_keys = [key for key in props_by_key if isinstance(key, tuple)]
        additions = []

        def _prop_sample(pr, ev, world, updated=None):
            """Copy placement and geometry while an instance is live, including at subframes."""
            generated = pr.key in generated_paths
            if (ev.hide_render and not generated) or not _evaluated(ev, instance=pr.obj is None, generated=generated):
                return None
            if ev.type != 'MESH' or ev.data is None:
                _unavailable(pr.name)
                return None
            matrix = np.array(world, dtype=np.float64)
            values = tuple(float(x) for x in matrix.ravel())
            reuse = (updated is not None and use_static_cache and pr.is_static and pr.solid is not None
                     and values == pr.cached_matrix_tuple and pr.name not in updated)
            return matrix, values, None if reuse else _extract_mesh_arrays(ev)

        def _evaluate_entities(
            graph: bpy.types.Depsgraph,
            *,
            update_history: bool,
            frame: float,
        ) -> tuple[dict[tuple[str, str], SolidInstance], dict[tuple[str, str], tuple[float, float, float, float]]]:
            """Populate/refresh evaluated `SolidInstance`s for all people and props from `graph`.

            Returns `(solids_by_id, motion_by_id)` where `motion_by_id[(owner, part)] = (world_move, rel_move, sag, dtheta)`.
            """
            updated_geom = {
                u.id.original.name for u in graph.updates
                if isinstance(u.id, bpy.types.Object) and u.is_updated_geometry
            }
            solids_map: dict[tuple[str, str], SolidInstance] = {}
            motion_map: dict[tuple[str, str], tuple[float, float, float, float]] = {}

            # 1. People
            for p in people_states:
                ev_rig = p.rig.evaluated_get(graph)
                ev_body = p.body.evaluated_get(graph)
                if not _evaluated(ev_rig) or not _evaluated(ev_body):
                    p.last_world_verts = None
                    continue
                me = ev_body.data
                if not _valid_body(p, me, frame):
                    continue
                n_v = len(me.vertices)
                buf = np.empty(n_v * 3, dtype=np.float32)
                me.vertices.foreach_get("co", buf)
                M_b = np.array(ev_body.matrix_world, dtype=np.float64)
                world_verts = world_points(buf.reshape(n_v, 3), M_b)
                det_b = float(np.linalg.det(M_b[:3, :3]))
                if not np.isfinite(world_verts).all() or not np.isfinite(M_b).all():
                    for cat in incomplete_by_cat:
                        _mark_incomplete(
                            cat, "NON_FINITE_GEOMETRY",
                            f"{p.name}: non-finite body geometry at frame {frame:g}.", subject=p.name, frame=frame,
                        )
                    continue

                M_r = ev_rig.matrix_world
                M_r_np = np.array(M_r, dtype=np.float64)
                pbones = ev_rig.pose.bones
                bone_heads: dict[str, np.ndarray] = {}
                bone_mats: dict[str, np.ndarray] = {}
                bone_rots: dict[str, np.ndarray] = {}
                for b in pbones:
                    h_vec = M_r @ b.head
                    bone_heads[b.name] = np.array((h_vec.x, h_vec.y, h_vec.z), dtype=np.float64)
                    bm = M_r_np @ np.array(b.matrix, dtype=np.float64)
                    bone_mats[b.name] = bm
                    col_n = np.linalg.norm(bm[:3, :3], axis=0)
                    bone_rots[b.name] = bm[:3, :3] / np.where(col_n > 1e-12, col_n, 1.0)
                curr_hips = bone_heads.get("hips")
                prev_hips = p.prev_hips_head
                hips_delta = (curr_hips - prev_hips) if (curr_hips is not None and prev_hips is not None) else None
                if update_history:
                    p.prev_solids = p.solids
                    prev_rots = p.prev_bone_rots
                    p.bone_heads = bone_heads
                    p.bone_mats = bone_mats
                    p.prev_bone_rots = bone_rots
                    p.prev_hips_head = curr_hips
                else:
                    prev_rots = p.prev_bone_rots

                new_solids: dict[str, SolidInstance] = {}
                for pname, topo in p.part_topos.items():
                    rbone = _part_bone_for_rotation(pname, bone_rots)
                    s_inst = SolidInstance(
                        name=f"{p.name}.{pname}",
                        owner=p.name,
                        part=pname,
                        topology=topo,
                        world_verts=world_verts,
                        det_sign=-1 if det_b < 0.0 else 1,
                        is_static=False,
                        half_thickness=_part_half_thickness(pname, p.scale),
                        scene_origin=scene_origin,
                        matrix_world=bone_mats.get(rbone, M_b),
                    )
                    new_solids[pname] = s_inst
                    solids_map[(p.name, pname)] = s_inst

                    prev_s = p.prev_solids.get(pname)
                    if prev_s is not None and not prev_s.has_non_finite and not s_inst.has_non_finite:
                        dtheta = rotation_angle_rad(prev_rots.get(rbone), bone_rots.get(rbone)) if rbone else 0.0
                        pivot = bone_heads.get(rbone) if rbone else None
                        p_prev = prev_s.P[:prev_s.topology.base_nv]
                        p_curr = s_inst.P[:s_inst.topology.base_nv]
                        mv, sag = curved_motion_sagitta(p_prev, p_curr, dtheta, pivot=pivot)
                        if hips_delta is not None:
                            rel_mv = float(np.linalg.norm((p_curr - hips_delta) - p_prev, axis=1).max(initial=0.0))
                        else:
                            rel_mv = mv
                    else:
                        mv, rel_mv, sag, dtheta = 0.0, 0.0, 0.0, 0.0
                    motion_map[(p.name, pname)] = (mv, rel_mv, sag, dtheta)

                if update_history:
                    p.solids = new_solids
                    # Extract all joint head/tail arrays immediately before any subframe eval invalidates depsgraph!
                    j_pts = np.empty((len(p.tracked_bones) * 2, 3), dtype=np.float64)
                    for bi, bn in enumerate(p.tracked_bones):
                        h = M_r @ pbones[bn].head
                        t = M_r @ pbones[bn].tail
                        j_pts[2 * bi] = (h.x, h.y, h.z)
                        j_pts[2 * bi + 1] = (t.x, t.y, t.z)
                    p.last_world_verts = world_verts
                    p.last_bone_rots = bone_rots
                    p.last_joint_pts = j_pts

            # 2. Props & Environment
            # A depsgraph iterator may release inst.object as soon as it advances.
            # Use the evaluated instance mesh, which can differ from its source.
            active = {key for key in instance_keys if _instance_active(key, graph)}
            snapshots = {}
            discover = watch_generated or bool(pending_paths)
            if active or discover:
                owners = _Instancers() if discover else None
                for inst in _instance_rows(graph, owners):
                    if inst.parent and inst.parent.hide_render:
                        continue
                    ikey = _instance_id(inst)
                    if discover and ikey not in props_by_key:
                        prop = _discover_instance(inst, ikey, owners, late=True)
                        if prop is None:
                            continue
                        additions.append(prop)
                        instance_keys.append(ikey)
                        if _instance_active(ikey, graph):
                            active.add(ikey)
                    if ikey in active:
                        snapshots[ikey] = _prop_sample(props_by_key[ikey], inst.object, inst.matrix_world, updated_geom)

            # An absent placement is safe only while excluded from render.
            # Newly present copies were registered and sampled above.
            for path in pending_paths:
                if not any(node.evaluated_get(graph).hide_render for node in path):
                    _unavailable(path[-1].name)

            for key, pr in props_by_key.items():
                if isinstance(key, tuple):
                    if key in active and key not in snapshots and key not in generated_paths and (key[1], key[0]) in placements:
                        _unavailable(pr.name)
                    sample = snapshots.pop(key, None)
                else:
                    ev_obj = pr.obj.evaluated_get(graph)
                    sample = _prop_sample(pr, ev_obj, ev_obj.matrix_world, updated_geom)

                if sample is None:
                    if update_history:
                        pr.prev_solid = pr.solid = None
                        pr.jump_detector = None
                    continue
                M_w, mat_tuple, mesh = sample
                if not np.isfinite(M_w).all() or mesh is not None and not np.isfinite(mesh[0]).all():
                    _mark_incomplete(
                        "no_unintended_overlap", "NON_FINITE_GEOMETRY",
                        f"{pr.name}: non-finite geometry at frame {frame:g}.", subject=pr.name, frame=frame,
                    )
                    continue

                # Promote static surfaces when their placement or geometry changes.
                if use_static_cache and pr.is_static and pr.solid is not None:
                    if mesh is None:
                        solids_map[(pr.owner_id, pr.name)] = pr.solid
                        motion_map[(pr.owner_id, pr.name)] = (0.0, 0.0, 0.0, 0.0)
                        if update_history:
                            pr.prev_solid = pr.solid
                            pr.move = pr.sag = pr.dtheta = 0.0
                        continue
                    # Unexpected motion/deformation on an object thought static -> promote!
                    pr.is_static = False
                    promoted.add(pr.owner_id)

                verts_l, tris_l = mesh
                if len(verts_l) == 0 or len(tris_l) == 0:
                    _mark_incomplete(
                        "no_unintended_overlap", "EMPTY_MESH",
                        f"{pr.name}: evaluated to 0 faces at frame {frame:g}.", subject=pr.name, frame=frame,
                    )
                    continue

                if pr.is_static and use_static_cache:
                    if cache is not None:
                        dig = mesh_digest(verts_l, tris_l)
                        s_inst = cache.get_static_solid(
                            key, pr.name, dig, M_w, verts_l, tris_l, scene_origin, close_rims=True,
                        )
                        pr.topology = s_inst.topology
                    else:
                        if pr.topology is None:
                            pr.topology = SolidTopology.build(
                                verts_l, tris_l, close_rims=True, max_samples=MAX_STATIC_PRE_SAMPLES,
                            )
                        w_verts = world_points(verts_l, M_w)
                        det = float(np.linalg.det(M_w[:3, :3]))
                        s_inst = SolidInstance(
                            name=pr.name, owner=pr.name, part=pr.name,
                            topology=pr.topology, world_verts=w_verts,
                            det_sign=-1 if det < 0.0 else 1, is_static=True,
                            scene_origin=scene_origin, matrix_world=M_w,
                        )
                    pr.solid = s_inst
                    pr.prev_solid = s_inst
                    pr.cached_matrix_tuple = mat_tuple
                    solids_map[(pr.owner_id, pr.name)] = s_inst
                    motion_map[(pr.owner_id, pr.name)] = (0.0, 0.0, 0.0, 0.0)
                else:
                    # Match face connectivity as well as counts. Topology changes invalidate temporal bounds.
                    topo_key = (len(verts_l),len(tris_l),hash(tris_l.tobytes()))
                    if pr.topology_key is not None and topo_key != pr.topology_key:
                        topology_changes.add(pr.owner_id)
                        pr.prev_solid = pr.solid = None
                        pr.jump_detector = None
                        _mark_incomplete('continuity','TOPOLOGY_CHANGE',
                                         f'{pr.name} changes topology at frame {frame:g}. Check the transition.',
                                         subject=pr.name,frame=frame)
                    if not use_static_cache or pr.topology is None or topo_key != pr.topology_key:
                        pr.topology = SolidTopology.build(
                            verts_l, tris_l, close_rims=True, max_samples=MAX_DYNAMIC_PRE_SAMPLES,
                        )
                    pr.topology_key = topo_key
                    w_verts = world_points(verts_l, M_w)
                    det = float(np.linalg.det(M_w[:3, :3]))
                    s_inst = SolidInstance(
                        name=pr.name, owner=pr.name, part=pr.name,
                        topology=pr.topology, world_verts=w_verts,
                        det_sign=-1 if det < 0.0 else 1, is_static=pr.is_static and use_static_cache,
                        scene_origin=scene_origin, matrix_world=M_w,
                    )
                    prev_s = pr.solid if update_history else pr.prev_solid
                    if prev_s is not None and not prev_s.has_non_finite and not s_inst.has_non_finite:
                        dtheta = rotation_angle_rad(prev_s.rot3, s_inst.rot3)
                        mv, sag = curved_motion_sagitta(
                            prev_s.P[:prev_s.topology.base_nv],
                            s_inst.P[:s_inst.topology.base_nv],
                            dtheta,
                            pivot=M_w[:3, 3],
                        )
                    else:
                        mv, sag, dtheta = 0.0, 0.0, 0.0
                    solids_map[(pr.owner_id, pr.name)] = s_inst
                    motion_map[(pr.owner_id, pr.name)] = (mv, mv, sag, dtheta)
                    if update_history:
                        pr.prev_solid = pr.solid
                        pr.solid = s_inst
                        pr.cached_matrix_tuple = mat_tuple
                        pr.move, pr.sag, pr.dtheta = mv, sag, dtheta
                        if not pr.is_static and pr.jump_detector is None:
                            n_track = s_inst.topology.base_nv if s_inst.topology.base_nv <= 128 else 9
                            pr.jump_detector = _SlidingJumpDetector(
                                pr.name, "PROP_JUMP", [pr.name] * n_track,
                                jump_min_m=c_cfg.jump_min_m, jump_ratio=c_cfg.jump_ratio, window=c_cfg.jump_window,
                            )
            return solids_map, motion_map

        # Perform initial extraction at first_frame so static shapes & pair list exist immediately.
        solids0, _ = _evaluate_entities(graph0, update_history=True, frame=first_frame)

        # Use the floor geometry already evaluated for overlap. Cache only
        # the current tree so moving floors do not accumulate a tree per frame.
        ground_names = set()
        ground_parts = []
        requested_floors = set()
        has_floor = f_cfg.ground is not None
        if not callable(f_cfg.ground):
            if f_cfg.ground is not None:
                refs = [f_cfg.ground] if isinstance(f_cfg.ground, (str, bpy.types.Object)) else f_cfg.ground
                for ref in refs:
                    nm = ref if isinstance(ref, str) else ref.name
                    requested_floors.add(nm)
                    candidates = props_by_name.get(nm, ())
                    if not candidates:
                        _mark_incomplete("contact_and_support", "MISSING_GROUND_OBJECT",
                                         f"Specified ground object '{nm}' not found.")
                    ground_parts.extend(candidates)
            else:
                ground_parts = [pr for pr in props_by_key.values() if pr.is_ground_candidate]
                # A hidden or unevaluated floor must not turn into an implicit stage.
                has_floor = instanced_floor or bool(ground_parts) or any(
                    obj.type == "MESH" and _in_scope(obj) and _ground_candidate(obj)
                    for obj in scene.objects
                )
        ground_keys = tuple(dict.fromkeys((pr.owner_id, pr.name) for pr in ground_parts))
        cached_ground, cached_tree = (), None
        down_v = Vector((0., 0., -1.))

        def _ground_at(solids):
            nonlocal cached_ground, cached_tree
            current = tuple(s for k in ground_keys
                            if (s := solids.get(k)) is not None and not s.has_non_finite)
            if len(current) == len(cached_ground) and all(a is b for a, b in zip(current, cached_ground)):
                return cached_tree
            cached_ground = current
            if not current:
                cached_tree = None
            elif len(current) == 1:
                cached_tree = current[0].ensure_bvh(stats)
            else:
                all_v, all_f, offset = [], [], 0
                for solid in current:
                    all_v.append(solid.P[:solid.topology.base_nv] - scene_origin)
                    all_f.append(solid.topology.faces[:solid.topology.real_face_count] + offset)
                    offset += solid.topology.base_nv
                cached_tree = BVHTree.FromPolygons(
                    np.concatenate(all_v, axis=0).tolist(), np.concatenate(all_f, axis=0).tolist(),
                    all_triangles=True,
                )
                stats['static_bvh_builds' if all(pr.is_static for pr in ground_parts) else 'dynamic_bvh_builds'] += 1
            return cached_tree

        def _floor_heights(p, feet, tree):
            if not has_floor:
                marker = getattr(p.rig, "ne_start", None)
                return np.full((2, 3), float(marker.matrix_world.translation.z) if marker else 0.)
            heights = np.full((2, 3), -np.inf)
            if callable(f_cfg.ground):
                for (side, point), foot in zip(np.ndindex(2, 3), feet.reshape(-1, 3)):
                    x, y, z = map(float, foot)
                    try:
                        value = f_cfg.ground(x, -y, z)
                    except TypeError:
                        value = f_cfg.ground(x, -y)
                    if value is not None and math.isfinite(value):
                        heights[side, point] = value
            elif tree is not None:
                for i, pt in enumerate((feet - scene_origin).reshape(-1, 3)):
                    hit = tree.ray_cast(Vector((pt[0], pt[1], pt[2] + .35)), down_v, 1.50)
                    if hit[0] is not None:
                        heights.flat[i] = float(hit[0].z) + scene_origin[2]
            return heights

        # ── Build Pair Registry (self, person-person, person-prop, dynamic prop-prop) ──
        pair_records: list[_PairRecord] = []
        pair_seen: set[tuple[str, str, str, str]] = set()

        def _register_pair(
            oa: str, pa: str, ob: str, pb: str,
            kind: str, base_limit_m: float,
            ex_spec: tuple[str, str, float] | None = None,
            both: bool = True,
        ) -> None:
            k1 = (oa, pa, ob, pb)
            k2 = (ob, pb, oa, pa)
            if (oa, pa) == (ob, pb) or k1 in pair_seen or k2 in pair_seen:
                return
            pair_seen.add(k1)
            pair_records.append(_PairRecord(k1, kind, base_limit_m, ex_spec, both))

        # 1. Self-overlap pairs per person
        for p in people_states:
            for pa, pb, lim, ex, both in p.self_rules:
                ex_spec = (p.name, ex[0], ex[1]) if ex is not None else None
                _register_pair(p.name, pa, p.name, pb, "self", lim, ex_spec, both)

        # 2. Count every person pair, but allocate its part records only while nearby.
        self_end = len(pair_records)
        actors = list(people_by_name.values())
        actor_count = sum(len(a.part_topos) * len(b.part_topos) for a, b in combinations(actors, 2))
        pad = 2e-4 + max((r.min_clearance_m for r in cr_list), default=0.)
        nearby = {}
        stats["actor_pairs_culled"] = 0

        def _pairs(boxes):
            nonlocal nearby
            yield from islice(pair_records, self_end)
            bounds, active = {}, {}
            if boxes and len(actors) > 1:
                for p in actors:
                    parts = [boxes[p.name, k] for k in p.part_topos if (p.name, k) in boxes]
                    if parts and len(parts) == len(p.part_topos):
                        low, high = zip(*parts)
                        box = np.min(low, axis=0), np.max(high, axis=0)
                        if np.isfinite(box).all():
                            bounds[p.name] = box
            for a, b in combinations(actors, 2):
                if (a.name in bounds and b.name in bounds
                        and not boxes_meet(*bounds[a.name], *bounds[b.name], pad=pad)):
                    stats["actor_pairs_culled"] += 1
                    continue
                key = a.name, b.name
                if key not in nearby:
                    lim = max(overlap_limit_m, BODY_LIMITS_M["other_person"] * max(a.scale, b.scale))
                    nearby[key] = [_PairRecord((a.name, x, b.name, y), "person_person", lim, None, True)
                                   for x in a.part_topos for y in b.part_topos]
                active[key] = nearby[key]
                yield from active[key]
            nearby = active
            yield from islice(pair_records, self_end, None)

        # 3. Person-vs-prop/environment pairs
        prop_list = list(props_by_key.values())

        def _person_prop_pairs(props):
            for p in people_states:
                for pa in p.part_topos:
                    base_a = _canonical_part_base(pa)
                    for pr in props:
                        lim = overlap_limit_m
                        if pr.is_seat and base_a in ("hips", "pelvis", "hip", "thigh", "trouser", "garment"):
                            lim = (BODY_LIMITS_M["seat_cushion"] if pr.is_cushion else BODY_LIMITS_M["seat_hard"]) * p.scale
                        _register_pair(p.name, pa, pr.owner_id, pr.name, "person_prop", lim)

        _person_prop_pairs(prop_list)

        # Include the stationary environment even when a character is present.
        # A one-dimensional sweep rejects separated static pairs up front. Any
        # later promotion re-registers that prop against the entire environment.
        fixed = [pr for pr in prop_list if pr.is_static and pr.solid is not None]
        moving_props = [pr for pr in prop_list if not pr.is_static or pr.solid is None]
        named_pairs = {frozenset((r.subject,r.target)) for r in (*cr_list,*ic_list)}
        named_pairs.update(frozenset((s.subject,s.target)) for s in sc_list)
        for i, pr1 in enumerate(moving_props):
            for pr2 in (*fixed, *moving_props[i+1:]):
                _register_pair(pr1.owner_id, pr1.name, pr2.owner_id, pr2.name, "prop_prop", overlap_limit_m)
        for names in named_pairs:
            if len(names) != 2:
                continue
            left,right = sorted(names)
            for pr1 in props_by_name.get(left, ()):
                for pr2 in props_by_name.get(right, ()):
                    _register_pair(pr1.owner_id, pr1.name, pr2.owner_id, pr2.name, "prop_prop", overlap_limit_m)
        coverage['static_pairs'] = 'all' if check_static_pairs is not False else 'named contacts'
        if check_static_pairs is False and len(fixed)>1:
            _mark_incomplete('no_unintended_overlap', 'STATIC_PAIRS_OMITTED',
                             'Static environment pairs have not all been checked.')
        else:
            active = []
            for pr2 in sorted(fixed, key=lambda item: item.solid.aabb_min[0]):
                b = pr2.solid
                if enable_broad_phase:
                    active = [p for p in active if p.solid.aabb_max[0]+1e-5 >= b.aabb_min[0]]
                for pr1 in active:
                    a = pr1.solid
                    if enable_broad_phase and not boxes_meet(a.aabb_min,a.aabb_max,b.aabb_min,b.aabb_max,pad=1e-5):
                        continue
                    _register_pair(pr1.owner_id, pr1.name, pr2.owner_id, pr2.name, "prop_prop", overlap_limit_m)
                active.append(pr2)
        coverage['static_pair_count'] = len(fixed)*(len(fixed)-1)//2

        # Lookup helpers for intentional contacts and clearance rules on a pair at a given frame.
        def _active_intentional(oa: str, pa: str, ob: str, pb: str, frame: float) -> list[dict[str, Any]]:
            na, nb = oa.partition("#")[0], ob.partition("#")[0]
            return [
                tr for tr in ic_tracking
                if tr["spec"].active_at(frame) and tr["spec"].matches_pair(na, pa, nb, pb)
            ]

        def _active_clearance(oa: str, pa: str, ob: str, pb: str, frame: float) -> float:
            na, nb = oa.partition("#")[0], ob.partition("#")[0]
            req = 0.0
            for cr in cr_list:
                if cr.active_at(frame) and cr.matches_pair(na, pa, nb, pb):
                    req = max(req, cr.min_clearance_m)
            return req

        # Overlap reporting helper
        max_pen_mm = 0.0
        min_clear_mm = math.inf

        def _record_overlap_outcome(
            pr_rec: _PairRecord,
            frame: float,
            meas: OverlapMeasurement,
            *,
            between_frames: bool = False,
            loop_seam: bool = False,
        ) -> tuple[float, float, bool]:
            """Apply intentional contact / clearance rules and record finding if violating.

            Returns `(effective_limit_m, required_clearance_m, violated)`.
            """
            nonlocal max_pen_mm, min_clear_mm
            oa, pa, ob, pb = pr_rec.key
            ics = _active_intentional(oa, pa, ob, pb, frame)
            eff_lim = pr_rec.base_limit_m
            req_clr = _active_clearance(oa, pa, ob, pb, frame)
            if ics:
                eff_lim = max(eff_lim, *(tr["spec"].depth_limit_m for tr in ics))
                # Intentional contact may override clearance down to its own `clearance_m`.
                req_clr = min(req_clr, *(tr["spec"].clearance_m for tr in ics)) if req_clr > 0.0 else 0.0

            violated = False
            if meas.depth_m > 0.0:
                d_mm = meas.depth_m * 1000.0
                if d_mm > max_pen_mm and not (ics and meas.depth_m <= eff_lim):
                    max_pen_mm = d_mm
                if ics:
                    for tr in ics:
                        if meas.depth_m > tr["max_measured_m"]:
                            tr["max_measured_m"] = meas.depth_m
                        if meas.depth_m <= tr["spec"].depth_limit_m:
                            tr["used"] = True
                            tr["used_samples"] += 1
                        else:
                            tr["exceeded"] = True
                if meas.depth_m > eff_lim:
                    violated = True
                    code = {
                        "self": "BODY_THROUGH_SELF",
                        "person_person": "BODY_THROUGH_OTHER",
                        "person_prop": "BODY_THROUGH_THING",
                        "prop_prop": "PROP_OVERLAP",
                    }[pr_rec.kind]
                    if meas.enclosed:
                        code = "ENCLOSED_OVERLAP"
                    elif between_frames:
                        code = "BETWEEN_FRAME_CROSSING"
                    parts = [pa, pb] if oa == ob else ([pa, f"{ob}.{pb}"] if ob != pb else [pa, ob])
                    details: dict[str, Any] = {
                        "enclosed": meas.enclosed,
                        "through_pierce": meas.through_pierce,
                        "between_frames": between_frames,
                        "loop_seam": loop_seam,
                        "fine_used": meas.fine_used,
                    }
                    if meas.way_out is not None:
                        details["way_out_m"] = [round(float(x), 5) for x in meas.way_out]
                    if meas.point is not None:
                        details["point_m"] = [round(float(x), 5) for x in meas.point]
                    if ics:
                        details["intentional_contact_exceeded"] = True
                    acc.add(
                        category="no_unintended_overlap",
                        code=code,
                        subject=oa,
                        parts=parts,
                        frame=frame,
                        measured=meas.depth_m,
                        limit=eff_lim,
                        unit="m",
                        details=details,
                        message_fn=lambda m, l, a, b, w, sub=oa, ps=parts, enc=meas.enclosed, btw=between_frames: (
                            f"{sub}: {ps[0]} {'is enclosed in' if enc else 'crosses' if btw else 'penetrates'} {ps[1]} "
                            f"by {m*1000:.2f} mm (limit {l*1000:.2f} mm) across {_fmt_span(a, b, w)}"
                        ),
                    )
            if req_clr > 0.0 and meas.clearance_m < req_clr and not violated:
                violated = True
                c_mm = meas.clearance_m * 1000.0
                if c_mm < min_clear_mm:
                    min_clear_mm = c_mm
                parts = [pa, pb] if oa == ob else ([pa, f"{ob}.{pb}"] if ob != pb else [pa, ob])
                acc.add(
                    category="no_unintended_overlap",
                    code="CLEARANCE_LOST",
                    subject=oa,
                    parts=parts,
                    frame=frame,
                    measured=meas.clearance_m,
                    limit=req_clr,
                    unit="m",
                    lower_is_worse=True,
                    details={"shortfall_mm": round((req_clr - meas.clearance_m) * 1000.0, 3), "between_frames": between_frames},
                    message_fn=lambda m, l, a, b, w, sub=oa, ps=parts: (
                        f"{sub}: clearance between {ps[0]} and {ps[1]} dropped to {m*1000:.2f} mm "
                        f"(required {l*1000:.2f} mm) across {_fmt_span(a, b, w)}"
                    ),
                )
            elif req_clr > 0.0 and math.isfinite(meas.clearance_m):
                min_clear_mm = min(min_clear_mm, meas.clearance_m * 1000.0)
            return eff_lim, req_clr, violated

        # Adaptive true-subframe bisection for fast / thin / curved near-contact pairs.
        # Evaluates ONLY the 1-2 entities involved in the pair at `t_mid` (never rebuilds unrelated parts).
        subdiv_cache: dict[tuple[float, str, str], tuple[SolidInstance | None, dict[str, np.ndarray]]] = {}
        pose_cache = {}
        props_by_owner_id: dict[str, _PropState] = {pr.owner_id: pr for pr in prop_list}

        def _eval_single_part_at(t_mid: float, owner: str, part: str) -> tuple[SolidInstance | None, dict[str, np.ndarray]]:
            key_t = round(float(t_mid), 6)
            ckey = (key_t, owner, part)
            cached = subdiv_cache.get(ckey)
            if cached is not None:
                return cached
            # Reuse cached static props without touching depsgraph!
            pr = props_by_owner_id.get(owner)
            if pr is not None and pr.is_static and pr.solid is not None:
                subdiv_cache[ckey] = (pr.solid, {})
                return pr.solid, {}

            if owner in people_by_name:
                p = people_by_name[owner]
                if (key_t, owner) not in pose_cache:
                    g_mid = _set_and_depsgraph(key_t, is_subdiv=True)
                    ev_r = p.rig.evaluated_get(g_mid)
                    ev_b = p.body.evaluated_get(g_mid)
                    if not _evaluated(ev_r) or not _evaluated(ev_b):
                        return None, {}
                    me = ev_b.data
                    if not _valid_body(p, me, key_t):
                        return None, {}
                    buf = np.empty(len(me.vertices) * 3, dtype=np.float32)
                    me.vertices.foreach_get("co", buf)
                    M_b = np.array(ev_b.matrix_world, dtype=np.float64)
                    w_verts = world_points(buf.reshape(-1, 3), M_b)
                    det_b = float(np.linalg.det(M_b[:3, :3]))
                    M_r = ev_r.matrix_world
                    heads = {b.name: np.array(M_r @ b.head, dtype=np.float64) for b in ev_r.pose.bones}
                    mats = {b.name: np.array(M_r @ b.matrix, dtype=np.float64) for b in ev_r.pose.bones}
                    pose_cache[key_t, owner] = (w_verts, det_b, M_b, heads, mats)
                w_verts, det_b, M_b, heads, mats = pose_cache[key_t, owner]
                topo = p.part_topos.get(part)
                s_inst = (
                    SolidInstance(
                        name=f"{owner}.{part}", owner=owner, part=part, topology=topo,
                        world_verts=w_verts, det_sign=-1 if det_b < 0.0 else 1, is_static=False,
                        half_thickness=_part_half_thickness(part, p.scale),
                        scene_origin=scene_origin, matrix_world=mats.get(_part_bone_for_rotation(part, mats), M_b),
                    )
                    if topo is not None else None
                )
                subdiv_cache[ckey] = (s_inst, heads)
                return s_inst, heads

            if pr is not None:
                g_mid = _set_and_depsgraph(key_t, is_subdiv=True)
                if isinstance(pr.key, tuple):
                    if not _instance_active(pr.key, g_mid):
                        return None, {}
                    for inst in _instance_rows(g_mid):
                        if not (inst.parent and inst.parent.hide_render) and _instance_id(inst) == pr.key:
                            sample = _prop_sample(pr, inst.object, inst.matrix_world)
                            break
                    else:
                        if pr.key not in generated_paths and (pr.key[1], pr.key[0]) in placements:
                            _unavailable(pr.name)
                        sample = None
                else:
                    ev_o = pr.obj.evaluated_get(g_mid)
                    sample = _prop_sample(pr, ev_o, ev_o.matrix_world)
                if sample is None:
                    subdiv_cache[ckey] = (None, {})
                    return None, {}
                M_w, _, (verts_l, tris_l) = sample
                topo_key = (len(verts_l), len(tris_l), hash(tris_l.tobytes()))
                if not len(verts_l) or not len(tris_l) or not np.isfinite(verts_l).all() or not np.isfinite(M_w).all():
                    _mark_incomplete('no_unintended_overlap', 'INVALID_SUBFRAME_GEOMETRY',
                                     f'{owner} has no usable geometry at {key_t:g}.', subject=owner)
                    subdiv_cache[ckey] = (None, {})
                    return None, {}
                if pr.topology_key != topo_key:
                    if pr.topology_key is not None:
                        _mark_incomplete('no_unintended_overlap', 'TOPOLOGY_CHANGE',
                                         f'{owner} changes topology at {key_t:g}.', subject=owner)
                    topo = SolidTopology.build(verts_l, tris_l, close_rims=True)
                else:
                    topo = pr.topology
                w_verts = world_points(verts_l, M_w)
                det = float(np.linalg.det(M_w[:3, :3]))
                s_inst = SolidInstance(
                    name=pr.name, owner=pr.name, part=pr.name, topology=topo,
                    world_verts=w_verts, det_sign=-1 if det < 0.0 else 1, is_static=False,
                    scene_origin=scene_origin, matrix_world=M_w,
                )
                subdiv_cache[ckey] = (s_inst, {})
                return s_inst, {}
            return None, {}

        def _panel_event(rec, t_a, a0, b0, t_b, a1, b1, wrapping=False):
            oa, pa, ob, pb = rec.key
            if rec.opening_contact and not wrapping:
                # A shot that begins at contact has no previous side. Its
                # first departure establishes the side for future crossings.
                return False
            def at_time(t):
                return _eval_single_part_at(t,oa,pa)[0], _eval_single_part_at(t,ob,pb)[0]
            hit, rec.touch, uncertain = plate_crossing(
                a0,a1,b0,b1,t_a,t_b,rec.touch,None if wrapping else at_time)
            if uncertain:
                _mark_incomplete('no_unintended_overlap','UNRESOLVED_INTERVAL',
                                 f'Inspect panel motion of {oa} and {ob} near frame {t_a:g}.',subject=oa)
            if hit is None:
                return False
            impact,direction = hit
            if rec.exchange and float(rec.exchange[1] @ direction)<0:
                # The excursion returned before the contact tolerance was exceeded.
                rec.exchange = None
                return True
            is_wrap = wrapping or impact>f_end
            rules = _active_intentional(*rec.key, f_start if is_wrap else impact)
            rec.exchange = (impact,direction,rules,is_wrap)
            return True

        def _confirm_exchange(rec, a, b, frame):
            if rec.exchange is None:
                return False
            impact,direction,rules,is_wrap=rec.exchange
            separation = plate_distance(a,b,direction)
            if separation < -1e-7:
                rec.exchange = None
                return False
            active = [r for r in rules if r['spec'].active_at(frame)]
            tolerance=max([rec.base_limit_m,*(r['spec'].depth_limit_m for r in active)])
            if separation<=tolerance+1e-7:
                for rule in active:
                    if separation<=rule['spec'].depth_limit_m:
                        rule['used']=True
                        rule['used_samples']+=1
                        rule['max_measured_m']=max(rule['max_measured_m'],separation)
                return False
            oa,pa,ob,pb=rec.key
            for rule in active:
                rule['exceeded']=True
            acc.add(category='no_unintended_overlap', code='SURFACE_CROSSING',
                    subject=oa, parts=[pa,pb], frame=min(impact,f_end), measured=separation, limit=tolerance, unit='m',
                    details={'between_frames': True, 'loop_seam': is_wrap, 'impact':impact},
                    message_fn=lambda m,l,a,b,w: f'{oa} and {ob} pass through each other at frame {w:g}.')
            rec.exchange = None
            return True

        def _bisect_interval(
            pr_rec: _PairRecord,
            t_a: float, sa_a: SolidInstance, sb_a: SolidInstance,
            t_b: float, sa_b: SolidInstance, sb_b: SolidInstance,
            *,
            depth: int,
            loop_seam: bool = False,
        ) -> bool:
            """Recursively subdivide `[t_a, t_b]` via true Blender subframe evaluation.

            Returns True if a violation was found in this sub-interval.
            """
            oa, pa, ob, pb = pr_rec.key
            t_mid = 0.5 * (t_a + t_b)
            if any(s0.topology.base_nv != s1.topology.base_nv or
                   (s0.topology is not s1.topology and not np.array_equal(s0.topology.faces, s1.topology.faces))
                   for s0, s1 in ((sa_a,sa_b),(sb_a,sb_b))):
                _mark_incomplete('no_unintended_overlap', 'TOPOLOGY_CHANGE',
                                 f'Cannot sweep changing topology for {oa} and {ob}.', subject=oa)
                return False
            dth_a = rotation_angle_rad(sa_a.rot3, sa_b.rot3)
            dth_b = rotation_angle_rad(sb_a.rot3, sb_b.rot3)
            piv_a = sa_a.matrix_world[:3, 3] if sa_a.matrix_world is not None else None
            piv_b = sb_a.matrix_world[:3, 3] if sb_a.matrix_world is not None else None
            mv_a, sag_a = curved_motion_sagitta(
                sa_a.P[:sa_a.topology.base_nv], sa_b.P[:sa_b.topology.base_nv], dth_a, pivot=piv_a,
            ) if not sa_a.is_static else (0.0, 0.0)
            mv_b, sag_b = curved_motion_sagitta(
                sb_a.P[:sb_a.topology.base_nv], sb_b.P[:sb_b.topology.base_nv], dth_b, pivot=piv_b,
            ) if not sb_a.is_static else (0.0, 0.0)

            req_clr = max(_active_clearance(oa, pa, ob, pb, t_a), _active_clearance(oa, pa, ob, pb, t_b))
            pad = sag_a + sag_b + req_clr + 2e-4
            sw_lo_a = np.minimum(sa_a.aabb_min, sa_b.aabb_min)
            sw_hi_a = np.maximum(sa_a.aabb_max, sa_b.aabb_max)
            sw_lo_b = np.minimum(sb_a.aabb_min, sb_b.aabb_min)
            sw_hi_b = np.maximum(sb_a.aabb_max, sb_b.aabb_max)
            if not boxes_meet(sw_lo_a, sw_hi_a, sw_lo_b, sw_hi_b, pad=pad):
                return False

            thin_pair = (
                sa_a.topology.is_thin_sheet or sb_a.topology.is_thin_sheet
                or min(sa_a.min_box_dim(), sb_a.min_box_dim()) < 0.010
            )
            if (pr_rec.kind=='prop_prop' and depth==0 and mv_a+mv_b>1e-8 and
                    sa_a.panel_candidate and sb_a.panel_candidate):
                if _panel_event(pr_rec,t_a,sa_a,sb_a,t_b,sa_b,sb_b,loop_seam):
                    return _confirm_exchange(pr_rec,sa_b,sb_b,f_start if loop_seam else t_b)
            min_step_floor = 0.001 if thin_pair else 0.004
            step_limit = max(min_step_floor, 0.5 * min(sa_a.half_thickness, sb_a.half_thickness))
            # For same-person self pairs, use relative displacement between part centroids + local delta.
            if pr_rec.kind == "self":
                ca0, ca1 = sa_a.P[:sa_a.topology.base_nv].mean(axis=0), sa_b.P[:sa_b.topology.base_nv].mean(axis=0)
                cb0, cb1 = sb_a.P[:sb_a.topology.base_nv].mean(axis=0), sb_b.P[:sb_b.topology.base_nv].mean(axis=0)
                common = 0.5 * ((ca1 - ca0) + (cb1 - cb0))
                mv_a = float(np.linalg.norm((sa_b.P[:sa_b.topology.base_nv] - common) - sa_a.P[:sa_a.topology.base_nv], axis=1).max(initial=0.0))
                mv_b = float(np.linalg.norm((sb_b.P[:sb_b.topology.base_nv] - common) - sb_a.P[:sb_a.topology.base_nv], axis=1).max(initial=0.0))
            total_move = mv_a + sag_a + mv_b + sag_b
            ex_cur = _resolve_exclusions(pr_rec.exclusion_spec, people_by_name)
            curved_risk = max(dth_a, dth_b) > math.radians(10.0) and (sag_a + sag_b) > 0.0015
            ray_cross = (
                swept_segment_crossing(sa_a, sa_b, sb_a, sb_b, exclusions=ex_cur, counter=stats)
                if (total_move > step_limit or thin_pair) else False
            )
            if total_move <= step_limit and not curved_risk and not ray_cross:
                return False

            if depth >= max_subdiv_depth:
                if ray_cross or total_move > step_limit or curved_risk:
                    _mark_incomplete(
                        "no_unintended_overlap",
                        "UNRESOLVED_INTERVAL",
                        f"Could not resolve fast motion interval frames {t_a:g}-{t_b:g} for {oa}.{pa} vs {ob}.{pb} "
                        f"(displacement {total_move*1000:.1f} mm after {max_subdiv_depth} subdivisions).",
                        subject=oa,
                        parts=[pa, pb],
                        start_frame=t_a,
                        end_frame=t_b,
                    )
                return False

            stats["swept_subdivisions"] += 1
            if loop_seam:
                def _interp_solid(s0: SolidInstance, s1: SolidInstance) -> SolidInstance:
                    if s0.is_static:
                        return s0
                    nv = s0.topology.base_nv
                    p0, p1 = s0.P[:nv], s1.P[:nv]
                    mid = None
                    if s0.rot3 is not None and s1.rot3 is not None:
                        # Blend local deformation separately from the shortest
                        # rotation. A world-space mean collapses a turning arm.
                        q0 = Matrix(s0.rot3.tolist()).to_quaternion()
                        q1 = Matrix(s1.rot3.tolist()).to_quaternion()
                        mid = np.eye(4)
                        mid[:3,:3] = np.array(q0.slerp(q1, 0.5).to_matrix())
                        a, b = s0.matrix_world[:3,3], s1.matrix_world[:3,3]
                        mid[:3,3] = 0.5 * (a+b)
                        rel = 0.5 * (project_points(p0-a, s0.rot3) + project_points(p1-b, s1.rot3))
                        p_mid = world_points(rel, mid)
                    else:
                        p_mid = 0.5 * (p0+p1)
                    full = np.zeros((int(s0.topology.source_vidx.max()) + 1, 3), dtype=np.float64)
                    full[s0.topology.source_vidx] = p_mid
                    return SolidInstance(
                        name=s0.name, owner=s0.owner, part=s0.part, topology=s0.topology,
                        world_verts=full, det_sign=s0.det_sign, is_static=False,
                        half_thickness=s0.half_thickness, scene_origin=s0.scene_origin, matrix_world=mid,
                    )
                sa_m = _interp_solid(sa_a, sa_b)
                sb_m = _interp_solid(sb_a, sb_b)
                ex_mid = ex_cur
            else:
                sa_m, heads_a = _eval_single_part_at(t_mid, oa, pa)
                sb_m, heads_b = _eval_single_part_at(t_mid, ob, pb)
                if sa_m is None or sb_m is None:
                    return False
                if pr_rec.exclusion_spec is not None:
                    en, eb, er = pr_rec.exclusion_spec
                    h = heads_a.get(eb) if en == oa else heads_b.get(eb)
                    ex_mid = ((h, er),) if h is not None else ()
                else:
                    ex_mid = ()

            ics_m = _active_intentional(oa, pa, ob, pb, t_mid)
            eff_lim_m = max(pr_rec.base_limit_m, *(tr["spec"].depth_limit_m for tr in ics_m)) if ics_m else pr_rec.base_limit_m
            req_clr_m = _active_clearance(oa, pa, ob, pb, t_mid)
            if ics_m and req_clr_m > 0.0:
                req_clr_m = min(req_clr_m, *(tr["spec"].clearance_m for tr in ics_m))

            meas_m = measure_pair_overlap(
                sa_m, sb_m, limit_m=eff_lim_m, clearance_m=req_clr_m,
                exclusions=ex_mid, both=pr_rec.both, counter=stats,
            )
            _, _, hit_m = _record_overlap_outcome(pr_rec, t_mid, meas_m, between_frames=True, loop_seam=loop_seam)
            if hit_m:
                return True

            left_hit = _bisect_interval(pr_rec, t_a, sa_a, sb_a, t_mid, sa_m, sb_m, depth=depth + 1, loop_seam=loop_seam)
            right_hit = _bisect_interval(pr_rec, t_mid, sa_m, sb_m, t_b, sa_b, sb_b, depth=depth + 1, loop_seam=loop_seam)
            return left_hit or right_hit

        # Flush helper for end of contiguous run / shot cut.
        def _flush_run_continuity_and_gait() -> None:
            for p in people_states:
                p.joint_jump.flush(acc)
                p.surface_jump.flush(acc)
                if p.run_frames:
                    f_arr = np.asarray(p.run_frames, dtype=np.float64)
                    if p.sole_vidx is not None and len(p.run_feet_eng) == len(p.run_frames):
                        # Respect person Action `ne_check` custom properties if present and not overridden.
                        p_fcfg = f_cfg
                        anim = p.rig.animation_data
                        act = anim.action if anim else None
                        if act is not None and act.get("ne_check") and not f_cfg.allow_in_place:
                            ne_chk = dict(act["ne_check"])
                            if ne_chk.get("allow_in_place"):
                                p_fcfg = FootConfig(
                                    ground=f_cfg.ground,
                                    slip_limit_mm=f_cfg.slip_limit_mm,
                                    sole_depth_limit_mm=f_cfg.sole_depth_limit_mm,
                                    riser_pen_limit_mm=f_cfg.riser_pen_limit_mm,
                                    stair_hover_limit_mm=f_cfg.stair_hover_limit_mm,
                                    touch_m=f_cfg.touch_m,
                                    allow_in_place=True,
                                    require_strides=f_cfg.require_strides,
                                    stand_knee_limit_deg=f_cfg.stand_knee_limit_deg,
                                    airborne_windows=f_cfg.airborne_windows,
                                )
                        gm = _audit_gait_run(
                            f_arr,
                            np.stack(p.run_hips_eng, axis=0),
                            np.stack(p.run_feet_eng, axis=0),
                            np.stack(p.run_ground, axis=0),
                            fps, step, p_fcfg, acc, p.name,
                            whole_walk=full_timeline and not c_cfg.cuts,
                            supported_frames=verified_supports[p.name],
                        )
                        gm.update(p.terrain)
                        for first,last in gm['unsupported_intervals']:
                            _mark_incomplete('contact_and_support', 'NO_PLANTED_CONTACT',
                                             f'{p.name} has no measured support at frames {first:g}–{last:g}. '
                                             'Check the floor, a supporting object or the airborne window.',
                                             subject=p.name, start_frame=first, end_frame=last)
                        if not p.gait_metrics:
                            p.gait_metrics = gm
                        else:
                            p.gait_metrics["samples"] += gm["samples"]
                            p.gait_metrics["unsupported_intervals"].extend(gm["unsupported_intervals"])
                            p.gait_metrics["planted_samples"] = (p.gait_metrics.get("planted_samples", 0)
                                                                 + gm.get("planted_samples", 0))
                            p.gait_metrics["strides"] += gm["strides"]
                            p.gait_metrics["slip_mm"] = max(p.gait_metrics["slip_mm"], gm["slip_mm"])
                            p.gait_metrics["sole_depth_mm"] = max(p.gait_metrics["sole_depth_mm"], gm["sole_depth_mm"])
                            p.gait_metrics["riser_penetration_mm"] = max(p.gait_metrics["riser_penetration_mm"], gm["riser_penetration_mm"])
                            p.gait_metrics["tread_hover_mm"] = max(p.gait_metrics["tread_hover_mm"], gm["tread_hover_mm"])

                        # Optional standing knee flexion check (reused from work/blender_movement & work/blender_safe).
                        if (
                            len(p.run_hip_pos) == 2
                            and all(len(p.run_hip_pos[s]) == len(p.run_frames) for s in ("R", "L"))
                            and all(len(p.run_joint_pos.get(b, ())) == len(p.run_frames) for b in ("kneeR", "kneeL", "ankleR", "ankleL"))
                        ):
                            hips_w = np.stack(p.run_joint_pos["hips"], axis=0) if len(p.run_joint_pos.get("hips", ())) == len(p.run_frames) else None
                            if hips_w is not None:
                                n_r = len(hips_w)
                                p_i, q_i = np.maximum(np.arange(n_r) - 6, 0), np.minimum(np.arange(n_r) + 6, n_r - 1)
                                spd_xy = np.linalg.norm((hips_w[q_i] - hips_w[p_i])[:, :2], axis=-1) * (fps / max(step, 1e-6)) / np.maximum(q_i - p_i, 1)
                                ends = set(range(min(16, n_r))) | set(range(max(0, n_r - 16), n_r))
                                quiet = [k for k in sorted(ends) if spd_xy[k] < 0.05
                                         or (full_timeline and not c_cfg.cuts and k in (0,n_r-1))]
                                worst_sk = 0.0
                                worst_sk_f = float(f_arr[0])
                                for s in ("R", "L"):
                                    hp = np.stack(p.run_hip_pos[s], axis=0)
                                    kp = np.stack(p.run_joint_pos["knee" + s], axis=0)
                                    ap = np.stack(p.run_joint_pos["ankle" + s], axis=0)
                                    for qi in quiet:
                                        u = kp[qi] - hp[qi]
                                        v = ap[qi] - kp[qi]
                                        c = float(np.clip(np.dot(u, v) / max(float(np.linalg.norm(u) * np.linalg.norm(v)), 1e-9), -1.0, 1.0))
                                        deg = math.degrees(math.acos(c))
                                        if deg > worst_sk:
                                            worst_sk = deg
                                            worst_sk_f = float(f_arr[qi])
                                p.gait_metrics["standing_knee_deg"] = round(max(p.gait_metrics.get("standing_knee_deg", 0.0), worst_sk), 1)
                                if p_fcfg.stand_knee_limit_deg is not None and worst_sk > p_fcfg.stand_knee_limit_deg:
                                    acc.add(
                                        category="contact_and_support",
                                        code="STAND_KNEE",
                                        subject=p.name,
                                        parts=["kneeR", "kneeL"],
                                        frame=worst_sk_f,
                                        measured=worst_sk,
                                        limit=p_fcfg.stand_knee_limit_deg,
                                        unit="deg",
                                        message_fn=lambda m, l, a, b, w, pn=p.name: (
                                            f"{pn}: standing knee flexion {m:.1f} deg exceeds limit {l:.1f} deg at {_fmt_span(a, b, w)}"
                                        ),
                                    )

                    if p.run_limb_rots:
                        rot_np = {k: np.stack(v, axis=0) for k, v in p.run_limb_rots.items() if len(v) >= 3}
                        sr = _check_rotational_continuity(
                            f_arr, rot_np, subject=p.name, step=step, fps=fps, cfg=c_cfg,
                            is_limb_map=True, acc=acc, code="LIMB_SPIN",
                        )
                        p.spin_peak = max(p.spin_peak, sr["peak_deg"])
                    if p.run_hand_rots:
                        hrot_np = {k: np.stack(v, axis=0) for k, v in p.run_hand_rots.items() if len(v) >= 3}
                        hr = _check_rotational_continuity(
                            f_arr, hrot_np, subject=p.name, step=step, fps=fps, cfg=c_cfg,
                            is_limb_map=False, acc=acc, code="HAND_TURN_FLIP",
                        )
                        p.flip_peak = max(p.flip_peak, hr["peak_deg"])
                    if p.run_joint_pos:
                        jpos_np = {k: np.stack(v, axis=0) for k, v in p.run_joint_pos.items() if len(v) >= 3}
                        jr = _check_joint_accel_run(
                            f_arr, jpos_np, subject=p.name, step=step, fps=fps, cfg=c_cfg, acc=acc,
                        )
                        p.accel_60 = max(p.accel_60, jr["accel_60"])
                        p.accel_120 = max(p.accel_120, jr["accel_120"])

                p.run_frames.clear()
                p.run_hips_eng.clear()
                p.run_feet_eng.clear()
                p.run_ground.clear()
                p.terrain.update(riser_penetration_mm=0., tread_hover_mm=0.)
                for v in p.run_hip_pos.values():
                    v.clear()
                for v in p.run_limb_rots.values():
                    v.clear()
                for v in p.run_hand_rots.values():
                    v.clear()
                for v in p.run_joint_pos.values():
                    v.clear()

            for pr in prop_list:
                if pr.jump_detector is not None:
                    pr.jump_detector.flush(acc)
                if len(pr.run_frames) >= 3 and len(pr.run_rots) == len(pr.run_frames):
                    fr = _check_rotational_continuity(
                        np.asarray(pr.run_frames, dtype=np.float64),
                        {pr.name: np.stack(pr.run_rots, axis=0)},
                        subject=pr.name, step=step, fps=fps, cfg=c_cfg,
                        is_limb_map=False, acc=acc, code="PROP_FLIP",
                    )
                    pr.flip_peak = max(pr.flip_peak, fr["peak_deg"])
                pr.run_frames.clear()
                pr.run_rots.clear()

            for sm in support_metrics:
                sm["prev_local_pos"] = None
                sm["prev_frame"] = None

        # ── Main Single Chronological Pass ──
        prev_run_id: int | None = None
        prev_frame: float | None = None
        prev_solids_map: dict[tuple[str, str], SolidInstance] = {}
        first_solids_map: dict[tuple[str, str], SolidInstance] = {}
        last_solids_map: dict[tuple[str, str], SolidInstance] = {}
        max_sweep_span = max(step * 2.0, 0.1 * fps) + 1e-6

        for sample_i, (run_id, frame) in enumerate(schedule):
            extra = frame in authored
            was_cut = (
                prev_frame is not None
                and any(prev_frame < c <= frame + 1e-6 for c in c_cfg.cuts)
            )
            continuous = (
                prev_run_id is not None
                and run_id == prev_run_id
                and not was_cut
                and prev_frame is not None
                and (frame - prev_frame) <= max_sweep_span
            )
            if sample_i > 0 and not continuous:
                _flush_run_continuity_and_gait()
                acc.break_all()
                nearby.clear()
                for pr_rec in pair_records:
                    pr_rec.slack = -1.0
                    pr_rec.touch = None
                    pr_rec.exchange = None
                    pr_rec.opening_contact = None

            if sample_i == 0:
                solids_map = solids0
                motion_map = {k: (0.0, 0.0, 0.0, 0.0) for k in solids0}
            else:
                graph = _set_and_depsgraph(frame)
                solids_map, motion_map = _evaluate_entities(graph, update_history=True, frame=frame)

            if additions:
                # Register new shapes before checking their first sample. Use the
                # existing promotion path for prop pairs, without a second pass.
                _person_prop_pairs(additions)
                for pr in additions:
                    props_by_owner_id[pr.owner_id] = pr
                    prop_list.append(pr)
                    promoted.add(pr.owner_id)
                    if pr.name in requested_floors or (f_cfg.ground is None and pr.is_ground_candidate):
                        ground_parts.append(pr)
                        ground_keys += ((pr.owner_id, pr.name),)
                        has_floor = True
                additions.clear()
            if promoted:
                for owner in promoted:
                    moving = props_by_owner_id[owner]
                    for other in prop_list:
                        _register_pair(owner, moving.name, other.owner_id, other.name, 'prop_prop', overlap_limit_m)
                promoted.clear()
            if sample_i == 0:
                first_solids_map = dict(solids_map)
            last_solids_map = dict(solids_map)

            # Pair distance cache shared between Overlap and Support/Contact on this sample!
            pair_meas_cache: dict[tuple[str, str, str, str], OverlapMeasurement] = {}
            subdiv_cache.clear()
            pose_cache.clear()
            # ── A. Overlap & Clearance (with Broad-Phase, Temporal Slack & Swept Bisection) ──
            boxes = _swept_boxes(solids_map, prev_solids_map if continuous else {}, motion_map) if enable_broad_phase else {}
            for pr_rec in _pairs(boxes):
                oa, pa, ob, pb = pr_rec.key
                if oa in topology_changes or ob in topology_changes:
                    pr_rec.slack = -1.0
                    pr_rec.prev_violated = False
                sa = solids_map.get((oa, pa))
                sb = solids_map.get((ob, pb))
                if sa is None or sb is None or sa.has_non_finite or sb.has_non_finite:
                    pr_rec.slack = -1.0
                    pr_rec.prev_violated = False
                    pr_rec.touch = None
                    pr_rec.exchange = None
                    pr_rec.opening_contact = None
                    continue

                stats["broad_phase_pairs_considered"] += 1
                # Pending panel exchanges and topology changes need the full history.
                if (boxes and not topology_changes and not pr_rec.exchange and not pr_rec.touch
                        and (pr_rec.kind != 'prop_prop' or pr_rec.opening_contact is False)
                        and not boxes_meet(*boxes[oa, pa], *boxes[ob, pb], pad=pad)):
                    pr_rec.slack = -1.0
                    pr_rec.prev_violated = False
                    stats["broad_phase_culled"] += 1
                    continue
                w_mv_a, r_mv_a, sag_a, dth_a = motion_map.get((oa, pa), (0.0, 0.0, 0.0, 0.0))
                w_mv_b, r_mv_b, sag_b, dth_b = motion_map.get((ob, pb), (0.0, 0.0, 0.0, 0.0))
                # Use hips-frame relative displacement for same-person self pairs (matching body_gate.js)!
                mv_a = r_mv_a if pr_rec.kind == "self" else w_mv_a
                mv_b = r_mv_b if pr_rec.kind == "self" else w_mv_b
                move_total = mv_a + sag_a + mv_b + sag_b

                ics = _active_intentional(oa, pa, ob, pb, frame) if ic_tracking else ()
                eff_lim = max(pr_rec.base_limit_m, *(tr["spec"].depth_limit_m for tr in ics)) if ics else pr_rec.base_limit_m
                req_clr = _active_clearance(oa, pa, ob, pb, frame) if cr_list else 0.
                if ics and req_clr > 0.0:
                    req_clr = min(req_clr, *(tr["spec"].clearance_m for tr in ics))
                if eff_lim != pr_rec.last_eff_lim or req_clr != pr_rec.last_req_clr:
                    pr_rec.slack = -1.0
                    pr_rec.last_eff_lim = eff_lim
                    pr_rec.last_req_clr = req_clr

                # Evaluate current sample first (broad-phase + temporal slack + narrow phase).
                violated = False
                culled_now = False
                if enable_broad_phase and continuous and pr_rec.slack > 0.0 and not ics:
                    pr_rec.slack -= move_total
                    if pr_rec.slack > 0.0:
                        stats["slack_culled"] += 1
                        culled_now = True

                if not culled_now and enable_broad_phase:
                    gap_box = box_gap(sa.aabb_min, sa.aabb_max, sb.aabb_min, sb.aabb_max)
                    if gap_box > max(req_clr, 1e-5):
                        stats["broad_phase_culled"] += 1
                        pr_rec.slack = (gap_box - req_clr) if req_clr > 0.0 else (gap_box + eff_lim)
                        culled_now = True

                if not culled_now:
                    exclusions = _resolve_exclusions(pr_rec.exclusion_spec, people_by_name)
                    fixed_key = (sa, sb, eff_lim, req_clr) if sa.is_static and sb.is_static else None
                    if fixed_key and pr_rec.fixed_result and pr_rec.fixed_result[0] == fixed_key:
                        meas = pr_rec.fixed_result[1]
                        stats['static_pair_reuses'] = stats.get('static_pair_reuses', 0) + 1
                    else:
                        meas = measure_pair_overlap(
                            sa, sb, limit_m=eff_lim, clearance_m=req_clr,
                            exclusions=exclusions, both=pr_rec.both, counter=stats,
                        )
                        if fixed_key:
                            pr_rec.fixed_result = (fixed_key, meas)
                    pair_meas_cache[pr_rec.key] = meas
                    _, _, violated = _record_overlap_outcome(
                        pr_rec, frame, meas, between_frames=extra and not (sa.is_static and sb.is_static))

                    if violated or exclusions or ics:
                        pr_rec.slack = -1.0
                    elif req_clr > 0.0:
                        pr_rec.slack = max(0.0, meas.clearance_m - req_clr) if math.isfinite(meas.clearance_m) else -1.0
                    else:
                        pr_rec.slack = max(0.0, eff_lim - meas.depth_m)

                # Between-frame swept check ONLY when neither endpoint already violated AND motion is fast/curved!
                if (
                    enable_subdivision and continuous and prev_frame is not None
                    and not violated and not pr_rec.prev_violated
                    and not (sa.is_static and sb.is_static)
                ):
                    prev_sa = prev_solids_map.get((oa, pa))
                    prev_sb = prev_solids_map.get((ob, pb))
                    if prev_sa is not None and prev_sb is not None:
                        thin_pair = (
                            sa.topology.is_thin_sheet or sb.topology.is_thin_sheet
                            or min(sa.min_box_dim(), sb.min_box_dim()) < 0.010
                        )
                        min_step_floor = 0.001 if thin_pair else 0.004
                        step_lim = max(min_step_floor, 0.5 * min(sa.half_thickness, sb.half_thickness))
                        curved_risk = max(dth_a, dth_b) > math.radians(10.0) and (sag_a + sag_b) > 0.0015
                        panels = (pr_rec.kind == 'prop_prop' and move_total > 1e-8 and
                                  sa.panel_candidate and sb.panel_candidate)
                        if move_total > step_lim or curved_risk or (thin_pair and move_total > 1e-5) or panels:
                            sw_lo_a = np.minimum(prev_sa.aabb_min, sa.aabb_min)
                            sw_hi_a = np.maximum(prev_sa.aabb_max, sa.aabb_max)
                            sw_lo_b = np.minimum(prev_sb.aabb_min, sb.aabb_min)
                            sw_hi_b = np.maximum(prev_sb.aabb_max, sb.aabb_max)
                            if boxes_meet(sw_lo_a, sw_hi_a, sw_lo_b, sw_hi_b, pad=sag_a + sag_b + req_clr + 2e-4):
                                stats["swept_checks"] += 1
                                _bisect_interval(pr_rec, prev_frame, prev_sa, prev_sb, frame, sa, sb, depth=0)

                if pr_rec.exchange:
                    _confirm_exchange(pr_rec,sa,sb,frame)
                if (pr_rec.kind == 'prop_prop' and not (sa.is_static and sb.is_static) and
                        (pr_rec.opening_contact is None or (pr_rec.opening_contact and move_total > 1e-8))):
                    pr_rec.opening_contact = opening_sheet_contact(sa, sb, pr_rec.base_limit_m)
                pr_rec.prev_violated = violated

            topology_changes.clear()
            # ── B. Contact & Support Measurements (reusing evaluated solids & pair cache!) ──
            # Acceleration, jumps and footfall windows need a uniform time step.
            ground_bvh = None
            if not extra and ground_keys:
                ground_names.update(key[1] for key in ground_keys if key in solids_map)
                if people_states:
                    ground_bvh = _ground_at(solids_map)
            for p in (() if extra else people_states):
                w_verts = p.last_world_verts
                b_rots = p.last_bone_rots
                j_pts = p.last_joint_pts
                if w_verts is None or b_rots is None or j_pts is None:
                    continue
                p.run_frames.append(frame)
                if "hips" in p.bone_heads:
                    p.run_hips_eng.append(p.bone_heads["hips"] @ C_BL_TO_ENG)
                else:
                    p.run_hips_eng.append(w_verts.mean(axis=0) @ C_BL_TO_ENG)
                if p.sole_vidx is not None:
                    f_bl = w_verts[p.sole_vidx].reshape(2, 3, 3)
                    p.run_feet_eng.append(f_bl @ C_BL_TO_ENG)
                    p.run_ground.append(_floor_heights(p, f_bl, ground_bvh))
                    if ground_bvh is not None:
                        _measure_terrain(f_bl, frame, ground_bvh, scene_origin, f_cfg, acc, p.name, p.terrain)

                # Continuity streams (O(1) sliding window for joints + body surface)
                p.joint_jump.push(frame, j_pts, acc)
                p.surface_jump.push(frame, w_verts, acc)

                for bn in p.limb_bones:
                    rm = b_rots[bn]
                    p.run_limb_rots[bn].append(rm)
                    if sample_i == 0:
                        p.first_limb_rots[bn] = rm
                    p.last_limb_rots[bn] = rm
                for bn in p.hand_bones:
                    rm = b_rots[bn]
                    p.run_hand_rots[bn].append(rm)
                    if sample_i == 0:
                        p.first_hand_rots[bn] = rm
                    p.last_hand_rots[bn] = rm
                for s, lst in p.run_hip_pos.items():
                    if ("hip" + s) in p.bone_heads:
                        lst.append(p.bone_heads["hip" + s])
                for bn in p.accel_bones:
                    p.run_joint_pos[bn].append(p.bone_heads[bn])

            # Dynamic prop continuity streams
            for pr in (() if extra else prop_list):
                if pr.is_static or pr.solid is None:
                    continue
                s_inst = pr.solid
                if pr.jump_detector is not None:
                    if s_inst.topology.base_nv <= 128:
                        pts_j = s_inst.P[:s_inst.topology.base_nv]
                    else:
                        lo, hi = s_inst.aabb_min, s_inst.aabb_max
                        corners = np.array([
                            (x, y, z)
                            for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])
                        ], dtype=np.float64)
                        orig = s_inst.matrix_world[:3, 3] if s_inst.matrix_world is not None else 0.5 * (lo + hi)
                        pts_j = np.vstack([orig[None, :], corners])
                    if len(pts_j) == len(pr.jump_detector.part_names):
                        pr.jump_detector.push(frame, pts_j, acc)
                if s_inst.rot3 is not None:
                    pr.run_frames.append(frame)
                    pr.run_rots.append(s_inst.rot3)
                    if sample_i == 0:
                        pr.first_rot = s_inst.rot3
                    pr.last_rot = s_inst.rot3

            # Explicit Support / Grip / Seat / Kneel / Handover specs
            for spec, sm in zip(effective_support_specs, support_metrics):
                if not spec.active_at(frame):
                    sm["prev_local_pos"] = None
                    sm["prev_frame"] = None
                    continue

                def _solids_for(owner: str, part: str | None) -> list[SolidInstance]:
                    if owner in people_by_name:
                        p_st = people_by_name[owner]
                        if part is not None:
                            s = solids_map.get((owner, part))
                            return [s] if s is not None else []
                        # Default parts by contact kind when part is omitted on a person.
                        if spec.kind == "seat":
                            want = [k for k in p_st.part_topos if _canonical_part_base(k) in ("hips", "pelvis", "hip", "thigh", "trouser", "garment")]
                        elif spec.kind == "kneel":
                            want = [k for k in p_st.part_topos if _canonical_part_base(k) in ("knee", "shin", "thigh", "trouser")]
                        elif spec.kind in ("grip", "handover"):
                            want = [k for k in p_st.part_topos if _canonical_part_base(k) == "hand"]
                        elif spec.kind == "foot_support":
                            want = [k for k in p_st.part_topos if _canonical_part_base(k) in ("ankle", "toe", "shoe", "foot")]
                        else:
                            want = list(p_st.part_topos.keys())
                        return [solids_map[(owner, k)] for k in want if (owner, k) in solids_map]
                    # Non-person object (may have multiple collection instances under same name)
                    return [
                        solids_map[(pr.owner_id, pr.name)]
                        for pr in props_by_name.get(owner, ())
                        if (pr.owner_id, pr.name) in solids_map
                    ]

                s_list_a = _solids_for(spec.subject, spec.part)
                s_list_b = _solids_for(spec.target, spec.target_part)
                if not s_list_a or not s_list_b:
                    sm['unavailable'] += 1
                    sm['prev_local_pos'] = sm['prev_frame'] = None
                    continue

                sm["samples"] += 1
                best_gap = math.inf
                for sa in s_list_a:
                    for sb in s_list_b:
                        # Reuse pair overlap result if already measured as penetrating (gap == 0.0)!
                        cached_ov = pair_meas_cache.get((sa.owner, sa.part, sb.owner, sb.part)) or pair_meas_cache.get((sb.owner, sb.part, sa.owner, sa.part))
                        if cached_ov is not None and cached_ov.depth_m > 0.0:
                            d_gap = 0.0
                        else:
                            d_gap, _, _ = measure_surface_distance(
                                sa, sb, max_dist=max(spec.max_gap_m * 4.0, 0.15), counter=stats,
                            )
                        if d_gap < best_gap:
                            best_gap = d_gap
                        if best_gap <= 1e-6:
                            break
                    if best_gap <= 1e-6:
                        break

                if not math.isfinite(best_gap):
                    # Compute fallback AABB gap if farther than search cap.
                    best_gap = min(
                        box_gap(sa.aabb_min, sa.aabb_max, sb.aabb_min, sb.aabb_max)
                        for sa in s_list_a for sb in s_list_b
                    )
                sm["max_gap_mm"] = max(sm["max_gap_mm"], round(best_gap * 1000.0, 3))
                if (best_gap<=spec.max_gap_m and spec.kind in {'support','seat','kneel','foot_support'}
                        and spec.subject in verified_supports):
                    verified_supports[spec.subject].add(frame)
                if spec.max_penetration_m is not None:
                    largest = 0.
                    for a in s_list_a:
                        for b in s_list_b:
                            measurement = pair_meas_cache.get((a.owner,a.part,b.owner,b.part))
                            if measurement is None:
                                measurement = pair_meas_cache.get((b.owner,b.part,a.owner,a.part))
                            if measurement is None or (measurement.depth_m<=spec.max_penetration_m and
                                                       not measurement.fine_used):
                                measurement = measure_pair_overlap(a,b,limit_m=spec.max_penetration_m,
                                                                   fine=True,counter=stats)
                            largest = max(largest,measurement.depth_m)
                    sm['max_depth_mm'] = max(sm['max_depth_mm'],round(largest*1000.,3))
                    if largest > spec.max_penetration_m:
                        acc.add(category='contact_and_support',code='SUPPORT_PENETRATION',
                                subject=spec.subject,parts=[spec.part or spec.subject,spec.target_part or spec.target],
                                frame=frame,measured=largest,limit=spec.max_penetration_m,unit='m',
                                message_fn=lambda m,l,a,b,w,o=spec.subject,t=spec.target:
                                    f'{o} penetrates {t} by {m*1000:.2f} mm at frame {w:g} (limit {l*1000:.2f} mm).')

                if best_gap > spec.max_gap_m:
                    code_map = {
                        "grip": "GRIP_BROKEN",
                        "support": "OBJECT_FLOATS",
                        "seat": "SEAT_CONTACT_LOST",
                        "kneel": "KNEEL_CONTACT_LOST",
                        "handover": "HANDOVER_CONTACT_LOST",
                        "foot_support": "FOOT_FLOATS",
                    }
                    parts_lbl = [spec.part or spec.subject, spec.target_part or spec.target]
                    acc.add(
                        category="contact_and_support",
                        code=code_map[spec.kind],
                        subject=spec.subject,
                        parts=parts_lbl,
                        frame=frame,
                        measured=best_gap,
                        limit=spec.max_gap_m,
                        unit="m",
                        details={"kind": spec.kind, "label": spec.label},
                        message_fn=lambda m, l, a, b, w, sub=spec.subject, ps=parts_lbl, knd=spec.kind: (
                            f"{sub}: {knd} contact between {ps[0]} and {ps[1]} lost (gap {m*1000:.2f} mm, "
                            f"limit {l*1000:.2f} mm) across {_fmt_span(a, b, w)}"
                        ),
                    )

                # Measure rigid cargo in the support's axes, preserving world metres even
                # when the support is scaled. Using the vertices also catches in-place spin.
                if (spec.kind == "support" and spec.max_slip_m is not None
                        and spec.subject in props_by_name and spec.target in props_by_name):
                    cargo, deck = s_list_a[0], s_list_b[0]
                    if (len(s_list_a) != 1 or len(s_list_b) != 1 or deck.rot3 is None
                            or not np.allclose(deck.rot3.T @ deck.rot3, np.eye(3), atol=1e-6)
                            or cargo.has_non_finite or not len(cargo.P)):
                        sm["unavailable"] += 1
                        sm["prev_local_pos"] = None
                    elif best_gap > spec.max_gap_m:
                        sm["prev_local_pos"] = None
                    else:
                        local = project_points(cargo.P[:cargo.topology.base_nv] - deck.matrix_world[:3, 3], deck.rot3)
                        reference = sm["prev_local_pos"]
                        if reference is None:
                            sm["prev_local_pos"] = local
                        elif reference.shape != local.shape:
                            sm["unavailable"] += 1
                            sm["prev_local_pos"] = None
                        else:
                            drift = float(np.linalg.norm(local - reference, axis=1).max())
                            sm["max_slip_mm"] = max(sm["max_slip_mm"], round(drift * 1000, 3))
                            if drift > spec.max_slip_m:
                                acc.add(
                                    category="contact_and_support", code="CONTACT_SLIP",
                                    subject=spec.subject, parts=[spec.subject, spec.target],
                                    frame=frame, measured=drift, limit=spec.max_slip_m, unit="m",
                                    message_fn=lambda m, l, a, b, w, s=spec.subject, t=spec.target: (
                                        f"{s} shifts {m*1000:.2f} mm relative to {t} "
                                        f"(limit {l*1000:.2f} mm) across {_fmt_span(a, b, w)}"
                                    ),
                                )

                # Optional grip slip relative to a person's gripping bone.
                if spec.max_slip_m is not None and spec.subject in people_by_name and spec.target in props_by_name:
                    p_st = people_by_name[spec.subject]
                    ref_bone = _part_bone_for_rotation(spec.part or "handR", p_st.bone_mats)
                    t_solid = s_list_b[0]
                    if ref_bone and ref_bone in p_st.bone_mats and t_solid.matrix_world is not None:
                        M_bone_inv = np.linalg.inv(p_st.bone_mats[ref_bone])
                        prop_pos_w = np.append(t_solid.matrix_world[:3, 3], 1.0)
                        local_pos = (M_bone_inv @ prop_pos_w)[:3]
                        if sm["prev_local_pos"] is not None and sm["prev_frame"] is not None and (frame - sm["prev_frame"]) <= step + 1e-4:
                            slip = float(np.linalg.norm(local_pos - sm["prev_local_pos"]))
                            # Normalize per-frame slip rate.
                            dt_f = max(frame - sm["prev_frame"], 1e-6)
                            slip_per_frame = slip / dt_f
                            sm["max_slip_mm"] = max(sm["max_slip_mm"], round(slip_per_frame * 1000.0, 3))
                            if slip_per_frame > spec.max_slip_m:
                                parts_lbl = [spec.part or ref_bone, spec.target]
                                acc.add(
                                    category="contact_and_support",
                                    code="GRIP_SLIP" if spec.kind == "grip" else "CONTACT_SLIP",
                                    subject=spec.subject,
                                    parts=parts_lbl,
                                    frame=frame,
                                    measured=slip_per_frame,
                                    limit=spec.max_slip_m,
                                    unit="m",
                                    message_fn=lambda m, l, a, b, w, sub=spec.subject, ps=parts_lbl: (
                                        f"{sub}: {ps[1]} slips {m*1000:.2f} mm/frame in {ps[0]} "
                                        f"(limit {l*1000:.2f} mm/frame) across {_fmt_span(a, b, w)}"
                                    ),
                                )
                        sm["prev_local_pos"] = local_pos
                        sm["prev_frame"] = frame

            prev_run_id = run_id
            prev_frame = frame
            prev_solids_map = solids_map

        # Flush final run!
        _flush_run_continuity_and_gait()

        # ── Loop Seam Check (`last -> first`) ──
        loop_seam_info: dict[str, Any] = {"checked": False}
        if c_cfg.loop and coverage.get("loop_seam_planned"):
            loop_seam_info["checked"] = True
            coverage["loop_seam_checked"] = True
            seam_jumps: dict[str, Any] = {}
            for p in people_states:
                sj_j = p.joint_jump.check_loop_seam(c_cfg.loop_mode, step, acc)
                sj_s = p.surface_jump.check_loop_seam(c_cfg.loop_mode, step, acc)
                seam_jumps[p.name] = {
                    "joint_mm": sj_j["max_seam_jump_mm"],
                    "surface_mm": sj_s["max_seam_jump_mm"],
                }
                # Limb axial spin across loop seam
                for bn in p.limb_bones:
                    r0 = p.first_limb_rots.get(bn)
                    r1 = p.last_limb_rots.get(bn)
                    if r0 is not None and r1 is not None:
                        ang = _twist_y_deg(r1, r0)
                        lim = c_cfg.limb_spin_limit_deg
                        if ang > lim:
                            acc.add(
                                category="continuity",
                                code="LOOP_SEAM_FLIP",
                                subject=p.name,
                                parts=[bn],
                                frame=f_end,
                                measured=ang,
                                limit=lim,
                                unit="deg",
                                details={"loop_seam": True, "seam_to_frame": f_start},
                                message_fn=lambda m, l, a, b, w, sub=p.name, bname=bn: (
                                    f"{sub}: {bname} spins {m:.1f} deg across loop seam {f_end:g}->{f_start:g} "
                                    f"(limit {l:.1f} deg)"
                                ),
                            )
            for pr in prop_list:
                if pr.jump_detector is not None:
                    sj_p = pr.jump_detector.check_loop_seam(c_cfg.loop_mode, step, acc)
                    seam_jumps[pr.name] = {"prop_mm": sj_p["max_seam_jump_mm"]}
                if pr.first_rot is not None and pr.last_rot is not None:
                    ang = math.degrees(rotation_angle_rad(pr.last_rot, pr.first_rot))
                    lim = c_cfg.flip_limit_deg
                    if ang > lim:
                        acc.add(
                            category="continuity",
                            code="LOOP_SEAM_FLIP",
                            subject=pr.name,
                            parts=[pr.name],
                            frame=f_end,
                            measured=ang,
                            limit=lim,
                            unit="deg",
                            details={"loop_seam": True, "seam_to_frame": f_start},
                            message_fn=lambda m, l, a, b, w, sub=pr.name: (
                                f"{sub}: rotates {m:.1f} deg across loop seam {f_end:g}->{f_start:g} "
                                f"(limit {l:.1f} deg)"
                            ),
                        )
            loop_seam_info["entities"] = seam_jumps

            # Overlap sweep across loop seam (`last -> first`)!
            if enable_subdivision and first_solids_map and last_solids_map:
                seam = _swept_boxes(first_solids_map, last_solids_map, None) if enable_broad_phase else {}
                for pr_rec in _pairs(seam):
                    oa, pa, ob, pb = pr_rec.key
                    sa_last = last_solids_map.get((oa, pa))
                    sb_last = last_solids_map.get((ob, pb))
                    sa_first = first_solids_map.get((oa, pa))
                    sb_first = first_solids_map.get((ob, pb))
                    if None in (sa_last, sb_last, sa_first, sb_first):
                        continue
                    if sa_last.is_static and sb_last.is_static:
                        continue
                    _bisect_interval(
                        pr_rec, f_end, sa_last, sb_last, f_end + 1.0, sa_first, sb_first,
                        depth=0, loop_seam=True,
                    )
                    # A wrap may end in exact contact. Follow only that pair
                    # through the first departure, so a touch is not a crossing.
                    if pr_rec.touch or pr_rec.exchange:
                        previous, a, b = f_start, sa_first, sb_first
                        for rid,t in schedule[1:]:
                            if rid!=schedule[0][0] or any(previous<c<=t for c in c_cfg.cuts):
                                break
                            x,_=_eval_single_part_at(t,oa,pa)
                            y,_=_eval_single_part_at(t,ob,pb)
                            if x is None or y is None:
                                break
                            if pr_rec.touch:
                                _panel_event(pr_rec,previous,a,b,t,x,y)
                            _confirm_exchange(pr_rec,x,y,t)
                            if not (pr_rec.touch or pr_rec.exchange):
                                break
                            previous,a,b=t,x,y
                            subdiv_cache.clear()
                            pose_cache.clear()
        else:
            coverage["loop_seam_checked"] = False

        for spec, summary in zip(effective_support_specs, support_metrics):
            outside = ((spec.start_frame is not None and spec.start_frame < f_start - 1e-6) or
                       (spec.end_frame is not None and spec.end_frame > f_end + 1e-6))
            if summary['unavailable'] or (full_timeline and (outside or not summary['samples'])):
                _mark_incomplete('contact_and_support', 'UNMEASURED_SUPPORT',
                                 f'{spec.subject} and {spec.target} lack complete {spec.kind} measurements.',
                                 subject=spec.subject, target=spec.target, samples=summary['samples'],
                                 unavailable=summary['unavailable'], outside_range=outside)

        # Optional strict unused-intentional-contact check.
        if fail_on_unused_intentional:
            for tr in ic_tracking:
                if not tr["used"] and not tr["exceeded"]:
                    ic = tr["spec"]
                    acc.add(
                        category="no_unintended_overlap",
                        code="INTENTIONAL_CONTACT_UNUSED",
                        subject=ic.subject,
                        parts=[ic.part, ic.target_part or ic.target],
                        frame=ic.start_frame,
                        measured=tr["max_measured_m"],
                        limit=ic.depth_limit_m,
                        unit="m",
                        message_fn=lambda m, l, a, b, w, c=ic: (
                            f"{c.subject}: intentional contact {c.part} <-> {c.target} was never needed."
                        ),
                    )

    finally:
        scene.frame_set(saved_frame, subframe=saved_subframe)

    stats["wall_seconds"] = round(perf_counter() - t0, 4)
    coverage["people_checked"] = [p.name for p in people_states]
    coverage["objects_checked"] = sorted({pr.name for pr in props_by_key.values()})
    coverage["static_objects"] = sorted({pr.name for pr in props_by_key.values() if pr.is_static})
    coverage["dynamic_objects"] = sorted({pr.name for pr in props_by_key.values() if not pr.is_static})
    coverage["excluded_objects"] = sorted(set(excluded_logged))
    coverage["ground_objects"] = sorted(set(ground_names))

    # ── Assemble Three Category Decisions ──
    def _build_category(key: str, label: str, metrics: dict[str, Any]) -> CategoryDecision:
        findings = acc.findings_for(key)
        inc = incomplete_by_cat[key]
        complete = len(inc) == 0
        has_err = any(f.severity == "error" for f in findings)
        if has_err:
            decision = "fail"
        elif not complete:
            decision = "incomplete"
        else:
            decision = "pass"
        if decision == "pass":
            summary = "Clean"
        elif decision == "fail":
            summary = f"{len(findings)} issue{'s' if len(findings) != 1 else ''} found" + (
                f" (+ {len(inc)} incomplete)" if inc else ""
            )
        else:
            summary = f"Incomplete ({len(inc)} unresolved/missing item{'s' if len(inc) != 1 else ''})"
        return CategoryDecision(
            label=label,
            decision=decision,
            complete=complete,
            blocks_completion=(decision != "pass") or (not complete),
            findings=findings,
            incomplete_reasons=inc,
            summary=summary,
            metrics=metrics,
        )

    cat_overlap = _build_category(
        "no_unintended_overlap",
        "No unintended overlap",
        {
            "max_penetration_mm": round(max_pen_mm, 3),
            "min_clearance_mm": round(min_clear_mm, 3) if math.isfinite(min_clear_mm) else None,
            "pair_count": len(pair_records) + actor_count,
            "intentional_contacts_used": sum(1 for tr in ic_tracking if tr["used"]),
        },
    )
    cat_contact = _build_category(
        "contact_and_support",
        "Contact and support",
        {
            "people": {p.name: p.gait_metrics for p in people_states},
            "contacts": [
                {k: v for k, v in sm.items() if k not in ("prev_local_pos", "prev_frame")}
                for sm in support_metrics
            ],
        },
    )
    cat_continuity = _build_category(
        "continuity",
        "Continuity",
        {
            "max_joint_jump_mm": round(max((p.joint_jump.peak_m * 1000.0 for p in people_states), default=0.0), 3),
            "max_surface_jump_mm": round(max((p.surface_jump.peak_m * 1000.0 for p in people_states), default=0.0), 3),
            "max_prop_jump_mm": round(
                max((pr.jump_detector.peak_m * 1000.0 for pr in props_by_key.values() if pr.jump_detector is not None), default=0.0),
                3,
            ),
            "max_limb_spin_deg": round(max((p.spin_peak for p in people_states), default=0.0), 2),
            "max_joint_accel_60": round(max((p.accel_60 for p in people_states), default=0.0), 1),
            "max_joint_accel_120": round(max((p.accel_120 for p in people_states), default=0.0), 1),
            "max_flip_deg": round(
                max(
                    [*(p.flip_peak for p in people_states), *(pr.flip_peak for pr in props_by_key.values())],
                    default=0.0,
                ),
                2,
            ),
            "loop_seam": loop_seam_info,
        },
    )

    cats = {
        "no_unintended_overlap": cat_overlap,
        "contact_and_support": cat_contact,
        "continuity": cat_continuity,
    }
    all_complete = all(c.complete for c in cats.values())
    any_fail = any(c.decision == "fail" for c in cats.values())
    coverage['local_pass'] = all_complete and not any_fail
    if not full_timeline:
        coverage['reason'] = 'PARTIAL_COVERAGE'
        all_complete = False
    overall = "fail" if any_fail else ("incomplete" if not all_complete else "pass")

    accepted_summary = [
        {
            "subject": tr["spec"].subject,
            "part": tr["spec"].part,
            "target": tr["spec"].target,
            "target_part": tr["spec"].target_part,
            "window": [tr["spec"].start_frame, tr["spec"].end_frame],
            "depth_limit_mm": round(tr["spec"].depth_limit_m * 1000.0, 3),
            "used": tr["used"],
            "used_samples": tr["used_samples"],
            "max_measured_mm": round(tr["max_measured_m"] * 1000.0, 3),
            "exceeded": tr["exceeded"],
            "reason": tr["spec"].reason,
        }
        for tr in ic_tracking
    ]

    report = MotionCheckReport(
        schema_version=1,
        scene=scene.name,
        status=overall,
        passed=(overall == "pass"),
        complete=all_complete,
        blocks_completion=(overall != "pass"),
        frame_start=coverage['evaluated_spans'][0][0],
        frame_end=coverage['evaluated_spans'][-1][1],
        step=step,
        fps=fps,
        loop=c_cfg.loop,
        categories=cats,
        coverage=coverage,
        diagnostics={
            "stats": stats,
            "accepted_contacts": accepted_summary,
            "static_cache": {
                "enabled": cache is not None,
                "hits": cache.hits if cache is not None else 0,
                "misses": cache.misses if cache is not None else 0,
            },
        },
    )

    if write_text:
        from .reports import write_report
        write_report(scene, REPORT_TEXT_NAME, 'ne_motion_report_name', report.format_text())
    if store_on_scene:
        scene[SCENE_REPORT_PROP] = json.dumps(report.to_dict())
    return report


# ── Blender Operator & Registration ──────────────────────────────────────────

def _parse_json_prop(raw: str, label: str, default: Any) -> Any:
    text = (raw or "").strip()
    if not text:
        return default
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON in {label}: {exc}") from exc


class NENGINE_OT_check_motion(bpy.types.Operator):
    """Check motion in one evaluated geometry pass (no unintended overlap, contact & support, continuity)"""
    bl_idname = "nengine.check_motion"
    bl_label = "Check Motion"
    bl_options = {"REGISTER"}

    use_preview_range: props.BoolProperty(
        name="Use Preview Range",
        description="Check the scene preview range instead of the full frame range",
        default=False,
    )
    frame_start: props.IntProperty(
        name="Start Frame",
        description="First frame to check (-1 uses scene or preview start)",
        default=-1,
    )
    frame_end: props.IntProperty(
        name="End Frame",
        description="Last frame to check (-1 uses scene or preview end)",
        default=-1,
    )
    step: props.FloatProperty(
        name="Frame Step",
        description="Sampling interval in frames (0.5 checks whole frames and half-frame midpoints)",
        default=0.5,
        min=0.125,
        max=1.0,
    )
    loop: props.BoolProperty(
        name="Looping Action",
        description="Check continuity and overlap across the last-to-first loop seam",
        default=False,
    )
    loop_mode: props.EnumProperty(
        name="Loop Mode",
        items=[
            ("wrap", "Wrap (Last to First)", "Last frame steps directly to first frame"),
            ("closed_endpoints", "Closed Endpoints", "Last frame duplicates first frame pose"),
        ],
        default="wrap",
    )
    changed_spans_json: props.StringProperty(
        name="Changed Spans (JSON)",
        description="Optional JSON list of [start, end] changed frame spans for incremental recheck",
        default="",
    )
    intentional_contacts_json: props.StringProperty(
        name="Intentional Contacts (JSON)",
        description="Optional JSON list of intentional contact rules",
        default="",
    )
    clearance_rules_json: props.StringProperty(
        name="Clearance Rules (JSON)",
        description="Optional JSON list of minimum clearance rules",
        default="",
    )
    support_contacts_json: props.StringProperty(
        name="Support Contacts (JSON)",
        description="Optional JSON list of grip/support/seat/kneel/handover specs",
        default="",
    )
    cuts_json: props.StringProperty(
        name="Cut Frames (JSON)",
        description="Optional JSON list of deliberate shot cut frames",
        default="",
    )
    ground_object: props.StringProperty(
        name="Ground Object",
        description="Optional ground/terrain mesh object name (blank auto-detects floor/stairs)",
        default="",
    )
    overlap_limit_mm: props.FloatProperty(
        name="Overlap Limit (mm)",
        description="Default unintended overlap tolerance in millimetres",
        default=4.0,
        min=0.1,
        max=50.0,
    )
    allow_in_place: props.BoolProperty(
        name="Allow In-Place",
        description="Permit turning or standing actions without forward walking strides",
        default=False,
    )
    write_report_text: props.BoolProperty(
        name="Write Report Text",
        description="Write detailed summary into the 'Check Motion' Text datablock",
        default=True,
    )

    @classmethod
    def poll(cls, context: bpy.types.Context) -> bool:
        if context.scene is None or not context.scene.objects:
            cls.poll_message_set("Scene has no objects to check")
            return False
        return True

    def execute(self, context: bpy.types.Context) -> set[str]:
        scene = context.scene
        try:
            # Merge optional persisted scene config with operator properties.
            scene_cfg = _parse_json_prop(str(scene.get(SCENE_CONFIG_PROP, "")), SCENE_CONFIG_PROP, {})
            if not isinstance(scene_cfg, dict):
                raise ValueError(f"scene[{SCENE_CONFIG_PROP!r}] must be a JSON object")

            if self.frame_start >= 0:
                f0: float | None = float(self.frame_start)
            elif self.use_preview_range and scene.use_preview_range:
                f0 = float(scene.frame_preview_start)
            else:
                f0 = None

            if self.frame_end >= 0:
                f1: float | None = float(self.frame_end)
            elif self.use_preview_range and scene.use_preview_range:
                f1 = float(scene.frame_preview_end)
            else:
                f1 = None

            changed_spans = _parse_json_prop(self.changed_spans_json, "changed_spans_json", scene_cfg.get("changed_spans"))
            ic_raw = _parse_json_prop(self.intentional_contacts_json, "intentional_contacts_json", scene_cfg.get("intentional_contacts", []))
            cr_raw = _parse_json_prop(self.clearance_rules_json, "clearance_rules_json", scene_cfg.get("clearance_rules", []))
            sc_raw = _parse_json_prop(self.support_contacts_json, "support_contacts_json", scene_cfg.get("support_contacts", []))
            cuts_raw = _parse_json_prop(self.cuts_json, "cuts_json", scene_cfg.get("cuts", []))

            ground_name = self.ground_object.strip() or scene_cfg.get("ground") or None
            foot_cfg = FootConfig(
                ground=ground_name,
                allow_in_place=bool(self.allow_in_place or scene_cfg.get("allow_in_place", False)),
            )

            report = check_motion(
                context,
                frame_start=f0,
                frame_end=f1,
                step=float(self.step),
                changed_spans=changed_spans,
                loop=bool(self.loop or scene_cfg.get("loop", False)),
                loop_mode=str(self.loop_mode),
                cuts=cuts_raw,
                intentional_contacts=ic_raw,
                clearance_rules=cr_raw,
                support_contacts=sc_raw,
                foot_config=foot_cfg,
                overlap_limit_m=float(self.overlap_limit_mm) / 1000.0,
                write_text=bool(self.write_report_text),
                store_on_scene=True,
            )
        except (ValueError, TypeError) as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}

        cats = report.categories
        brief = (
            f"Check Motion {report.status.upper()} | "
            f"Overlap: {cats['no_unintended_overlap'].decision}, "
            f"Contact/Support: {cats['contact_and_support'].decision}, "
            f"Continuity: {cats['continuity'].decision}"
        )
        if not report.coverage['full_timeline'] and report.coverage['local_pass']:
            brief = "Checked range passed. Run Check Motion on the full scene to finish."
        level = "INFO" if report.coverage['local_pass'] else "WARNING"
        self.report({level}, brief)
        return {"FINISHED"}


CLASSES = (NENGINE_OT_check_motion,)


def register() -> None:
    for cls in CLASSES:
        if not hasattr(bpy.types, cls.__name__):
            bpy.utils.register_class(cls)


def unregister() -> None:
    for cls in reversed(CLASSES):
        if hasattr(bpy.types, cls.__name__):
            bpy.utils.unregister_class(cls)
