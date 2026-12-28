# SPDX-License-Identifier: GPL-3.0-or-later
"""Retargeting natural walk onto user-supplied armatures (Rigify, Mixamo, generic).

Run: blender -b --factory-startup --python tests/retarget.py -- OUT
"""
from math import acos, degrees, pi, radians
from pathlib import Path
import sys

import bpy
from mathutils import Vector
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import nengine
from jumps import jumps, report
from nengine.options import preset
from nengine.options.animation import update_walk
from nengine.options.retarget import adopt_own_rig, detect_rig_mapping, measure_rig_proportions
from nengine.ui import settings

out = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
out.mkdir(parents=True, exist_ok=True)


def _add_bone(ebones, name, head, tail, parent=None, roll=0.0):
    b = ebones.new(name)
    b.head = Vector(head)
    b.tail = Vector(tail)
    b.roll = float(roll)
    if parent is not None:
        b.parent = ebones[parent]
    return b


def _build_rigify_tpose(collection, name='RigifyTall', scale=1.09, extra_leg=1.06):
    """Build a synthetic tall (~1.90 m) Rigify armature in T-pose with non-zero custom bone rolls."""
    arm = bpy.data.armatures.new(name)
    obj = bpy.data.objects.new(name, arm)
    collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.edit_bones

    ls = scale * extra_leg
    # Standard Rigify faces Blender -Y (L on +X, R on -X, Z up)
    ank_z = 0.098 * ls
    knee_z = ank_z + 0.43 * ls
    hip_z = knee_z + 0.44 * ls
    hip_x = 0.105 * scale

    _add_bone(eb, 'root', (0, 0, 0), (0, -0.25, 0), roll=0.0)
    _add_bone(eb, 'DEF-spine', (0, 0, hip_z), (0, 0, hip_z + 0.13 * scale), 'root', roll=0.12)
    _add_bone(eb, 'DEF-spine.001', (0, 0, hip_z + 0.13 * scale), (0, 0, hip_z + 0.25 * scale), 'DEF-spine', roll=-0.08)
    _add_bone(eb, 'DEF-spine.002', (0, 0, hip_z + 0.25 * scale), (0, 0, hip_z + 0.37 * scale), 'DEF-spine.001', roll=0.15)
    _add_bone(eb, 'DEF-spine.003', (0, 0, hip_z + 0.37 * scale), (0, 0, hip_z + 0.51 * scale), 'DEF-spine.002', roll=-0.10)
    _add_bone(eb, 'DEF-spine.004', (0, 0, hip_z + 0.51 * scale), (0, 0, hip_z + 0.59 * scale), 'DEF-spine.003', roll=0.05)
    _add_bone(eb, 'DEF-spine.006', (0, 0, hip_z + 0.59 * scale), (0, 0, hip_z + 0.77 * scale), 'DEF-spine.004', roll=0.0)

    sh_z = hip_z + 0.46 * scale
    sh_x = 0.19 * scale
    ua_l = 0.31 * scale
    fa_l = 0.27 * scale

    for s, sg in (('R', -1.0), ('L', 1.0)):
        _add_bone(eb, f'DEF-thigh.{s}', (sg * hip_x, 0.0, hip_z), (sg * hip_x, -0.01, knee_z), 'DEF-spine', roll=sg * 0.45)
        _add_bone(eb, f'DEF-shin.{s}', (sg * hip_x, -0.01, knee_z), (sg * hip_x, 0.0, ank_z), f'DEF-thigh.{s}', roll=-sg * 0.32)
        _add_bone(eb, f'DEF-foot.{s}', (sg * hip_x, 0.0, ank_z), (sg * hip_x, -0.125 * ls, 0.025 * ls), f'DEF-shin.{s}', roll=0.22)
        _add_bone(eb, f'DEF-toe.{s}', (sg * hip_x, -0.125 * ls, 0.025 * ls), (sg * hip_x, -0.20 * ls, 0.025 * ls), f'DEF-foot.{s}', roll=0.0)

        # T-pose arms sticking horizontally out along +/- X with arbitrary bone rolls!
        _add_bone(eb, f'DEF-shoulder.{s}', (sg * 0.05 * scale, 0.0, sh_z), (sg * sh_x, 0.0, sh_z), 'DEF-spine.003', roll=0.25)
        _add_bone(eb, f'DEF-upper_arm.{s}', (sg * sh_x, 0.0, sh_z), (sg * (sh_x + ua_l), 0.0, sh_z), f'DEF-shoulder.{s}', roll=sg * 0.62)
        _add_bone(eb, f'DEF-forearm.{s}', (sg * (sh_x + ua_l), 0.0, sh_z), (sg * (sh_x + ua_l + fa_l), 0.0, sh_z), f'DEF-upper_arm.{s}', roll=-sg * 0.55)
        _add_bone(eb, f'DEF-hand.{s}', (sg * (sh_x + ua_l + fa_l), 0.0, sh_z), (sg * (sh_x + ua_l + fa_l + 0.09 * scale), 0.0, sh_z), f'DEF-forearm.{s}', roll=0.30)

        # Add Rigify index finger chain to verify optional finger retargeting
        fx0 = sg * (sh_x + ua_l + fa_l + 0.085 * scale)
        _add_bone(eb, f'DEF-f_index.01.{s}', (fx0, -0.02, sh_z), (fx0 + sg * 0.035, -0.02, sh_z), f'DEF-hand.{s}')
        _add_bone(eb, f'DEF-f_index.02.{s}', (fx0 + sg * 0.035, -0.02, sh_z), (fx0 + sg * 0.06, -0.02, sh_z), f'DEF-f_index.01.{s}')
        _add_bone(eb, f'DEF-f_index.03.{s}', (fx0 + sg * 0.06, -0.02, sh_z), (fx0 + sg * 0.08, -0.02, sh_z), f'DEF-f_index.02.{s}')

    bpy.ops.object.mode_set(mode='OBJECT')
    _attach_capsule_mesh(collection, obj, f'{name}_Body', floor_z=0.0)
    return obj


