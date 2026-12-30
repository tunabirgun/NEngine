# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify hand-hold fitting, wrist alignment, smooth hand-overs and skinned hold audits on gnm_body.npz."""
from math import degrees, radians
from pathlib import Path
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine.checks.posture import HandSurface, MOVEMENT_BONES, audit_holds, audit_movement, judge_holds
from nengine.scene.dresser import dress
from nengine.solver import Walk, hem as hem_solver
from nengine.solver.arm_clearance import Surface as ClothingSurface, outside as clear_arms_outside
from nengine.solver.hand_holds import (
    SIP_VESSELS, apply_sip, approach_hand, arm_for_grip, blend_hand, fit_person_grip, free_turn,
    grip_frame, level_held_frame, phone_arm, plan_sips, sip_vessel_frame, solve_hands,
)
from nengine.solver.person import Person
from nengine.solver.person_grip import PersonHand
from nengine.solver.posture import Sit, Stand, Still, armset, mix_arm, set_arm


def _cylinder(radius, length, n=18):
    ang = np.linspace(0., 2. * np.pi, n, endpoint=False)
    half = .5 * length
    bot = np.column_stack((radius * np.cos(ang), np.full(n, -half), radius * np.sin(ang)))
    top = np.column_stack((radius * np.cos(ang), np.full(n, half), radius * np.sin(ang)))
    pts = np.vstack((bot, top, [[0., -half, 0.], [0., half, 0.]]))
    faces = []
    for i in range(n):
        j = (i + 1) % n
        faces.extend(((i, j, n + j), (i, n + j, n + i), (2 * n, j, i), (2 * n + 1, n + i, n + j)))
    return pts, np.array(faces, int)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    if not argv:
        raise SystemExit('Pass gnm_body.npz or the body library directory containing it')
    src = Path(argv[0])
    body_path = src if src.is_file() else src / 'gnm_body.npz'
    ref = Walk(distance=5, pace=1.2, seed=1).pose(0).all_joints()
    P = Person(body_path, ref)
    P.anchor(ref)
    hand_r = PersonHand(P, 'R')
    hand_l = PersonHand(P, 'L')

    # 1. Named grips close cleanly on cup, rod, handle, phone and sheet.
    cup_r = fit_person_grip(hand_r, 'cup')
    cup_l = fit_person_grip(hand_l, 'cup')
    rod_r = fit_person_grip(hand_r, 'rod')
    phone_l = fit_person_grip(hand_l, 'phone')
    sheet_r = fit_person_grip(hand_r, 'sheet')
    for name, g in (('cup_r', cup_r), ('cup_l', cup_l), ('rod_r', rod_r), ('phone_l', phone_l), ('sheet_r', sheet_r)):
        assert g.place.shape == (4, 4) and len(g.angles) == 21
        assert np.isfinite(g.place).all() and np.isfinite(g.angles).all(), name
        # At least thumb + two fingers within a few mm and none deeply inside.
        pads = [g.gaps[k] for k in ('thumb', 'index', 'middle', 'ring', 'pinky') if k in g.gaps]
        assert min(pads) > -0.005, (name, g.gaps)
        assert sorted(pads)[:3][-1] < 0.012, (name, g.gaps)

    # 2. arm_for_grip, phone_arm, free_turn, approach_hand and level_held_frame.
    a_cup = arm_for_grip(cup_l, (.12, .03, .34), (0., 1., 0.))
    a_phone = phone_arm(phone_l, (.055, .19, .36), (0., .553, .10))
    assert a_cup.shape == (33,) and a_phone.shape == (33,)
    assert np.isfinite(a_cup).all() and np.isfinite(a_phone).all()

    still = Still(Stand(seed=2), 0., 0., 0.)
    j = still.joints(1.0)
    set_arm(j, 'L', a_cup)
    target_prop = grip_frame(j['handL'][:3, 3] + np.array((0.02, 0.0, 0.03)), (0., 1., 0.), (0., 0., 1.))
    aligned = free_turn(target_prop, j['handL'], cup_l.place, shoulder=j['upperL'][:3, 3])
    assert np.allclose((aligned @ cup_l.place)[:3, 3], target_prop[:3, 3], atol=1e-5)

    mid_approach = approach_hand(j['handL'], aligned, 0.5)
    assert np.allclose(approach_hand(j['handL'], aligned, 1.0), aligned)
    assert np.isfinite(mid_approach).all()

    # Tilted cup held low at chest height gets leveled close to upright; high tilt stays <= 41 deg.
    tilted = grip_frame(j['thoracic'][:3, 3] + np.array((0.12, 0.05, 0.30)), (0.0, 0.5, 0.866), (0., 0., 1.))
    leveled = level_held_frame(j['thoracic'], tilted)
    assert leveled[1, 1] > 0.99, leveled[:, 1]
    tilted_hi = grip_frame(j['thoracic'][:3, 3] + np.array((0.12, 0.40, 0.25)), (0.0, 0.3, -0.954), (0., 0., 1.))
    leveled_hi = level_held_frame(j['thoracic'], tilted_hi)
    assert degrees(np.arccos(np.clip(leveled_hi[1, 1], -1., 1.))) <= 41.05

    # 2b. Frame-to-frame memory keeps free_turn polarity and half-turn blend_hand continuous.
    mem = {}
    h1 = free_turn(target_prop, j['handL'], cup_l.place, shoulder=j['upperL'][:3, 3], memory=mem, key='cup')
    assert 'cup' in mem
    h2 = free_turn(target_prop, h1, cup_l.place, shoulder=j['upperL'][:3, 3], memory=mem, key='cup')
    assert np.allclose(h1, h2, atol=1e-5)

    rot_mem = {}
    half_turn = j['handL'].copy()
    ang_near_pi = 2.95
    ca, sa = np.cos(ang_near_pi), np.sin(ang_near_pi)
    half_turn[:3, :3] = j['handL'][:3, :3] @ np.array(((ca, -sa, 0.), (sa, ca, 0.), (0., 0., 1.)))
    m_a = blend_hand(j['handL'], half_turn, 0.5, memory=rot_mem, key='L')
    half_turn2 = j['handL'].copy()
    ang_past_pi = 3.30
    cb, sb = np.cos(ang_past_pi), np.sin(ang_past_pi)
    half_turn2[:3, :3] = j['handL'][:3, :3] @ np.array(((cb, -sb, 0.), (sb, cb, 0.), (0., 0., 1.)))
    m_b = blend_hand(j['handL'], half_turn2, 0.5, memory=rot_mem, key='L')
    step_deg = degrees(np.arccos(np.clip((np.trace(m_a[:3, :3].T @ m_b[:3, :3]) - 1.) / 2., -1., 1.)))
    assert step_deg < 25.0, ('blend_hand snapped across half-turn', step_deg)

    # 2c. Drinking at the mouth: rim stops 4-6 mm in front of the lips, leaning toward lips and <= 41 deg.
    glass_r = fit_person_grip(hand_r, 'glass')
    glass_l = fit_person_grip(hand_l, 'glass')
    for side, g_use, kind in (('R', glass_r, 'glass'), ('L', glass_l, 'glass'), ('R', cup_r, 'cup')):
        plans = plan_sips([(0.0, 1.0, 2.2, 3.2)], kind=kind, fill=0.75)
        assert len(plans) == 1 and 0.30 <= plans[0]['peak_lean'] <= 0.50, plans
        j_sip = still.joints(1.5)
        w_sip = apply_sip(j_sip, side, g_use, 1.6, plans, kind=kind, clearance=0.005)
        assert w_sip > 0.95, w_sip
        hand_w, vessel_w, rim_lip_w, mouth_w = sip_vessel_frame(
            j_sip, side, g_use, kind=kind, lean=plans[0]['peak_lean'], clearance=0.005,
        )
        # Verify vessel leans TOWARD the face (negative dot with head +Z) and total world tilt <= 41 deg.
        head_fwd = j_sip['head'][:3, 2]
        assert float(vessel_w[:3, 1] @ head_fwd) < -0.1, ('glass tilted wrong way', vessel_w[:3, 1], head_fwd)
        world_lean_deg = degrees(np.arccos(np.clip(vessel_w[1, 1], -1., 1.)))
        assert world_lean_deg <= 41.05, ('glass leaned past 41 deg', world_lean_deg)
        # Verify posed hand + rim stops 4-6 mm in front of the lips.
        up_m, rad_m, _, _ = SIP_VESSELS[kind]
        posed_v = j_sip['hand' + side] @ g_use.place
        rim_c = posed_v[:3, 3] + up_m * posed_v[:3, 1]
        d_to_mouth = mouth_w - rim_c
        d_perp = d_to_mouth - float(d_to_mouth @ posed_v[:3, 1]) * posed_v[:3, 1]
        rim_closest = rim_c + rad_m * (d_perp / np.linalg.norm(d_perp))
        rim_dist_mm = 1000.0 * float(np.linalg.norm(rim_closest - mouth_w))
        in_front_mm = 1000.0 * float((rim_closest - mouth_w) @ head_fwd)
        assert 4.0 <= rim_dist_mm <= 6.0, (side, kind, rim_dist_mm)
        assert in_front_mm > 3.5, (side, kind, in_front_mm)
        posed_lean_deg = degrees(np.arccos(np.clip(posed_v[1, 1], -1., 1.)))
        assert posed_lean_deg <= 41.05, (side, kind, posed_lean_deg)

    # 2d. Dressed arm clearance keeps hands/forearms outside coat without elbow jumps.
    spec = {
        'sex': 'f', 'build': 0.0, 'seed': 11,
        'wear': [('jeans', (0.08, 0.12, 0.22)), ('sweater', (0.35, 0.18, 0.14)), ('trench', (0.42, 0.35, 0.25))],
        'shoes': ('running', (0.8, 0.78, 0.74)),
    }
    P_d, _, q_d = dress(spec, body_path, ref)
    ts_c = np.arange(0.0, 1.0, 1.0 / 24.0)
    J_seq = [still.joints(float(t)) for t in ts_c]
    a0, a1 = armset('hang', 'L'), armset('pocket', 'L').copy()
    a1[0] -= 0.05  # push arm slightly inward into coat so outside() must move it out
    for i, j_k in enumerate(J_seq):
        w_m = np.sin(np.pi * i / max(len(J_seq) - 1, 1))
        set_arm(j_k, 'L', mix_arm(a0, a1, w_m))
    prev = {}
    frames_d = [P_d.pose(j_k, previous=prev) for j_k in J_seq]
    bodies_d = np.array([P_d.bones(f_k) for f_k in frames_d])
    surf_d = ClothingSurface(q_d, P_d)
    changed = clear_arms_outside(q_d, P_d, J_seq, frames_d, bodies_d, 1.0 / 24.0, base=surf_d)
    assert changed.any(), 'arm_clearance.outside should move inward arm outside coat'
    mat_seq = np.array([[j_k[b][:3] for b in MOVEMENT_BONES] for j_k in J_seq], float)
    clr_faults = audit_movement(mat_seq, kind='still', fps=24.0)
    assert 'elbow jump L' not in clr_faults and 'turn forearmL' not in clr_faults, clr_faults

    # 2e. Seated person with hands at rest: 2 s elbow travel excluding net and hand-explained motion <= 18 cm.
    sit_dt = 1.0 / 12.0
    sit_mover = Still(Sit(seed=7, h=0.45, back='back', legs='apart', arms=('lap', 'lap'), change=False), 0., 0., 0.)
    J_sit = [sit_mover.joints(float(t)) for t in np.arange(0.0, 8.0, sit_dt)]
    prev = {}
    frames_sit = [P_d.pose(j_k, previous=prev) for j_k in J_sit]
    bodies_sit = np.array([P_d.bones(f_k) for f_k in frames_sit])
    n_d = P_d.names
    legs_sit = np.array([[[f_k[n_d.index(f'{a}_{b}')][:3, 3] for b in ('leg', 'knee', 'foot')]
                          for a in ('left', 'right')] for f_k in frames_sit])
    cage_sit = hem_solver.cage(q_d.hem, 12, 4)
    hem_sit = (hem_solver.swing(cage_sit, bodies_sit[:, 0], legs_sit, sit_dt, steps=3),
               cage_sit[:, :-1].reshape(-1, 3))
    clear_arms_outside(q_d, P_d, J_sit, frames_sit, bodies_sit, sit_dt,
                       led=('L', 'R'), hem=hem_sit, sits=True, base=surf_d)
    prev = {}
    frames_sit = [P_d.pose(j_k, previous=prev) for j_k in J_sit]
    hi_d = n_d.index('hips')
    arm_idx = [n_d.index(w + b) for w in ('left_', 'right_') for b in ('arm', 'elbow', 'hand')]
    pts_sit = np.array([[(np.linalg.inv(f_k[hi_d]) @ f_k[k])[:3, 3] for k in arm_idx] for f_k in frames_sit])
    win_2s = 24
    for a, sd in ((0, 'L'), (3, 'R')):
        e_rel, h_rel = pts_sit[:, a + 1] - pts_sit[:, a], pts_sit[:, a + 2] - pts_sit[:, a]
        de = np.linalg.norm(np.diff(e_rel, axis=0), axis=1)
        dh = np.linalg.norm(np.diff(h_rel, axis=0), axis=1)
        net = np.linalg.norm(e_rel[win_2s:] - e_rel[:-win_2s], axis=1)
        excess = np.convolve(de, np.ones(win_2s), 'valid') - net - 1.5 * np.convolve(dh, np.ones(win_2s), 'valid')
        assert float(excess.max()) <= 0.18, (f'seated elbow {sd} flapped', float(excess.max()))

    # 3. solve_hands converges skinned wrist onto the target and audit_holds / judge_holds verifies grip.
    f0 = solve_hands(P, j, {'L': (aligned, cup_l.angles, 1.0)}, sides={})
    wrist_err = float(np.linalg.norm(f0[P.names.index('left_hand')][:3, 3] - aligned[:3, 3]))
    assert wrist_err < 0.005, wrist_err

    # Attach cup mesh in rest space of left_hand and audit over 4 frames.
    cup_pts, cup_faces = _cylinder(0.036, 0.10)
    rest_l, palm_l = P.rest['left_hand'], P.palms['L']
    cup_rest = rest_l + (cup_pts @ cup_l.place[:3, :3].T + cup_l.place[:3, 3]) @ palm_l.T
    maps = np.repeat(P.bones(f0)[None], 4, axis=0)
    rows = audit_holds(P, maps, P.names, [(cup_rest, cup_faces, 'left_hand')], [0.0, 0.1, 0.2, 0.3])
    verdict = judge_holds(rows)
    left_v = [v for v in verdict if v.get('side') == 'L']
    assert len(left_v) == 1 and left_v[0]['thumb'] < 8.0 and left_v[0]['two_fingers'] < 8.0, verdict
    assert not any(v.get('loose') for v in verdict), verdict

    # Negative control: a detached moving prop far from both hands is flagged as loose.
    loose_maps = np.concatenate((maps, np.repeat(np.eye(4)[None, None], 4, axis=0)), axis=1)
    for k in range(4):
        loose_maps[k, -1, :3, 3] = (0.0, 1.2, 1.0 + 0.05 * k)
    loose_rows = audit_holds(P, loose_maps, [*P.names, 'floating_cup'],
                             [(cup_pts, cup_faces, 'floating_cup')], [0.0, 0.1, 0.2, 0.3])
    loose_v = judge_holds(loose_rows)
    assert any(v.get('loose') for v in loose_v), loose_v
    assert len(HandSurface(P).sets) == 2

    print(f'PASS hand_holds: wrist_err={wrist_err*1000:.2f} mm, cup_thumb={left_v[0]["thumb"]:.1f} mm, '
          f'sip_rim={rim_dist_mm:.1f} mm, sip_lean={posed_lean_deg:.1f} deg, loose_caught=True')


if __name__ == '__main__':
    main()
