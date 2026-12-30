# SPDX-License-Identifier: GPL-3.0-or-later
"""Static solid-overlap and floating-object check on an assembled Blender scene.

Usage:
  blender --background MASTER.blend --python tools/solid_check.py -- \\
      [--out checks/solid-day.json] [--frame 1] [--least-cm 2.0] [--min-px 25.0] \\
      [--min-piece-px 4.0] [--group-m 0.0] [--ignore REGEX] [--check-floating]

Writes JSON in the schema read by tools/gate.py:
  {"time": <epoch>, "limits": {"cm": ..., "px": ...}, "faults": [...], "allowed": [], "small": {...}}
"""
import argparse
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
    r'Glow|CandleGlow|leaf|leaves|foliage|frond|crown|ivy|petal|grass|'
    r'stain(?!less|ed)|poster|puddle|decal|water|foam|splash|wake|smoke|steam|halo|spill'
)


def _inst_label(inst):
    if inst.is_instance and inst.parent:
        return f'{inst.parent.original.name} / {inst.object.original.name}'
    return inst.object.original.name


def _eval_mesh(inst):
    me = inst.object.to_mesh()
    try:
        n = len(me.vertices)
        if not n:
            return None
        v = np.empty(3 * n, np.float32)
        me.vertices.foreach_get('co', v)
        M = np.array(inst.matrix_world, np.float32)
        v = v.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]
        me.calc_loop_triangles()
        nt = len(me.loop_triangles)
        if not nt:
            return None
        t = np.empty(3 * nt, np.int32)
        me.loop_triangles.foreach_get('vertices', t)
        mat = me.materials[0].name if len(me.materials) and me.materials[0] else ''
        return v, t.reshape(-1, 3), mat
    finally:
        inst.object.to_mesh_clear()


def _camera_projector(scene, width=None, height=None):
    cam = scene.camera
    if cam is None or cam.type != 'CAMERA' or cam.data is None:
        return None, None, 0, 0
    W = int(width or scene.render.resolution_x)
    H = int(height or scene.render.resolution_y)
    dg = bpy.context.evaluated_depsgraph_get()
    P = np.array(cam.calc_matrix_camera(dg, x=W, y=H) @ cam.matrix_world.inverted(), float)
    eye = np.array(cam.matrix_world.translation, float)

    def shot(p):
        q = np.column_stack((p, np.ones(len(p)))) @ P.T
        w = np.maximum(q[:, 3], .1)
        return np.column_stack(((q[:, 0] / w + 1.) * W / 2., (1. - q[:, 1] / w) * H / 2.)), q[:, 3]

    return shot, eye, W, H


