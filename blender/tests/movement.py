# SPDX-License-Identifier: GPL-3.0-or-later
"""Natural walk verification: solver physics, recorded sagittal & frontal curves,
true speed & unit settings, articulated five-finger hands, 120 Hz checks, jump checks,
and planted faults for every check.

Can be imported for pure-solver checks (`run_solver_suite()`) or run on a starter file:
    blender -b walk.blend --python tests/movement.py -- OUT
"""
import json
from math import acos, atan2, degrees, radians
from pathlib import Path
import random
import sys
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.checks import (
    ACCEL_JOINTS, LIMB_BONES, audit, joint_acceleration, limb_spin,
)
from nengine.options import TABLES, preset, presets
from nengine.options.walk import StyledWalk
from nengine.solver import Walk
from nengine.solver.hands import DIGITS
from nengine.solver.rig import BodyEnvelope

C = np.array(((1.0, 0.0, 0.0), (0.0, 0.0, -1.0), (0.0, 1.0, 0.0)))

ANGLE_LIMITS = {
    'trunk': 4.0,
    'thighR': 7.0, 'thighL': 7.0,
    'kneeR': 7.0, 'kneeL': 7.0,
    'upperarmR': 8.0, 'upperarmL': 8.0,
    'elbowR': 10.0, 'elbowL': 10.0,
    'step': 4.0,
    'hipheight': 1.5,
}
FRONTAL_LIMITS = {
    'step_width': 2.0,
    'pelvis_tilt': 2.0,
    'pelvis_sway': 1.5,
    'trunk_sway': 1.5,
    'head_sway': 1.5,
}
FRONTAL_ARM_LIMITS = {
    'up_outR': 4.0, 'up_outL': 4.0,
    'fa_latR': 4.0, 'fa_latL': 4.0,
}
SLIM_ENVELOPE = BodyEnvelope(
    hips=(-0.11, 0.06, 0.138, 0.095),
    lumbar_lo=(0.00, 0.132, 0.096), lumbar_hi=(0.16, 0.128, 0.092),
    thoracic_lo=(0.00, 0.130, 0.095), thoracic_hi=(0.26, 0.155, 0.110),
    thigh_r=0.070, shin_r=0.050, elbow_r=0.025, forearm_r=0.022, hand_r=0.020,
    margin=0.003,
)
REF_STRIDES = json.loads((Path(__file__).resolve().parent / 'reference_strides.json').read_text())


