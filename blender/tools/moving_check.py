# SPDX-License-Identifier: GPL-3.0-or-later
"""Moving-object overlap check across an animated Blender scene.

Usage:
  blender --background MASTER.blend --python tools/moving_check.py -- \\
      [--pattern auto] [--step 24] [--least-cm 2.0] [--min-px 25.0] \\
      [--start 1] [--end 240] [--ignore REGEX] [--cover-pattern REGEX] \\
      [--split 0 1] [--out checks/touch-day.json]

Detects moving mesh instances automatically (`--pattern auto`) or by regex against
`parent / object` labels, and checks every sampled frame for overlaps against standing
geometry and other moving pieces. Writes JSON in the schema read by `tools/gate.py`.
"""
import argparse
from collections import defaultdict
import json
import re
import sys
import time
from pathlib import Path

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np

DEFAULT_IGNORE = (
    r'foam|splash|wake|stain(?!less|ed)|puddle|halo|glow|steam|vapour|exhaust|smoke|'
    r'flame|ember|own light|spill'
)


def _inst_label(inst):
    if inst.is_instance and inst.parent:
        return f'{inst.parent.original.name} / {inst.object.original.name}'
    return inst.object.original.name


def _unit_name(name):
    return name.split(' / ', 1)[0] if ' / ' in name else name


def _world_mesh(inst):
    me = inst.object.to_mesh()
    try:
        n = len(me.vertices)
        if not n:
            return None
        v = np.empty(3 * n, np.float32)
        me.vertices.foreach_get('co', v)
        M = np.array(inst.matrix_world, np.float32)
        me.calc_loop_triangles()
        nt = len(me.loop_triangles)
        if not nt:
            return None
        t = np.empty(3 * nt, np.int32)
        me.loop_triangles.foreach_get('vertices', t)
        return (v.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]).astype(np.float32), t.reshape(-1, 3)
    finally:
        inst.object.to_mesh_clear()


def _build_tree(parts):
    base, V, T, O = 0, [], [], []
    for k, (v, t) in enumerate(parts):
        V.append(v)
        T.append(t + base)
        O.append(np.full(len(t), k, np.int32))
        base += len(v)
    if not V:
        return None, np.zeros((0, 3), np.float32), np.zeros((0, 3), np.int32), np.zeros(0, np.int32)
    V, T, O = map(np.concatenate, (V, T, O))
    return BVHTree.FromPolygons(V.tolist(), T.tolist(), epsilon=0.), V, T, O


def _cover_pixels(p, t, q, u):
    """Count integer screen pixels covered by both projected triangle meshes."""
    lo = np.maximum(p.min(0), q.min(0))
    hi = np.minimum(p.max(0), q.max(0))
    size = np.ceil(hi - lo).astype(int) + 1
    if (size < 2).any():
        return 0
    grids = []
    for verts, tris in ((p, t), (q, u)):
        m = np.zeros(tuple(size), bool)
        T = verts[tris]
        for i in range(10):
            for j in range(10 - i):
                k = np.floor(
                    (T[:, 0] * (i + .3) + T[:, 1] * (j + .3) + T[:, 2] * (9.4 - i - j)) / 10. - lo
                ).astype(int)
                ok = ((k >= 0) & (k < size)).all(1)
                m[k[ok, 0], k[ok, 1]] = True
        grids.append(m)
    return int((grids[0] & grids[1]).sum())


def _camera_projector(scene, width=None, height=None):
    cam = scene.camera
    if cam is None or cam.type != 'CAMERA' or cam.data is None:
        return None, None
    W = int(width or scene.render.resolution_x)
    H = int(height or scene.render.resolution_y)
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    P = np.array(cam.calc_matrix_camera(dg, x=W, y=H) @ cam.matrix_world.inverted(), float)
    eye = np.array(cam.matrix_world.translation, float)

    def shot(pts):
        q = np.column_stack((pts, np.ones(len(pts)))) @ P.T
        w = np.maximum(q[:, 3], .1)
        return np.column_stack(((q[:, 0] / w + 1.) * W / 2., (1. - q[:, 1] / w) * H / 2.))

    return shot, eye


