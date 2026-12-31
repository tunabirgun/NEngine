# SPDX-License-Identifier: GPL-3.0-or-later
"""Whole-sequence triangle-against-triangle solid contact checks for scenes and animated actors."""
from collections import defaultdict
import re

import bpy
from mathutils.bvhtree import BVHTree
import numpy as np

from .geometry import world_points
from ..solver.person_grip import Solid

_BODY_PREFIXES = (
    'left_', 'right_', 'spine', 'neck', 'head', 'hips', 'hem_', 'eye', 'jaw', 'root', 'pelvis',
)


def _eval_world_triangles(obj_or_inst, depsgraph=None):
    if depsgraph is not None and isinstance(obj_or_inst, bpy.types.Object):
        ev = obj_or_inst.evaluated_get(depsgraph)
        me = ev.to_mesh()
        M = np.array(ev.matrix_world, np.float32)
        clear = ev.to_mesh_clear
    else:
        ev = obj_or_inst.object
        if ev.type != 'MESH':
            return None
        me = ev.to_mesh()
        M = np.array(obj_or_inst.matrix_world, np.float32)
        clear = ev.to_mesh_clear
    try:
        n = len(me.vertices)
        if not n:
            return None
        v = np.empty(3 * n, np.float32)
        me.vertices.foreach_get('co', v)
        v = world_points(v.reshape(-1, 3), M).astype(np.float32)
        me.calc_loop_triangles()
        nt = len(me.loop_triangles)
        if not nt:
            return None
        t = np.empty(3 * nt, np.int32)
        me.loop_triangles.foreach_get('vertices', t)
        return v, t.reshape(-1, 3)
    finally:
        clear()


def _inst_label(inst):
    if inst.is_instance and inst.parent:
        return f'{inst.parent.original.name} / {inst.object.original.name}'
    return inst.object.original.name


def _is_deforming(obj):
    return (any(m.type in ('NODES', 'ARMATURE') for m in obj.modifiers)
            or (obj.data is not None and obj.data.shape_keys is not None))


def _bvh(verts, tris):
    return BVHTree.FromPolygons(verts.tolist(), tris.tolist(), epsilon=0.)


def _tri_bvh(tri_coords):
    n = len(tri_coords)
    return BVHTree.FromPolygons(tri_coords.reshape(-1, 3).tolist(),
                                np.arange(3 * n).reshape(-1, 3).tolist(), epsilon=0.)


def penetration_depth_mm(tris, other_tris, *, margin=0.7, max_other=4000, max_pts=400):
    """Estimate maximum penetration depth (mm) of triangles `tris` inside closed mesh triangles `other_tris`."""
    if not len(tris) or not len(other_tris):
        return 0.0
    lo, hi = tris.min((0, 1)) - margin, tris.max((0, 1)) + margin
    near = other_tris[((other_tris.min(1) < hi) & (other_tris.max(1) > lo)).all(1)][:max_other]
    if not len(near):
        return 0.0
    pts = np.concatenate((tris.reshape(-1, 3), tris.mean(1)))[:max_pts]
    solid = Solid([(near.reshape(-1, 3).astype(float), np.arange(3 * len(near)).reshape(-1, 3))])
    return round(max(0., -1000. * float(solid.gap(pts.astype(float)).min())), 1)