def _build_mixamo_apose(collection, name='MixamoShort', scale=0.90):
    """Build a synthetic short (~1.55 m) Mixamo armature in A-pose facing +Y (180 deg flipped!) with custom rolls."""
    arm = bpy.data.armatures.new(name)
    obj = bpy.data.objects.new(name, arm)
    collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.edit_bones

    # Mixamo often imports facing +Y (so L is -X, R is +X, forward is +Y!)
    ank_z = 0.082 * scale
    knee_z = ank_z + 0.385 * scale
    hip_z = knee_z + 0.395 * scale
    hip_x = 0.088 * scale

    _add_bone(eb, 'mixamorig:Hips', (0, 0, hip_z), (0, 0, hip_z + 0.14 * scale), roll=-0.20)
    _add_bone(eb, 'mixamorig:Spine', (0, 0, hip_z + 0.14 * scale), (0, 0, hip_z + 0.28 * scale), 'mixamorig:Hips', roll=0.18)
    _add_bone(eb, 'mixamorig:Spine2', (0, 0, hip_z + 0.28 * scale), (0, 0, hip_z + 0.45 * scale), 'mixamorig:Spine', roll=-0.12)
    _add_bone(eb, 'mixamorig:Neck', (0, 0, hip_z + 0.45 * scale), (0, 0, hip_z + 0.54 * scale), 'mixamorig:Spine2', roll=0.05)
    _add_bone(eb, 'mixamorig:Head', (0, 0, hip_z + 0.54 * scale), (0, 0, hip_z + 0.72 * scale), 'mixamorig:Neck', roll=0.0)

    sh_z = hip_z + 0.42 * scale
    sh_x = 0.165 * scale
    ua_l = 0.28 * scale
    fa_l = 0.25 * scale
    c45 = 0.70710678

    for side_lbl, sg in (('Right', 1.0), ('Left', -1.0)):  # Facing +Y: Right is +X, Left is -X!
        _add_bone(eb, f'mixamorig:{side_lbl}UpLeg', (sg * hip_x, 0.0, hip_z), (sg * hip_x, 0.008, knee_z), 'mixamorig:Hips', roll=sg * 0.35)
        _add_bone(eb, f'mixamorig:{side_lbl}Leg', (sg * hip_x, 0.008, knee_z), (sg * hip_x, 0.0, ank_z), f'mixamorig:{side_lbl}UpLeg', roll=-sg * 0.28)
        _add_bone(eb, f'mixamorig:{side_lbl}Foot', (sg * hip_x, 0.0, ank_z), (sg * hip_x, 0.11 * scale, 0.02 * scale), f'mixamorig:{side_lbl}Leg', roll=0.15)
        _add_bone(eb, f'mixamorig:{side_lbl}ToeBase', (sg * hip_x, 0.11 * scale, 0.02 * scale), (sg * hip_x, 0.175 * scale, 0.02 * scale), f'mixamorig:{side_lbl}Foot')

        # 45-degree A-pose arms!
        ex = sg * (sh_x + ua_l * c45)
        ez = sh_z - ua_l * c45
        wx = sg * (sh_x + (ua_l + fa_l) * c45)
        wz = sh_z - (ua_l + fa_l) * c45
        hx = sg * (sh_x + (ua_l + fa_l + 0.08 * scale) * c45)
        hz = sh_z - (ua_l + fa_l + 0.08 * scale) * c45
        _add_bone(eb, f'mixamorig:{side_lbl}Arm', (sg * sh_x, 0.0, sh_z), (ex, 0.0, ez), 'mixamorig:Spine2', roll=sg * 0.50)
        _add_bone(eb, f'mixamorig:{side_lbl}ForeArm', (ex, 0.0, ez), (wx, 0.0, wz), f'mixamorig:{side_lbl}Arm', roll=-sg * 0.40)
        _add_bone(eb, f'mixamorig:{side_lbl}Hand', (wx, 0.0, wz), (hx, 0.0, hz), f'mixamorig:{side_lbl}ForeArm', roll=0.20)

    bpy.ops.object.mode_set(mode='OBJECT')
    _attach_capsule_mesh(collection, obj, f'{name}_Body', floor_z=0.0)
    return obj


