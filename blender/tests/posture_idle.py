# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify general posture/movement acts, varied idle behaviour, uneven ground repair and posture audits."""
from pathlib import Path
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.append(str(ROOT))

from nengine.checks.posture import (
    IDLE_BONES, MOVEMENT_BONES, audit_idle, audit_movement, neighbour_similarity, sample_joints,
)
from nengine.solver.idle import IdleConfig, attach_idle
from nengine.solver.posture import (
    SEATS, Crouch, Linked, OnGround, Route, Run, Sit, Stand, Still, armset, elbow_room, lean_on_hand,
    lower_between, mix_arm,
    space_bench_seats,
)


def main():
    # 1. Arm blending stays smooth without snapping through the shoulder.
    a = armset('hang', 'L')
    b = armset('face', 'L')
    steps = np.array([mix_arm(a, b, w)[:3] for w in np.linspace(0., 1., 21)])
    assert np.isfinite(steps).all()
    assert np.linalg.norm(np.diff(steps, axis=0), axis=1).max() < 0.08

    # 2. Standing with varied idle: planted feet, bounded joints, natural sway, non-frozen, desynced neighbours.
    ts = np.arange(0., 18.0, 1. / 24.)
    act_a = Stand(seed=11, arms=('hang', 'hang'))
    plan_a = attach_idle(act_a, IdleConfig(name='person_a', duration=20.0, mood='day', cold=0.3))
    still_a = Still(act_a, x=0.0, z=0.0, yaw=0.0)

    act_b = Stand(seed=29, arms=('hang', 'hang'))
    attach_idle(act_b, IdleConfig(name='person_b', duration=20.0, mood='day', mates=(act_a,)))
    still_b = Still(act_b, x=1.2, z=0.0, yaw=0.2)

    m_a_idle = sample_joints(still_a, ts, IDLE_BONES)
    m_b_idle = sample_joints(still_b, ts, IDLE_BONES)
    rep_a = audit_idle(m_a_idle, sits=False, fps=24.0, events=plan_a.log)
    rep_b = audit_idle(m_b_idle, sits=False, fps=24.0)
    assert rep_a['slip'] < 0.02, rep_a['slip']
    assert rep_a['turn'] < 25.0, (rep_a['turn'], rep_a['turn_at'])
    assert rep_a['neck_yaw'] < 95.0 and rep_a['spine_yaw'] < 75.0
    assert rep_a['arm_in_trunk'][0] < 0.035, rep_a['arm_in_trunk']
    assert rep_a['moving'] > 0.15, rep_a['moving']
    assert rep_a['still'][0] < 8.0, rep_a['still']
    sim = neighbour_similarity(rep_a, rep_b)
    assert abs(sim) < 0.65, ('neighbours moved in lockstep', sim)

    # 3. Seated act with idle layer and crouch act stay finite and clean.
    sit_act = Sit(seed=7, h=0.45, back='back', legs='apart', arms=('lap', 'lap'))
    attach_idle(sit_act, IdleConfig(name='seated_a', duration=20.0, mood='late', cold=0.5))
    sit_still = Still(sit_act, x=0.0, z=0.0, yaw=0.0)
    m_sit = sample_joints(sit_still, ts[:240], IDLE_BONES)
    rep_sit = audit_idle(m_sit, sits=True, fps=24.0)
    assert rep_sit['turn'] < 25.0 and rep_sit['arm_in_trunk'][0] < 0.035
    crouch = Still(Crouch(seed=3), x=0.0, z=0.0, yaw=0.0)
    j_crouch = crouch.joints(1.0)
    assert np.isfinite(j_crouch['hips']).all() and j_crouch['hips'][1, 3] < 0.55

    # 3b. Seated idle rules: a propped seat stays put; crossed/figure-four legs or lap/thigh hands never lean forward.
    added_propped = 'propped' not in SEATS
    if added_propped:
        SEATS['propped'] = dict(tilt=-.05, spine=0.)
    try:
        for seed in range(12):
            propped = Sit(seed=seed, h=0.45, back='propped', legs='edge', arms=('edge', 'edge'))
            plan_p = attach_idle(propped, IdleConfig(name=f'propped_{seed}', duration=50.0, mood='brisk'))
            assert not plan_p.post, ('propped seat should stay put', seed, plan_p.post)
    finally:
        if added_propped:
            SEATS.pop('propped', None)

    # 3c. Leaning back on one hand (`lean_on_hand`): the palm stays on the ground behind the hip, the trunk 10-20 degrees back.
    for side, drop in (('R', 0.), ('L', .035)):
        act = Sit(seed=5, h=0.45, back='upright', legs='edge', arms=('thigh', 'thigh'))
        lean_on_hand(act, side, [(6., 26.), (38., 60.)], drop=drop)
        plan_l = attach_idle(act, IdleConfig(name=f'lean_{side}', duration=60.0, mood='late'))
        assert not plan_l.post
        still = Still(act, x=0.0, z=0.0, yaw=0.0)
        out = -1. if side == 'R' else 1.
        for t in np.arange(8., 25., .5):
            j = still.joints(float(t))
            hand, hips, neck = (j[k][:3, 3] for k in ('hand' + side, 'hips', 'head'))
            assert .010 < hand[1] - (0.45 - drop) + .035 < .060, (side, t, hand[1])
            assert -.50 < hand[2] - hips[2] < -.28 and .20 < out * (hand[0] - hips[0]) < .45, (side, t, hand - hips)
            back = np.degrees(np.arctan2(hips[2] - neck[2], neck[1] - hips[1]))
            assert 6. < back < 22., (side, t, back)
            elbow = j['forearm' + side][:3, 3] - j['upper' + side][:3, 3], hand - j['forearm' + side][:3, 3]
            bend = np.degrees(np.arccos(np.clip(elbow[0] @ elbow[1] / np.linalg.norm(elbow[0]) / np.linalg.norm(elbow[1]), -1, 1)))
            assert bend < 35., (side, t, bend)
        slip = np.ptp([still.joints(float(t))['hand' + side][:3, 3] for t in np.arange(8., 25., .25)], axis=0)
        assert slip.max() < .002, ('the resting palm must not slide or lift', side, slip)
        wide = 0.
        for t in np.arange(3., 39., 1. / 12.):
            j = still.joints(float(t))
            upper = j['thoracic'][:3, :3].T @ (j['forearm' + side][:3, 3] - j['upper' + side][:3, 3])
            wide = max(wide, float(np.degrees(np.arcsin(out * upper[0] / np.linalg.norm(upper)))))
        assert wide < 30., ('the elbow must stay behind while the hand goes down and comes back', side, wide)
        rest = still.joints(32.)
        assert rest['hand' + side][2, 3] > rest['hips'][2, 3] and rest['hand' + side][1, 3] > .45
        m_lean = sample_joints(still, np.arange(0., 60., 1. / 24.), MOVEMENT_BONES)
        f_lean = audit_movement(m_lean, kind='still', fps=24.0, edge=True)
        assert not any('jump' in k or k.startswith('turn') for k in f_lean), f_lean
    for bad in (lambda: lean_on_hand(act, 'X', [(0., 9.)]), lambda: lean_on_hand(act, 'L', []), lambda: lean_on_hand(act, 'L', [(0., 9.), (10., 20.)])):
        try:
            bad()
        except ValueError:
            pass
        else:
            raise AssertionError('Expected ValueError')

    # 3d. A raised arm comes down again (`lower_between`).
    snap = Stand(seed=4, arms=('photo', 'hang'))
    down = lower_between(snap, 'R', 'photo', seed=3)
    shots = Still(snap, x=0.0, z=0.0, yaw=0.0)
    high = [shots.joints(float(t))['handR'][1, 3] for t in np.arange(0., 60., .5)]
    assert len(down) >= 2 and max(high) > 1.35 and all(shots.joints(.5 * (a + b))['handR'][1, 3] < 1.25 for a, b in down if b < 60.)

    for legs, arms in (('crossR', ('rest', 'rest')), ('four', ('rest', 'rest')),
                       ('apart', ('lap', 'lap')), ('apart', ('thigh', 'thigh'))):
        for seed in range(12):
            act_s = Sit(seed=seed, h=0.45, back='upright', legs=legs, arms=arms)
            plan_s = attach_idle(act_s, IdleConfig(name=f'sit_{legs}_{arms[0]}_{seed}', duration=50.0, mood='brisk'))
            assert all(chg[0] < 0. for *_, chg in plan_s.post), (legs, arms, seed, plan_s.post)
            act_f = Sit(seed=seed, h=0.45, back='forward', legs=legs, arms=arms)
            plan_f = attach_idle(act_f, IdleConfig(name=f'fwd_{legs}_{arms[0]}_{seed}', duration=50.0, mood='brisk'))
            assert all(abs(chg[0]) > abs(chg[1]) for *_, chg in plan_f.post), (legs, arms, seed, plan_f.post)

    # 4. Walking route on stepped ground (`OnGround`) raises feet cleanly over the step without sinking.
    def step_floor(x, z):
        z_arr = np.asarray(z, float)
        return np.where(z_arr > 1.5, 0.04, 0.0)

    route = Route([([(0.0, 0.0), (0.0, 3.2)], 1.15, 0.0)], seed=5)
    grounded = OnGround(route, 0.0, route.end, floor=step_floor)
    assert not grounded.flat
    t_walk = np.arange(0.0, route.end, 1. / 24.)
    m_walk = sample_joints(grounded, t_walk, MOVEMENT_BONES)
    faults_walk = audit_movement(m_walk, kind='walk', fps=24.0, floor=step_floor)
    for bad_key in ('sink', 'float', 'knee backwards', 'hips jump', 'legs in each other'):
        assert bad_key not in faults_walk, (bad_key, faults_walk)
    assert faults_walk.get('slide', (0.,))[0] < 0.025, faults_walk
    assert 'gait' in faults_walk and 0.7 < faults_walk['gait'][0] < 1.6

    # Linked hand-holding walker and running gait stay finite and valid.
    linked = Linked(route, 'L', lambda t: (0.45, 0.95, min(3.2, 0.5 + t)))
    assert np.isfinite(linked.joints(1.0)['handL']).all()
    runner = Run([(0.0, 0.0), (0.0, 4.0)], speed=2.6, start=0.0, seed=4)
    m_run = sample_joints(runner, np.arange(0.0, runner.end, 1. / 24.), MOVEMENT_BONES)
    faults_run = audit_movement(m_run, kind='run', fps=24.0)
    assert 'knee backwards' not in faults_run and 'hips jump' not in faults_run, faults_run

    # 5. Planted negative controls: audit_movement must detect a hip jump and a frozen figure.
    m_jump = m_walk.copy()
    m_jump[len(m_jump) // 2:, MOVEMENT_BONES.index('hips'), :, 3] += np.array((0.0, 0.15, 0.0))
    f_jump = audit_movement(m_jump, kind='walk', fps=24.0, floor=step_floor)
    assert 'hips jump' in f_jump and f_jump['hips jump'][0] > 0.10, f_jump

    m_frozen = np.repeat(m_walk[:1], 96, axis=0)
    f_frozen = audit_movement(m_frozen, kind='still', fps=24.0)
    assert 'frozen' in f_frozen, f_frozen

    # 5b. Calibrated forearm turn (25 deg/frame) and elbow jump (9 cm) limits.
    m_elbow = m_walk.copy()
    m_elbow[10, MOVEMENT_BONES.index('forearmR'), :, 3] += np.array((0.0, 0.14, 0.0))
    f_elbow = audit_movement(m_elbow, kind='walk', fps=24.0, floor=step_floor)
    assert 'elbow jump R' in f_elbow and f_elbow['elbow jump R'][0] > 0.09, f_elbow

    m_turn = m_walk.copy()
    ca, sa = np.cos(np.radians(35.0)), np.sin(np.radians(35.0))
    m_turn[12:, MOVEMENT_BONES.index('forearmL'), :, :3] = (
        m_turn[12:, MOVEMENT_BONES.index('forearmL'), :, :3]
        @ np.array(((ca, -sa, 0.0), (sa, ca, 0.0), (0.0, 0.0, 1.0)))
    )
    f_turn = audit_movement(m_turn, kind='walk', fps=24.0, floor=step_floor)
    assert 'turn forearmL' in f_turn and f_turn['turn forearmL'][0] > 25.0, f_turn

    # 6. Bench spacing (`elbow_room` and `space_bench_seats`): neighbours separate to >= 0.70 m inside ends.
    kept_idx, coords = elbow_room([0.0, 0.40, 0.80], 0.0, 2.0, gap=0.70)
    assert kept_idx == [0, 1, 2]
    assert coords[0] >= 0.0 - 1e-6 and coords[-1] <= 2.0 + 1e-6
    assert min(np.diff(coords)) >= 0.70 - 1e-6, coords

    kept_fit, coords_fit = elbow_room([0.0, 0.30, 0.60, 0.90], 0.0, 1.5, gap=0.70)
    assert len(kept_fit) == 3 and min(np.diff(coords_fit)) >= 0.70 - 1e-6 and coords_fit[-1] <= 1.5 + 1e-6

    bench_seats = [(x, 0.0) for x in np.arange(0.0, 2.1, 0.50)]
    sitters = [Still(Sit(seed=i), x=x, z=0.0, yaw=0.0) for i, x in enumerate((0.20, 0.55, 0.90))]
    placed, dropped = space_bench_seats(sitters, bench_seats, gap=0.70)
    assert len(placed) == 3 and len(dropped) == 0
    xs = sorted(m.place(0.0)[0] for m in sitters)
    assert min(np.diff(xs)) >= 0.70 - 1e-6 and xs[0] >= 0.0 - 1e-6 and xs[-1] <= 2.0 + 1e-6, xs

    print(f'PASS posture_idle: stand_slip={rep_a["slip"]*1000:.1f} mm, sim={sim:.2f}, gait={faults_walk["gait"]}')


if __name__ == '__main__':
    main()
