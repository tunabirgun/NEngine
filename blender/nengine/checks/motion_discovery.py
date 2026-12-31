# SPDX-License-Identifier: GPL-3.0-or-later
"""Find evaluated people and instances and partition body meshes into solids."""
from __future__ import annotations

from typing import Any

import bpy
import numpy as np

from .geometry import DEFAULT_SAMPLE_SPACE, MAX_DYNAMIC_PRE_SAMPLES, SolidTopology
from .motion_specs import BODY_LIMITS_M, GROUND_KINDS, GROUND_NAME, PART_HALF_THICKNESS_M


def _is_person_rig(obj: bpy.types.Object) -> bool:
    if obj.type != "ARMATURE":
        return False
    if (
        obj.get("ne_kind") == "person"
        or obj.get("ne_person")
        or obj.get("ne_look")
        or obj.get("ne_figure") is not None
        or (obj.data and obj.data.get("ne_rest") is not None)
    ):
        return True
    if any(c.type == "MESH" and c.get("ne_body") for c in obj.children):
        return True
    if obj.data:
        bnames = {b.name for b in obj.data.bones}
        if {"hips", "thighR", "thighL", "upperR", "upperL"} <= bnames:
            return True
    return False


def _find_body_of_rig(rig: bpy.types.Object, scene: bpy.types.Scene) -> bpy.types.Object | None:
    for child in rig.children:
        if child.type == "MESH" and not child.hide_render and child.get("ne_body"):
            return child
    for child in rig.children:
        if child.type == "MESH" and not child.hide_render and not child.get("ne_carry") and not child.get("ne_thing"):
            if any(m.type == "ARMATURE" and m.object == rig for m in child.modifiers):
                return child
    for obj in scene.objects:
        if obj.type == "MESH" and not obj.hide_render and not obj.get("ne_carry") and not obj.get("ne_thing"):
            if any(m.type == "ARMATURE" and m.object == rig for m in obj.modifiers):
                return obj
    return None


def _render_members(view_layer: bpy.types.ViewLayer, *, viewport=False) -> set[bpy.types.Object]:
    """Objects with an enabled path through the active layer in the requested graph.

    Collection flags are static. Object visibility is still sampled on the
    evaluated object at every required time, including inserted subframes.
    """
    members = set()
    pending = [view_layer.layer_collection]
    while pending:
        layer = pending.pop()
        if (layer.collection.hide_viewport if viewport else layer.collection.hide_render):
            continue
        # A child can be explicitly included below an excluded parent.
        if not layer.exclude:
            members.update(layer.collection.objects)
        pending.extend(layer.children)
    return members


def _ground_candidate(obj):
    return bool(obj.get('ne_ground') or obj.get('ne_floor') or obj.get('ne_terrain')
                or obj.get('ne_kind') in GROUND_KINDS or GROUND_NAME.search(obj.name))


def _generates(obj):
    """Geometry Nodes and particle emitters can create new copies after the first pose."""
    return any(m.type in {'NODES', 'PARTICLE_SYSTEM'} and m.show_render for m in obj.modifiers)


def _instance_sources(root, *, viewport=False):
    """Map each source to the nested instancers controlling its visibility."""
    sources, visited, todo = {}, set(), [(root, ())]
    while todo:
        col, chain = todo.pop()
        if (col, chain) in visited or (col.hide_viewport if viewport else col.hide_render):
            continue
        visited.add((col, chain))
        todo.extend((child, chain) for child in col.children)
        for obj in col.objects:
            if obj.type == 'MESH' or _generates(obj):
                sources.setdefault(obj, set()).add(chain)
            if obj.instance_type == 'COLLECTION' and obj.instance_collection and obj not in chain:
                disabled = obj.hide_viewport if viewport else obj.hide_render
                if not disabled or _has_animation(obj):
                    todo.append((obj.instance_collection, chain + (obj,)))
    return sources