def _attach_capsule_mesh(collection, rig, name, floor_z=0.0):
    """Build a clean rigid-skinned limb-segment mesh on `rig` so Blender deformation & soles are tested."""
    verts, faces, weights = [], [], []
    # Small rigid box per bone
    box_v = np.array([(x, y, z) for x in (-1, 1) for y in (-1, 1) for z in (0, 1)], float)
    box_f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    for b in rig.data.bones:
        if b.name == 'root':
            continue
        h = np.array(b.head_local, float)
        t = np.array(b.tail_local, float)
        d = t - h
        L = float(np.linalg.norm(d))
        if L < 1e-4:
            continue
        r = 0.032 if ('foot' in b.name.lower() or 'hand' in b.name.lower()) else (
            0.010 if 'index' in b.name.lower() else (0.09 if 'spine' in b.name.lower() or 'hips' in b.name.lower() else 0.045)
        )
        m = np.array(b.matrix_local, float)
        base_i = len(verts)
        for vx, vy, vz in box_v:
            loc = np.array((vx * r, vz * L, vy * r))
            pt = m[:3, :3] @ loc + h
            # Ensure feet rest cleanly down to floor_z
            if 'foot' in b.name.lower() and vz > 0.5 and vy < 0:
                pt[2] = min(pt[2], floor_z)
            verts.append(pt)
            weights.append(b.name)
        for f in box_f:
            faces.append(tuple(base_i + i for i in f))

    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(name, me)
    collection.objects.link(obj)
    obj.parent = rig
    mod = obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = rig
    by_b = {}
    for vid, bn in enumerate(weights):
        by_b.setdefault(bn, []).append(vid)
    for bn, vids in by_b.items():
        obj.vertex_groups.new(name=bn).add(vids, 1.0, 'REPLACE')
    return obj


