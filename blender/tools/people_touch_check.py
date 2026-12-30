# SPDX-License-Identifier: GPL-3.0-or-later
"""Body-part solid contact check for animated rigged actors against scene geometry and each other.

Usage:
  blender --background MASTER.blend --python tools/people_touch_check.py -- \\
      [--step 24] [--start 1] [--end 240] [--min-depth-mm 0.0] [--out people-touch.json]

Classifies each actor triangle by its dominant bone (`hand`, `arm`, `foot`, `leg`, `seat`,
`trunk`, `head`, `thing`) and reports contacts against static solids, moving solids, other
actors and carried props against the actor's own body, with penetration depth in millimetres.
"""
import argparse
from collections import defaultdict
import json
import re
import sys
import time
from pathlib import Path

import bpy
from mathutils.bvhtree import BVHTree
import numpy as np

BLENDER_ROOT = Path(__file__).resolve().parents[1]
if str(BLENDER_ROOT) not in sys.path:
    sys.path.insert(0, str(BLENDER_ROOT))

from nengine.checks.contacts import penetration_depth_mm

PART_RULES = (
    ('hand', '_hand'),
    ('arm', '_elbow|_arm|_shoulder'),
    ('foot', '_foot|_toe'),
    ('leg', '_knee|_shin|_calf|_ankle'),
    ('seat', 'hip|hem|pelvis|thigh|root'),
    ('trunk', 'spine|chest|torso'),
    ('head', 'neck|head|jaw|eye'),
)
_BODY_PREFIXES = (
    'left_', 'right_', 'spine', 'neck', 'head', 'hips', 'hem_', 'eye', 'jaw', 'root', 'pelvis',
)
DEFAULT_IGNORE = r'foam|splash|wake|stain(?!less|ed)|puddle|halo|glow|steam|smoke|flame|spill'


def _body_part(bone_name):
    for label, pattern in PART_RULES:
        if re.search(pattern, bone_name):
            return label
    return 'thing'


def _tri_bvh(tri_coords):
    n = len(tri_coords)
    return BVHTree.FromPolygons(
        tri_coords.reshape(-1, 3).tolist(),
        np.arange(3 * n).reshape(-1, 3).tolist(),
        epsilon=0.0,
    )


def _eval_triangles(obj, dg):
    ev = obj.evaluated_get(dg)
    me = ev.to_mesh()
    try:
        nv = len(me.vertices)
        if not nv:
            return None
        v = np.empty(3 * nv, np.float32)
        me.vertices.foreach_get('co', v)
        M = np.array(ev.matrix_world, np.float32)
        v = v.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]
        me.calc_loop_triangles()
        nt = len(me.loop_triangles)
        if not nt:
            return None
        t = np.empty(3 * nt, np.int32)
        me.loop_triangles.foreach_get('vertices', t)
        return v, t.reshape(-1, 3)
    finally:
        ev.to_mesh_clear()


def _actor_metadata(obj):
    me = obj.data
    groups = {vg.index: vg.name for vg in obj.vertex_groups}
    bones = [
        groups[max(v.groups, key=lambda q: q.weight).group] if len(v.groups) else ''
        for v in me.vertices
    ]
    has_hands = any('left_hand' in name or 'right_hand' in name for name in groups.values())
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


def _is_dynamic(obj):
    return (
        obj.animation_data is not None
        or any(m.type in ('NODES', 'ARMATURE') for m in obj.modifiers)
        or (obj.data is not None and obj.data.shape_keys is not None)
    )