def check_scene_contacts(scene=None, *, target_pattern='.*', step=12, frames=None,
                         ignore_names=(), ignore_pattern=None, padding=1.5):
    """Check triangle-against-triangle overlap between matching meshes and nearby solids across frames.

    Returns a sorted list of dicts: `a`, `b`, `max_triangles`, `frames`, `total_frames`,
    `first_frame`, `at` (Blender world xyz).
    """
    scene = scene or bpy.context.scene
    want = target_pattern if isinstance(target_pattern, re.Pattern) else re.compile(target_pattern, re.I)
    ign_rx = (ignore_pattern if isinstance(ignore_pattern, re.Pattern)
              else (re.compile(ignore_pattern, re.I) if ignore_pattern else None))
    ign_set = set(ignore_names)
    if frames is None:
        frame_list = list(range(scene.frame_start, scene.frame_end + 1, max(1, int(step))))
    else:
        frame_list = list(frames)

    hits = defaultdict(lambda: [0, set(), None])
    still = {}
    saved_frame = scene.frame_current
    try:
        for f in frame_list:
            scene.frame_set(int(f))
            dg = bpy.context.evaluated_depsgraph_get()
            mine, rest = [], []
            for inst in dg.object_instances:
                o = inst.object
                orig = o.original
                if o.type != 'MESH' or not len(o.data.vertices) or orig.hide_render:
                    continue
                if orig.name in ign_set or (ign_rx is not None and ign_rx.search(orig.name)):
                    continue
                lbl = _inst_label(inst)
                if want.search(orig.name) or want.search(lbl):
                    w = _eval_world_triangles(inst)
                    if w is not None:
                        mine.append((lbl, w[0], w[1], w[0].min(0), w[0].max(0)))
                else:
                    M = np.array(inst.matrix_world, np.float32)
                    bb = np.array(o.bound_box, np.float32) @ M[:3, :3].T + M[:3, 3]
                    rest.append((lbl, bb.min(0), bb.max(0), orig, M))
            if not mine:
                continue

            near = {}
            for lbl, bmin, bmax, orig, M in rest:
                if any((bmin < m[4]).all() and (bmax > m[3]).all() for m in mine):
                    near[lbl] = (orig, M)

            trees = {}
            for inst in dg.object_instances:
                if inst.object.type != 'MESH':
                    continue
                lbl = _inst_label(inst)
                if lbl not in near:
                    continue
                orig, M = near[lbl]
                key = (lbl, M.tobytes())
                if key in still:
                    trees[lbl] = still[key]
                    continue
                w = _eval_world_triangles(inst)
                if w is None:
                    continue
                v, t = w
                c = v[t]
                keep = np.zeros(len(t), bool)
                for m in mine:
                    keep |= ((c.min(1) < m[4] + padding) & (c.max(1) > m[3] - padding)).all(1)
                if not keep.any():
                    trees[lbl] = None
                    if not _is_deforming(orig):
                        still[key] = None
                    continue
                tk = t[keep]
                trees[lbl] = (_bvh(v, tk), v, tk)
                if not _is_deforming(orig):
                    still[key] = trees[lbl]

            mine_bvh = [(m[0], _bvh(m[1], m[2]), m[1], m[2]) for m in mine]
            for idx, (lbl_a, bvh_a, v_a, t_a) in enumerate(mine_bvh):
                others = [*trees.items(), *((q[0], q[1:]) for q in mine_bvh[:idx])]
                for lbl_b, item in others:
                    if item is None:
                        continue
                    ov = bvh_a.overlap(item[0])
                    if ov:
                        rec = hits[lbl_a, lbl_b]
                        count = len(ov)
                        rec[1].add(int(f))
                        if count > rec[0] or rec[2] is None:
                            rec[0] = max(rec[0], count)
                            tri_idx = np.unique([q[0] for q in ov])
                            rec[2] = [round(float(x), 3) for x in v_a[t_a[tri_idx]].mean((0, 1))]
    finally:
        scene.frame_set(saved_frame)

    results = [
        dict(
            a=a, b=b, max_triangles=c, frames=len(fr), total_frames=len(frame_list),
            first_frame=min(fr), at=at,
        )
        for (a, b), (c, fr, at) in sorted(hits.items(), key=lambda q: -(len(q[1][1]) * q[1][0]))
    ]
    return results


def _actor_part_masks(obj):
    me = obj.data
    g = {v.index: v.name for v in obj.vertex_groups}
    bones = [
        g[max(v.groups, key=lambda q: q.weight).group] if len(v.groups) else ''
        for v in me.vertices
    ]
    has_hands = any('left_hand' in name or 'right_hand' in name for name in g.values())
    if me.shape_keys is None and has_hands:
        carried = np.array([not (b.startswith(_BODY_PREFIXES) or b == '') for b in bones], bool)
    else:
        carried = np.zeros(len(bones), bool)
    hand = np.array(['_hand' in b for b in bones], bool)
    me.calc_loop_triangles()
    tris = np.array([t.vertices[:] for t in me.loop_triangles], int)
    if not len(tris):
        return tris, np.zeros(0, bool), np.zeros(0, bool), []
    return tris, carried[tris].any(1), hand[tris].any(1), [bones[i] for i in tris[:, 0]]