def _audit_retargeted_rig(ctx, rig, prof, label):
    """Check foot slip (< 2 mm), sole depth (< 2 mm), standing knees (<= 14 deg), hanging arms, and 0 jumps."""
    scene = ctx.scene
    mp = prof.mapping
    f0, f1 = scene.frame_start, scene.frame_end
    n = 2 * (f1 - f0) + 1
    ankle_pts = np.zeros((n, 2, 3), float)
    sole_pts = np.zeros((n, 2, 3), float)
    knee_ang = np.zeros((n, 2), float)
    hand_drop = []

    # Measure rest offset from foot bone head to lowest sole point in bone-local coords
    foot_b = {s: rig.data.bones[mp['foot' + s]] for s in 'RL'}
    # Sole point directly beneath ankle at `floor_y` in foot bone local coords!
    sole_loc = {}
    for s in 'RL':
        b = foot_b[s]
        h_bl = Vector(b.head_local)
        s_bl = Vector((h_bl.x, h_bl.y, prof.floor_y))
        sole_loc[s] = b.matrix_local.inverted() @ s_bl

    for k in range(n):
        scene.frame_set(f0 + k // 2, subframe=(k % 2) / 2)
        ev = rig.evaluated_get(ctx.evaluated_depsgraph_get())
        mw = ev.matrix_world
        pb = ev.pose.bones
        for si, s in enumerate('RL'):
            hp = np.array(mw @ pb[mp['thigh' + s]].head, float)
            kn = np.array(mw @ pb[mp['shin' + s]].head, float)
            an = np.array(mw @ pb[mp['foot' + s]].head, float)
            ankle_pts[k, si] = an
            # Sole contact point right under ankle
            fb_m = mw @ pb[mp['foot' + s]].matrix
            sole_pts[k, si] = np.array(fb_m @ sole_loc[s], float)
            u, v = kn - hp, an - kn
            cos_k = np.clip(float(np.dot(u, v) / (np.linalg.norm(u) * np.linalg.norm(v))), -1.0, 1.0)
            knee_ang[k, si] = degrees(acos(cos_k))
        if k in (0, n - 1):
            sh_z = 0.5 * (float((mw @ pb[mp['upperR']].head).z) + float((mw @ pb[mp['upperL']].head).z))
            wr_z = 0.5 * (float((mw @ pb[mp['handR']].head).z) + float((mw @ pb[mp['handL']].head).z))
            hand_drop.append(sh_z - wr_z)

    # 1. Rest-pose removal check: arms must hang naturally downward at standing (NOT T-pose horizontal!)
    min_expected_drop = 0.70 * prof.arm_len
    assert min(hand_drop) >= min_expected_drop, (
        f'{label}: arms did not lower from rest pose! drop={hand_drop} vs min={min_expected_drop:.3f}m'
    )

    # 2. Standing knees at start & end must be straight (<= 14 deg)
    sk_start = float(knee_ang[0].max())
    sk_end = float(knee_ang[-1].max())
    assert max(sk_start, sk_end) <= 14.0, f'{label}: standing knee too bent: start={sk_start:.1f} end={sk_end:.1f}'

    # 3. Planted foot slip (< 2 mm/frame) & sole depth (< 2 mm)
    down = sole_pts[:, :, 2] < 0.004
    held = np.lib.stride_tricks.sliding_window_view(down, 7, axis=0).all(axis=-1)
    mov = np.linalg.norm(sole_pts[4:-2, :, :2] - sole_pts[2:-4, :, :2], axis=-1)
    slip_mm = float(mov[held].max(initial=0.0) * 1000.0)
    depth_mm = float(max(0.0, -sole_pts[:, :, 2].min()) * 1000.0)
    assert slip_mm < 2.0, f'{label}: foot slip {slip_mm:.3f} mm > 2.0 mm'
    assert depth_mm < 2.0, f'{label}: sole depth {depth_mm:.3f} mm > 2.0 mm'

    # 4. Zero half-frame jumps on rig & mesh
    jr = jumps(rig)
    report(rig, jr)
    assert not jr, f'{label}: rig jumps {jr}'
    for ch in rig.children:
        if ch.type == 'MESH':
            jm = jumps(ch)
            report(ch, jm)
            assert not jm, f'{label}: mesh jumps {jm}'

    print(f'PASS {label:20s}: leg={prof.leg_len:.3f}m h_eq={prof.height_equiv:.2f}m '
          f'drop={min(hand_drop):.2f}m sk={max(sk_start, sk_end):.1f}deg '
          f'slip={slip_mm:.3f}mm depth={depth_mm:.3f}mm jumps=0', flush=True)
    return dict(slip=slip_mm, depth=depth_mm, sk=max(sk_start, sk_end), drop=min(hand_drop), sole_pts=sole_pts)


def _make_curve(col, name, pts_xy):
    cd = bpy.data.curves.new(name, 'CURVE')
    cd.dimensions = '3D'
    cd.resolution_u = 16
    sp = cd.splines.new('BEZIER')
    sp.bezier_points.add(len(pts_xy) - 1)
    for bp, (x, y) in zip(sp.bezier_points, pts_xy):
        bp.co = (x, y, 0.0)
        bp.handle_left_type = 'AUTO'
        bp.handle_right_type = 'AUTO'
    o = bpy.data.objects.new(name, cd)
    col.objects.link(o)
    return o


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    nengine.register()
    try:
        _run_tests()
    finally:
        nengine.unregister()


def _run_tests():
    ctx = bpy.context
    ctx.scene.render.fps, ctx.scene.render.fps_base, ctx.scene.frame_start = 60, 1, 1
    col = ctx.collection

    # 1. Tall Rigify T-pose straight walk via operator `bpy.ops.nengine.use_own_rig`!
    rig_r = _build_rigify_tpose(col, 'RigifyTall')
    ctx.view_layer.objects.active = rig_r
    rig_r.select_set(True)
    res = bpy.ops.nengine.use_own_rig()
    assert res == {'FINISHED'}, f'Operator failed: {res}'
    prof_r = measure_rig_proportions(rig_r)
    rig_r.ne_finish.location = (0.0, -3.5, 0.0)
    settings.apply(ctx, rig_r, 'walk', dict(preset('walk', 'Regular')))
    update_walk(ctx, rig_r, final=True)
    rep_r = _audit_retargeted_rig(ctx, rig_r, prof_r, 'Rigify_Tall_TPose')
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'retarget_rigify.blend'))

    # 2. Curved path on the same Rigify rig!
    curve = _make_curve(col, 'RetargetBend90', [(0.0, 0.0), (0.0, -1.6), (0.8, -2.6), (2.2, -2.8)])
    rig_r.ne_path = curve
    update_walk(ctx, rig_r, final=True)
    _audit_retargeted_rig(ctx, rig_r, prof_r, 'Rigify_Bend90')
    rig_r.ne_path = None

    # 3. Short Mixamo A-pose facing +Y (180 deg opposite!)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ctx = bpy.context
    ctx.scene.render.fps, ctx.scene.render.fps_base, ctx.scene.frame_start = 60, 1, 1
    col = ctx.collection
    rig_m = _build_mixamo_apose(col, 'MixamoShort')
    prof_m = adopt_own_rig(ctx, rig_m)
    assert prof_m.facing_sign < 0.0, f'Expected +Y facing auto-detection, got {prof_m.facing_sign}'
    rig_m.ne_finish.location = (0.0, -3.2, 0.0)
    settings.apply(ctx, rig_m, 'walk', dict(preset('walk', 'Calm')))
    update_walk(ctx, rig_m, final=True)
    _audit_retargeted_rig(ctx, rig_m, prof_m, 'Mixamo_Short_APose')
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'retarget_mixamo.blend'))

    # 4. Incomplete rig (planted fault): missing Left Shin & Right Hand -> must report exact missing bones!
    arm_bad = bpy.data.armatures.new('IncompleteRig')
    rig_bad = bpy.data.objects.new('IncompleteRig', arm_bad)
    col.objects.link(rig_bad)
    ctx.view_layer.objects.active = rig_bad
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm_bad.edit_bones
    _add_bone(eb, 'hips', (0, 0, 0.9), (0, 0, 1.0))
    _add_bone(eb, 'spine', (0, 0, 1.0), (0, 0, 1.2), 'hips')
    _add_bone(eb, 'chest', (0, 0, 1.2), (0, 0, 1.4), 'spine')
    _add_bone(eb, 'head', (0, 0, 1.4), (0, 0, 1.6), 'chest')
    _add_bone(eb, 'DEF-thigh.R', (-0.1, 0, 0.9), (-0.1, 0, 0.5), 'hips')
    _add_bone(eb, 'DEF-shin.R', (-0.1, 0, 0.5), (-0.1, 0, 0.1), 'DEF-thigh.R')
    _add_bone(eb, 'DEF-foot.R', (-0.1, 0, 0.1), (-0.1, -0.1, 0.0), 'DEF-shin.R')
    _add_bone(eb, 'DEF-thigh.L', (0.1, 0, 0.9), (0.1, 0, 0.5), 'hips')
    # Intentionally omit DEF-shin.L and DEF-hand.R!
    _add_bone(eb, 'DEF-foot.L', (0.1, 0, 0.1), (0.1, -0.1, 0.0), 'DEF-thigh.L')
    _add_bone(eb, 'DEF-upper_arm.R', (-0.2, 0, 1.35), (-0.5, 0, 1.35), 'chest')
    _add_bone(eb, 'DEF-forearm.R', (-0.5, 0, 1.35), (-0.75, 0, 1.35), 'DEF-upper_arm.R')
    _add_bone(eb, 'DEF-upper_arm.L', (0.2, 0, 1.35), (0.5, 0, 1.35), 'chest')
    _add_bone(eb, 'DEF-forearm.L', (0.5, 0, 1.35), (0.75, 0, 1.35), 'DEF-upper_arm.L')
    _add_bone(eb, 'DEF-hand.L', (0.75, 0, 1.35), (0.85, 0, 1.35), 'DEF-forearm.L')
    bpy.ops.object.mode_set(mode='OBJECT')

    try:
        detect_rig_mapping(rig_bad)
        raise AssertionError('Incomplete rig should have raised ValueError!')
    except ValueError as err:
        msg = str(err)
        assert 'Left Shin' in msg and 'Right Hand' in msg, f'Missing bone names absent in message: {msg}'
        print(f'PASS incomplete rig fault caught: {msg}', flush=True)

    # 5. Planted slip fault check: shifting sole mid-stance must exceed 2 mm!
    pts_fault = rep_r['sole_pts'].copy()
    down_f = pts_fault[:, :, 2] < 0.004
    held_f = np.lib.stride_tricks.sliding_window_view(down_f, 7, axis=0).all(axis=-1)
    idxs = np.argwhere(held_f)
    assert len(idxs) > 0
    k_mid, s_mid = int(idxs[len(idxs) // 2, 0]) + 4, int(idxs[len(idxs) // 2, 1])
    pts_fault[k_mid:, s_mid, 1] += 0.012
    mov_f = np.linalg.norm(pts_fault[4:-2, :, :2] - pts_fault[2:-4, :, :2], axis=-1)
    slip_fault = float(mov_f[held_f].max(initial=0.0) * 1000.0)
    assert slip_fault > 2.0, f'Planted slip fault missed: {slip_fault:.3f}mm'
    print(f'PASS planted slip fault caught ({slip_fault:.2f} mm > 2.0 mm)', flush=True)
    print('PASS ALL OWN-RIG RETARGETING TESTS', flush=True)


if __name__ == '__main__':
    main()
