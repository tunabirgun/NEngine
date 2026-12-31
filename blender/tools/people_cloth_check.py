# SPDX-License-Identifier: GPL-3.0-or-later
"""Check dressed actor meshes for visible layer poke-through, sunken hands/forearms and carried-item clipping.

Usage:
  blender --background MASTER.blend --python tools/people_cloth_check.py -- \\
      [--count 5] [--frames 1 60 120] [--look-json look.json] [--eye X Y Z] [--out cloth.json]

Operates on posed meshes that carry an integer face attribute `layer` (`>= 0` for body/garment layers,
`< 0` for carried items) and armature vertex groups. Reports camera-visible inner-layer poke-through
(`> 1.5 mm`), hands (`> 6 mm`) or forearms (`> 12 mm`) sunk into clothes, visible pocket fingertips,
and carried items sunk into body/clothes (`> 8 mm`).
"""
import argparse
import json
import sys
import time
from pathlib import Path

import bpy
from mathutils.bvhtree import BVHTree
import numpy as np

DEFAULT_LIMITS = dict(cloth=1.5, hand=6.0, arm=12.0, thing=8.0)


def _unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1), 1e-12)[..., None]


class BodyClothProbe:
    """Per-actor dressed-mesh visibility and cloth-interpenetration probe."""

    def __init__(self, obj, *, limits=None, legs_only=False):
        self.ob = obj
        self.limits = dict(DEFAULT_LIMITS, **(limits or {}))
        me = obj.data
        me.calc_loop_triangles()
        self.f = f = np.array([t.vertices[:] for t in me.loop_triangles], int)
        lay = np.empty(len(me.polygons), 'i4')
        me.attributes['layer' if 'layer' in me.attributes else 'part'].data.foreach_get('value', lay)
        self.lay = lay[[t.polygon_index for t in me.loop_triangles]]
        self.mine = np.full(len(me.vertices), -1, int)
        if len(f):
            self.mine[f.ravel()] = np.repeat(self.lay, 3)

        groups = {vg.index: vg.name for vg in obj.vertex_groups}
        bone = np.array([
            groups[max(v.groups, key=lambda q: q.weight).group] if len(v.groups) else ''
            for v in me.vertices
        ])
        has = lambda *keys: np.array([any(k in b for k in keys) for b in bone], bool)
        self.hand = {s: has(s + '_hand') & (self.mine >= 0) for s in ('left', 'right')}
        self.fore = {s: has(s + '_elbow') & (self.mine >= 0) for s in ('left', 'right')}
        self.arm = {
            s: self.hand[s] | self.fore[s] | (has(s + '_arm', s + '_shoulder') & (self.mine >= 0))
            for s in ('left', 'right')
        }
        self.thing = np.zeros(len(bone), bool)
        if (self.lay < 0).any():
            self.thing[np.unique(f[self.lay < 0])] = True
        self.bone = bone

        p = np.empty(3 * len(me.vertices), 'f4')
        me.vertices.foreach_get('co', p)
        self.rest = p.reshape(-1, 3).astype(float)
        self.under = {}
        self.short_layers, self.slits = [], {}
        if len(f):
            n, c = self.normals(self.rest)
            tree = BVHTree.FromPolygons(self.rest.tolist(), f.tolist())
            inside = self.mine >= 0
            if legs_only:
                inside &= has('leg', 'knee', 'hip', 'shin', 'calf', 'thigh')
            for i in np.flatnonzero(inside):
                hit = self.beyond(tree, self.rest[i], n[i], 0.16, self.mine[i])
                if hit and float(c[hit[0]] @ n[i]) > 0.3:
                    self.under[int(i)] = int(self.lay[hit[0]])
            if legs_only and self.under:
                z = self.rest[inside, 2]
                for layer in sorted(set(self.under.values())):
                    covered = self.rest[[i for i, k in self.under.items() if k == layer], 2]
                    if covered.max() < z.min()+.2*np.ptp(z) or covered.min() > z.max()-.2*np.ptp(z):
                        self.short_layers.append(layer)
                        continue
                    # Weld split seams before counting the steep boundary below the waist.
                    _, first, ids = np.unique((self.rest*2000).round(), axis=0, return_index=True, return_inverse=True)
                    t = ids.ravel()[self.f[self.lay == layer]]
                    edges = np.sort(np.stack((t, np.roll(t, 1, 1)), 2).reshape(-1, 2), 1)
                    edges, counts = np.unique(edges, axis=0, return_counts=True)
                    rim = first[edges[counts == 1]]
                    a, b = self.rest[rim].transpose(1, 0, 2)
                    dz = abs(a[:, 2]-b[:, 2])
                    steep = (dz > .7*np.linalg.norm(a-b, axis=1)) & (np.minimum(a[:, 2], b[:, 2]) < covered.max()+.05)
                    if dz[steep].sum() > .25:
                        self.slits[layer] = np.unique(rim[steep])
                self.under = {i: k for i, k in self.under.items() if k not in self.short_layers}
        if legs_only: del self.bone, self.hand, self.fore, self.arm, self.thing, self.mine

    def leg_gap(self, p, camera=None, tree=None):
        """Return confidence, exposure in metres and leg index, excluding open hems and slits."""
        if p.shape != self.rest.shape: raise ValueError('changed garment topology')
        n, c = self.normals(p)
        worst = (False, 0., 0)
        eye = _unit(camera - p) if camera is not None else n
        for layer in set(self.under.values()):
            faces = np.flatnonzero(self.lay == layer)
            cloth = BVHTree.FromPolygons(p.tolist(), self.f[faces].tolist(), all_triangles=True)
            exposed = []
            for i, cover in self.under.items():
                if layer != cover or n[i] @ eye[i] <= 0: continue
                hit, _, j, d = cloth.find_nearest(p[i])
                if hit is None or d <= .003 or c[faces[j]] @ n[i] <= .2 or (p[i]-hit) @ c[faces[j]] <= .95*d:
                    continue
                if cloth.ray_cast(p[i], -n[i], d*2)[0] is None or cloth.ray_cast(p[i], n[i])[0] is not None:
                    continue
                if camera is not None:
                    tree = tree or BVHTree.FromPolygons(p.tolist(), self.f.tolist(), all_triangles=True)
                    if tree.ray_cast(p[i] + eye[i]*.0008, eye[i], np.linalg.norm(camera-p[i]))[0] is not None:
                        continue
                if layer not in self.slits or np.linalg.norm(p[self.slits[layer]]-p[i], axis=1).min() > .15:
                    exposed.append((d, i))
            if exposed:
                worst = max(worst, (layer not in self.slits or len(exposed) >= 3, *max(exposed)))
        return worst

    def normals(self, p):
        f = self.f
        c = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])
        n = np.zeros_like(p)
        for k in range(3):
            np.add.at(n, f[:, k], c)
        return _unit(n), _unit(c)

    def beyond(self, tree, pt, direction, far, own_layer, want_layer=None):
        at = 4e-4
        for _ in range(5):
            h = tree.ray_cast((pt + direction * at).tolist(), direction.tolist(), far - at)
            if h[0] is None:
                return None
            k = int(self.lay[h[2]])
            if k >= 0 and k != own_layer and (want_layer is None or k == want_layer):
                return h[2], at + h[3]
            at += h[3] + 4e-4
        return None

    def posed(self, dg):
        ev = self.ob.evaluated_get(dg)
        me = ev.to_mesh()
        try:
            v = np.empty(3 * len(me.vertices), 'f4')
            me.vertices.foreach_get('co', v)
            M = np.array(ev.matrix_world, float)
            return v.reshape(-1, 3).astype(float) @ M[:3, :3].T + M[:3, 3]
        finally:
            ev.to_mesh_clear()

    def sunk(self, p, points, face_indices):
        f = self.f[face_indices]
        if not len(f) or not len(points):
            return []
        c = _unit(np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]]))
        tree = BVHTree.FromPolygons(p.tolist(), f.tolist())
        out = []
        for i in points:
            q = tree.find_nearest(p[i].tolist(), 0.10)
            if q[0] is None:
                continue
            n = c[q[2]]
            d = max(0.0, -float((p[i] - np.array(q[0])) @ n))
            h = tree.ray_cast((p[i] + n * 3e-4).tolist(), n.tolist(), 0.06)
            if d < 1e-4 and (h[0] is None or float(c[h[2]] @ n) < 0.3):
                continue
            back = tree.ray_cast((p[i] - n * 3e-4).tolist(), (-n).tolist(), 0.5)
            if h[0] is None or back[0] is None:
                continue
            out.append((int(i), float(max(d, h[3]))))
        return out

    def faults(self, scene, frame, eye_pos=None):
        scene.frame_set(int(frame))
        if self.ob.hide_render:
            return []
        dg = bpy.context.evaluated_depsgraph_get()
        p = self.posed(dg)
        n, c = self.normals(p)
        tree = BVHTree.FromPolygons(p.tolist(), self.f.tolist())
        if eye_pos is None:
            cam = scene.camera
            eye_pt = (np.array(cam.evaluated_get(dg).matrix_world.translation, float)
                      if cam is not None else p.mean(0) + np.array((0.0, -4.0, 0.5)))
        else:
            eye_pt = np.asarray(eye_pos, float)
        eye = _unit(eye_pt - p)
        seen = lambda i: tree.ray_cast((p[i] + eye[i] * 8e-4 + n[i] * 4e-4).tolist(), eye[i].tolist(), 9.0)[0] is None
        out = []

        for i, outer in self.under.items():
            h = self.beyond(tree, p[i], -n[i], 0.03, self.mine[i], outer)
            if (h and float(c[h[0]] @ n[i]) > 0.2 and h[1] * 1000.0 > self.limits['cloth']
                    and float(n[i] @ eye[i]) > 0.0):
                g = self.beyond(tree, p[i], n[i], 0.06, self.mine[i], outer)
                if not (g and float(c[g[0]] @ n[i]) > 0.0) and seen(i):
                    out.append(('cloth', f'{self.mine[i]}>{outer}', h[1] * 1000.0, float(self.rest[i, 2])))

        for side in ('left', 'right'):
            rest = ~self.arm[side][self.f].any(1) & (self.lay >= 0)
            rest_idx = np.flatnonzero(rest)
            deep_pocket = False
            for kind, use in (('hand', self.hand[side]), ('arm', self.fore[side])):
                if kind == 'hand':
                    tips = np.flatnonzero(
                        use & np.array([any(x in b for x in ('_index', '_middle', '_ring', '_pinky')) for b in self.bone])
                    )
                    if len(tips) and len(self.sunk(p, tips, rest_idx)) > 0.6 * len(tips):
                        out += [('pocket', side, 1.0, float(p[i, 2])) for i in tips if seen(i)]
                        deep_pocket = True
                        continue
                elif deep_pocket:
                    use = use & np.array(['twist_3' not in b for b in self.bone])
                pts = np.flatnonzero(use)
                if len(pts) and any(seen(i) for i in pts[::7]):
                    stride = 2 if kind == 'hand' else 3
                    for idx, depth in self.sunk(p, pts[::stride], rest_idx):
                        if depth * 1000.0 > self.limits[kind]:
                            out.append((kind, side, depth * 1000.0, float(p[idx, 2])))

        if self.thing.any():
            body = (self.lay >= 0) & ~(self.hand['left'] | self.hand['right'])[self.f].any(1)
            t_pts = np.flatnonzero(self.thing)
            stride = max(1, len(t_pts) // 400)
            for idx, depth in self.sunk(p, t_pts[::stride], np.flatnonzero(body)):
                if depth * 1000.0 > self.limits['thing']:
                    out.append(('thing', str(self.bone[idx]), depth * 1000.0, float(p[idx, 2])))
        return out


def survey_cloth(scene, obj, frames, *, eye=None, limits=None):
    """Evaluate `BodyClothProbe` across `frames` for one dressed actor and return fault summary dicts."""
    visible_frames = []
    for frame in frames:
        scene.frame_set(int(frame))
        if not obj.hide_render:
            visible_frames.append(int(frame))
    if not visible_frames:
        return []
    probe = BodyClothProbe(obj, limits=limits)
    grouped = {}
    for frame in visible_frames:
        per_frame = {}
        for kind, what, depth_mm, z_val in probe.faults(scene, frame, eye_pos=eye):
            per_frame.setdefault((kind, what), []).append((depth_mm, z_val))
        for key, items in per_frame.items():
            rec = grouped.setdefault(key, [0, 0, 0.0, 0, 0.0])
            rec[0] += 1
            rec[1] = max(rec[1], len(items))
            deepest = max(d for d, _ in items)
            if deepest > rec[2]:
                rec[2] = deepest
                rec[3] = int(frame)
                rec[4] = float(np.median([z for _, z in items]))
    return [
        dict(
            key=f'{obj.name} | {kind}:{what}',
            actor=obj.name,
            kind=kind,
            detail=what,
            frames=rec[0],
            checked_frames=len(visible_frames),
            max_points=rec[1],
            depth_mm=round(rec[2], 1),
            worst_frame=rec[3],
            height_m=round(rec[4], 2),
        )
        for (kind, what), rec in grouped.items()
    ]


def run_people_cloth_check(
    scene,
    *,
    frames=None,
    count=5,
    extra_frames=None,
    eye=None,
    limits=None,
):
    """Survey all dressed actor meshes (carrying a `layer` face attribute) in `scene`."""
    t0 = time.time()
    extra = extra_frames or {}
    actors = sorted(
        (o for o in scene.objects
         if o.type == 'MESH' and o.data is not None and 'layer' in o.data.attributes
         and o.parent is not None),
        key=lambda o: o.name,
    )
    saved_frame = scene.frame_current
    faults = []
    try:
        for obj in actors:
            if frames is not None:
                f_list = sorted({int(f) for f in frames} | {int(f) for f in extra.get(obj.name, ())})
            else:
                w = [int(v) for v in obj.get('window', (scene.frame_start, scene.frame_end))]
                lo = max(scene.frame_start, w[0])
                hi = min(scene.frame_end, w[1])
                base = np.unique(np.linspace(lo, hi, max(1, int(count))).astype(int))
                f_list = sorted(set(int(v) for v in base) | {int(f) for f in extra.get(obj.name, ())})
            faults.extend(survey_cloth(scene, obj, f_list, eye=eye, limits=limits))
    finally:
        scene.frame_set(saved_frame)

    print(f'PEOPLE_CLOTH actors={len(actors)} faults={len(faults)} ({time.time() - t0:.1f}s)')
    return dict(
        time=t0,
        actors=len(actors),
        limits=dict(DEFAULT_LIMITS, **(limits or {})),
        faults=faults,
        allowed=[],
    )


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description='Check dressed actors for cloth poke-through and sunken arms')
    ap.add_argument('--count', type=int, default=5, help='Sampled frames per actor when --frames is omitted')
    ap.add_argument('--frames', type=int, nargs='+', help='Explicit frames to inspect')
    ap.add_argument('--look-json', help='Optional JSON mapping actor name -> extra frames to inspect')
    ap.add_argument('--eye', type=float, nargs=3, metavar=('X', 'Y', 'Z'), help='Override camera eye position')
    ap.add_argument('--out', help='Optional JSON output path')
    args = ap.parse_args(argv)

    extra = json.loads(Path(args.look_json).read_text()) if args.look_json else {}
    report = run_people_cloth_check(
        bpy.context.scene,
        frames=args.frames,
        count=args.count,
        extra_frames=extra,
        eye=args.eye,
    )
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=1, ensure_ascii=False))
    else:
        for row in report['faults']:
            print(f"  CLOTH {row['key']}: {row['depth_mm']} mm ({row['max_points']} pts) "
                  f"@{row['worst_frame']} ({row['frames']}/{row['checked_frames']} fr)")


if __name__ == '__main__':
    main()
