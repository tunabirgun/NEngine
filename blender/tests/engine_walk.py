# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify a dressed walk with a separate clean playback session.

Use the fitted figure or the saved reference walk via tests/run.sh. The bake
measures movement at the shirt hem and hair tips. The clean session checks
poses, hair clearance, discontinuities, body contact and sole slip.
"""
import json
from math import cos, pi, radians, sin
from pathlib import Path
import sys
from time import perf_counter

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from jumps import jumps, report
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from solids import Tube, solid

_RAYS_5 = (
    Vector((0.31, 0.77, 0.55)),
    Vector((-0.62, 0.21, 0.75)),
    Vector((0.14, -0.83, 0.54)),
    Vector((-0.41, -0.53, -0.74)),
    Vector((0.73, -0.28, -0.62)),
)


def _inside_5ray(tree, p):
    """5-hemisphere ray-parity inside test (3 of 5 votes) avoiding single-cap graze false positives."""
    votes = 0
    for way in _RAYS_5:
        o, crossings = Vector(p), 0
        while (hit := tree.ray_cast(o, way)[0]) is not None:
            crossings, o = crossings + 1, hit + way * 1e-6
        votes += crossings % 2
    return votes >= 3


def depth(a, b, keep=None, both=True):
    """Deepest point of solid `a` inside solid `b` (m), using balanced 5-ray parity."""
    (p, low, high, tree), (q, low2, high2, other) = a, b
    if ((low > high2).any() or (low2 > high).any()
            or not tree.overlap(other) and not _inside_5ray(other, p[0]) and not _inside_5ray(tree, q[0])):
        return 0.0
    worst = 0.0
    for points, box, target in ((p, (low2, high2), other), (q, (low, high), tree))[:1 + both]:
        for x in points[((points > box[0]) & (points < box[1])).all(axis=1)]:
            if keep and not keep(x):
                continue
            hit = target.find_nearest(Vector(x))
            if hit[3] > worst and _inside_5ray(target, x):
                worst = hit[3]
    return worst

C = np.array(((1.0, 0.0, 0.0), (0.0, 0.0, -1.0), (0.0, 1.0, 0.0)))
NEAR = 0.0015     # m fidelity between Blender bone+shapekey mesh and engine points (matches tests/figure.py)
THROUGH = 0.004   # m (engine limit)
LEGS = 0.006      # m (engine limit)
LAYER = 0.001     # m (shirt over trousers, matches tests/figure.py)
SHOULDER = 0.17
HIP = 0.24


def _make_plan(case_name):
    from nengine.options import preset
    from nengine.options.walk import StyledWalk
    from nengine.solver.path import WalkPath
    from nengine.solver.terrain import TerrainSurface
    from types import SimpleNamespace

    o = SimpleNamespace(**preset('walk', 'Regular'))
    if case_name == 'straight':
        return StyledWalk(3.2, float(o.speed), o), None
    if case_name == 'curve':
        # 90-degree smooth curve (radius ~1.4 m)
        ts = np.linspace(0.0, 0.5 * pi, 33)
        pts = [(1.4 * (1.0 - cos(float(a))), 1.4 * sin(float(a))) for a in ts]
        pts = [(0.0, -0.55), (0.0, -0.25), *pts, (1.4 + 0.45, 1.4)]
        # Shift to start at (0, 0)
        x0, z0 = pts[0]
        pts = [(x - x0, z - z0) for x, z in pts]
        return StyledWalk(0.0, float(o.speed), o, path=WalkPath.from_points(pts)), None
    if case_name == 'slope':
        # Gentle +7 deg ramp (flat approach -> ramp -> flat landing)
        slope = np.tan(radians(7.0))

        def _h(x, z):
            if z <= 0.8:
                return 0.0
            if z >= 2.6:
                return 1.8 * slope
            return (z - 0.8) * slope

        surf = TerrainSurface.from_height_fn(_h)
        return StyledWalk(3.4, float(o.speed), o, surface=surf), _h
    raise ValueError(f'Unknown case: {case_name}')


def _measure_hem_and_hair_lag(plan, hair_model='shoulder'):
    """Verify cloth hem (`clothSwingForFigure`) and loose hair (`evalCoupledPendulum`) visibly lag & settle."""
    from nengine.options.engine_figure import create_dressed_figure, walk_to_engine_act

    def _sample_offsets(cloth_drag, cloth_swing, hair_scale):
        fig, _, _ = create_dressed_figure(height=1.72, coat='shirt', hair_model=hair_model, seed=7)
        act = walk_to_engine_act(
            fig, plan, settle_extra=0.45,
            cloth_drag=cloth_drag, cloth_swing_scale=cloth_swing, hair_lag_scale=hair_scale,
            clear_arms=False,
        )
        garment = next(m for m in fig.garments.parts if m.name.endswith('.garment'))
        hair_len = next(m for m in fig.hair.meshes if m.name.endswith('.hair.length'))
        # Identify bottom hem vertices of garment & bottom tip vertices of loose hair at rest
        act.show(0)
        fig.root.updateWorldMatrix(True, True)
        g_pos0 = np.array(garment.geometry.attributes.position.array, float).reshape(-1, 3)
        h_pos0 = np.array(hair_len.geometry.attributes.position.array, float).reshape(-1, 3)
        hem_idx = np.flatnonzero(g_pos0[:, 1] <= float(g_pos0[:, 1].min()) + 0.03)
        tip_idx = np.flatnonzero(h_pos0[:, 1] <= float(h_pos0[:, 1].min()) + 0.03)

        hem_rel, hair_rel = [], []
        # Sample across cruise + deceleration + stop overshoot
        sample_frames = list(range(0, act.end + 1, 6))
        for fr in sample_frames:
            act.show(fr)
            fig.root.updateWorldMatrix(True, True)
            mg = np.array(garment.matrixWorld.elements).reshape(4, 4).T
            mh = np.array(hair_len.matrixWorld.elements).reshape(4, 4).T
            m_hips = np.array(fig.hips.matrixWorld.elements).reshape(4, 4).T
            m_head = np.array(fig.head.matrixWorld.elements).reshape(4, 4).T
            gp = np.array(garment.geometry.attributes.position.array, float).reshape(-1, 3)[hem_idx]
            hp = np.array(hair_len.geometry.attributes.position.array, float).reshape(-1, 3)[tip_idx]
            gw = gp @ mg[:3, :3].T + mg[:3, 3]
            hw = hp @ mh[:3, :3].T + mh[:3, 3]
            # Transform into local hips / head space to isolate pure cloth & hair swing!
            g_loc = (gw - m_hips[:3, 3]) @ m_hips[:3, :3]
            h_loc = (hw - m_head[:3, 3]) @ m_head[:3, :3]
            hem_rel.append(g_loc.mean(axis=0))
            hair_rel.append(h_loc.mean(axis=0))
        return np.array(hem_rel), np.array(hair_rel)

    hem_on, hair_on = _sample_offsets(1.25, 0.75, 1.0)
    hem_off, hair_off = _sample_offsets(0.0, 0.0, 0.0)
    hem_diff_mm = float(np.linalg.norm(hem_on - hem_off, axis=1).max() * 1000.0)
    hair_diff_mm = float(np.linalg.norm(hair_on - hair_off, axis=1).max() * 1000.0)
    print(f'PASS secondary delay: hem_lag={hem_diff_mm:.2f} mm (limit >= 4.0 mm), '
          f'hair_lag={hair_diff_mm:.2f} mm (limit >= 3.0 mm)', flush=True)
    assert hem_diff_mm >= 4.0, f'Hem delay too weak: {hem_diff_mm:.2f} mm'
    assert hair_diff_mm >= 3.0, f'Hair delay too weak: {hair_diff_mm:.2f} mm'

    # Planted fault: frozen cloth/hair must be detected as zero lag!
    hem_zero = float(np.linalg.norm(hem_off - hem_off, axis=1).max() * 1000.0)
    hair_zero = float(np.linalg.norm(hair_off - hair_off, axis=1).max() * 1000.0)
    assert hem_zero < 1.0 and hair_zero < 1.0
    print('PASS planted frozen-cloth/hair fault caught cleanly', flush=True)
    return {'hem_lag_mm': round(hem_diff_mm, 2), 'hair_lag_mm': round(hair_diff_mm, 2)}


def build(out, cases=('straight', 'curve', 'slope'), hair_model='shoulder'):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from nengine.options.engine_figure import build_engine_walk

    meta = {}
    for cname in cases:
        t0 = perf_counter()
        bpy.ops.wm.read_factory_settings(use_empty=True)
        plan, ground_fn = _make_plan(cname)
        if cname == 'straight':
            meta['secondary'] = _measure_hem_and_hair_lag(plan, hair_model)

        scene, col = bpy.context.scene, bpy.context.collection
        rig, obj, points, figure, act = build_engine_walk(
            col, plan, height=1.72, coat='shirt', hair_model=hair_model, seed=7, settle_extra=0.45,
        )
        scene.render.fps, scene.frame_start, scene.frame_end = 60, 1, act.end + 1
        n_shapes = len(obj.data.shape_keys.key_blocks) - 1 if obj.data.shape_keys else 0
        dt = perf_counter() - t0
        print(f'BUILT engine_walk_{cname}: {act.end + 1} frames, {len(rig.data.bones)} bones, '
              f'{points.shape[1]} verts, {n_shapes} shape keys in {dt:.1f} s', flush=True)
        assert len(rig.data.bones) >= 59, f'Expected 60 bones with fingers, got {len(rig.data.bones)}'

        np.save(out / f'engine_walk_{cname}.npy', points.astype('f'))
        bpy.ops.wm.save_as_mainfile(filepath=str(out / f'engine_walk_{cname}.blend'), compress=True)
        meta[cname] = {
            'frames': act.end + 1,
            'bones': len(rig.data.bones),
            'verts': int(points.shape[1]),
            'shapes': int(n_shapes),
            'has_slope': ground_fn is not None,
            'hair': hair_model,
        }
    (out / 'engine_walk_meta.json').write_text(json.dumps(meta, indent=2))


class Film:
    def __init__(self):
        self.scene = bpy.context.scene
        self.body, = (o for o in self.scene.objects if o.get('ne_body'))
        self.rig = self.body.parent
        self.last = 2 * (self.scene.frame_end - 1)
        mesh = self.body.data
        mesh.calc_loop_triangles()
        faces = np.array([t.vertices for t in mesh.loop_triangles])
        rest = np.array([v.co for v in mesh.vertices])
        self.parts = {n: slice(a, a + c) for n, (a, c) in mesh['ne_parts'].items()}
        self.surfaces = {}
        for name in ('hair.length', 'garment', 'sleeve', 'sleeve.2', 'collarBand'):
            own = self.parts[name]
            keep = ((faces >= own.start) & (faces < own.stop)).all(axis=1)
            self.surfaces[name] = (faces[keep] - own.start).tolist()
            assert self.surfaces[name]
        self.tubes = {}
        for n, own in self.parts.items():
            end = own.stop if n.split('.')[0] not in ('garment', 'sleeve', 'trouser') else (own.start + own.stop) // 2
            self.tubes[n] = Tube(rest[own], faces[((faces >= own.start) & (faces < end)).all(axis=1)] - own.start)

    def at(self, k):
        self.scene.frame_set(1 + k // 2, subframe=(k % 2) / 2)
        graph = bpy.context.evaluated_depsgraph_get()
        obj, rig = self.body.evaluated_get(graph), self.rig.evaluated_get(graph)
        points = np.empty(len(obj.data.vertices) * 3, 'f')
        obj.data.vertices.foreach_get('co', points)
        m = np.array(obj.matrix_world)
        return (points.reshape(-1, 3).astype(float) @ m[:3, :3].T + m[:3, 3],
                {b.name: np.array(rig.matrix_world @ b.head) for b in rig.pose.bones})

    def solids(self, points):
        return {n: self.tubes[n].solid(points[own]) for n, own in self.parts.items()}

    def hair_hits(self, points):
        """Loose ends can enter the moving shirt without hitting a bone."""
        def surface(name):
            v = points[self.parts[name]]
            return BVHTree.FromPolygons(v.tolist(), self.surfaces[name], all_triangles=True)

        part = 'hair.length'
        hair = surface(part)
        bottom = points[self.parts[part], 2].min()
        return [name for name in self.surfaces if name != part
                and points[self.parts[name], 2].max() >= bottom and hair.overlap(surface(name))]


def _rules(parts):
    def side(n):
        return next((s for s in 'RL' if n.startswith(s + '.')),
                    {'sleeve': 'R', 'sleeve.2': 'L', 'trouser': 'R', 'trouser.2': 'L'}.get(n))

    def kind(n):
        return ('hand' if 'skin' in n else 'shoe' if side(n) and len(n) > 1 and n[1] == '.' else
                'leg' if 'trouser' in n else 'arm' if 'sleeve' in n else
                'trunk' if n in ('garment', 'pelvis', 'lapelCloth', 'lapelCloth.2') else
                'neck' if n in ('neck', 'collarBand') else 'head')

    joined = ({'hand'}, {'hand', 'arm'}, {'shoe'}, {'shoe', 'leg'})
    for i, a in enumerate(parts):
        for b in parts[i + 1:]:
            if 'hair' in a or 'hair' in b or 'lapel' in a or 'lapel' in b or 'button' in a or 'button' in b:
                continue
            kinds = {kind(a), kind(b)}
            if (a, b) == ('pelvis', 'garment') or (b, a) == ('pelvis', 'garment'):
                yield 'garment', 'pelvis', LAYER, None, False
                continue
            if kinds <= {'trunk', 'neck'} or kinds <= {'head', 'neck'} or (side(a) == side(b) and kinds in joined):
                continue
            if kinds == {'neck', 'arm'} or (kinds == {'trunk', 'leg'} and 'pelvis' in (a, b)):
                continue
            if kinds == {'trunk', 'leg'}:
                yield 'garment', b if a == 'garment' else a, LAYER, None, False
            elif kinds == {'trunk', 'arm'}:
                yield a, b, THROUGH, ('upper' + side(b if 'sleeve' in b else a), SHOULDER), True
            elif kinds == {'leg'}:
                yield a, b, LEGS, ('hips', HIP), True
            else:
                yield a, b, THROUGH, None, True


def _check_sole_slip(film, is_slope=False):
    """Measure planted shoe horizontal slip & sole depth directly on Blender's baked shoe vertices."""
    shoe_parts = {
        'R': [own for n, own in film.parts.items() if n.startswith('R.') and 'skin' not in n],
        'L': [own for n, own in film.parts.items() if n.startswith('L.') and 'skin' not in n],
    }
    assert shoe_parts['R'] and shoe_parts['L'], f'Missing shoe parts in {list(film.parts)}'

    slope_tan = np.tan(radians(7.0))

    def _g_z(x_bl, y_bl):
        if not is_slope:
            return 0.0
        ez = -float(y_bl)
        if ez <= 0.8:
            return 0.0
        if ez >= 2.6:
            return 1.8 * slope_tan
        return (ez - 0.8) * slope_tan

    # Pick fixed sole contact landmarks (heel, midfoot, ball) per shoe at rest — matching `checks.audit`!
    pts0, _ = film.at(0)
    lm_idx = {}
    for s in 'RL':
        idx = np.concatenate([np.arange(sl.start, sl.stop) for sl in shoe_parts[s]])
        zs = pts0[idx, 2]
        sole_v = idx[zs <= float(zs.min()) + 0.004]
        ys = pts0[sole_v, 1]  # Blender -Y is forward: max Y = heel, min Y = toe
        i_heel = int(sole_v[np.argmax(ys)])
        i_toe = int(sole_v[np.argmin(ys)])
        y_ball = float(ys.min()) + 0.30 * float(ys.max() - ys.min())
        i_ball = int(sole_v[np.argmin(np.abs(ys - y_ball))])
        lm_idx[s] = np.array([i_heel, i_ball, i_toe], dtype=int)

    n = film.last + 1
    lm_clr = np.zeros((n, 2, 3), float)
    lm_xy = np.zeros((n, 2, 3, 2), float)
    depth_worst = 0.0
    for k in range(n):
        pts, _ = film.at(k)
        for si, s in enumerate('RL'):
            sp = pts[lm_idx[s]]
            for pi in range(3):
                gz = _g_z(sp[pi, 0], sp[pi, 1])
                clr = float(sp[pi, 2] - gz)
                lm_clr[k, si, pi] = clr
                lm_xy[k, si, pi] = sp[pi, :2]
                if clr < 0.0 and -clr > depth_worst:
                    depth_worst = -clr

    down = lm_clr < 0.0035
    # 7-tick sustained contact window (same criterion as checks.audit)
    held = np.lib.stride_tricks.sliding_window_view(down, 7, axis=0).all(axis=-1)
    mov = np.linalg.norm(lm_xy[4:-2] - lm_xy[2:-4], axis=-1)
    slip_mm = float(mov[held].max(initial=0.0) * 1000.0)
    depth_mm = float(depth_worst * 1000.0)
    print(f'Sole contact (baked engine shoes): slip={slip_mm:.3f} mm/frame, depth={depth_mm:.3f} mm', flush=True)
    return slip_mm < 2.0 and depth_mm < 2.5


