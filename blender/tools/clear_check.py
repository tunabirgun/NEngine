# SPDX-License-Identifier: GPL-3.0-or-later
"""Clearance and screen-overlap check for moving meshes against nearby solids across a shot.

Usage:
  blender --background MASTER.blend --python tools/clear_check.py -- \\
      'Flag 1|Flag 2' [--step 6] [--near 0.6] [--start 1] [--end 240] [--out clear.json]

Reports for each moving piece and neighbour: crossing triangle count, penetration depth (cm),
smallest 3D gap (cm), and when a camera is active, 2D screen-space gap (pixels) and overlapping
pixel count between moving pieces.
"""
import argparse
from collections import defaultdict
import json
import re
import sys
from pathlib import Path

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np


def _hull_2d(p):
    p = p[np.lexsort((p[:, 1], p[:, 0]))]
    out = []
    for q in (p, p[::-1]):
        h = []
        for x in q:
            while (len(h) > 1
                   and (h[-1][0] - h[-2][0]) * (x[1] - h[-2][1]) - (h[-1][1] - h[-2][1]) * (x[0] - h[-2][0]) <= 0):
                h.pop()
            h.append(x)
        out += h[:-1]
    return np.array(out, float)


def _apart_2d(p, q):
    """Widest separating strip in pixels between two 2D convex hulls (negative = overlap)."""
    best = -1e9
    for h in (p, q):
        e = np.roll(h, -1, 0) - h
        e = e / np.maximum(np.linalg.norm(e, axis=1), 1e-9)[:, None]
        k = np.column_stack((e[:, 1], -e[:, 0]))
        u, v = p @ k.T, q @ k.T
        best = max(best, float(np.maximum(u.min(0) - v.max(0), v.min(0) - u.max(0)).max()))
    return best


def _cover_pixels(p, t, q, u):
    """Count integer screen pixels covered by both triangle meshes."""
    lo = np.maximum(p.min(0), q.min(0))
    hi = np.minimum(p.max(0), q.max(0))
    size = np.ceil(hi - lo).astype(int) + 1
    if (size < 2).any():
        return 0
    grids = []
    for x, y in ((p, t), (q, u)):
        m = np.zeros(tuple(size), bool)
        T = x[y]
        for i in range(10):
            for j in range(10 - i):
                k = np.floor((T[:, 0] * (i + .3) + T[:, 1] * (j + .3) + T[:, 2] * (9.4 - i - j)) / 10. - lo).astype(int)
                g = ((k >= 0) & (k < size)).all(1)
                m[k[g, 0], k[g, 1]] = True
        grids.append(m)
    return int((grids[0] & grids[1]).sum())


def _world_tris(obj, dg):
    ev = obj.evaluated_get(dg)
    me = ev.to_mesh()
    try:
        n = len(me.vertices)
        if not n:
            return None
        v = np.empty(3 * n, np.float32)
        me.vertices.foreach_get('co', v)
        M = np.array(ev.matrix_world, np.float32)
        me.calc_loop_triangles()
        nt = len(me.loop_triangles)
        if not nt:
            return None
        t = np.empty(3 * nt, np.int32)
        me.loop_triangles.foreach_get('vertices', t)
        return v.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3], t.reshape(-1, 3)
    finally:
        ev.to_mesh_clear()