def check_solid_contacts(scene=None, *, actors=None, solid_objects=None, step=12, frames=None,
                         self_check=True, ignore_names=(), ignore_pattern=None):
    """Check animated actors and carried items against solid scene objects and each other.

    Returns a list of dicts: `who`, `with_what`, `max_triangles`, `extent_m`, `frames`,
    `worst_frame`, `at` (world xyz), `depth_mm`.
    """
    scene = scene or bpy.context.scene
    ign_rx = (ignore_pattern if isinstance(ignore_pattern, re.Pattern)
              else (re.compile(ignore_pattern, re.I) if ignore_pattern else None))
    ign_set = set(ignore_names)

    def _keep(obj):
        return (obj.type == 'MESH' and obj.data is not None and len(obj.data.vertices) > 0
                and not obj.hide_render and obj.name not in ign_set
                and (ign_rx is None or not ign_rx.search(obj.name)))

    if actors is None:
        actor_list = [o for o in scene.objects if _keep(o) and o.parent is not None and o.parent.type == 'ARMATURE']
    else:
        actor_list = [o for o in actors if _keep(o)]
    actor_set = set(actor_list)

    if solid_objects is None:
        solid_list = [o for o in scene.objects if _keep(o) and o not in actor_set]
    else:
        solid_list = [o for o in solid_objects if _keep(o) and o not in actor_set]

    if frames is None:
        frame_list = list(range(scene.frame_start, scene.frame_end + 1, max(1, int(step))))
    else:
        frame_list = list(frames)

    parts = {o.name: _actor_part_masks(o) for o in actor_list}
    hits = defaultdict(lambda: [0, 0., [], None])
    saved_frame = scene.frame_current

    def note(who, what, tri_coords, frame, other_tris):
        centers = tri_coords.mean(1)
        extent = float(np.linalg.norm(np.ptp(centers, axis=0)))
        rec = hits[who, what]
        rec[2].append(int(frame))
        if extent > 1.15 * rec[1] or rec[3] is None:
            rec[0] = len(tri_coords)
            rec[1] = extent
            rec[3] = (
                int(frame),
                [round(float(x), 3) for x in centers.mean(0)],
                penetration_depth_mm(tri_coords, other_tris),
            )

    try:
        # Build combined static solid BVH once if solids do not deform.
        static_tris, static_who, static_names = [], [], []
        dynamic_solids = []
        scene.frame_set(int(frame_list[0]))
        dg0 = bpy.context.evaluated_depsgraph_get()
        for obj in solid_list:
            if _is_deforming(obj) or obj.animation_data is not None:
                dynamic_solids.append(obj)
                continue
            w = _eval_world_triangles(obj, dg0)
            if w is None:
                continue
            tc = w[0][w[1]]
            idx = len(static_names)
            static_names.append(obj.name)
            static_tris.append(tc)
            static_who.append(np.full(len(tc), idx, int))
        if static_tris:
            all_static = np.concatenate(static_tris)
            all_who = np.concatenate(static_who)
            static_bvh = _tri_bvh(all_static)
            by_solid = {i: all_static[all_who == i] for i in range(len(static_names))}
        else:
            all_static, all_who, static_bvh, by_solid = None, None, None, {}

        for f in frame_list:
            scene.frame_set(int(f))
            dg = bpy.context.evaluated_depsgraph_get()
            dyn_now = []
            for obj in dynamic_solids:
                w = _eval_world_triangles(obj, dg)
                if w is not None:
                    tc = w[0][w[1]]
                    dyn_now.append((obj.name, tc, _tri_bvh(tc), tc.min((0, 1)), tc.max((0, 1))))

            now = []
            for obj in actor_list:
                if obj.hide_render:
                    continue
                w = _eval_world_triangles(obj, dg)
                if w is None:
                    continue
                tc = w[0][parts[obj.name][0]] if len(parts[obj.name][0]) == len(w[1]) else w[0][w[1]]
                now.append((obj.name, tc, _tri_bvh(tc), tc.min((0, 1)), tc.max((0, 1))))

            for i, (name, tc, bvh, lo, hi) in enumerate(now):
                _, carried, hand, bone = parts[name]
                if static_bvh is not None:
                    ov = np.array(bvh.overlap(static_bvh)).reshape(-1, 2)
                    if len(ov):
                        for wid in np.unique(all_who[ov[:, 1]]):
                            sel = np.unique(ov[all_who[ov[:, 1]] == wid, 0])
                            note(name, static_names[int(wid)], tc[sel], f, by_solid[int(wid)])
                for d_name, d_tc, d_bvh, d_lo, d_hi in dyn_now:
                    if (lo > d_hi).any() or (d_lo > hi).any():
                        continue
                    ov = np.array(bvh.overlap(d_bvh)).reshape(-1, 2)
                    if len(ov):
                        note(name, d_name, tc[np.unique(ov[:, 0])], f, d_tc)
                if self_check and len(carried) == len(tc) and carried.any():
                    body_mask = ~carried & ~hand
                    if body_mask.any():
                        ov = np.array(_tri_bvh(tc[carried]).overlap(_tri_bvh(tc[body_mask]))).reshape(-1, 2)
                        if len(ov):
                            src = np.flatnonzero(carried)[ov[:, 0]]
                            b_arr = np.array([bone[x] for x in src])
                            for b_name in np.unique(b_arr):
                                note(name, f'self: {b_name}', tc[np.unique(src[b_arr == b_name])], f, tc[body_mask])
                for name2, tc2, bvh2, lo2, hi2 in now[:i]:
                    if (lo > hi2).any() or (lo2 > hi).any():
                        continue
                    ov = np.array(bvh.overlap(bvh2)).reshape(-1, 2)
                    if len(ov):
                        note(name, f'actor: {name2}', tc[np.unique(ov[:, 0])], f, tc2)
    finally:
        scene.frame_set(saved_frame)

    return [
        dict(
            who=who,
            with_what=what,
            max_triangles=rec[0],
            extent_m=round(rec[1], 3),
            frames=len(rec[2]),
            worst_frame=rec[3][0],
            at=rec[3][1],
            depth_mm=rec[3][2],
        )
        for (who, what), rec in sorted(hits.items(), key=lambda q: (-q[1][3][2], -q[1][0]))
    ]