def _placement_id(parts):
    return tuple(index for index in parts if index != 0x7fffffff)


class _Instancers:
    """Keep only names from the dependency graph. Each borrowed row expires on advance."""

    def __init__(self):
        self.mounts = {}
        self.emitters = {}

    def remember(self, row):
        if not row.parent or row.parent.instance_type != 'COLLECTION':
            return
        obj = row.object.original
        group = obj.instance_type == 'COLLECTION' and obj.instance_collection
        emitter = _generates(obj)
        if group or emitter:
            key = row.parent.original.name, _placement_id(row.persistent_id)
            if group:
                self.mounts.setdefault(key, set()).add(obj.name)
            if emitter:
                self.emitters.setdefault(key, set()).add(obj.name)

    def chain(self, parent, path):
        """Blender writes the leaf first. Read its enclosing placements from the outside in."""
        route = []
        for level in range(1, len(path)):
            names = self.mounts.get((parent, path[-level:]))
            if not names or len(names) != 1:
                return None
            route.append(next(iter(names)))
        return tuple(route)


def _collection_paths(key, paths, generators, viewport, owners):
    """Resolve a row to its render path, or refuse if ownership is ambiguous.

    A generated prototype can itself be an emitter. Check all proper suffixes
    before deciding whether its placement has a controller in the collection.
    """
    parent = key[1]
    path_id = _placement_id(key[2])

    def mounts(route):
        return tuple(node.name for node in route[1:-1])

    owned = uncertain = False
    for start in range(1, len(path_id)):
        ancestor = path_id[start:]
        names = owners.emitters.get((parent, ancestor))
        if not names:
            continue
        owned = True
        candidates = [route for route in generators
                      if len(route) == len(ancestor) + 1 and route[-1].name in names]
        if not candidates:
            continue
        chain = owners.chain(parent, ancestor)
        if chain is None or len(names) != 1:
            uncertain = True
            continue
        matched = [route for route in candidates if mounts(route) == chain]
        if matched:
            return matched, True
    if uncertain:
        return None, False
    if owned:
        # The controller is known but its placement is excluded. Never give
        # the copy to another visible placement of the same emitter.
        return (), False

    direct = [route for route in paths if len(route) == len(path_id) + 1]
    if direct or any(len(chain) + 1 == len(path_id) for chain in viewport):
        chain = owners.chain(parent, path_id)
        if chain is None:
            return None, False
        return [route for route in direct if mounts(route) == chain], False
    # A procedural row without a controller cannot certify a clean scene.
    if any(len(route) <= len(path_id) for route in generators):
        return None, False
    return (), False


def _instance_rows(graph, owners=None):
    """Record all controllers before filtering by visibility or audit scope."""
    for item in graph.object_instances:
        if not item.is_instance:
            continue
        if owners is not None:
            owners.remember(item)
        if item.show_self:
            yield item


def _instance_id(inst):
    """Persistent IDs distinguish copies within an instancer, not across instancers."""
    parent = inst.parent.original.name if inst.parent else None
    return inst.object.original.name, parent, tuple(inst.persistent_id)


def _has_animation(id_block: Any) -> bool:
    anim = getattr(id_block, "animation_data", None)
    if anim is None:
        return False
    if anim.action is not None:
        return True
    if anim.drivers and len(anim.drivers) > 0:
        return True
    if any(not t.mute and any(not s.mute and s.action for s in t.strips) for t in anim.nla_tracks):
        return True
    return False


def _is_likely_static(obj: bpy.types.Object) -> bool:
    """Conservatively classify an object as static (re-verified on every frame via matrix_world & depsgraph)."""
    if obj.get("ne_body"):
        return False
    cur = obj
    while cur is not None:
        if _has_animation(cur) or len(cur.constraints) > 0 or cur.rigid_body or cur.rigid_body_constraint:
            return False
        cur = cur.parent
    if obj.data is not None:
        if _has_animation(obj.data):
            return False
        sk = getattr(obj.data, "shape_keys", None)
        if sk is not None and _has_animation(sk):
            return False
    for m in obj.modifiers:
        if m.show_render and m.type not in {'WEIGHTED_NORMAL','EDGE_SPLIT','TRIANGULATE','SMOOTH','SUBSURF'}:
            return False
    return True