def run_solid_check(
    scene,
    *,
    frame=None,
    least_cm=2.0,
    min_px=25.0,
    min_piece_px=4.0,
    group_m=0.0,
    ignore_regex=DEFAULT_IGNORE,
    width=None,
    height=None,
    check_floating=False,
    touch_m=0.025,
):
    t0 = time.time()
    scene.frame_set(int(scene.frame_start if frame is None else frame))
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    skip_rx = re.compile(ignore_regex, re.I) if ignore_regex else None

    V, T, L, names, parents = [], [], [], [], []
    base = 0
    for inst in dg.object_instances:
        o = inst.object
        orig = o.original
        if o.type != 'MESH' or orig.hide_render:
            continue
        lbl = _inst_label(inst)
        if skip_rx and skip_rx.search(lbl):
            continue
        got = _eval_mesh(inst)
        if got is None:
            continue
        v, t, mat = got
        if skip_rx and mat and skip_rx.search(mat):
            continue
        idx = len(names)
        names.append(lbl)
        parent_key = inst.parent.original.name if (inst.is_instance and inst.parent) else (
            orig.parent.name if orig.parent else ''
        )
        parents.append(parent_key)
        V.append(v)
        T.append(t + base)
        L.append(np.full(len(v), idx, np.int32))
        base += len(v)

    if not V:
        return dict(time=t0, limits=dict(cm=least_cm, px=min_px), faults=[], allowed=[],
                    small={'hidden or small': 0}, floating=[])

    V = np.concatenate(V)
    T = np.concatenate(T)
    L = np.concatenate(L)
    n = len(names)
    lo = np.full((n, 3), 1e9, float)
    hi = np.full((n, 3), -1e9, float)
    np.minimum.at(lo, L, V)
    np.maximum.at(hi, L, V)

    shot, eye, W, H = _camera_projector(scene, width, height)
    if shot is not None:
        corners = np.stack([np.where(np.array([(i >> k) & 1 for k in range(3)], bool), hi, lo) for i in range(8)], 1)
        q, w = shot(corners.reshape(-1, 3))
        q, w = q.reshape(n, 8, 2), w.reshape(n, 8)
        size = np.ptp(q, axis=1).max(1)
        ok = ((hi[:, 0] > -1e8) & (w.max(1) > 0) & (size >= min_piece_px)
              & (q[..., 0].max(1) > 0) & (q[..., 0].min(1) < W)
              & (q[..., 1].max(1) > 0) & (q[..., 1].min(1) < H))
    else:
        size = np.full(n, 999.0)
        ok = hi[:, 0] > -1e8

    # Optional parent grouping for small sub-parts of one prop.
    parent_ext = {}
    if group_m > 0:
        for i, pk in enumerate(parents):
            if not pk or hi[i, 0] < -1e8:
                continue
            ext = parent_ext.get(pk)
            if ext is None:
                parent_ext[pk] = [lo[i].copy(), hi[i].copy()]
            else:
                np.minimum(ext[0], lo[i], out=ext[0])
                np.maximum(ext[1], hi[i], out=ext[1])

    def same_group(i, j):
        if group_m <= 0 or not parents[i] or parents[i] != parents[j]:
            return False
        ext = parent_ext.get(parents[i])
        return ext is not None and float((ext[1] - ext[0]).max()) < group_m

    keep = ok[L[T[:, 0]]]
    T_vis = T[keep]
    if not len(T_vis):
        return dict(time=t0, limits=dict(cm=least_cm, px=min_px), faults=[], allowed=[],
                    small={'hidden or small': 0}, floating=[])

    lt = L[T_vis[:, 0]]
    coords = V[T_vis]
    x0, x1 = coords[:, :, 0].min(1), coords[:, :, 0].max(1)
    bands = max(2, len(T_vis) // 60000)
    edges = np.quantile(x0, np.linspace(0., 1., bands))
    edges[0], edges[-1] = -1e9, 1e9

    pairs = {}
    for u, w1 in zip(edges, edges[1:]):
        k = np.flatnonzero((x1 >= u) & (x0 < w1))
        if not len(k):
            continue
        bvh = BVHTree.FromPolygons(V[T_vis[k]].reshape(-1, 3).tolist(),
                                   np.arange(3 * len(k)).reshape(-1, 3).tolist(), epsilon=0.)
        ov = np.array(bvh.overlap(bvh), np.int64).reshape(-1, 2)
        ov = ov[ov[:, 0] < ov[:, 1]]
        if not len(ov):
            continue
        ov = k[ov]
        m = lt[ov]
        ov = ov[m[:, 0] != m[:, 1]]
        if not len(ov):
            continue
        m = lt[ov]
        flip = m[:, 0] > m[:, 1]
        ov[flip] = ov[flip][:, ::-1]
        m = lt[ov]
        ord_m = np.lexsort((m[:, 1], m[:, 0]))
        ov, m = ov[ord_m], m[ord_m]
        splits = np.flatnonzero((np.diff(m, axis=0) != 0).any(1)) + 1
        for g in np.split(np.arange(len(m)), splits):
            pairs.setdefault(tuple(m[g[0]]), []).append(ov[g])

    world = BVHTree.FromPolygons(V[T_vis].reshape(-1, 3).tolist(),
                                 np.arange(3 * len(T_vis)).reshape(-1, 3).tolist(), epsilon=0.)

    def is_seen(pt):
        if eye is None:
            return True
        d = np.asarray(pt, float) - eye
        r = float(np.linalg.norm(d))
        if r < 1e-6:
            return True
        h = world.ray_cast(Vector(eye), Vector(d / r), r)
        return bool(h[3] is None or r - h[3] < 0.35)

    order = np.argsort(L, kind='stable')
    start = np.searchsorted(L[order], np.arange(n + 1))
    faults = {}
    small_count = 0

    for (i, j), groups in pairs.items():
        if same_group(i, j):
            continue
        g = np.concatenate(groups)
        ta, tb = np.unique(g[:, 0]), np.unique(g[:, 1])
        A = V[order[start[i]:start[i + 1]]]
        B = V[order[start[j]:start[j + 1]]]
        ca, cb = V[T_vis[ta]], V[T_vis[tb]]
        nn = np.concatenate([np.cross(c[:, 1] - c[:, 0], c[:, 2] - c[:, 0]) for c in (ca[:40], cb[:40])])
        nl = np.linalg.norm(nn, axis=1)
        axes = np.concatenate((nn[nl > 1e-12] / nl[nl > 1e-12][:, None], np.eye(3)))
        ca_pts, cb_pts = ca.reshape(-1, 3), cb.reshape(-1, 3)
        best = 1e9
        for p, q in ((A, cb_pts), (B, ca_pts)):
            x, y = p @ axes.T, q @ axes.T
            best = min(best, float(np.minimum(x.max(0) - y.min(0), y.max(0) - x.min(0)).min()))
        cm = best * 100.0
        l_box = np.maximum(np.maximum(lo[i], lo[j]), np.minimum(ca_pts.min(0), cb_pts.min(0)))
        h_box = np.minimum(np.minimum(hi[i], hi[j]), np.maximum(ca_pts.max(0), cb_pts.max(0)))
        at = (l_box + h_box) / 2.0
        if shot is not None:
            box = np.array([[(l_box, h_box)[(k >> d) & 1][d] for d in range(3)] for k in range(8)])
            sp, _ = shot(box)
            px = float(np.ptp(sp, axis=0).max())
        else:
            px = 999.0
        seen = is_seen(at)
        key = ' | '.join(sorted((names[i], names[j])))
        if cm > least_cm and px > min_px and seen:
            rec = dict(
                key=key,
                px=round(px, 1),
                cm=round(cm, 1),
                at=[round(float(x), 3) for x in at],
                seen=True,
                a=names[i],
                b=names[j],
            )
            old = faults.get(key)
            if old is None or min(cm, 30.0) * px > min(old['cm'], 30.0) * old['px']:
                faults[key] = rec
        else:
            small_count += 1

    floating = []
    if check_floating:
        ord_lt = np.argsort(lt, kind='stable')
        b0 = np.searchsorted(lt[ord_lt], np.arange(n + 1))
        for i in range(n):
            tr = ord_lt[b0[i]:b0[i + 1]]
            if not len(tr) or size[i] < max(min_piece_px, 8.0):
                continue
            p = np.unique(coords[tr].reshape(-1, 3), axis=0)
            l_i, h_i = p.min(0), p.max(0)
            if float((h_i - l_i).max()) > 60.0:
                continue
            sample_tris = tr[np.linspace(0, len(tr) - 1, min(len(tr), 60)).astype(int)]
            sample_pts = p[np.linspace(0, len(p) - 1, min(len(p), 200)).astype(int)]
            low_pts = p[np.argsort(p[:, 2])[:30]]
            touches = (
                any(lt[m] != i for c in sample_tris for _, _, m, _ in world.find_nearest_range(Vector(coords[c].mean(0)), touch_m * 2.4))
                or any(lt[m] != i for x in sample_pts for _, _, m, _ in world.find_nearest_range(Vector(x), touch_m))
                or any(lt[m] != i for x in low_pts for _, _, m, _ in world.find_nearest_range(Vector(x), touch_m))
            )
            if not touches:
                hit_below = world.ray_cast(Vector((float((l_i[0] + h_i[0]) / 2), float((l_i[1] + h_i[1]) / 2), float(l_i[2] - 0.004))), Vector((0., 0., -1.)))
                gap_cm = round(100.0 * float(hit_below[3]), 1) if hit_below[3] is not None else None
                floating.append(dict(name=names[i], px=round(float(size[i]), 1), gap_cm=gap_cm,
                                     at=[round(float((l_i[0] + h_i[0]) / 2), 3), round(float((l_i[1] + h_i[1]) / 2), 3), round(float(l_i[2]), 3)]))

    rows = sorted(faults.values(), key=lambda r: -min(r['cm'], 30.0) * r['px'])
    report = dict(
        time=t0,
        limits=dict(cm=least_cm, px=min_px),
        faults=rows,
        allowed=[],
        small={'hidden or small': small_count},
    )
    if check_floating:
        report['floating'] = sorted(floating, key=lambda r: -r['px'])
    print(f'SOLID pieces={int(ok.sum())} triangles={len(T_vis)} faults={len(rows)} small={small_count} ({time.time() - t0:.1f}s)')
    return report


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description='Static solid overlap and floating-object check')
    ap.add_argument('--out', help='Output JSON file path (gate.py schema)')
    ap.add_argument('--frame', type=int, help='Frame to evaluate (default: scene.frame_start)')
    ap.add_argument('--least-cm', type=float, default=2.0, help='Minimum overlap depth in cm (default: 2.0)')
    ap.add_argument('--min-px', type=float, default=25.0, help='Minimum screen-space size in pixels (default: 25.0)')
    ap.add_argument('--min-piece-px', type=float, default=4.0, help='Ignore pieces smaller than this in px (default: 4.0)')
    ap.add_argument('--group-m', type=float, default=0.0, help='Ignore overlaps inside one parent smaller than N metres')
    ap.add_argument('--ignore', default=DEFAULT_IGNORE, help='Regex of object/material names to skip')
    ap.add_argument('--width', type=int, help='Override projection width in pixels')
    ap.add_argument('--height', type=int, help='Override projection height in pixels')
    ap.add_argument('--check-floating', action='store_true', help='Also list visible objects touching nothing')
    args = ap.parse_args(argv)

    report = run_solid_check(
        bpy.context.scene,
        frame=args.frame,
        least_cm=args.least_cm,
        min_px=args.min_px,
        min_piece_px=args.min_piece_px,
        group_m=args.group_m,
        ignore_regex=args.ignore,
        width=args.width,
        height=args.height,
        check_floating=args.check_floating,
    )
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=1, ensure_ascii=False))
    elif report['faults']:
        for r in report['faults']:
            print(f"  FAULT {r['key']}: {r['cm']} cm, {r['px']} px at {r['at']}")


if __name__ == '__main__':
    main()
