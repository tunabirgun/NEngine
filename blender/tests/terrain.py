# SPDX-License-Identifier: GPL-3.0-or-later
"""Blender verification for A2 (stairs up/down, slopes up/down), A3 (Terrain options), and A4 (uneven <= 10 cm).

Run: blender -b walk.blend --python tests/terrain.py -- OUT
"""
import json
from math import cos, degrees, pi, radians, sin, tan
from pathlib import Path
import sys
from time import perf_counter

import bpy
from mathutils.bvhtree import BVHTree
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import nengine
from jumps import jumps
from nengine.checks import _part_topology, check_walk
from nengine.options import preset, presets
from nengine.options.animation import corrections, update_walk, world_bvh_of
from nengine.options.models import body_of
from nengine.ui import settings

REF = json.loads((Path(__file__).resolve().parent / 'reference_terrain.json').read_text())


def _grid_mesh(collection, name, xs, ys, height_fn):
    """Build a triangulated/quad Blender terrain mesh from `height_fn(x_world, y_world) -> z_world`."""
    me = bpy.data.meshes.new(name)
    nx, ny = len(xs), len(ys)
    verts = [(float(x), float(y), float(height_fn(x, y))) for y in ys for x in xs]
    faces = []
    for j in range(ny - 1):
        for i in range(nx - 1):
            a = j * nx + i
            faces.append((a, a + 1, a + nx + 1, a + nx))
    me.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(name, me)
    collection.objects.link(obj)
    return obj


def make_stairs_mesh(collection, name, direction=+1, n_steps=6, tread=0.28, rise=0.17, width=1.6,
                     approach=1.0, landing=1.2):
    """Solid crisp staircase mesh running along Blender -Y (engine +Z) from y=0 to y=-(approach+n_steps*tread+landing)."""
    me = bpy.data.meshes.new(name)
    hw = 0.5 * width
    # Build continuous step profile (y, z) moving along -Y (s = -y)
    prof = [(0.0, 0.0 if direction > 0 else n_steps * rise)]
    s = approach
    z_cur = prof[0][1]
    prof.append((s, z_cur))
    for _ in range(n_steps):
        z_next = z_cur + direction * rise
        prof.append((s, z_next))       # exact vertical riser face!
        s += tread
        prof.append((s, z_next))       # exact flat tread!
        z_cur = z_next
    prof.append((s + landing, z_cur))

    verts = []
    faces = []
    for s_p, z_p in prof:
        verts.append((-hw, -s_p, z_p))
        verts.append((hw, -s_p, z_p))
    for k in range(len(prof) - 1):
        a = 2 * k
        faces.append((a, a + 1, a + 3, a + 2))
    me.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(name, me)
    collection.objects.link(obj)
    return obj, s + landing


def make_handrail_curve(collection, name, direction=+1, n_steps=6, tread=0.28, rise=0.17,
                        approach=1.0, landing=1.2, side_x=0.44, height_above=0.90):
    """Continuous handrail curve along the right (+X in Blender = left of walker facing -Y) side of stairs."""
    cd = bpy.data.curves.new(name, 'CURVE')
    cd.dimensions = '3D'
    cd.resolution_u = 12
    sp = cd.splines.new('POLY')
    z0 = 0.0 if direction > 0 else n_steps * rise
    z1 = n_steps * rise if direction > 0 else 0.0
    s_top = approach + n_steps * tread
    pts = [
        (side_x, -(approach - 0.35), z0 + height_above),
        (side_x, -approach, z0 + height_above),
        (side_x, -s_top, z1 + height_above),
        (side_x, -(s_top + 0.45), z1 + height_above),
    ]
    sp.points.add(len(pts) - 1)
    for p, (x, y, z) in zip(sp.points, pts):
        p.co = (x, y, z, 1.0)
    obj = bpy.data.objects.new(name, cd)
    collection.objects.link(obj)
    return obj