def run_people_touch_check(
    scene,
    *,
    step=24,
    start=None,
    end=None,
    actors=None,
    ignore_pattern=DEFAULT_IGNORE,
    min_depth_mm=0.0,
):
    """Run body-part split contact checks for all rigged actors across the frame range."""
    t0 = time.time()
    ign_rx = re.compile(ignore_pattern, re.I) if ignore_pattern else None
    f0 = int(scene.frame_start if start is None else start)
    f1 = int(scene.frame_end if end is None else end)
    frames = list(range(f0, f1 + 1, max(1, int(step))))

    def _valid(obj):
        is_actor = obj.parent is not None and obj.parent.type == 'ARMATURE'
        return (
            obj.type == 'MESH'
            and obj.data is not None
            and len(obj.data.vertices) > 0
            and (is_actor or _is_dynamic(obj) or not obj.hide_render)
            and (ign_rx is None or not ign_rx.search(obj.name))
        )

    if actors is None:
        actor_list = [o for o in scene.objects if _valid(o) and o.parent is not None and o.parent.type == 'ARMATURE']
    else:
        actor_list = [o for o in actors if _valid(o)]
    actor_set = set(actor_list)
    solid_list = [o for o in scene.objects if _valid(o) and o not in actor_set]

    parts = {o.name: _actor_metadata(o) for o in actor_list}
    hits = defaultdict(lambda: [0, 0.0, [], None])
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

    def split_note(actor_name, what, tri_coords, bone_list, tri_idx, frame, other_tris):
        labels = np.array([_body_part(bone_list[int(i)]) for i in tri_idx])
        for lbl in np.unique(labels):
            sel = tri_idx[labels == lbl]
            note(f'{actor_name}: {lbl}', what, tri_coords[sel], frame, other_tris)

    try:
        scene.frame_set(frames[0])
        dg0 = bpy.context.evaluated_depsgraph_get()
        st_tris, st_who, st_names, dyn_solids = [], [], [], []
        for obj in solid_list:
            if _is_dynamic(obj):
                dyn_solids.append(obj)
                continue
            got = _eval_triangles(obj, dg0)
            if got is None:
                continue
            tc = got[0][got[1]]
            wid = len(st_names)
            st_names.append(obj.name)
            st_tris.append(tc)
            st_who.append(np.full(len(tc), wid, int))
        if st_tris:
            all_st = np.concatenate(st_tris)
            all_who = np.concatenate(st_who)
            st_bvh = _tri_bvh(all_st)
            by_solid = {i: all_st[all_who == i] for i in range(len(st_names))}
        else:
            all_st = all_who = st_bvh = None
            by_solid = {}

        for frame in frames:
            scene.frame_set(frame)
            dg = bpy.context.evaluated_depsgraph_get()
            dyn_now = []
            for obj in dyn_solids:
                if obj.hide_render or (obj.parent is not None and obj.parent.hide_render):
                    continue
                got = _eval_triangles(obj, dg)
                if got is not None:
                    tc = got[0][got[1]]
                    dyn_now.append((obj.name, tc, _tri_bvh(tc), tc.min((0, 1)), tc.max((0, 1))))

            now = []
            for obj in actor_list:
                if obj.hide_render or (obj.parent is not None and obj.parent.hide_render):
                    continue
                got = _eval_triangles(obj, dg)
                if got is None:
                    continue
                meta_tris = parts[obj.name][0]
                tc = got[0][meta_tris] if len(meta_tris) == len(got[1]) else got[0][got[1]]
                now.append((obj.name, tc, _tri_bvh(tc), tc.min((0, 1)), tc.max((0, 1))))

            for i, (name, tc, bvh, lo, hi) in enumerate(now):
                _, carried, hand, bones = parts[name]
                if st_bvh is not None:
                    ov = np.array(bvh.overlap(st_bvh)).reshape(-1, 2)
                    if len(ov):
                        for wid in np.unique(all_who[ov[:, 1]]):
                            sel = np.unique(ov[all_who[ov[:, 1]] == wid, 0])
                            split_note(name, st_names[int(wid)], tc, bones, sel, frame, by_solid[int(wid)])
                for d_name, d_tc, d_bvh, d_lo, d_hi in dyn_now:
                    if (lo > d_hi).any() or (d_lo > hi).any():
                        continue
                    ov = np.array(bvh.overlap(d_bvh)).reshape(-1, 2)
                    if len(ov):
                        split_note(name, f'MOVING {d_name}', tc, bones, np.unique(ov[:, 0]), frame, d_tc)
                if len(carried) == len(tc) and carried.any():
                    body_mask = ~carried & ~hand
                    if body_mask.any():
                        ov = np.array(_tri_bvh(tc[carried]).overlap(_tri_bvh(tc[body_mask]))).reshape(-1, 2)
                        if len(ov):
                            src = np.flatnonzero(carried)[ov[:, 0]]
                            b_arr = np.array([bones[int(x)] for x in src])
                            for b_name in np.unique(b_arr):
                                note(name, f'self: {b_name}', tc[np.unique(src[b_arr == b_name])], frame, tc[body_mask])
                for name2, tc2, bvh2, lo2, hi2 in now[:i]:
                    if (lo > hi2).any() or (lo2 > hi).any():
                        continue
                    ov = np.array(bvh.overlap(bvh2)).reshape(-1, 2)
                    if len(ov):
                        split_note(name, f'ACTOR {name2}', tc, bones, np.unique(ov[:, 0]), frame, tc2)
    finally:
        scene.frame_set(saved_frame)

    rows = [
        dict(
            key=f'{who} | {what}',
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
        if rec[3][2] >= float(min_depth_mm)
    ]
    print(f'PEOPLE_TOUCH actors={len(actor_list)} frames={len(frames)} faults={len(rows)} ({time.time() - t0:.1f}s)')
    return dict(
        time=t0,
        actors=len(actor_list),
        frames=len(frames),
        faults=rows,
        allowed=[],
    )


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description='Body-part solid contact check for rigged actors')
    ap.add_argument('--step', type=int, default=24, help='Frame step (default: 24)')
    ap.add_argument('--start', type=int, help='First frame (default: scene.frame_start)')
    ap.add_argument('--end', type=int, help='Last frame (default: scene.frame_end)')
    ap.add_argument('--ignore', default=DEFAULT_IGNORE, help='Regex of soft/FX object names to skip')
    ap.add_argument('--min-depth-mm', type=float, default=0.0, help='Minimum penetration depth in mm')
    ap.add_argument('--out', help='Optional JSON output path')
    args = ap.parse_args(argv)

    report = run_people_touch_check(
        bpy.context.scene,
        step=args.step,
        start=args.start,
        end=args.end,
        ignore_pattern=args.ignore,
        min_depth_mm=args.min_depth_mm,
    )
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=1, ensure_ascii=False))
    else:
        for row in report['faults']:
            print(f"  TOUCH {row['key']}: {row['depth_mm']} mm, {row['max_triangles']} tris, "
                  f"frame {row['worst_frame']} ({row['frames']} frames)")


if __name__ == '__main__':
    main()
