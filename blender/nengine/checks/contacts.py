# SPDX-License-Identifier: GPL-3.0-or-later
"""Whole-sequence triangle-against-triangle solid contact checks for scenes and animated actors."""
from collections import defaultdict
from functools import cached_property
import re

import bpy
from mathutils.bvhtree import BVHTree
import numpy as np

from .geometry import world_points
from ..solver.person_grip import Solid, winding

_BODY_PREFIXES = (
    'left_', 'right_', 'spine', 'neck', 'head', 'hips', 'hem_', 'eye', 'jaw', 'root', 'pelvis',
)
GEOMETRY_ERRORS = (RuntimeError, ReferenceError, AttributeError, ValueError, TypeError, IndexError, KeyError)


def _eval_world_triangles(obj_or_inst, depsgraph=None):
    if depsgraph is not None and isinstance(obj_or_inst, bpy.types.Object):
        ev = obj_or_inst.evaluated_get(depsgraph)
        me = ev.to_mesh()
        M = np.array(ev.matrix_world, np.float32)
        clear = ev.to_mesh_clear
    else:
        ev, M = obj_or_inst.object, np.asarray(obj_or_inst.matrix_world, np.float32)
        me = ev.data if ev.type == 'MESH' else ev.to_mesh()
        clear = None if ev.type == 'MESH' else ev.to_mesh_clear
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
        if clear: clear()


def _inst_label(inst):
    if inst.is_instance and inst.parent:
        return f'{inst.parent.original.name} / {inst.object.original.name}'
    return inst.object.original.name


def _is_deforming(obj):
    return (any(m.type in ('NODES', 'ARMATURE') for m in obj.modifiers)
            or (obj.data is not None and obj.data.shape_keys is not None))


class Surface:
    """A placement valid until the next graph update. Blender BVHTree, built only on demand."""

    def __init__(self, obj, matrix, label, owner, polygons):
        self.object, self.matrix_world, self.label, self.owner = obj, matrix, label, owner
        self.clearance = {}
        self.native = polygons and not owner and obj.type == 'MESH' and np.array_equal(matrix, np.eye(4))
        box = np.array(obj.bound_box) @ matrix[:3, :3].T + matrix[:3, 3]
        self.lo, self.hi = box.min(0), box.max(0)
        self.centre, self.radius = (self.lo+self.hi)*.5, np.linalg.norm(self.hi-self.lo)*.5

    mesh = cached_property(_eval_world_triangles)

    @cached_property
    def tree(self):
        if self.native:
            return BVHTree.FromObject(self.object, bpy.context.evaluated_depsgraph_get())
        if self.mesh: return BVHTree.FromPolygons(*(x.tolist() for x in self.mesh), all_triangles=True)

    def points(self, ids):
        if self.native:  # FromObject indexes polygons, FromPolygons uses loop triangles.
            mesh = self.object.data
            return np.array([mesh.vertices[j].co[:] for i in ids for j in mesh.polygons[int(i)].vertices])
        return self.mesh[0][self.mesh[1][ids]].reshape(-1, 3)

    def contains(self, other):
        if (other.lo < self.lo).any() or (other.hi > self.hi).any(): return False
        seed = other.centre[None, :]
        if any(self.tree.ray_cast(seed[0], d, max(2., 4*other.radius))[0] is None for d in ((0, 0, -1), (1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0))):
            return False
        return winding(seed, self.mesh[0][self.mesh[1]])[0] > .5


def surfaces(graph, owner, omit, cache, *, polygons=False):
    from ..job import Refused
    from .motion import _Instancers, _render_members
    from .stage import _drawn
    members, routes, parents = _render_members(bpy.context.view_layer), {}, _Instancers()
    for row in graph.object_instances:
        if row.is_instance: parents.remember(row)
        obj = row.object
        if obj.type not in {'MESH', 'CURVE', 'FONT', 'SURFACE', 'META'}: continue
        name = _inst_label(row)
        try:
            if not row.show_self or _drawn(row, graph, routes, members, parents) is None:
                omit('hidden from render', name)
                continue
            if obj.type == 'MESH' and not obj.data.polygons:
                omit('no faces', name)
                continue
            source = row.instance_object if row.is_instance else obj
            if source is None or source.data != obj.data:
                raise ValueError('instance geometry unavailable after iteration')
            who = owner(obj.original, name)
            if who is None: continue
            matrix, key = np.array(row.matrix_world, np.float32), (obj.original, name)
            item = cache.get(key)
            if item and np.array_equal(item.matrix_world, matrix):
                item.object = source  # Refresh the evaluated handle, never reuse an iterator object.
            else:
                item = Surface(source, matrix, name, who, polygons)
                if obj.type == 'MESH' and not obj.modifiers and not obj.data.shape_keys and not obj.data.animation_data:
                    cache[key] = item
            yield item
        except (Refused, *GEOMETRY_ERRORS) as error:
            omit(f'geometry unavailable ({error})', name)


def nearby_pairs(items, padding=0.):
    lo, hi = (np.array([getattr(s, key) for s in items]).T.copy() for key in ('lo', 'hi'))
    for i, a in enumerate(items):
        if not a.owner: continue
        near = (hi >= a.lo[:, None]-padding).all(0) & (lo <= a.hi[:, None]+padding).all(0)
        for j in np.flatnonzero(near):
            b = items[j]
            if not b.owner or j < i:
                yield a, b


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

    def owner(obj, label):
        if obj.type != 'MESH' or obj.name in ign_set or (ign_rx and ign_rx.search(obj.name)):
            return None
        return bool(want.search(obj.name) or want.search(label))

    saved_frame, sub = scene.frame_current, scene.frame_subframe
    try:
        for f in frame_list:
            scene.frame_set(int(f))
            dg = bpy.context.evaluated_depsgraph_get()
            items = list(surfaces(dg, owner, lambda *_: None, still))
            for a, b in nearby_pairs(items, max(0., padding)):
                ov = a.tree.overlap(b.tree)
                if ov:
                    rec = hits[a.label, b.label]
                    rec[1].add(int(f))
                    if len(ov) > rec[0]:
                        points = a.points(np.unique([i for i, _ in ov]))
                        rec[0], rec[2] = len(ov), points.mean(0).round(3).tolist()
    finally:
        scene.frame_set(saved_frame, subframe=sub)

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