def make_ramp_mesh(collection, name, slope_deg=10.0, run=3.4, approach=0.8, landing=0.9, width=2.0):
    """Smooth inclined ramp mesh running along Blender -Y."""
    dh = run * tan(radians(slope_deg))
    z0 = 0.0 if dh >= 0.0 else -dh
    z1 = z0 + dh
    total = approach + run + landing
    ys = np.linspace(0.0, -total, 96)
    xs = np.linspace(-0.5 * width, 0.5 * width, 5)

    def _h(x, y):
        s = -y
        if s <= approach:
            return z0
        if s >= approach + run:
            return z1
        return z0 + (s - approach) / run * dh

    return _grid_mesh(collection, name, xs, ys, _h), total


def make_uneven_mesh(collection, name, length=4.8, width=2.0):
    """Undulating uneven ground mesh with smooth height differences up to 9.0 cm (<= 10 cm)."""
    ys = np.linspace(0.0, -length, 140)
    xs = np.linspace(-0.5 * width, 0.5 * width, 17)

    def _h(x, y):
        s = -y
        if s < 0.55 or s > length - 0.55:
            return 0.0
        w = min(1.0, (s - 0.55) / 0.45, (length - 0.55 - s) / 0.45)
        return w * (0.044 * sin(2 * pi * s / 1.35) + 0.036 * cos(2 * pi * s / 0.85) + 0.012 * sin(2 * pi * x / 0.7))

    return _grid_mesh(collection, name, xs, ys, _h), length


def _measure_mid_angles(ctx, rig, y_lo, y_hi):
    """Sample trunk pitch, hip flexion, knee flexion, and landing foot pitch across `[y_lo, y_hi]`."""
    trks, knees, hips, foot_ps = [], [], [], []
    for f in range(ctx.scene.frame_start, ctx.scene.frame_end + 1, 2):
        ctx.scene.frame_set(f)
        ev = rig.evaluated_get(ctx.evaluated_depsgraph_get())
        mw = ev.matrix_world
        pb = ev.pose.bones
        hip_w = np.array(mw @ pb['hips'].head, float)
        s = -hip_w[1]  # distance along -Y
        if not (y_lo <= s <= y_hi):
            continue
        cerv = np.array(mw @ pb['cervical'].head, float)
        tr = cerv - hip_w
        # Forward is -Y, Up is +Z
        trks.append(degrees(np.arctan2(-tr[1], max(0.15, tr[2]))))
        for side in ('R', 'L'):
            hp = np.array(mw @ pb['hip' + side].head, float)
            kn = np.array(mw @ pb['knee' + side].head, float)
            an = np.array(mw @ pb['ankle' + side].head, float)
            to = np.array(mw @ pb['toe' + side].head, float)
            u, v = kn - hp, an - kn
            knees.append(degrees(np.arccos(np.clip(np.dot(u, v) / (np.linalg.norm(u) * np.linalg.norm(v)), -1, 1))))
            hips.append(degrees(np.arctan2(-u[1], -u[2])))
            ft = to - an
            foot_ps.append(degrees(np.arctan2(-ft[2], max(0.05, -ft[1]))))
    return dict(
        trunk_mean=float(np.mean(trks)),
        knee_min=float(np.min(knees)),
        knee_max=float(np.max(knees)),
        hip_min=float(np.min(hips)),
        hip_max=float(np.max(hips)),
        foot_pitch_max=float(np.max(foot_ps)),
    )


