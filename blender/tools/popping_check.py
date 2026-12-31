# SPDX-License-Identifier: GPL-3.0-or-later
"""Check that no object appears or vanishes where the active camera has line of sight.

Usage:
  blender --background MASTER.blend --python tools/popping_check.py -- \\
      [--start 1] [--end 240] [--soft-pattern REGEX] [--ignore-prefix PREFIX ...] [--out popping.json]

Inspects every `hide_render` keyframe toggle within the frame range. When the object (or a rigged
actor's hips/head/feet) projects inside the camera frame, casts rays from the camera through
transparent/soft objects to verify whether solid geometry hides the pop.
"""
import argparse
import json
import re
import sys
import time
from pathlib import Path

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

DEFAULT_SOFT = r'(?i)glass|window|fog|haze|lamp glow|glow|line|spray|smoke|steam'
DEFAULT_IGNORE_PREFIXES = ('Drink', 'Splash', 'Foam')


def _hide_fcurves(obj):
    act = obj.animation_data.action if obj.animation_data else None
    if act is None:
        return []
    out = []
    if hasattr(act, 'layers'):
        for layer in act.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    for fc in bag.fcurves:
                        if fc.data_path == 'hide_render':
                            out.append(fc)
    elif hasattr(act, 'fcurves'):
        for fc in act.fcurves:
            if fc.data_path == 'hide_render':
                out.append(fc)
    return out


def _line_of_sight(scene, dg, cam, pt, own_names, soft_rx):
    origin = cam.evaluated_get(dg).matrix_world.translation.copy()
    delta = pt - origin
    left = delta.length - 0.21
    if left <= 0.0:
        return True
    direction = delta.normalized()
    origin = origin + direction * 0.2
    for _ in range(12):
        hit, at, _n, _i, ob, _m = scene.ray_cast(dg, origin, direction, distance=max(0.01, left))
        if not hit:
            return True
        if ob.name not in own_names and not (soft_rx and soft_rx.search(ob.name)) and not ob.hide_render:
            return False
        left -= (at - origin).length + 0.02
        origin = at + direction * 0.02
        if left <= 0.0:
            return True
    return False


def run_popping_check(
    scene,
    *,
    start=None,
    end=None,
    soft_pattern=DEFAULT_SOFT,
    ignore_prefixes=DEFAULT_IGNORE_PREFIXES, quiet=False,
):
    """Detect visible `hide_render` appear/disappear transitions inside the camera frustum."""
    t0 = time.time()
    cam = scene.camera
    if cam is None:
        raise ValueError('Scene has no active camera')
    f0 = int(scene.frame_start if start is None else start)
    f1 = int(scene.frame_end if end is None else end)
    soft_rx = re.compile(soft_pattern) if soft_pattern else None
    prefixes = tuple(ignore_prefixes or ())

    todo = {}
    key_count = 0
    for obj in scene.objects:
        for fc in _hide_fcurves(obj):
            key_count += 1
            pts = sorted((float(kp.co[0]), float(kp.co[1])) for kp in fc.keyframe_points)
            for (_, v0), (fb, v1) in zip(pts, pts[1:]):
                if (v0 > 0.5) != (v1 > 0.5) and f0 < fb <= f1:
                    check_frame = int(round(fb)) - (1 if v1 > 0.5 else 0)
                    todo.setdefault(check_frame, []).append((obj, v1 < 0.5))

    saved_frame = scene.frame_current
    faults = []
    hidden = 0
    try:
        for frame in sorted(todo):
            scene.frame_set(frame)
            dg = bpy.context.evaluated_depsgraph_get()
            for obj, appears in todo[frame]:
                if prefixes and obj.name.startswith(prefixes):
                    continue
                rigged = obj.parent is not None and obj.parent.type == 'ARMATURE'
                holder = (obj.parent if rigged else obj).evaluated_get(dg)
                if rigged and 'hips' in holder.pose.bones:
                    sample_pts = [
                        holder.matrix_world @ holder.pose.bones[b].head
                        for b in ('hips', 'head', 'left_foot', 'right_foot')
                        if b in holder.pose.bones
                    ]
                elif not rigged and holder.type == 'MESH' and len(holder.data.polygons) >= 4:
                    faces = holder.data.polygons
                    sample_pts = [holder.matrix_world @ faces[i].center for i in range(0, len(faces), max(1, len(faces)//16))]
                else:
                    sample_pts = [holder.matrix_world @ Vector(c) for c in holder.bound_box]
                if not sample_pts:
                    continue
                views = [world_to_camera_view(scene, cam, pt) for pt in sample_pts]
                inside = [
                    pt for pt, w in zip(sample_pts, views)
                    if 0.0 < w.x < 1.0 and 0.0 < w.y < 1.0 and w.z > 0.0
                ]
                if not inside:
                    continue
                own = {obj.name}
                seen = [pt for pt in inside if _line_of_sight(scene, dg, cam, pt, own, soft_rx)]
                if seen:
                    views = [world_to_camera_view(scene, cam, pt) for pt in seen]
                    faults.append(dict(
                        key=f'{obj.name} | pop@{frame}',
                        frame=frame,
                        object=obj.name,
                        event='appears' if appears else 'vanishes',
                        u=round(sum(w.x for w in views) / len(views), 3),
                        v=round(1.0 - sum(w.y for w in views) / len(views), 3),
                        seen_points=len(seen),
                        size_px=max((max(a)-min(a))*n for a, n in zip(zip(*views), (scene.render.resolution_x, scene.render.resolution_y)))*scene.render.resolution_percentage/100,
                        total_points=len(sample_pts),
                        distance_m=round(min(w.z for w in views), 1),
                    ))
                else:
                    hidden += 1
    finally:
        scene.frame_set(saved_frame)

    if not quiet:
        print(f'POP keys={key_count} hidden={hidden} seen={len(faults)} ({time.time() - t0:.1f}s)')
    return dict(
        time=t0,
        keys=key_count,
        hidden=hidden,
        faults=faults,
        allowed=[],
    )


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description='Detect objects appearing or vanishing in camera line of sight')
    ap.add_argument('--start', type=int, help='First frame (default: scene.frame_start)')
    ap.add_argument('--end', type=int, help='Last frame (default: scene.frame_end)')
    ap.add_argument('--soft-pattern', default=DEFAULT_SOFT, help='Regex of see-through object names')
    ap.add_argument('--ignore-prefix', action='append', dest='ignore_prefixes',
                    help='Object name prefix to skip (repeatable)')
    ap.add_argument('--out', help='Optional JSON output path')
    args = ap.parse_args(argv)

    prefixes = tuple(args.ignore_prefixes) if args.ignore_prefixes else DEFAULT_IGNORE_PREFIXES
    report = run_popping_check(
        bpy.context.scene,
        start=args.start,
        end=args.end,
        soft_pattern=args.soft_pattern,
        ignore_prefixes=prefixes,
    )
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=1, ensure_ascii=False))
    else:
        for row in report['faults']:
            print(f"  SEEN {row['frame']} {row['object']} ({row['event']}) "
                  f"uv=({row['u']}, {row['v']}) {row['seen_points']}/{row['total_points']} at {row['distance_m']} m")


if __name__ == '__main__':
    main()