def test_solver_physics():
    """Verify determinism, knee lift-off, weight shift, swing-out, fingers, and array-level faults."""
    walk = Walk(5.0, 1.12)
    assert walk.end > walk.stop + 30  # includes settle tail after stop
    p120 = [walk.pose(k / 2.0) for k in range(2 * walk.end + 1)]
    p60 = p120[::2]

    # Determinism in forward, reversed, and arbitrary order
    order = [len(p120) - 1, 137, 0, 291, 43, len(p120) // 2]
    for k in order:
        q = walk.pose(k / 2.0)
        assert len(q.joints) == 30 and len(q.fingers) == 30
        assert q.flags == p120[k].flags and q.angles == p120[k].angles
        for name, m in q.joints.items():
            assert m.tobytes() == p120[k].joints[name].tobytes()
        for name, m in q.fingers.items():
            assert m.tobytes() == p120[k].fingers[name].tobytes()

    # Exact path length & clean contact
    hips = np.array([p.joints['hips'][:3, 3] for p in p120])
    feet = np.array([p.feet for p in p120])
    assert np.isclose(hips[-1, 2] - hips[0, 2], 5.0, atol=1e-6)
    clean = audit(hips, feet)
    assert clean['codes'] == [] and clean['strides'] >= 2, clean

    # Planted sole & coverage faults
    for drift, sink, code in ((0.003, 0.0, 'GAIT_SLIP'), (0.0, 0.004, 'GAIT_SOLE_DEPTH')):
        shift = np.zeros_like(hips)
        shift[:, 2] = drift * np.arange(len(p120)) / 2.0
        shift[:, 1] = -sink
        fault = audit(hips + shift, feet + shift[:, None, None, :])
        assert fault['codes'] == [code] and fault['strides'] >= 2, fault
    assert audit(hips * 0.0, feet * 0.0)['codes'] == ['ZERO_GAIT_COVERAGE']
    try:
        audit([], [])
    except ValueError:
        pass
    else:
        raise AssertionError("Accepted empty gait samples")

    # Planted limb-spin faults (full frame AND half-frame midpoint)
    rots = {jn: np.array([p.joints[jn][:3, :3] for p in p120]) for jn in LIMB_BONES}
    assert limb_spin(rots)['codes'] == []
    rots_f = {k: v.copy() for k, v in rots.items()}
    rot90 = np.array(((0.0, 0.0, 1.0), (0.0, 1.0, 0.0), (-1.0, 0.0, 0.0)))
    rots_f['forearmR'][160:] = rots_f['forearmR'][160:] @ rot90
    assert 'LIMB_SPIN' in limb_spin(rots_f)['codes']
    rots_m = {k: v.copy() for k, v in rots.items()}
    c45, s45 = np.cos(np.radians(45.0)), np.sin(np.radians(45.0))
    rots_m['shinL'][161] = rots_m['shinL'][161] @ np.array(((c45, 0.0, s45), (0.0, 1.0, 0.0), (-s45, 0.0, c45)))
    assert 'LIMB_SPIN' in limb_spin(rots_m)['codes']

    # Planted joint-jerk faults (full frame AND half-frame midpoint)
    jpos = {jn: np.array([p.joints[jn][:3, 3] for p in p120]) for jn in ACCEL_JOINTS}
    assert joint_acceleration(jpos)['codes'] == []
    jpos_f = {k: v.copy() for k, v in jpos.items()}
    jpos_f['kneeR'][200] += np.array((0.0, 0.0, 0.035))
    assert 'JOINT_JERK' in joint_acceleration(jpos_f)['codes']
    jpos_m = {k: v.copy() for k, v in jpos.items()}
    jpos_m['handR'][201] += np.array((0.015, 0.0, 0.0))
    r_jm = joint_acceleration(jpos_m)
    assert 'JOINT_JERK' in r_jm['codes'] and r_jm['jointAccel120'] > 300.0, r_jm

    # Knee lift-off smoothness, pre-step weight shift, arm swing-out, finger articulation
    knee_pos = np.array([p.joints['kneeR'][:3, 3] for p in p60])
    knee_acc = np.linalg.norm((knee_pos[2:] - 2 * knee_pos[1:-1] + knee_pos[:-2]) * 3600.0, axis=1)
    assert knee_acc.max() < 55.0, f"Knee 60 Hz peak too high: {knee_acc.max():.1f}"
    sways = [p.joints['hips'][0, 3] for p in p60[:int(walk.strikes[0])]]
    assert max(abs(x) for x in sways) > 0.015, "Missing pre-step lateral weight shift"
    post = [p.joints['handR'][2, 3] - p.joints['hips'][2, 3] for p in p60[int(walk.strikes[-1]):]]
    assert max(post) - min(post) > 0.015, "Arms froze abruptly at stop instead of swinging out"
    f_angles = [p.fingers['handR_middle2'][:3, :3] for p in p60]
    assert max(float(np.linalg.norm(m - f_angles[0])) for m in f_angles) > 0.02
    print(f"PASS solver physics & array faults: knee60={knee_acc.max():.1f} m/s^2, "
          f"weight_shift={max(abs(x) for x in sways)*1000:.1f} mm")


def _ang_sag(a, b):
    """Sagittal angle (deg) from straight down in Blender axes (Z up, -Y forward)."""
    d = b - a
    return np.degrees(np.arctan2(-d[:, 1], -d[:, 2]))


def _pt_seg_dist(pt, a, b):
    ab = b - a
    L2 = np.maximum((ab * ab).sum(axis=1, keepdims=True), 1e-12)
    u = np.clip(((pt - a) * ab).sum(axis=1, keepdims=True) / L2, 0.0, 1.0)
    return np.linalg.norm(pt - (a + u * ab), axis=1)


def measure_stride_curves(plan, n=100, elbow_bias_deg=0.0, arm_out_bias_deg=0.0):
    """Sample one steady cruise stride at 100 points from right-heel contact (sagittal + frontal)."""
    lo, hi = int(0.24 * plan.end), int(0.84 * plan.end)
    frames = np.arange(lo, hi + 1, dtype=float)
    bones = {'pelvis': 'hips', 'neck': 'cervical', 'head': 'head'}
    for s in 'RL':
        bones.update({
            'hip' + s: 'thigh' + s, 'knee' + s: 'shin' + s, 'ankle' + s: 'ankle' + s,
            'shoulder' + s: 'upper' + s, 'elbow' + s: 'forearm' + s, 'wrist' + s: 'hand' + s,
        })
    ah = np.empty(len(frames))
    for idx, f in enumerate(frames):
        j = plan.pose(f).joints
        ah[idx] = (C @ j['hips'][:3, 3])[1] - (C @ j['ankleR'][:3, 3])[1]
    pks = [i for i in range(4, len(ah) - 4) if ah[i] == ah[i - 4:i + 5].max() and ah[i] > 0.04]
    assert len(pks) >= 2, f"Not enough cruise strides detected ({len(pks)} peaks)"
    mid_k = max(0, (len(pks) - 2) // 2)
    s0, s1 = frames[pks[mid_k]] + 3.0, frames[pks[mid_k + 1]] + 3.0
    ts = np.linspace(s0, s1, n, endpoint=False)
    ej = {k: np.empty((n, 3)) for k in bones}
    bj = {k: np.empty((n, 3)) for k in bones}
    for idx, f in enumerate(ts):
        j = plan.pose(f).joints
        for k, bn in bones.items():
            ej[k][idx] = j[bn][:3, 3]
            bj[k][idx] = C @ j[bn][:3, 3]
    out = {
        'trunk': np.degrees(np.arctan2(-(bj['neck'] - bj['pelvis'])[:, 1], (bj['neck'] - bj['pelvis'])[:, 2])),
        'step': np.abs(bj['ankleR'][:, 1] - bj['ankleL'][:, 1]) * 100.0,
        'hipheight': bj['pelvis'][:, 2] * 100.0,
        'step_width': (ej['ankleL'][:, 0] - ej['ankleR'][:, 0]) * 100.0,
        'pelvis_tilt': np.degrees(np.arctan2((ej['hipL'] - ej['hipR'])[:, 1], (ej['hipL'] - ej['hipR'])[:, 0])),
        'pelvis_sway': (ej['pelvis'][:, 0] - np.mean(ej['pelvis'][:, 0])) * 100.0,
        'trunk_sway': (ej['neck'][:, 0] - np.mean(ej['neck'][:, 0])) * 100.0,
        'head_sway': (ej['head'][:, 0] - np.mean(ej['head'][:, 0])) * 100.0,
    }
    for s, sgn in (('R', -1.0), ('L', 1.0)):
        th = _ang_sag(bj['hip' + s], bj['knee' + s])
        sh = _ang_sag(bj['knee' + s], bj['ankle' + s])
        up = _ang_sag(bj['shoulder' + s], bj['elbow' + s])
        fo = _ang_sag(bj['elbow' + s], bj['wrist' + s])
        out['thigh' + s] = th
        out['knee' + s] = th - sh
        out['upperarm' + s] = up
        out['elbow' + s] = (fo - up) + elbow_bias_deg
        du = ej['elbow' + s] - ej['shoulder' + s]
        df = ej['wrist' + s] - ej['elbow' + s]
        out['up_out' + s] = np.degrees(np.arctan2(sgn * du[:, 0], -du[:, 1])) + arm_out_bias_deg
        out['fa_lat' + s] = np.degrees(np.arctan2(sgn * df[:, 0], np.hypot(df[:, 1], df[:, 2])))
        out['fa_out' + s] = np.degrees(np.arctan2(sgn * df[:, 0], -df[:, 1]))
        out['hand_th' + s] = _pt_seg_dist(ej['wrist' + s], ej['hip' + s], ej['knee' + s]) * 100.0
    return out


def check_recorded_angles(style_name, plan, limits=ANGLE_LIMITS,
                          elbow_bias_deg=0.0, arm_out_bias_deg=0.0):
    """Compare a walk plan against the 100-point mean straight-stride recording for `style_name`."""
    ours = measure_stride_curves(
        plan, n=REF_STRIDES['points'],
        elbow_bias_deg=elbow_bias_deg, arm_out_bias_deg=arm_out_bias_deg,
    )
    rec = REF_STRIDES['styles'][style_name]['curves']
    # The Regular solver uses the Neutral_FW recording for the four frontal
    # arm channels. Its sagittal gait and other frontal channels use ACCAD.
    if style_name == 'Regular':
        neutral = REF_STRIDES['styles']['Calm']['curves']
        rec = {**rec, **{k: neutral[k] for k in FRONTAL_ARM_LIMITS}}
    rms = {
        k: round(float(np.sqrt(np.mean((ours[k] - np.asarray(rec[k], float)) ** 2))), 2)
        for k in limits
    }
    bad = [k for k, lim in limits.items() if rms[k] > lim]
    return dict(rms=rms, bad=bad)


def test_recorded_angles():
    """Verify all 7 styles meet sagittal & frontal RMS targets, body-adaptive arms, and planted faults."""
    for name in presets('walk'):
        o = SimpleNamespace(**preset('walk', name))
        plan_std = StyledWalk(5.0, o.speed, o)
        plan_slim = StyledWalk(5.0, o.speed, o, body_env=SLIM_ENVELOPE)

        res_sag = check_recorded_angles(name, plan_std, ANGLE_LIMITS)
        assert res_sag['bad'] == [], f"{name} sagittal exceeded limits: {res_sag}"
        res_fr = check_recorded_angles(name, plan_std, FRONTAL_LIMITS)
        assert res_fr['bad'] == [], f"{name} frontal exceeded limits: {res_fr}"
        res_arm_slim = check_recorded_angles(name, plan_slim, FRONTAL_ARM_LIMITS)
        assert res_arm_slim['bad'] == [], f"{name} slim-body frontal arms exceeded 4 deg: {res_arm_slim}"
        res_arm_std = check_recorded_angles(name, plan_std, FRONTAL_ARM_LIMITS)

        # Verify body-adaptive arm clearance: slim body brings close-arm styles closer than stand-in
        if name in ('Calm', 'Tired', 'Old', 'Sneaking'):
            std_m = sum(res_arm_std['rms'].values())
            slim_m = sum(res_arm_slim['rms'].values())
            assert slim_m < std_m - 1.5, f"{name}: slim envelope did not bring arms closer ({slim_m} vs {std_m})"

        print(f"PASS recorded {name:8s}: sag[tr={res_sag['rms']['trunk']:.1f} kn={res_sag['rms']['kneeR']:.1f}/{res_sag['rms']['kneeL']:.1f} "
              f"el={res_sag['rms']['elbowR']:.1f}/{res_sag['rms']['elbowL']:.1f}] "
              f"front[sw={res_fr['rms']['step_width']:.1f}cm pt={res_fr['rms']['pelvis_tilt']:.1f} "
              f"sway={res_fr['rms']['pelvis_sway']:.1f}/{res_fr['rms']['trunk_sway']:.1f}/{res_fr['rms']['head_sway']:.1f}cm "
              f"arm_slim={res_arm_slim['rms']['up_outR']:.1f}/{res_arm_slim['rms']['up_outL']:.1f}/"
              f"{res_arm_slim['rms']['fa_latR']:.1f}/{res_arm_slim['rms']['fa_latL']:.1f}]")

    # Planted angle faults: sagittal trunk, sagittal elbow, frontal upper arm
    o_bad = SimpleNamespace(**preset('walk', 'Regular'))
    o_bad.lean += radians(12.0)
    res_bad_trunk = check_recorded_angles('Regular', StyledWalk(5.0, o_bad.speed, o_bad))
    assert 'trunk' in res_bad_trunk['bad'] and res_bad_trunk['rms']['trunk'] > 8.0, res_bad_trunk

    o_reg = SimpleNamespace(**preset('walk', 'Regular'))
    reg_plan = StyledWalk(5.0, o_reg.speed, o_reg)
    res_bad_elb = check_recorded_angles('Regular', reg_plan, elbow_bias_deg=16.0)
    assert 'elbowR' in res_bad_elb['bad'] and 'elbowL' in res_bad_elb['bad'], res_bad_elb

    for bias in (-10.0, 10.0):
        res_bad_fr = check_recorded_angles('Regular', reg_plan, FRONTAL_ARM_LIMITS, arm_out_bias_deg=bias)
        assert 'up_outR' in res_bad_fr['bad'] and 'up_outL' in res_bad_fr['bad'], res_bad_fr
    width = []
    standard = BodyEnvelope()
    broader = BodyEnvelope(**{
        k: (*v[:-2], v[-2]*1.15, v[-1]*1.15) if isinstance(v, tuple) else v
        for k, v in vars(standard).items()
    })
    for envelope in (SLIM_ENVELOPE, standard, broader):
        curves = measure_stride_curves(StyledWalk(5.0, o_reg.speed, o_reg, body_env=envelope))
        width.append(np.mean([curves['up_outR'], curves['up_outL']]))
    assert width[0] < width[1] < width[2], width
    print("PASS Regular responds to body width", [round(float(v), 2) for v in width])
    print("PASS planted recorded-angle faults caught:", res_bad_trunk['bad'], res_bad_elb['bad'], res_bad_fr['bad'])


def _cruise_speed(plan):
    st = plan.steps
    t0 = plan.start + st.start + st.ramp_u * st.span + 1.0
    t1 = plan.start + st.start + (1.0 - st.ramp_u) * st.span - 1.0
    z0 = plan.pose(t0).joints['hips'][2, 3]
    z1 = plan.pose(t1).joints['hips'][2, 3]
    return float((z1 - z0) / ((t1 - t0) / plan.fps))


def test_true_speed_and_units():
    """Verify shown speed matches actual steady cruise speed within 2% (+ planted fault),
    and every setting with a physical unit (stride %, lean rad, look rad, pauses s, ease %) does what it says."""
    # 1. All 7 presets within 2% of displayed speed
    worst_p = 0.0
    for name in presets('walk'):
        o = SimpleNamespace(**preset('walk', name))
        pl = StyledWalk(5.0, o.speed, o)
        v = _cruise_speed(pl)
        err = abs(v - o.speed) / o.speed
        worst_p = max(worst_p, err)
        assert err <= 0.02, f"{name}: cruise speed {v:.4f} differs from shown {o.speed:.4f} by {err*100:.2f}%"

    # 2. 14 random configurations (same RNG seed as lead_check) within 2% of displayed speed
    rnd = random.Random(27)
    worst_r = 0.0
    for k in range(14):
        v_cfg = {}
        for f in TABLES['walk']:
            if f.unit == 'choice':
                v_cfg[f.name] = rnd.choice(f.limits)
            elif f.unit == 'count':
                v_cfg[f.name] = rnd.randint(*f.limits)
            else:
                v_cfg[f.name] = rnd.choice([f.limits[0], f.limits[1], rnd.uniform(*f.limits)])
        o = SimpleNamespace(**v_cfg)
        pl = StyledWalk(5.0, o.speed, o)
        v = _cruise_speed(pl)
        err = abs(v - o.speed) / o.speed
        worst_r = max(worst_r, err)
        assert err <= 0.02, f"Random {k}: cruise speed {v:.4f} vs shown {o.speed:.4f} ({err*100:.2f}%)"

    # 3. Planted speed fault: walking at 0.85x of shown speed (like old pace_scale) must be caught
    o_f = SimpleNamespace(**preset('walk', 'Regular'))
    pl_fault = StyledWalk(5.0, o_f.speed * 0.85, o_f)
    err_fault = abs(_cruise_speed(pl_fault) - o_f.speed) / o_f.speed
    assert err_fault > 0.10, f"Planted speed fault missed: {err_fault*100:.2f}%"

    # 4. Stride (%) matches actual cruise stride length ratio
    def mean_stride_len(stride_pct):
        o = SimpleNamespace(**preset('walk', 'Regular'))
        o.stride = stride_pct
        st = StyledWalk(8.0, o.speed, o).steps
        hz = [h.z for h in st.holds[0][2:-2]]
        return float(np.mean(np.diff(hz)))

    s100 = mean_stride_len(100.0)
    for pct in (80.0, 112.0):
        ratio = mean_stride_len(pct) / s100
        assert abs(ratio - pct / 100.0) < 0.03, f"Stride {pct}% gave ratio {ratio:.3f}"

    # 5. Lean (rad/deg) matches measured mean sagittal trunk angle within 2 deg
    for deg_val in (-10.0, 0.0, 15.0, 30.0):
        o = SimpleNamespace(**preset('walk', 'Regular'))
        o.lean = radians(deg_val)
        cur = measure_stride_curves(StyledWalk(5.0, o.speed, o))
        got = float(np.mean(cur['trunk']))
        assert abs(got - deg_val) < 2.0, f"Lean {deg_val} deg produced mean trunk {got:.2f} deg"

    # 6. Look (rad/deg) matches measured mean head yaw within 3 deg
    for deg_val in (-45.0, 0.0, 45.0):
        o = SimpleNamespace(**preset('walk', 'Regular'))
        o.look = radians(deg_val)
        pl = StyledWalk(5.0, o.speed, o)
        mid = range(pl.end // 3, 2 * pl.end // 3, 2)
        yaws = [degrees(atan2(pl.pose(f).joints['head'][0, 2], pl.pose(f).joints['head'][2, 2])) for f in mid]
        got = float(np.mean(yaws))
        assert abs(got - deg_val) < 3.0, f"Look {deg_val} deg produced mean head yaw {got:.2f} deg"

    # 7. Pauses (before / after in seconds) match exact frame counts & hold hips still
    o_p = SimpleNamespace(**preset('walk', 'Regular'))
    o_p.before, o_p.after = 1.25, 1.50
    pl_p = StyledWalk(5.0, o_p.speed, o_p)
    assert pl_p.start == round(1.25 * pl_p.fps)
    assert pl_p.end - (pl_p.start + pl_p.steps.end) == round(1.50 * pl_p.fps)
    assert abs(pl_p.pose(pl_p.start).joints['hips'][2, 3] - pl_p.pose(0).joints['hips'][2, 3]) < 1e-6
    assert abs(pl_p.pose(pl_p.end).joints['hips'][2, 3] - pl_p.pose(pl_p.start + pl_p.steps.end).joints['hips'][2, 3]) < 1e-6

    # 8. Ease (%) widens acceleration ramp monotonically while keeping steady cruise speed within 2%
    ramps = []
    for ev in (0.0, 50.0, 100.0):
        o_e = SimpleNamespace(**preset('walk', 'Regular'))
        o_e.ease = ev
        pl_e = StyledWalk(5.0, o_e.speed, o_e)
        ramps.append(pl_e.steps.ramp_u)
        assert abs(_cruise_speed(pl_e) - o_e.speed) / o_e.speed <= 0.02
    assert ramps[0] < ramps[1] < ramps[2], f"Ease did not widen ramp: {ramps}"

    print(f"PASS true speed (presets <= {worst_p*100:.2f}%, randoms <= {worst_r*100:.2f}%, "
          f"planted fault {err_fault*100:.1f}%) and all unit settings")


def test_step_variation_and_sliders():
    """Verify seeded step-to-step variation (0=off, >0 repeatable) and plausible slider response."""
    o0 = SimpleNamespace(**preset('walk', 'Regular'))
    o0.variation = 0
    p0 = StyledWalk(10.0, o0.speed, o0).steps
    d0 = np.diff([h.z for h in p0.holds[0][2:-2]])
    assert len(d0) >= 2 and float(np.ptp(d0)) < 1e-3, f"variation=0 not periodic: {d0}"

    o1 = SimpleNamespace(**preset('walk', 'Regular'))
    o1.variation = 37
    w1a = StyledWalk(10.0, o1.speed, o1)
    w1b = StyledWalk(10.0, o1.speed, o1)
    z1a = [h.z for h in w1a.steps.holds[0][2:-2]]
    z1b = [h.z for h in w1b.steps.holds[0][2:-2]]
    assert z1a == z1b, "Seeded variation is not deterministic"
    assert float(np.ptp(np.diff(z1a))) > 0.004, f"variation>0 produced identical cruise strides: {z1a}"
    assert w1a.steps._stride_arm is not None and float(np.ptp(w1a.steps._stride_arm)) > 0.01
    o2 = SimpleNamespace(**preset('walk', 'Regular'))
    o2.variation = 38
    z2 = [h.z for h in StyledWalk(10.0, o2.speed, o2).steps.holds[0][2:-2]]
    assert max(abs(a - b) for a, b in zip(z1a, z2)) > 0.005, "Different seeds produced identical steps"
    p120 = [w1a.pose(k / 2.0) for k in range(2 * w1a.end + 1)]
    rep = audit([p.joints['hips'][:3, 3] for p in p120], [p.feet for p in p120])
    assert rep['codes'] == [], f"Seeded variation broke clean soles: {rep}"

    # Sneaking lands ball/forefoot-first (pitch > 0), Regular lands heel-first (pitch < 0)
    snk = StyledWalk(5.0, preset('walk', 'Sneaking')['speed'], SimpleNamespace(**preset('walk', 'Sneaking'))).steps
    reg = StyledWalk(5.0, o0.speed, o0).steps
    assert snk.holds[0][2].pitch > 0.05, f"Sneaking did not land ball-first: {snk.holds[0][2].pitch}"
    assert reg.holds[0][2].pitch < -0.05, f"Regular did not land heel-first: {reg.holds[0][2].pitch}"

    # Every slider plausibly shifts a preset walk
    base_o = SimpleNamespace(**preset('walk', 'Regular'))
    base = StyledWalk(5.0, base_o.speed, base_o)
    o_fast = SimpleNamespace(**preset('walk', 'Regular')); o_fast.speed = 1.60
    assert StyledWalk(5.0, o_fast.speed, o_fast).end < base.end - 30
    o_str = SimpleNamespace(**preset('walk', 'Regular')); o_str.stride = 80.0
    assert len(StyledWalk(5.0, o_str.speed, o_str).steps.strikes) > len(base.steps.strikes)
    o_swg = SimpleNamespace(**preset('walk', 'Regular')); o_swg.swing = 15.0
    rng_base = np.ptp([base.pose(f).joints['handR'][2, 3] - base.pose(f).joints['hips'][2, 3] for f in range(base.end)])
    p_swg = StyledWalk(5.0, o_swg.speed, o_swg)
    rng_swg = np.ptp([p_swg.pose(f).joints['handR'][2, 3] - p_swg.pose(f).joints['hips'][2, 3] for f in range(p_swg.end)])
    assert rng_swg < rng_base * 0.55
    o_wt = SimpleNamespace(**preset('walk', 'Regular')); o_wt.weight = 75.0
    assert StyledWalk(5.0, o_wt.speed, o_wt).carry_box
    print("PASS step variation, ball-first sneaking, and option slider checks")


def test_seven_styles_distinct():
    """Verify all seven styles differ genuinely in steps, knees, trunk, arms, head, and pauses."""
    metrics = {}
    for name in presets('walk'):
        o = SimpleNamespace(**preset('walk', name))
        plan = StyledWalk(5.0, o.speed, o)
        p60 = [plan.pose(i) for i in range(plan.end + 1)]
        mid = p60[len(p60) // 3: 2 * len(p60) // 3]
        knees = []
        for p in mid:
            h, k, a = p.joints['hipR'][:3, 3], p.joints['kneeR'][:3, 3], p.joints['ankleR'][:3, 3]
            v1, v2 = h - k, a - k
            knees.append(180.0 - degrees(acos(np.clip(np.dot(v1, v2) / (np.linalg.norm(v1) * np.linalg.norm(v2)), -1, 1))))
        trunk = float(np.mean([degrees(atan2(p.joints['thoracic'][2, 1], p.joints['thoracic'][1, 1])) for p in mid]))
        head_p = float(np.mean([degrees(atan2(p.joints['head'][2, 1], p.joints['head'][1, 1])) for p in mid]))
        head_y = float(np.mean([degrees(atan2(p.joints['head'][0, 2], p.joints['head'][2, 2])) for p in mid]))
        arm_z = [p.joints['handR'][2, 3] - p.joints['hips'][2, 3] for p in mid]
        ua_sag = [degrees(atan2(p.joints['forearmR'][2, 3] - p.joints['upperR'][2, 3],
                                -(p.joints['forearmR'][1, 3] - p.joints['upperR'][1, 3]))) for p in mid]
        metrics[name] = dict(
            steps=len(plan.steps.strikes),
            knee_min=min(knees), knee_max=max(knees),
            trunk=trunk, head_p=head_p, head_y=head_y,
            arm_range=max(arm_z) - min(arm_z),
            ua_mean=float(np.mean(ua_sag)),
            start=plan.start, end=plan.end, carry=plan.carry_box,
        )

    assert metrics['Sneaking']['knee_min'] > metrics['Regular']['knee_min'] + 12.0
    assert metrics['Old']['trunk'] > metrics['Regular']['trunk'] + 20.0
    assert metrics['Old']['ua_mean'] < -20.0
    assert metrics['Tired']['head_p'] > metrics['Regular']['head_p'] + 10.0
    assert metrics['Hurried']['trunk'] > metrics['Regular']['trunk'] + 10.0
    assert metrics['Hurried']['ua_mean'] < -15.0
    assert metrics['Sneaking']['head_y'] > 8.0
    assert metrics['Carrying']['ua_mean'] > 14.0 and metrics['Carrying']['arm_range'] < 0.12
    assert metrics['Carrying']['carry'] and not metrics['Tired']['carry'] and not metrics['Regular']['carry']
    assert metrics['Old']['start'] > 0 and metrics['Calm']['end'] > metrics['Calm']['start']
    assert metrics['Regular']['arm_range'] > metrics['Calm']['arm_range'] + 0.15
    assert metrics['Old']['steps'] > metrics['Hurried']['steps'] + 12
    print("PASS seven styles clearly distinct")


def run_solver_suite():
    """Run all pure-solver tests (no Blender scene needed; used by both tests/solver.py and tests/movement.py)."""
    test_solver_physics()
    test_recorded_angles()
    test_true_speed_and_units()
    test_step_variation_and_sliders()
    test_seven_styles_distinct()


def _run_blender_suite(out: Path):
    import bpy
    from bpy_extras.anim_utils import action_get_channelbag_for_slot

    import nengine
    from nengine.checks import check_walk
    from nengine.options.animation import corrections, update_walk
    from nengine.options.models import bind_pose_for, body_of
    from nengine.scene.rig import skeleton
    from nengine.solver.rig import classic_rest
    from nengine.ui import settings

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from jumps import jumps

    ctx = bpy.context
    assert bpy.app.background
    nengine.register()
    try:
        rig = next(o for o in ctx.scene.objects if o.get('ne_kind') == 'person')
        ctx.view_layer.objects.active = rig
        ctx.scene.render.fps, ctx.scene.render.fps_base = 60, 1

        # 1. Bake all 7 styles, verify 60-bone upgrade, clean 120 Hz checks, and zero half-frame jumps
        for name in presets('walk'):
            settings.apply(ctx, rig, 'walk', preset('walk', name))
            update_walk(ctx, rig, final=True)
            body = body_of(rig)
            assert len(rig.data.bones) == 60, len(rig.data.bones)
            if name == 'Regular':
                for side in 'RL':
                    for digit in DIGITS:
                        for k in (1, 2, 3):
                            assert f'hand{side}_{digit}{k}' in rig.data.bones
                assert len(body.data.materials) == 6
            rep = json.loads(rig['ne_status'])
            assert rep['codes'] == [] and rep['selfIntersect'] == 0.0, (name, rep)
            assert not jumps(rig), f"{name} rig jumps: {jumps(rig)}"
            assert not jumps(body), f"{name} body jumps: {jumps(body)}"
            if name == 'Carrying':
                crate = next((c for c in rig.children if c.get('ne_carry')), None)
                assert crate is not None and crate.animation_data and crate.animation_data.action
                assert not jumps(crate), f"Carrying crate jumps: {jumps(crate)}"
                offline_path = out / 'offline_carrying.blend'
                bpy.ops.wm.save_as_mainfile(filepath=str(offline_path), copy=True, compress=True)
            print(f"PASS {name:8s} bake + jumps:", rep, flush=True)

        # 2. Planted mesh & rig faults through real Blender corrections + full check_walk()
        settings.apply(ctx, rig, 'walk', preset('walk', 'Regular'))
        update_walk(ctx, rig, final=True)
        body = body_of(rig)

        def clear_corr():
            bag = action_get_channelbag_for_slot(rig.animation_data.action, rig.animation_data.action_slot)
            for fc in list(bag.fcurves):
                bag.fcurves.remove(fc)
            for pb in rig.pose.bones:
                pb.location = (0.0, 0.0, 0.0)
                pb.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)

        def push_bone_toward(bone_name, target_bone, frame_mid, scale=0.85):
            ctx.scene.frame_set(int(frame_mid), subframe=frame_mid - int(frame_mid))
            pb = rig.pose.bones[bone_name]
            tb = rig.pose.bones[target_bone]
            world_delta = (tb.head - pb.head) * scale
            local_delta = pb.matrix.to_3x3().inverted() @ world_delta
            return tuple(local_delta)

        # Fault F: Hand into hips/lumbar at midpoint 120.5 -> SELF_INTERSECTION
        corrections(rig)
        delta_h = push_bone_toward('handR', 'hips', 120.5, scale=0.85)
        b_hand = rig.pose.bones['handR']
        b_hand.location = (0.0, 0.0, 0.0)
        b_hand.keyframe_insert('location', frame=119)
        b_hand.location = delta_h
        b_hand.keyframe_insert('location', frame=120.5)
        b_hand.location = (0.0, 0.0, 0.0)
        b_hand.keyframe_insert('location', frame=122)
        r_hit_hand = check_walk(ctx, rig, body)
        assert 'SELF_INTERSECTION' in r_hit_hand['codes'] and r_hit_hand['selfIntersect'] > 10.0, r_hit_hand
        print("PASS planted hand-in-body midpoint fault caught:", r_hit_hand['selfIntersect'], r_hit_hand['selfIntersectDetail'])

        # Fault G: Leg through leg -> SELF_INTERSECTION
        clear_corr()
        delta_s = push_bone_toward('shinR', 'shinL', 145.0, scale=0.95)
        b_shin = rig.pose.bones['shinR']
        b_shin.location = (0.0, 0.0, 0.0)
        b_shin.keyframe_insert('location', frame=140)
        b_shin.location = delta_s
        b_shin.keyframe_insert('location', frame=145)
        b_shin.location = (0.0, 0.0, 0.0)
        b_shin.keyframe_insert('location', frame=150)
        r_hit_leg = check_walk(ctx, rig, body)
        assert 'SELF_INTERSECTION' in r_hit_leg['codes'] and r_hit_leg['selfIntersect'] > 5.0, r_hit_leg
        print("PASS planted leg-through-leg fault caught:", r_hit_leg['selfIntersect'], r_hit_leg['selfIntersectDetail'])

        # Fault H: Real rig bone 70 deg twist -> LIMB_SPIN
        clear_corr()
        b_arm = rig.pose.bones['forearmR']
        b_arm.rotation_mode = 'QUATERNION'
        b_arm.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
        b_arm.keyframe_insert('rotation_quaternion', frame=99)
        ang = np.radians(70.0) / 2.0
        b_arm.rotation_quaternion = (float(np.cos(ang)), 0.0, float(np.sin(ang)), 0.0)
        b_arm.keyframe_insert('rotation_quaternion', frame=100)
        b_arm.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
        b_arm.keyframe_insert('rotation_quaternion', frame=101)
        r_rig_spin = check_walk(ctx, rig, body)
        assert 'LIMB_SPIN' in r_rig_spin['codes'], r_rig_spin
        print("PASS planted rig limb-spin fault caught:", r_rig_spin['limbSpin'], r_rig_spin['limbSpinDetail'])

        # Fault I: Real rig 1-frame 50 mm hip pop -> JOINT_JERK
        clear_corr()
        b_hips = rig.pose.bones['hips']
        b_hips.location = (0.0, 0.0, 0.0)
        b_hips.keyframe_insert('location', frame=109)
        b_hips.location = (0.05, 0.0, 0.0)
        b_hips.keyframe_insert('location', frame=110)
        b_hips.location = (0.0, 0.0, 0.0)
        b_hips.keyframe_insert('location', frame=111)
        r_rig_jerk = check_walk(ctx, rig, body)
        assert 'JOINT_JERK' in r_rig_jerk['codes'], r_rig_jerk
        print("PASS planted rig joint-jerk fault caught:", r_rig_jerk['jointAccel60'], r_rig_jerk['jointAccel120'])

        # Fault J: Knees: standing — push knee forward by 6 cm at quiet standing end -> STAND_KNEE
        clear_corr()
        f_end = ctx.scene.frame_end
        b_k = rig.pose.bones['kneeR']
        b_k.location = (0.0, 0.0, 0.0)
        b_k.keyframe_insert('location', frame=f_end - 8)
        b_k.location = (0.0, 0.0, 0.06)
        b_k.keyframe_insert('location', frame=f_end)
        r_stand_knee = check_walk(ctx, rig, body)
        assert 'STAND_KNEE' in r_stand_knee['codes'] and r_stand_knee['standingKnee'] > 18.0, r_stand_knee
        print(f"PASS Knees: standing planted fault caught: {r_stand_knee['standingKnee']:.1f} deg ({r_stand_knee['codes']})")

        # 3. Verify bind_pose_for(rig) reads rig.data['ne_rest'] before falling back
        alt = Walk().pose(20)
        bpy.ops.wm.read_factory_settings(use_empty=True)
        rig_alt = skeleton(bpy.context, bpy.context.collection, alt.joints)
        assert 'ne_rest' in rig_alt.data and len(rig_alt.data['ne_rest']) == 30
        got = bind_pose_for(rig_alt)
        err_with = max(float(np.abs(got.joints[k] - alt.joints[k]).max()) for k in alt.joints)
        assert err_with < 1e-6 and len(got.fingers) == 30
        del rig_alt.data['ne_rest']
        fallback = bind_pose_for(rig_alt)
        err_without = max(float(np.abs(fallback.joints[k][:3, 3] - alt.joints[k][:3, 3]).max()) for k in alt.joints)
        assert err_without > 0.02
        classic = classic_rest()
        bpy.ops.wm.read_factory_settings(use_empty=True)
        rig_old = skeleton(bpy.context, bpy.context.collection, classic.joints)
        del rig_old.data['ne_rest']
        got_old = bind_pose_for(rig_old)
        err_old = max(float(np.abs(got_old.joints[k] - classic.joints[k]).max()) for k in classic.joints)
        assert err_old < 1e-6
        print(f"PASS bind_pose_for ne_rest: err={err_with*1000:.6f} mm, "
              f"planted fault without ne_rest={err_without*1000:.1f} mm, older classic={err_old*1000:.6f} mm")
    finally:
        nengine.unregister()


if __name__ == '__main__':
    out_dir = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    run_solver_suite()
    _run_blender_suite(out_dir)
    print("PASS ALL MOVEMENT TESTS AND PLANTED FAULTS")