def run_moving_check(
    scene,
    *,
    pattern='auto',
    step=24,
    least_cm=2.0,
    min_px=25.0,
    start=None,
    end=None,
    ignore_regex=DEFAULT_IGNORE,
    cover_pattern=None,
    split=(0, 1),
    width=None,
    height=None,
):
    t0 = time.time()
    f0 = int(scene.frame_start if start is None else start)
    f1 = int(scene.frame_end if end is None else end)
    frames = list(range(f0, f1 + 1, max(1, int(step))))
    split_k, split_n = int(split[0]), max(1, int(split[1]))
    frames = frames[split_k::split_n]

    skip_rx = re.compile(ignore_regex, re.I) if ignore_regex else None
    cover_rx = re.compile(cover_pattern) if cover_pattern else None
    auto = pattern == 'auto'

    if auto:
        probes = sorted({int(round(f)) for f in np.linspace(f0, f1, min(5, max(2, f1 - f0 + 1)))})
        first, moved_names = {}, set()
        for f in probes:
            scene.frame_set(f)
            seen_idx = defaultdict(int)
            for inst in bpy.context.evaluated_depsgraph_get().object_instances:
                o = inst.object
                if o.type != 'MESH' or o.original.hide_render:
                    continue
                if skip_rx and skip_rx.search(o.original.name):
                    continue
                lbl = _inst_label(inst)
                M = np.array(inst.matrix_world, float)
                bb = np.array(o.bound_box, float) @ M[:3, :3].T + M[:3, 3]
                key = (lbl, seen_idx[lbl])
                seen_idx[lbl] += 1
                bb0 = first.setdefault(key, bb)
                if np.abs(bb - bb0).max() > 0.002:
                    moved_names.add(lbl)
        is_moving = lambda lbl: lbl in moved_names
    else:
        want_rx = re.compile(pattern)
        is_moving = lambda lbl: bool(want_rx.search(lbl))

    scene.frame_set(f0)
    dg = bpy.context.evaluated_depsgraph_get()
    stand_names, stand_parts = [], []
    for inst in dg.object_instances:
        o = inst.object
        if o.type != 'MESH' or o.original.hide_render or not len(o.data.vertices):
            continue
        if skip_rx and skip_rx.search(o.original.name):
            continue
        lbl = _inst_label(inst)
        if not is_moving(lbl):
            got = _world_mesh(inst)
            if got is not None:
                stand_names.append(lbl)
                stand_parts.append(got)

    still = _build_tree(stand_parts)
    shot, eye = _camera_projector(scene, width, height)

    def is_visible(pt):
        if eye is None or still[0] is None:
            return True
        d = pt - eye
        r = float(np.linalg.norm(d))
        if r < 1e-6:
            return True
        hit = still[0].ray_cast(Vector(eye), Vector(d / r), r)
        return bool(hit[3] is None or r - hit[3] < 0.35)

    hits = defaultdict(lambda: [0, 0., 0, None, set(), 0., (False, 0.)])
    seen_units = set()
    Y_still = still[1][still[2]] if len(still[2]) else None

    def note(a_name, b_name, frame, X_a, Y_all, idx_a, idx_b, X_all):
        T = Y_all[idx_b][:60]
        nn = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0])
        nn /= np.maximum(np.linalg.norm(nn, axis=1), 1e-12)[:, None]
        z = X_a.reshape(-1, 3)
        e = z @ nn.T - (T.mean(1) * nn).sum(1)
        depth_cm = 100.0 * float(np.minimum(e.max(0), -e.min(0)).min())
        A = X_all[idx_a].reshape(-1, 3)
        B = Y_all[idx_b].reshape(-1, 3)
        lo = np.maximum(A.min(0), B.min(0))
        hi = np.minimum(A.max(0), B.max(0))
        mid = (lo + hi) / 2.0
        if shot is not None:
            box = np.array([[(lo, hi)[(k >> j) & 1][j] for j in range(3)] for k in range(8)])
            px = float(np.ptp(shot(box), axis=0).max())
        else:
            px = 999.0
        is_fault = bool(depth_cm >= least_cm and px > min_px and is_visible(mid))
        score = (is_fault, depth_cm)
        h = hits[a_name, b_name]
        h[0] += 1
        h[4].add(frame)
        if score > h[6]:
            h[1], h[2], h[3], h[5], h[6] = (
                depth_cm, len(idx_a), (frame, [round(float(x), 3) for x in mid]), px, score
            )

    for f in frames:
        scene.frame_set(f)
        dg = bpy.context.evaluated_depsgraph_get()
        now, who = [], []
        for inst in dg.object_instances:
            o = inst.object
            if o.type != 'MESH' or o.original.hide_render or not len(o.data.vertices):
                continue
            if skip_rx and skip_rx.search(o.original.name):
                continue
            lbl = _inst_label(inst)
            if is_moving(lbl):
                got = _world_mesh(inst)
                if got is not None:
                    now.append(got)
                    who.append(lbl)
                    seen_units.add(_unit_name(lbl))
        if not now:
            continue

        if cover_rx is not None and shot is not None:
            covered = [(n, shot(v), t, v) for n, (v, t) in zip(who, now) if cover_rx.search(n)]
            for i, (n, p, t, v) in enumerate(covered):
                for m_name, q, u, _ in covered[:i]:
                    px_cov = _cover_pixels(p, t, q, u)
                    if px_cov > 3:
                        h = hits[n, m_name + ' (screen overlap)']
                        h[0] += 1
                        h[4].add(f)
                        h[1] = max(h[1], least_cm)
                        h[3] = (f, [round(float(x), 3) for x in v.mean(0)])
                        h[5] = max(h[5], px_cov ** .5)
                        h[6] = (h[5] > min_px, h[1])

        m_tree = _build_tree(now)
        if m_tree[0] is None:
            continue
        X_now = m_tree[1][m_tree[2]]
        targets = [(m_tree, m_tree, m_tree[3], who, False)]
        if still[0] is not None:
            targets.insert(0, (m_tree, still, still[3], stand_names, True))
        for A, B, ob, nb, other in targets:
            ov = np.array(A[0].overlap(B[0]), np.int64).reshape(-1, 2)
            if not len(ov):
                continue
            g = np.column_stack((A[3][ov[:, 0]], ob[ov[:, 1]]))
            if not other:
                keep = g[:, 0] < g[:, 1]
                ov, g = ov[keep], g[keep]
            if not len(g):
                continue
            for pair in np.unique(g, axis=0):
                na, nb_name = who[pair[0]], nb[pair[1]]
                if _unit_name(na) == _unit_name(nb_name) and (
                    cover_rx is None or bool(cover_rx.search(na)) == bool(cover_rx.search(nb_name))
                ):
                    continue
                mask = (g == pair).all(1)
                ta, tb = np.unique(ov[mask, 0]), np.unique(ov[mask, 1])
                note(na, nb_name, f, X_now[A[3] == pair[0]], Y_still if other else X_now, ta, tb, X_now)

    faults, small = [], 0
    for (a_name, b_name), h in sorted(hits.items(), key=lambda q: -min(q[1][1], 30.0) * max(q[1][5], 1.0)):
        if h[3] is None:
            continue
        if h[6][0]:
            key = ' | '.join(sorted((a_name, b_name)))
            faults.append(dict(
                key=key, a=a_name, b=b_name,
                px=round(h[5], 1), cm=round(h[1], 1),
                at=h[3][1], frame=h[3][0], frames=len(h[4]), of=len(frames),
            ))
        else:
            small += 1

    print(f'MOVING objects={len(seen_units)} standing={len(stand_names)} faults={len(faults)} '
          f'small={small} ({time.time() - t0:.1f}s)')
    return dict(
        time=t0,
        limits=dict(cm=least_cm, px=min_px),
        faults=faults,
        allowed=[],
        small={'hidden or small': small},
        moving_objects=len(seen_units),
    )


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description='Moving-object overlap check across an animated scene')
    ap.add_argument('--pattern', default='auto', help='Regex of moving object names, or "auto" (default: auto)')
    ap.add_argument('--step', type=int, default=24, help='Frame step (default: 24)')
    ap.add_argument('--least-cm', type=float, default=2.0, help='Minimum overlap depth in cm (default: 2.0)')
    ap.add_argument('--min-px', type=float, default=25.0, help='Minimum screen-space size in pixels (default: 25.0)')
    ap.add_argument('--start', type=int, help='First frame (default: scene.frame_start)')
    ap.add_argument('--end', type=int, help='Last frame (default: scene.frame_end)')
    ap.add_argument('--ignore', default=DEFAULT_IGNORE, help='Regex of soft/FX object names to skip')
    ap.add_argument('--cover-pattern', help='Optional regex for thin moving cloths checked for 2D screen overlap')
    ap.add_argument('--split', type=int, nargs=2, default=(0, 1), metavar=('K', 'N'),
                    help='Process shard K of N over sampled frames')
    ap.add_argument('--width', type=int, help='Override projection width in pixels')
    ap.add_argument('--height', type=int, help='Override projection height in pixels')
    ap.add_argument('--out', help='Output JSON path (gate.py schema)')
    args = ap.parse_args(argv)

    report = run_moving_check(
        bpy.context.scene,
        pattern=args.pattern,
        step=args.step,
        least_cm=args.least_cm,
        min_px=args.min_px,
        start=args.start,
        end=args.end,
        ignore_regex=args.ignore,
        cover_pattern=args.cover_pattern,
        split=tuple(args.split),
        width=args.width,
        height=args.height,
    )
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=1, ensure_ascii=False))
    elif report['faults']:
        for r in report['faults']:
            print(f"  FAULT {r['key']}: {r['cm']} cm, {r['px']} px, frame {r['frame']} ({r['frames']}/{r['of']})")


if __name__ == '__main__':
    main()