def _extract_mesh_arrays(ev_obj: bpy.types.Object) -> tuple[np.ndarray, np.ndarray]:
    """Extract local vertices (float64) and triangle indices (int32) from an evaluated mesh object."""
    me = ev_obj.data
    n_verts = len(me.vertices)
    if n_verts == 0:
        return np.empty((0, 3), dtype=np.float64), np.empty((0, 3), dtype=np.int32)
    buf = np.empty(n_verts * 3, dtype=np.float32)
    me.vertices.foreach_get("co", buf)
    verts = buf.reshape(n_verts, 3).astype(np.float64)

    me.calc_loop_triangles()
    n_tris = len(me.loop_triangles)
    if n_tris == 0:
        return verts, np.empty((0, 3), dtype=np.int32)
    tbuf = np.empty(n_tris * 3, dtype=np.int32)
    me.loop_triangles.foreach_get("vertices", tbuf)
    return verts, tbuf.reshape(n_tris, 3)


def _connectivity(mesh):
    """Compare evaluated corner indices, including equal-count changes to face order."""
    corners = np.empty(len(mesh.loops), dtype=np.int32)
    starts = np.empty(len(mesh.polygons), dtype=np.int32)
    mesh.loops.foreach_get('vertex_index', corners)
    mesh.polygons.foreach_get('loop_start', starts)
    return len(mesh.vertices), corners.tobytes(), starts.tobytes()


def _canonical_part_base(name: str) -> str:
    low = name.lower()
    if low.startswith("hand") or low in ("r.skin", "l.skin"):
        return "hand"
    if low.startswith("sleeve"):
        return "sleeve"
    if low.startswith("trouser"):
        return "trouser"
    if "shoe" in low:
        return "shoe"
    if low == "garment":
        return "garment"
    if low == "pelvis":
        return "pelvis"
    base = name[:-1] if len(name) > 1 and name[-1] in ("R", "L") else name
    return base


def _part_half_thickness(name: str, scale: float) -> float:
    base = _canonical_part_base(name)
    return PART_HALF_THICKNESS_M.get(base, 0.020) * scale


def _part_side(name: str) -> str:
    if name.startswith("R.") or name.endswith("R"):
        return "R"
    if name.startswith("L.") or name.endswith("L"):
        return "L"
    if name in ("sleeve", "trouser"):
        return "R"
    if name in ("sleeve.2", "trouser.2"):
        return "L"
    return ""