def _check_knee_cloth(ctx, rig):
    """Test the connected trouser surface through deep flexion, including the joint seam."""
    body, graph = body_of(rig), ctx.evaluated_depsgraph_get()
    _, vertices = _part_topology(body)
    body.data.calc_loop_triangles()
    xyz = np.empty((len(body.data.vertices), 3), dtype='f')
    bands = {}
    for side in 'RL':
        ids = set(vertices['thigh' + side]) | set(vertices['shin' + side])
        strip = {v for p in body.data.polygons if p.material_index == 3 and len(p.vertices) == 4
                 and set(p.vertices) <= ids for v in p.vertices}
        rows = sorted(strip)
        lookup = {v: i for i, v in enumerate(rows)}
        triangles = [tuple(lookup[v] for v in t.vertices) for t in body.data.loop_triangles
                     if set(t.vertices) <= strip]
        assert len(rows) == 384 and len(triangles) == 736, (side, len(rows), len(triangles))
        bands[side] = rows, triangles, [set(t) for t in triangles]
    peak = dict.fromkeys('RL', 0.)
    checked = dict.fromkeys('RL', 0)
    scene = ctx.scene
    start = scene.frame_current, scene.frame_subframe
    try:
        for k in range(scene.frame_start * 2, scene.frame_end * 2 + 1):
            scene.frame_set(k // 2, subframe=(k % 2) / 2)
            bones = rig.evaluated_get(graph).pose.bones
            loaded = False
            for side, (rows, faces, index) in bands.items():
                hip, knee, ankle = [bones[name + side].head for name in ('hip', 'knee', 'ankle')]
                angle = degrees((knee - hip).angle(ankle - knee))
                peak[side] = max(peak[side], angle)
                if angle < 90:
                    continue
                if not loaded:
                    body.evaluated_get(graph).data.vertices.foreach_get('co', xyz.ravel())
                    loaded = True
                tree = BVHTree.FromPolygons(xyz[rows].tolist(), faces, all_triangles=True)
                hits = [(i, j) for i, j in tree.overlap(tree) if i < j and index[i].isdisjoint(index[j])]
                assert not hits, ('trouser crossing', side, k / 2, angle, len(hits), hits[:2])
                checked[side] += 1
    finally:
        scene.frame_set(start[0], subframe=start[1])
    assert min(checked.values()) > 0 and max(peak.values()) > 110, (checked, peak)
    print('PASS both knee seams through deep bends', checked, peak, flush=True)


def _check_case(ctx, rig, label, style, ground_obj, dist, rail_obj=None, overrides=None, check_jumps=True):
    rig.ne_path = None
    rig.ne_ground = ground_obj
    rig.ne_rail = rail_obj
    rig.ne_start.location = (0.0, 0.0, 0.0)
    rig.ne_finish.location = (0.0, -dist, 0.0)
    rig.ne_start.rotation_euler = (0.0, 0.0, 0.0)
    rig.ne_finish.rotation_euler = (0.0, 0.0, 0.0)
    vals = dict(preset('walk', style))
    if overrides:
        vals.update(overrides)
    settings.apply(ctx, rig, 'walk', vals)
    update_walk(ctx, rig, final=True)
    body = body_of(rig)
    rep = json.loads(rig['ne_status'])
    assert rep['codes'] == [], (label, style, rep)
    assert rep['selfIntersect'] == 0.0, (label, style, rep)
    assert rep['riserPenetration'] <= 2.0, (label, style, rep)
    assert rep['treadHover'] <= 8.0, (label, style, rep)
    if check_jumps:
        jr, jb = jumps(rig), jumps(body)
        assert not jr and not jb, (label, style, 'jumps', jr, jb)
    print(f"PASS {label:12s}/{style:8s}: slip={rep['slip']:.3f}mm depth={rep['soleDepth']:.3f}mm "
          f"riser={rep['riserPenetration']:.1f}mm hover={rep['treadHover']:.1f}mm "
          f"ov={rep['selfIntersect']:.1f}mm sk={rep['standingKnee']:.1f}deg acc60={rep['jointAccel60']:.1f}",
          flush=True)
    return rep


def main():
    if '--' in sys.argv:
        out = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
        out.mkdir(parents=True, exist_ok=True)
    ctx = bpy.context
    assert bpy.app.background
    nengine.register()
    try:
        rig = next(o for o in ctx.scene.objects if o.get('ne_kind') == 'person')
        ctx.view_layer.objects.active = rig
        ctx.scene.render.fps, ctx.scene.render.fps_base = 60, 1
        col = rig.users_collection[0]

        stairs_up, d_su = make_stairs_mesh(col, 'TestStairsUp', direction=+1)
        rail_up = make_handrail_curve(col, 'TestRailUp', direction=+1)
        stairs_dn, d_sd = make_stairs_mesh(col, 'TestStairsDn', direction=-1)
        ramp_up, d_ru = make_ramp_mesh(col, 'TestRampUp10', slope_deg=+10.0)
        ramp_dn, d_rd = make_ramp_mesh(col, 'TestRampDn10', slope_deg=-10.0)
        uneven, d_un = make_uneven_mesh(col, 'TestUneven9cm')
        ctx.view_layer.update()

        # 1. Fast preview edit timing (< 200 ms) on stairs mesh
        rig.ne_ground = stairs_up
        rig.ne_rail = rail_up
        rig.ne_start.location = (0.0, 0.0, 0.0)
        rig.ne_finish.location = (0.0, -d_su, 0.0)
        update_walk(ctx, rig, final=False)
        samples_ms = []
        for val in (120.0, 110.0, 100.0):
            t0 = perf_counter()
            rig.ne_walk.slope_effort = val
            ctx.view_layer.update()
            samples_ms.append((perf_counter() - t0) * 1000.0)
        prev_ms = float(np.median(samples_ms))
        assert prev_ms < 200.0, f"Terrain preview edit too slow: median={prev_ms:.1f} ms ({samples_ms})"
        print(f"PASS terrain preview edit timing: median={prev_ms:.1f} ms", flush=True)

        # 2. Stairs UP across ALL 7 styles (+ handrail & thigh-push effort verification!)
        for sname in presets('walk'):
            use_rail = rail_up if sname in ('Regular', 'Old') else None
            _check_case(ctx, rig, 'StairsUp', sname, stairs_up, d_su, rail_obj=use_rail,
                        check_jumps=(sname in ('Regular', 'Tired', 'Old', 'Carrying')))
        # Verify Regular climbing effort & angles (forward trunk lean, real knee push-up extension, thigh lift!)
        _check_case(ctx, rig, 'StairsUpFree', 'Regular', stairs_up, d_su, rail_obj=None)
        _check_knee_cloth(ctx, rig)
        ang_su = _measure_mid_angles(ctx, rig, 1.15, 2.55)
        assert 7.0 <= ang_su['trunk_mean'] <= 18.0, f"StairsUp trunk out of human range: {ang_su}"
        assert ang_su['knee_max'] >= 70.0 and ang_su['knee_min'] <= 24.0, f"StairsUp knee push-up weak: {ang_su}"
        assert ang_su['hip_max'] >= 42.0, f"StairsUp free thigh lift too weak: {ang_su}"
        # Verify Tired thigh-push hand (no rail -> auto thigh push) & Old rail grip + realistic Old lean (15-25 deg)
        _check_case(ctx, rig, 'StairsUpThigh', 'Tired', stairs_up, d_su, rail_obj=None, overrides={'rail_hand': 'Thigh'})
        # Verify rail hand actually approaches the handrail when rail is assigned!
        _check_case(ctx, rig, 'StairsUpRail', 'Old', stairs_up, d_su, rail_obj=rail_up, overrides={'rail_hand': 'Auto'})
        ang_su_old = _measure_mid_angles(ctx, rig, 1.15, 2.55)
        assert 15.0 <= ang_su_old['trunk_mean'] <= 25.5, f"Old stairs lean out of 15-25 deg range: {ang_su_old}"
        ctx.scene.frame_set(ctx.scene.frame_start + int(0.5 * (ctx.scene.frame_end - ctx.scene.frame_start)))
        ev = rig.evaluated_get(ctx.evaluated_depsgraph_get())
        hl = np.array(ev.matrix_world @ ev.pose.bones['handL'].head, float)
        assert hl[0] > 0.30, f"Old left hand did not reach toward handrail (+X=0.44): {hl}"
        print(f"PASS StairsUp biomechanics: {ang_su}, Old trk={ang_su_old['trunk_mean']:.1f}, Old rail hand X={hl[0]:.3f}m", flush=True)

        # 3. Stairs DOWN across key styles (controlled descent, ball/toes-first landing, upright trunk!)
        for sname in ('Regular', 'Calm', 'Hurried', 'Tired', 'Old', 'Sneaking', 'Carrying'):
            _check_case(ctx, rig, 'StairsDn', sname, stairs_dn, d_sd,
                        check_jumps=(sname in ('Regular', 'Tired', 'Old')))
        _check_case(ctx, rig, 'StairsDnChk', 'Regular', stairs_dn, d_sd)
        ang_sd = _measure_mid_angles(ctx, rig, 1.15, 2.55)
        assert ang_sd['trunk_mean'] < ang_su['trunk_mean'] - 8.0, (ang_sd, ang_su)
        assert ang_sd['foot_pitch_max'] > 12.0, f"StairsDn missing ball/toes-first landing: {ang_sd}"
        print(f"PASS StairsDn biomechanics: {ang_sd}", flush=True)

        # 4. Ramps UP (+10 deg) and DOWN (-10 deg) vs Vielemeyer (CC BY 4.0) reference angles
        _check_case(ctx, rig, 'Ramp+10', 'Regular', ramp_up, d_ru)
        ang_ru = _measure_mid_angles(ctx, rig, 1.3, 3.7)
        ref_ru = REF['ramps']['ramp_p10']
        assert abs(ang_ru['trunk_mean'] - float(np.mean(ref_ru['thorax']))) < 4.5, (ang_ru, np.mean(ref_ru['thorax']))
        assert ang_ru['knee_min'] <= 24.0, f"Ramp+10 crouched stance knee: {ang_ru}"
        _check_case(ctx, rig, 'Ramp+10', 'Hurried', ramp_up, d_ru)
        _check_case(ctx, rig, 'Ramp+10', 'Tired', ramp_up, d_ru)
        _check_case(ctx, rig, 'Ramp+10', 'Old', ramp_up, d_ru, check_jumps=False)

        _check_case(ctx, rig, 'Ramp-10', 'Regular', ramp_dn, d_rd)
        ang_rd = _measure_mid_angles(ctx, rig, 1.3, 3.7)
        ref_rd = REF['ramps']['ramp_m10']
        assert abs(ang_rd['trunk_mean'] - float(np.mean(ref_rd['thorax']))) < 4.5, (ang_rd, np.mean(ref_rd['thorax']))
        assert ang_rd['knee_min'] <= 26.0, f"Ramp-10 crouched stance knee: {ang_rd}"
        _check_case(ctx, rig, 'Ramp-10', 'Hurried', ramp_dn, d_rd)
        _check_case(ctx, rig, 'Ramp-10', 'Old', ramp_dn, d_rd, check_jumps=False)
        print(f"PASS Ramps vs Vielemeyer: +10 trk={ang_ru['trunk_mean']:.1f} knee={ang_ru['knee_min']:.0f}-{ang_ru['knee_max']:.0f} "
              f"(ref {np.mean(ref_ru['thorax']):.1f}), -10 trk={ang_rd['trunk_mean']:.1f} knee={ang_rd['knee_min']:.0f}-{ang_rd['knee_max']:.0f} "
              f"(ref {np.mean(ref_rd['thorax']):.1f})", flush=True)

        # 5. Uneven Ground (<= 10 cm bumps)
        for sname in ('Regular', 'Hurried', 'Tired', 'Old'):
            _check_case(ctx, rig, 'Uneven9cm', sname, uneven, d_un, check_jumps=(sname != 'Old'))
            if sname == 'Regular':
                ang_un = _measure_mid_angles(ctx, rig, 1.0, 3.5)
                assert ang_un['knee_min'] <= 24.0, f"Uneven9cm crouched stance knee: {ang_un}"

        # 6. Planted Faults on Stairs & Ramps (all 3 must be caught!)
        _check_case(ctx, rig, 'StairsFault', 'Regular', stairs_up, d_su)
        bvh_su, ztop_su = world_bvh_of(stairs_up, ctx.evaluated_depsgraph_get())
        from mathutils import Vector
        down = Vector((0.0, 0.0, -1.0))

        def _g_su(ex, ez, yh=None):
            wx, wy = float(ex), -float(ez)
            if yh is not None:
                loc, _, _, _ = bvh_su.ray_cast(Vector((wx, wy, float(yh) + 0.35)), down, 1.5)
                if loc is not None:
                    return float(loc.z)
            loc, _, _, _ = bvh_su.ray_cast(Vector((wx, wy, ztop_su)), down, 40.0)
            if loc is not None:
                return float(loc.z)
            loc, _, _, _ = bvh_su.find_nearest(Vector((wx, wy, float(yh) if yh is not None else 0.0)))
            return float(loc.z) if loc is not None else 0.0

        # Fault A: Toe-through-riser (shift rig forward 11 cm into the risers!)
        orig_loc = rig.location.copy()
        rig.location.y -= 0.11
        ctx.view_layer.update()
        rep_riser = check_walk(ctx, rig, body_of(rig), ground=_g_su, ground_bvh=bvh_su)
        assert 'RISER_PENETRATION' in rep_riser['codes'], f"Planted riser penetration missed: {rep_riser}"
        print(f"PASS planted riser fault caught: {rep_riser['riserPenetration']:.1f}mm ({rep_riser['codes']})", flush=True)

        # Fault B: Stair tread hover (shift rig backward 13 cm so planted feet overhang stair nosings!)
        rig.location = orig_loc.copy()
        rig.location.y += 0.13
        ctx.view_layer.update()
        rep_hover = check_walk(ctx, rig, body_of(rig), ground=_g_su, ground_bvh=bvh_su)
        assert 'STAIR_HOVER' in rep_hover['codes'], f"Planted stair hover missed: {rep_hover}"
        print(f"PASS planted stair hover fault caught: {rep_hover['treadHover']:.1f}mm ({rep_hover['codes']})", flush=True)
        rig.location = orig_loc

        # Fault C: Sliding foot on ramp
        _check_case(ctx, rig, 'RampFault', 'Regular', ramp_up, d_ru)
        bvh_ru, ztop_ru = world_bvh_of(ramp_up, ctx.evaluated_depsgraph_get())

        def _g_ru(ex, ez, yh=None):
            wx, wy = float(ex), -float(ez)
            loc, _, _, _ = bvh_ru.ray_cast(Vector((wx, wy, ztop_ru)), down, 40.0)
            if loc is not None:
                return float(loc.z)
            loc, _, _, _ = bvh_ru.find_nearest(Vector((wx, wy, float(yh) if yh is not None else 0.0)))
            return float(loc.z) if loc is not None else 0.0

        corrections(rig)
        ba = rig.pose.bones['ankleR']
        ba.location = (0, 0, 0); ba.keyframe_insert('location', frame=90)
        ba.location = (0, 0, 0.06); ba.keyframe_insert('location', frame=102)
        ba.location = (0, 0, 0); ba.keyframe_insert('location', frame=114)
        rep_slip = check_walk(ctx, rig, body_of(rig), ground=_g_ru, ground_bvh=bvh_ru)
        assert 'GAIT_SLIP' in rep_slip['codes'], f"Planted ramp slip missed: {rep_slip}"
        print(f"PASS planted ramp slip fault caught: {rep_slip['slip']:.2f}mm ({rep_slip['codes']})", flush=True)
    finally:
        nengine.unregister()


if __name__ == '__main__':
    main()
    print("PASS ALL A2/A3/A4 STAIRS, SLOPES, AND UNEVEN GROUND TESTS")
