# SPDX-License-Identifier: GPL-3.0-or-later
"""Check that every seated rigged figure has a solid surface directly beneath its hips.

Usage:
  blender --background MASTER.blend --python tools/seated_check.py -- \\
      [--frames 1 120 240] [--min-gap 0.03] [--max-gap 0.20] [--out seated.json]

Identifies seated actors by hip height above the average knee height (`<= 0.22 m`), then casts
a ray straight down from the hips through other actors and ignored props to measure the gap to
the supporting seat.
"""
import argparse
import json
import sys
import time
from pathlib import Path

import bpy
from mathutils import Vector

DEFAULT_IGNORE_PREFIXES = ('Drink',)


def _find_actors(scene):
    return [
        o for o in scene.objects
        if o.type == 'MESH'
        and o.parent is not None
        and o.parent.type == 'ARMATURE'
        and 'hips' in o.parent.pose.bones
        and 'left_knee' in o.parent.pose.bones
        and 'right_knee' in o.parent.pose.bones
    ]


def run_seated_check(
    scene,
    *,
    frames=None,
    min_gap=0.03,
    max_gap=0.20,
    max_hip_above_knee=0.22,
    ray_distance=2.0,
    ignore_prefixes=DEFAULT_IGNORE_PREFIXES,
):
    """Verify every seated rigged figure rests on solid geometry within `[min_gap, max_gap]`."""
    t0 = time.time()
    frame_list = [int(f) for f in frames] if frames else [int(scene.frame_start)]
    actors = _find_actors(scene)
    own_names = {o.name for o in actors}
    prefixes = tuple(ignore_prefixes or ())

    saved_frame = scene.frame_current
    faults = []
    checked_seated = 0
    try:
        for frame in frame_list:
            scene.frame_set(frame)
            dg = bpy.context.evaluated_depsgraph_get()
            n_seated = 0
            bad_here = 0
            for actor in actors:
                if actor.hide_render or actor.parent.hide_render:
                    continue
                rig = actor.parent.evaluated_get(dg)
                W = rig.matrix_world
                bones = rig.pose.bones
                hip = W @ bones['hips'].head
                lk = W @ bones['left_knee'].head
                rk = W @ bones['right_knee'].head
                if hip.z - 0.5 * (lk.z + rk.z) > float(max_hip_above_knee):
                    continue
                n_seated += 1
                origin = hip + Vector((0.0, 0.0, -0.02))
                hit = None
                for _ in range(12):
                    ok, loc, _nor, _idx, ob, _m = scene.ray_cast(
                        dg, origin, Vector((0.0, 0.0, -1.0)), distance=float(ray_distance)
                    )
                    if not ok:
                        break
                    if ob.name in own_names or (prefixes and ob.name.startswith(prefixes)):
                        origin = loc + Vector((0.0, 0.0, -0.004))
                        continue
                    hit = (ob.name, loc)
                    break
                gap = float(hip.z - hit[1].z) if hit is not None else 9.0
                if gap > float(max_gap) or gap < float(min_gap):
                    bad_here += 1
                    faults.append(dict(
                        key=f'{actor.name} | seat@{frame}',
                        frame=frame,
                        actor=actor.name,
                        gap_m=round(gap, 3),
                        surface=hit[0] if hit is not None else None,
                        at=[round(float(v), 2) for v in (hip.x, hip.y, hip.z)],
                    ))
            checked_seated += n_seated
            print(f'SEATED frame={frame} seated={n_seated} unsupported={bad_here}')
    finally:
        scene.frame_set(saved_frame)

    return dict(
        time=t0,
        frames=frame_list,
        limits=dict(min_gap=float(min_gap), max_gap=float(max_gap)),
        seated_checks=checked_seated,
        faults=faults,
        allowed=[],
    )


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description='Check that every seated rigged figure has a seat beneath it')
    ap.add_argument('--frames', type=int, nargs='+', help='Frames to evaluate (default: scene.frame_start)')
    ap.add_argument('--min-gap', type=float, default=0.03, help='Minimum hip-to-seat gap in metres (default: 0.03)')
    ap.add_argument('--max-gap', type=float, default=0.20, help='Maximum hip-to-seat gap in metres (default: 0.20)')
    ap.add_argument('--max-hip-above-knee', type=float, default=0.22,
                    help='Seated detection threshold in metres (default: 0.22)')
    ap.add_argument('--out', help='Optional JSON output path')
    args = ap.parse_args(argv)

    report = run_seated_check(
        bpy.context.scene,
        frames=args.frames,
        min_gap=args.min_gap,
        max_gap=args.max_gap,
        max_hip_above_knee=args.max_hip_above_knee,
    )
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=1, ensure_ascii=False))
    else:
        for row in report['faults']:
            print(f"  UNSUPPORTED {row['actor']} frame={row['frame']} gap={row['gap_m']} m "
                  f"surface={row['surface']} at={row['at']}")


if __name__ == '__main__':
    main()
