# SPDX-License-Identifier: GPL-3.0-or-later
"""Blender verification for A1: curved walking along Blender Curve objects and turn-on-the-spot.

Run: blender -b walk.blend --python tests/curves.py -- OUT
"""
import json
from math import cos, degrees, hypot, pi, radians, sin
from pathlib import Path
import sys
from time import process_time

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import nengine
from jumps import jumps
from nengine.checks import check_walk
from nengine.options import preset
from nengine.options.animation import update_walk
from nengine.options.models import body_of
from nengine.solver.path import WalkPath
from nengine.ui import settings

out = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
out.mkdir(parents=True, exist_ok=True)
REF = json.loads((Path(__file__).resolve().parent / 'reference_terrain.json').read_text())


def _make_bezier(collection, name, points_xy):
    cd = bpy.data.curves.new(name, 'CURVE')
    cd.dimensions = '3D'
    cd.resolution_u = 16
    sp = cd.splines.new('BEZIER')
    sp.bezier_points.add(len(points_xy) - 1)
    for bp, (x, y) in zip(sp.bezier_points, points_xy):
        bp.co = (x, y, 0.0)
        bp.handle_left_type = 'AUTO'
        bp.handle_right_type = 'AUTO'
    obj = bpy.data.objects.new(name, cd)
    collection.objects.link(obj)
    return obj