def _build_body_parts(
    rig: bpy.types.Object,
    body: bpy.types.Object,
    rest_verts: np.ndarray,
    tris: np.ndarray,
    scale: float,
) -> tuple[dict[str, SolidTopology], list[tuple[str, str, float, tuple[str, float] | None, bool]], np.ndarray | None, np.ndarray]:
    """Partition an NEngine body mesh into named `SolidTopology` buckets, self-collision rules, and sole vertex indices.

    Returns `(part_topologies, self_rules, sole_vidx_or_none, vert_part_ids)`.
    `self_rules` entries are `(part_a, part_b, limit_m, (bone_name, radius_m) | None, both)`.
    """
    me = body.data
    n_verts = len(rest_verts)

    # Identify polygon-referenced vs loose vertices (stand-in bodies store 6 loose sole landmarks at end).
    referenced = np.zeros(n_verts, dtype=bool)
    if len(tris):
        referenced[tris.ravel()] = True
    loose = np.flatnonzero(~referenced)
    sole_vidx: np.ndarray | None = None
    if len(loose) >= 6 and np.array_equal(loose[-6:], np.arange(n_verts - 6, n_verts)):
        sole_vidx = loose[-6:].astype(np.int32)

    part_topos: dict[str, SolidTopology] = {}
    self_rules: list[tuple[str, str, float, tuple[str, float] | None, bool]] = []
    vert_part_names = [body.name] * n_verts

    # Mode 1: Translated engine figure (`ne_parts` stored on mesh data).
    ne_parts = me.get("ne_parts")
    if ne_parts and len(ne_parts) >= 2:
        parts_dict = {str(k): (int(v[0]), int(v[1])) for k, v in ne_parts.items()}
        for pname, (start, count) in parts_dict.items():
            # Double-walled cloth uses the outer half of its vertices as the contact wall.
            base_kind = pname.split(".")[0]
            stop = start + (count // 2 if base_kind in ("garment", "sleeve", "trouser") else count)
            mask = (tris[:, 0] >= start) & (tris[:, 0] < stop) & (tris[:, 1] >= start) & (tris[:, 1] < stop) & (tris[:, 2] >= start) & (tris[:, 2] < stop)
            ptris = tris[mask]
            if len(ptris) == 0:
                continue
            part_topos[pname] = SolidTopology.build(
                rest_verts, ptris, close_rims=True, sample_space=DEFAULT_SAMPLE_SPACE, max_samples=MAX_DYNAMIC_PRE_SAMPLES,
            )
            for vi in range(start, min(start + count, n_verts)):
                vert_part_names[vi] = pname

        # Self-collision rules matching tests/figure.py & body_map.js.
        pnames = list(part_topos.keys())

        def _kind(n: str) -> str:
            if "skin" in n:
                return "hand"
            s = _part_side(n)
            if s and len(n) > 1 and n[1] == ".":
                return "shoe"
            if "trouser" in n:
                return "leg"
            if "sleeve" in n or n.startswith("cuff"):
                return "arm"
            if n.split(".")[0] in ("garment", "pelvis", "button", "lapelCloth"):
                return "trunk"
            if n in ("neck", "collarBand"):
                return "neck"
            return "head"

        joined = ({"hand", "arm"}, {"arm"}, {"shoe"}, {"shoe", "leg"})
        for i, a in enumerate(pnames):
            for b in pnames[i + 1:]:
                ka, kb = _kind(a), _kind(b)
                kinds = {ka, kb}
                if (a, b) == ("pelvis", "garment"):
                    self_rules.append((b, a, BODY_LIMITS_M["cloth_layer"] * scale, None, False))
                    continue
                if kinds <= {"trunk", "neck"} or kinds <= {"head", "neck"} or (_part_side(a) == _part_side(b) and kinds in joined):
                    continue
                if kinds == {"neck", "arm"} or (kinds == {"trunk", "leg"} and "pelvis" in (a, b)):
                    continue
                if kinds == {"trunk", "leg"}:
                    g_part, l_part = (a, b) if ka == "trunk" else (b, a)
                    self_rules.append((g_part, l_part, BODY_LIMITS_M["cloth_layer"] * scale, None, False))
                elif kinds == {"trunk", "arm"}:
                    arm_p = b if kb == "arm" else a
                    s = _part_side(arm_p)
                    ex = ("upper" + s, 0.17 * scale) if s else None
                    self_rules.append((a, b, BODY_LIMITS_M["default"] * scale, ex, True))
                elif kinds == {"leg"}:
                    self_rules.append((a, b, BODY_LIMITS_M["thigh_thigh"] * scale, ("hips", 0.24 * scale), True))
                else:
                    self_rules.append((a, b, BODY_LIMITS_M["default"] * scale, None, True))

    # Mode 2: Vertex-group skinned body (stand-in person or standard rigged figure).
    elif len(body.vertex_groups) > 0:
        gnames = [g.name for g in body.vertex_groups]
        own_group = np.full(n_verts, -1, dtype=np.int32)
        for v in me.vertices:
            if v.groups:
                best_g = max(v.groups, key=lambda g: g.weight)
                own_group[v.index] = best_g.group

        # Group finger sub-bones into `handR` / `handL` buckets cleanly.
        def _bucket(gname: str) -> str:
            if gname.startswith("handR"):
                return "handR"
            if gname.startswith("handL"):
                return "handL"
            return gname

        bucket_of_g = [_bucket(g) for g in gnames]
        for vi in range(n_verts):
            gi = int(own_group[vi])
            if gi >= 0:
                vert_part_names[vi] = bucket_of_g[gi]

        # Assign each triangle to its dominant corner group (matching checks/__init__.py & tests/translated.py).
        tri_groups = own_group[tris[:, 0]]
        buckets_tris: dict[str, list[int]] = {}
        for ti, gi in enumerate(tri_groups.tolist()):
            if gi < 0:
                # Try corners 1 and 2 before falling back to 'body'.
                gi1, gi2 = int(own_group[tris[ti, 1]]), int(own_group[tris[ti, 2]])
                gi = gi1 if gi1 >= 0 else gi2
            bname = bucket_of_g[gi] if gi >= 0 else "body"
            buckets_tris.setdefault(bname, []).append(ti)

        for bname, tidx in buckets_tris.items():
            ptris = tris[np.asarray(tidx, dtype=np.int32)]
            part_topos[bname] = SolidTopology.build(
                rest_verts, ptris, close_rims=True, sample_space=DEFAULT_SAMPLE_SPACE, max_samples=MAX_DYNAMIC_PRE_SAMPLES,
            )

        # Build comprehensive non-adjacent self-collision pairs (combining work/blender_movement & tests/translated.py).
        buckets = set(part_topos.keys())
        arm_r = [b for b in ("handR", "wristR", "forearmR", "elbowR", "upperR") if b in buckets]
        arm_l = [b for b in ("handL", "wristL", "forearmL", "elbowL", "upperL") if b in buckets]
        trunk = [b for b in ("hips", "lumbar", "thoracic", "cervical", "head", "hipR", "hipL") if b in buckets]
        leg_r = [b for b in ("thighR", "kneeR", "shinR", "ankleR", "toeR") if b in buckets]
        leg_l = [b for b in ("thighL", "kneeL", "shinL", "ankleL", "toeL") if b in buckets]

        seen_pairs: set[tuple[str, str]] = set()

        def _add_rule(a: str, b: str, lim: float, ex: tuple[str, float] | None = None, both: bool = True) -> None:
            key = (a, b) if a < b else (b, a)
            if a == b or key in seen_pairs:
                return
            seen_pairs.add(key)
            self_rules.append((a, b, lim, ex, both))

        # 1. Arms/hands vs trunk and legs
        # On stand-in rigid-panel bodies, upperR/upperL attach directly into rigid thoracic shirt panels
        # (matching checks/__init__.py); distal arm parts (hand/wrist/forearm/elbow) test all trunk parts,
        # and upperR/upperL test hips, legs, and opposite arm.
        for side, arm in (("R", arm_r), ("L", arm_l)):
            for a in arm:
                for t in trunk:
                    if a == "upper" + side and t in ("thoracic", "cervical", "lumbar", "head"):
                        continue
                    _add_rule(a, t, BODY_LIMITS_M["default"] * scale)
                for l in leg_r + leg_l:
                    _add_rule(a, l, BODY_LIMITS_M["default"] * scale)
        # 2. Right arm vs left arm
        for a in arm_r:
            for b in arm_l:
                _add_rule(a, b, BODY_LIMITS_M["default"] * scale)
        # 3. Right leg vs left leg
        for a in leg_r:
            for b in leg_l:
                both_upper = a[:-1] in ("thigh", "knee") and b[:-1] in ("thigh", "knee")
                lim = BODY_LIMITS_M["thigh_thigh"] if both_upper else BODY_LIMITS_M["default"]
                ex = ("hips", 0.24 * scale) if both_upper else None
                _add_rule(a, b, lim * scale, ex)
        # 4. Within-leg deep knee fold (thigh vs shin, from work/blender_movement & body_map.js)
        for s in ("R", "L"):
            if "thigh" + s in buckets and "shin" + s in buckets:
                _add_rule("thigh" + s, "shin" + s, BODY_LIMITS_M["thigh_shin"] * scale, ("knee" + s, 0.105 * scale))
        # 5. Within-arm deep elbow fold (upper vs forearm/hand)
        for s in ("R", "L"):
            if "upper" + s in buckets and "forearm" + s in buckets:
                _add_rule("upper" + s, "forearm" + s, BODY_LIMITS_M["forearm_upper"] * scale, ("elbow" + s, 0.135 * scale))
            if "upper" + s in buckets and "hand" + s in buckets:
                _add_rule("upper" + s, "hand" + s, BODY_LIMITS_M["default"] * scale, ("elbow" + s, 0.10 * scale))
        # 6. Thigh vs trunk (excluding hip region)
        for s in ("R", "L"):
            if "thigh" + s in buckets:
                for t in ("thoracic", "head"):
                    if t in buckets:
                        _add_rule("thigh" + s, t, BODY_LIMITS_M["default"] * scale, ("hip" + s, 0.24 * scale))

    # Mode 3: Unrigged / ungrouped mesh marked as body.
    else:
        part_topos[body.name] = SolidTopology.build(
            rest_verts, tris, close_rims=True, sample_space=DEFAULT_SAMPLE_SPACE, max_samples=MAX_DYNAMIC_PRE_SAMPLES,
        )

    # Derive shoe sole vertex indices if not present as 6 loose landmarks.
    if sole_vidx is None:
        sole_vidx = _derive_sole_vertices(rest_verts, part_topos)

    return part_topos, self_rules, sole_vidx, np.asarray(vert_part_names, dtype=object)


def _derive_sole_vertices(
    rest_verts: np.ndarray, part_topos: dict[str, SolidTopology],
) -> np.ndarray | None:
    """Estimate [R_heel, R_ball, R_toe, L_heel, L_ball, L_toe] vertex indices from shoe/foot mesh geometry."""
    picked: list[int] = []
    for side in ("R", "L"):
        cand_idx: list[int] = []
        for pname, topo in part_topos.items():
            if (
                pname in (f"{side}.shoe", f"ankle{side}", f"toe{side}", f"foot{side}")
                or (pname.startswith(f"{side}.") and "skin" not in pname)
            ):
                cand_idx.extend(topo.source_vidx.tolist())
        if len(cand_idx) < 3:
            return None
        vidx = np.unique(np.asarray(cand_idx, dtype=np.int32))
        pts = rest_verts[vidx]
        min_z = float(pts[:, 2].min())
        bottom_mask = pts[:, 2] <= min_z + 0.012
        b_idx = vidx[bottom_mask]
        b_pts = pts[bottom_mask]
        if len(b_idx) < 3:
            b_idx, b_pts = vidx, pts
        # In Blender NEngine rest pose, person faces -Y: heel = max Y, toe = min Y, ball ~ 68% toward toe.
        heel_local = int(np.argmax(b_pts[:, 1]))
        toe_local = int(np.argmin(b_pts[:, 1]))
        target_y = float(b_pts[heel_local, 1] + 0.68 * (b_pts[toe_local, 1] - b_pts[heel_local, 1]))
        ball_local = int(np.argmin(np.abs(b_pts[:, 1] - target_y)))
        picked.extend([int(b_idx[heel_local]), int(b_idx[ball_local]), int(b_idx[toe_local])])
    return np.asarray(picked, dtype=np.int32) if len(picked) == 6 else None