def run_clear_check(scene, pattern, *, step=6, near=0.6, start=None, end=None, width=None, height=None):
    want = re.compile(pattern)
    mine = [
        o for o in scene.objects
        if o.type == 'MESH' and want.search(o.name)
        and (not o.hide_render or o.animation_data is not None
             or (o.parent is not None and o.parent.animation_data is not None))
    ]
    f0 = scene.frame_start if start is None else int(start)
    f1 = scene.frame_end if end is None else int(end)
    frames = list(range(f0, f1 + 1, max(1, int(step))))

    cam = scene.camera
    shot = None
    if cam is not None and cam.type == 'CAMERA' and cam.data is not None:
        W = int(width or scene.render.resolution_x)
        H = int(height or scene.render.resolution_y)
        bpy.context.view_layer.update()
        P = np.array(cam.calc_matrix_camera(bpy.context.evaluated_depsgraph_get(), x=W, y=H) @ cam.matrix_world.inverted(), float)

        def shot(p):
            q = np.column_stack((p, np.ones(len(p)))) @ P.T
            w = np.maximum(q[:, 3], .1)
            return np.column_stack(((q[:, 0] / w + 1.) * W / 2., (1. - q[:, 1] / w) * H / 2.))

    path = {o.name: [] for o in mine}
    for f in frames:
        scene.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        for o in mine:
            if o.hide_render or (o.parent is not None and o.parent.hide_render):
                path[o.name].append(None)
                continue
            path[o.name].append(_world_tris(o, dg))

    path = {n: pts for n, pts in path.items() if any(p is not None for p in pts)}
    if not path:
        print('CLEAR moving=0 (no matching mesh objects)')
        return []

    scene.frame_set(f0)
    dg = bpy.context.evaluated_depsgraph_get()
    boxes = {
        n: (
            np.min([v.min(0) for entry in pts if entry is not None for v, _ in (entry,)], 0) - near,
            np.max([v.max(0) for entry in pts if entry is not None for v, _ in (entry,)], 0) + near,
        )
        for n, pts in path.items()
    }
    still = []
    mine_set = set(mine)
    for o in scene.objects:
        if o.type != 'MESH' or o in mine_set or o.hide_render or not len(o.data.vertices):
            continue
        got = _world_tris(o, dg)
        if got is None:
            continue
        v, t = got
        c = v[t]
        k = np.zeros(len(t), bool)
        for lo, hi in boxes.values():
            k |= ((c.min(1) < hi) & (c.max(1) > lo)).all(1)
        if k.any():
            still.append((o.name, v, t[k], BVHTree.FromPolygons(v.tolist(), t[k].tolist(), epsilon=0.)))

    rest_xy = {o.name: np.array([[q.co.x, q.co.y, 0.] for q in o.data.vertices]) for o in mine}
    res = defaultdict(lambda: [0, 0., 1e9, 1e9, 0, None, 0., 0, 0])

    for i, f in enumerate(frames):
        now = [
            (n, *pts[i], BVHTree.FromPolygons(pts[i][0].tolist(), pts[i][1].tolist(), epsilon=0.))
            for n, pts in path.items() if i < len(pts) and pts[i] is not None
        ]
        proj = {n: shot(v) for n, v, _, _ in now} if shot is not None else {}
        hulls = {n: _hull_2d(p) for n, p in proj.items() if len(p) >= 3}

        for k, (n, v, t, b) in enumerate(now):
            for m, w, u, c in still + now[:k]:
                if n in hulls and m in hulls:
                    r = res[n, m]
                    g = _apart_2d(hulls[n], hulls[m])
                    if g < 0:
                        c0 = _cover_pixels(proj[n], t, proj[m], u)
                        r[7] = max(r[7], c0)
                        r[8] += int(c0 > 3)
                        g = 0. if c0 else .5
                    r[3] = min(r[3], g)
                ov = b.overlap(c)
                if ov:
                    r = res[n, m]
                    r[0] = max(r[0], len(ov))
                    r[4] += 1
                    hit_v = np.unique(t[np.unique([q[0] for q in ov])])
                    if n in rest_xy and len(hit_v) and hit_v.max() < len(rest_xy[n]):
                        r[6] = max(r[6], float(np.linalg.norm(rest_xy[n][hit_v], axis=1).max()))
                    ids = np.unique([q[1] for q in ov])
                    T = w[u[ids]]
                    nn = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
                    nn /= np.maximum(np.linalg.norm(nn, axis=1), 1e-12)[:, None]
                    mid = T.mean((0, 1))
                    e = (v[hit_v] - mid) @ nn.T
                    d = 100.0 * float(np.minimum(e.max(0), -e.min(0)).max())
                    if d > r[1]:
                        r[1] = d
                        r[5] = (f, [round(float(x), 3) for x in mid])
                else:
                    d = min((g[3] for g in (c.find_nearest(Vector(q), near) for q in v[::7]) if g[3] is not None), default=1e9)
                    if d < 1e8 or m in hulls:
                        r = res[n, m]
                        r[2] = min(r[2], d * 100.0)

    out = []
    for (n, m), r in sorted(res.items(), key=lambda q: -q[1][1]):
        row = dict(
            a=n, b=m, max_triangles=r[0], depth_cm=round(r[1], 1),
            min_gap_cm=round(r[2], 1) if r[2] < 1e8 else None,
            min_screen_px=round(r[3], 1) if r[3] < 1e8 else None,
            crossing_frames=r[4], total_frames=len(frames), worst=r[5],
            max_axis_cm=round(100.0 * r[6], 1), max_cover_px=r[7], cover_frames=r[8],
        )
        out.append(row)
        status = f"crossing {r[0]} tris in {r[4]}/{len(frames)} frames, {r[1]:.1f} cm at {r[5]}" if r[0] else 'never touching'
        gap_s = f'{r[2]:.1f} cm' if r[2] < 1e8 else f'over {near * 100:.0f} cm'
        px_s = f'{r[3]:.0f} px' if r[3] < 1e8 else '-'
        print(f'CLEAR {n} | {m} | {status} | gap {gap_s} | picture {px_s}')
    return out


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description='Clearance check for moving pieces against nearby solids')
    ap.add_argument('pattern', help='Regex matching moving mesh object names')
    ap.add_argument('--step', type=int, default=6, help='Frame step (default: 6)')
    ap.add_argument('--near', type=float, default=0.6, help='Search radius around swept boxes in metres (default: 0.6)')
    ap.add_argument('--start', type=int, help='First frame (default: scene.frame_start)')
    ap.add_argument('--end', type=int, help='Last frame (default: scene.frame_end)')
    ap.add_argument('--width', type=int, help='Override projection width in pixels')
    ap.add_argument('--height', type=int, help='Override projection height in pixels')
    ap.add_argument('--out', help='Optional JSON output path')
    args = ap.parse_args(argv)

    rows = run_clear_check(
        bpy.context.scene, args.pattern,
        step=args.step, near=args.near, start=args.start, end=args.end,
        width=args.width, height=args.height,
    )
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(rows, indent=1, ensure_ascii=False))


if __name__ == '__main__':
    main()