def main():
    ctx = bpy.context
    assert bpy.app.background
    nengine.register()
    try:
        rig = next(o for o in ctx.scene.objects if o.get('ne_kind') == 'person')
        ctx.view_layer.objects.active = rig
        ctx.scene.render.fps, ctx.scene.render.fps_base = 60, 1
        col = rig.users_collection[0]

        # 1. Blender Bezier S-curve (starts at (0, 0), bends left & right along -Y)
        s_curve = _make_bezier(col, 'TestSCurve', [
            (0.0, 0.0), (0.85, -1.6), (-0.85, -3.6), (0.55, -5.4), (0.0, -6.5),
        ])
        # 2. Tight 90-degree Bezier bend (R ~ 0.85 m)
        bend90 = _make_bezier(col, 'TestBend90', [
            (0.0, 0.0), (0.0, -1.7), (0.35, -2.45), (1.15, -2.75), (2.7, -2.75),
        ])
        ctx.view_layer.update()

        # Check fast interface preview timing (< 200 ms) on a curved path (after initial 60-bone setup)
        rig.ne_path = bend90
        update_walk(ctx, rig, final=False)
        t0 = process_time()
        rig.ne_walk.speed = 1.25
        ctx.view_layer.update()
        prev_ms = (process_time() - t0) * 1000.0
        assert prev_ms < 200.0, f"Curved preview edit too slow: {prev_ms:.1f} ms"
        print(f"PASS Bezier curve preview edit timing: {prev_ms:.1f} ms")

        # Full 120 Hz bake + self-intersection + jump checks across curves and all 7 styles
        for cname, cobj, styles in (
            ('S-curve', s_curve, ('Regular', 'Hurried', 'Carrying')),
            ('Bend90', bend90, ('Regular', 'Calm', 'Tired', 'Old', 'Sneaking', 'Carrying')),
        ):
            rig.ne_path = cobj
            for sname in styles:
                settings.apply(ctx, rig, 'walk', preset('walk', sname))
                update_walk(ctx, rig, final=True)
                body = body_of(rig)
                rep = json.loads(rig['ne_status'])
                assert rep['codes'] == [], (cname, sname, rep)
                assert rep['selfIntersect'] == 0.0, (cname, sname, rep)
                assert not jumps(rig), (cname, sname, 'rig jumps', jumps(rig))
                assert not jumps(body), (cname, sname, 'body jumps', jumps(body))
                if sname == 'Carrying':
                    crate = next(c for c in rig.children if c.get('ne_carry'))
                    assert not jumps(crate), (cname, sname, 'crate jumps', jumps(crate))
                print(f"PASS {cname:8s}/{sname:8s}: slip={rep['slip']:.3f}mm depth={rep['soleDepth']:.3f}mm "
                      f"spin={rep['limbSpin']:.1f}deg acc60={rep['jointAccel60']:.1f} ov={rep['selfIntersect']:.1f}mm")

        # Verify real curved-walk biomechanics against ACCAD/100STYLE empirical ranges
        from nengine.options.animation import plan_for
        rig.ne_path = bend90
        settings.apply(ctx, rig, 'walk', preset('walk', 'Regular'))
        plan, _, _ = plan_for(rig, depsgraph=ctx.evaluated_depsgraph_get())
        st = plan.steps
        # Speed slows down inside the bend compared to straight approach (one-third power law)
        v_entry = st.sched.speed_at(st.sched.time_for_s(0.8))
        s_apex = float(np.argmax(np.abs(st.path.kappas)) * st.path.ds)
        t_apex = st.sched.time_for_s(s_apex)
        v_apex = st.sched.speed_at(t_apex)
        assert v_apex < v_entry * 0.90, f"Speed did not slow in tight bend: {v_entry:.2f} -> {v_apex:.2f}"
        _, _, _, omega, _, vloc = st.path_state(t_apex)
        bank_deg = abs(degrees(st._curve_bank(vloc, omega)))
        ch_lead, hd_lead = st._turn_lead(t_apex)
        assert bank_deg >= 1.5, f"Missing inward body bank: {bank_deg:.2f} deg"
        assert abs(degrees(hd_lead)) > abs(degrees(ch_lead)) > 4.0, (degrees(ch_lead), degrees(hd_lead))
        # Inner step shorter than outer step on constant-radius arc
        pts_arc = [(0.80 * (1.0 - cos(a)), 0.80 * sin(a)) for a in np.linspace(0, pi, 60)]
        from types import SimpleNamespace
        from nengine.options.walk import StyledWalk
        p_arc = WalkPath.from_points(pts_arc)
        pl_arc = StyledWalk(p_arc.length, 1.12, SimpleNamespace(**preset('walk', 'Regular')), path=p_arc)
        in_d = sum(hypot(b.wx - a.wx, b.wz - a.wz) for a, b in zip(pl_arc.steps.holds[1][1:-1], pl_arc.steps.holds[1][2:-1]))
        out_d = sum(hypot(b.wx - a.wx, b.wz - a.wz) for a, b in zip(pl_arc.steps.holds[0][1:-1], pl_arc.steps.holds[0][2:-1]))
        assert in_d < out_d * 0.95, f"Inner step not shorter than outer: {in_d:.3f} vs {out_d:.3f}"
        print(f"PASS curve physics: v {v_entry:.2f}->{v_apex:.2f} ({v_apex/v_entry:.2f}x), "
              f"bank={bank_deg:.1f}deg, lead={degrees(ch_lead):.1f}/{degrees(hd_lead):.1f}deg, "
              f"inner/outer={in_d/out_d:.3f}")

        # 3. Pure Turn on the Spot (Start & Finish coincide with 180 deg rotation delta)
        rig.ne_path = None
        orig_fin = rig.ne_finish.location.copy()
        orig_rot = rig.ne_finish.rotation_euler.copy()
        rig.ne_finish.location = rig.ne_start.location.copy()
        rig.ne_finish.rotation_euler.z = rig.ne_start.rotation_euler.z + pi
        ctx.view_layer.update()
        for sname in ('Regular', 'Old', 'Hurried', 'Carrying'):
            settings.apply(ctx, rig, 'walk', preset('walk', sname))
            update_walk(ctx, rig, final=True)
            body = body_of(rig)
            rep = json.loads(rig['ne_status'])
            assert rep['codes'] == [], ('Turn180', sname, rep)
            assert rep['selfIntersect'] == 0.0, ('Turn180', sname, rep)
            assert not jumps(rig) and not jumps(body), ('Turn180', sname)
            # Verify pelvis horizontal forward axis actually turned by ~180 deg (gimbal-free).
            def _pelvis_yaw(frame_num):
                ctx.scene.frame_set(frame_num)
                m = (rig.matrix_world @ rig.pose.bones['hips'].matrix).to_3x3()
                # Local bone +X is character left -> horizontal forward is cross(left, +Z) = (x.y, -x.x).
                left = m.col[0]
                return float(np.arctan2(left.y, -left.x))

            m0 = _pelvis_yaw(ctx.scene.frame_start)
            m1 = _pelvis_yaw(ctx.scene.frame_end)
            dy = abs(((m1 - m0 + pi) % (2 * pi)) - pi)
            assert abs(dy - pi) < radians(12.0), f"Turn180 did not reach 180 deg: {degrees(dy):.1f}"
            print(f"PASS Turn180/{sname:8s}: dyaw={degrees(dy):.1f}deg slip={rep['slip']:.3f}mm "
                  f"ov={rep['selfIntersect']:.1f}mm Knees:standing={rep['standingKnee']:.1f}deg")

        # 4. Planted faults: (a) sliding foot on bend -> GAIT_SLIP; (b) bent standing knee -> STAND_KNEE
        rig.ne_finish.location = orig_fin
        rig.ne_finish.rotation_euler = orig_rot
        rig.ne_path = bend90
        settings.apply(ctx, rig, 'walk', preset('walk', 'Regular'))
        update_walk(ctx, rig, final=True)
        # Shift rig forward by 4 mm/frame during stance -> GAIT_SLIP
        from nengine.options.animation import corrections
        corrections(rig)
        b_a = rig.pose.bones['ankleR']
        b_a.location = (0.0, 0.0, 0.0); b_a.keyframe_insert('location', frame=70)
        b_a.location = (0.0, 0.0, 0.06); b_a.keyframe_insert('location', frame=82)
        b_a.location = (0.0, 0.0, 0.0); b_a.keyframe_insert('location', frame=94)
        rep_fault = check_walk(ctx, rig, body_of(rig))
        assert 'GAIT_SLIP' in rep_fault['codes'], f"Planted curved slip fault missed: {rep_fault}"
        print(f"PASS planted curved slip fault caught: slip={rep_fault['slip']:.2f}mm codes={rep_fault['codes']}")

        # Planted standing knee fault on bend stop
        rig.animation_data.action.slots.clear() if False else None
        for fc in list(rig.animation_data.action.layers[0].strips[0].channelbags[0].fcurves):
            rig.animation_data.action.layers[0].strips[0].channelbags[0].fcurves.remove(fc)
        b_a.location = (0.0, 0.0, 0.0)
        f_end = ctx.scene.frame_end
        b_k = rig.pose.bones['kneeR']
        b_k.location = (0.0, 0.0, 0.0); b_k.keyframe_insert('location', frame=f_end - 8)
        b_k.location = (0.0, 0.0, 0.06); b_k.keyframe_insert('location', frame=f_end)
        rep_sk = check_walk(ctx, rig, body_of(rig))
        assert 'STAND_KNEE' in rep_sk['codes'] and rep_sk['standingKnee'] > 18.0, rep_sk
        print(f"PASS Knees: standing planted fault caught: {rep_sk['standingKnee']:.1f}deg codes={rep_sk['codes']}")
    finally:
        nengine.unregister()


if __name__ == '__main__':
    main()
    print("PASS ALL A1 CURVE AND TURN TESTS")