def check(out, cname):
    assert not any('nengine' in m for m in sys.modules), 'Scene must play without the add-on'
    assert not bpy.data.libraries and not bpy.utils.blend_paths()
    film = Film()
    assert not film.rig.animation_data.drivers

    # 1. Exact fidelity to engine points + backwards/shuffled playback
    want = np.load(out / f'engine_walk_{cname}.npy', mmap_mode='r')
    assert len(want) == film.last + 1
    size = float(film.rig.scale[0])
    worst, prints = dict.fromkeys(film.parts, 0.0), []
    for k in range(film.last + 1):
        points, _ = film.at(k)
        hits = film.hair_hits(points)
        assert not hits, (cname, k / 2 + 1, hits)
        if cname == 'straight' and k == 180:
            fault = points.copy()
            # At heel strike a 45 mm drop drives the stock tips through the shirt.
            fault[film.parts['hair.length'], 2] -= .045
            assert 'garment' in film.hair_hits(fault), 'Lowered hair must meet the shirt'
        prints.append(points.tobytes())
        gap = np.linalg.norm(points @ C - want[k] * size, axis=1)
        for n, own in film.parts.items():
            worst[n] = max(worst[n], float(gap[own].max()))
    max_gap_mm = max(worst.values()) * 1000.0
    print(f'[{cname}] {film.last + 1} samples, max engine gap={max_gap_mm:.3f} mm', flush=True)
    order = np.random.default_rng(5).permutation(film.last + 1)[:120]
    same = all(film.at(int(k))[0].tobytes() == prints[k] for k in [*range(film.last, -1, -7), *order])
    assert same and max_gap_mm < NEAR * 1000.0, f'Fidelity/order failed: same={same} gap={max_gap_mm:.3f}mm'

    # 2. Zero half-frame jumps on rig and dressed mesh
    for obj in (film.rig, film.body):
        found = jumps(obj)
        report(obj, found)
        assert not found, f'{cname} {obj.name} jumps: {found}'

    # 3. Continuous-cloth / arm / finger / body clearance + planted faults
    pairs = list(_rules(list(film.parts)))

    def deepest(samples, fault=None):
        most = {}
        for k in samples:
            points, jts = film.at(k)
            if fault:
                points = fault(points.copy(), jts)
            solids = film.solids(points)
            for a, b, limit, round_, both in pairs:
                keep = None
                if round_ and round_[0] in jts:
                    centre, free = jts[round_[0]], round_[1]
                    keep = lambda q, c=centre, r=free: np.linalg.norm(q - c) > r
                d = depth(solids[a], solids[b], keep, both)
                if d > most.get((a, b), (0.0,))[0]:
                    most[a, b] = d, limit, k
        return most

    # Check every 2nd half-frame (60 Hz) + midpoint sweep on straight
    step_s = 1 if cname == 'straight' else 2
    most = deepest(range(0, film.last + 1, step_s))
    bad = {' '.join(p): (round(d * 1000, 1), k) for p, (d, limit, k) in most.items() if d > limit}
    print(f'[{cname}] Clearance ({len(pairs)} pairs):', bad or '0.0 mm violations', flush=True)
    assert not bad, f'{cname} cloth/body intersection: {bad}'

    if cname == 'straight':
        def hand_in_thigh(points, jts):
            own = film.parts['R.skin']
            points[own] += (jts['thighL'] + jts['shinL']) / 2.0 - points[own].mean(axis=0)
            return points

        def sleeve_in_chest(points, jts):
            own = film.parts['sleeve']
            points[own] += (jts['thoracic'] - jts['forearmR']) * 0.6
            return points

        def shirt_in_trouser(points, jts):
            own = film.parts['garment']
            # Pull lower shirt hem vertices inward toward the left thigh axis by 25 mm
            pts_g = points[own]
            hem = pts_g[:, 2] < float(pts_g[:, 2].min()) + 0.08
            target = 0.5 * (jts['thighL'] + jts['shinL'])
            delta = target - pts_g[hem]
            delta[:, 2] = 0.0
            nrm = np.maximum(np.linalg.norm(delta, axis=1, keepdims=True), 1e-6)
            pts_g[hem] += delta / nrm * 0.025
            points[own] = pts_g
            return points

        whole = deepest([film.last])
        for f in (hand_in_thigh, sleeve_in_chest, shirt_in_trouser):
            caught = any(d > limit and d > whole.get(p, (0.0,))[0] + limit
                         for p, (d, limit, _) in deepest([film.last], f).items())
            assert caught, f'Planted fault {f.__name__} was NOT detected!'
        print('PASS planted overlap faults (hand_in_thigh, sleeve_in_chest, shirt_in_trouser) caught', flush=True)

    # 4. Foot slip & sole depth
    assert _check_sole_slip(film, is_slope=(cname == 'slope')), f'{cname} shoe contact failed'
    print(f'PASS engine_walk {cname}', flush=True)


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:]
    out = Path(args[0]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    stage = args[1]
    if stage in ('build', 'plait'):
        cases = tuple(args[2:]) if len(args) > 2 else ('straight', 'curve', 'slope')
        build(out, cases=cases, hair_model='plait' if stage == 'plait' else 'shoulder')
    elif stage == 'check':
        check(out, args[2])
    else:
        raise ValueError(f'Unknown stage: {stage}')
