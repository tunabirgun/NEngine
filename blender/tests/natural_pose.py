# SPDX-License-Identifier: MIT
"""Known directions, coordinated motion and geometry regressions for the pose library."""
import numpy as np

from nengine.solver import natural_pose as pose

library = pose.load_library()
assert library['held_frames'] == 7705 and len(library['held_out']) == 12
assert library['rotations'].shape == (1702, 14, 3, 3)
np.testing.assert_allclose(np.linalg.det(library['rotations']), 1., atol=1e-8)
assert np.asarray(library['gait']['curves']).shape == (5, 101, 4)

# CMU 08_01, 26th retained sample at 30 Hz. This subject is outside the library.
reference = {
    'armL': [[-.014065, -.960234, -.278843], [.112899, -.975950, -.186484],
             [.324055, -.940881, -.098646], [.939642, .308005, .149014]],
    'armR': [[-.084364, -.981830, .169976], [-.074264, -.382712, .920878],
             [-.580731, -.711074, .396390], [-.797232, .398143, -.453766]],
    'legL': [[-.015583, -.826680, .562457], [-.076980, -.991530, -.104604], [.093390, -.077060, .992643]],
    'legR': [[.028973, -.986039, .163977], [-.112243, -.527207, -.842291], [-.064909, -.987359, .144596]],
    'trunk': [[.043763, .998857, -.019239], [.241976, .008086, .970248],
              [.070905, .995757, -.058652], [.324516, .032573, .945319]],
}
for group, vectors in reference.items():
    distance, nearest = pose.nearest(group, vectors)
    assert 0 < distance < library['percentiles'][group][-1]
    chord = np.linalg.norm(pose.unit(vectors)-nearest)/np.sqrt(len(vectors))
    np.testing.assert_allclose(distance, np.degrees(2*np.arcsin(chord/2)), atol=1e-6)

# Numeric fixtures for four rearward or splayed left arms, with their hand axes.
faults = np.array([
    [[.27110, -.50502, -.81943], [-.66446, -.66259, -.34564], [-.85932, -.50345, -.09009], [.16446, -.10593, -.98068]],
    [[.41806, -.58855, -.69198], [-.64779, -.76180, -.00572], [-.85452, -.51485, .06871], [.03393, -.18801, -.98158]],
    [[.84678, -.39566, -.35555], [-.65741, -.68985, .30320], [-.20498, -.70328, .68072], [.92572, .08614, .36828]],
    [[.52256, -.59918, -.60655], [-.57146, -.53969, .61820], [-.12128, -.91523, .38424], [.98283, -.05696, .17549]],
])
assert (pose.nearest('armL', faults, activity='walk')[0] > library['percentiles']['armLwalk'][-1]).all()
np.testing.assert_allclose(pose.arm_angles('L', faults[0]), [-58.35, 15.73, 64.04, 59.67], atol=.01)
assert not pose._allowed('L', faults, 'walk').any()
assert pose.bend_limit('arm', [0, -1, 0]) == 150
assert pose.bend_limit('arm', [0, 0, -1]) == 35
assert pose.bend_limit('leg', [1, 0, 0]) == 125
assert pose.bend_limit('leg', [0, 0, 1]) == 165
for arm in pose.unit(faults):
    s = np.array([.2, 1.4, -.1])
    e = s+.32*arm[0]
    w = e+.28*arm[1]
    for target in (None, w, s+[0, 0, -3]):
        elbow, wrist, rot = pose.pull_arm('L', s, e, w, np.eye(3), target=target)
        pair = [elbow-s, wrist-elbow]
        np.testing.assert_allclose(np.linalg.norm(pair, axis=1), [.32, .28], atol=1e-7)
        assert pose._allowed('L', np.array(pair), 'walk')
        np.testing.assert_allclose(rot.T @ rot, np.eye(3), atol=1e-7)
    _, retry, _ = pose.pull_arm('L', s, elbow, wrist, np.eye(3), target=wrist)
    np.testing.assert_allclose(retry, wrist, atol=1e-7)

assert not pose.crowd_check([[-5, 5, 30, 11]]*100)[1].any()
assert pose.crowd_check([[-5, 18, 30, 11]]*100)[1].tolist() == [False, True, False, False]
t = np.arange(31)*np.pi/60
v = np.stack((np.cos(t), np.sin(t), 0*t), axis=1)
speed, accel = pose.motion_rates(v[:, None], 30)
np.testing.assert_allclose(speed, 90., atol=1e-8)
np.testing.assert_allclose(accel, 0., atol=1e-8)
rows = {str(i): {'L': {'stance': 2., 'loading': 17., 'swing': 58., 'knee': 14., 'hip_range': 44.,
                       'stride_residual': 0., 'cadence_residual': 0.}, 'standing': {'R': 8.},
                 'posture': {'lean': 2., 'pitch': 10., 'yaw': 0., 'rollL': 25.}} for i in range(6)}
assert not pose.gait_checks(rows)[0]
for row in rows.values():
    row['L']['loading'] = 27.
    row['standing']['R'] = 18.
    row['posture']['lean'] = -12.
issues, _ = pose.gait_checks(rows)
assert {r['fault'] for r in issues if r['actor'] == 'CROWD'} == {'loading', 'standing', 'lean'}
for invalid in (np.zeros((4, 3)), np.full((4, 3), np.nan), np.ones((3, 3))):
    with np.testing.assert_raises(ValueError):
        pose.nearest('armL', invalid)


def test_strides():
    frames = np.arange(121)
    t = frames/30
    hip = np.column_stack((t*0, t*0+.92, 1.15*t))
    points = {'hips': hip, 'upperL': hip+[.2, .5, 0], 'upperR': hip+[-.2, .5, 0]}
    for side, sign in [('L', 1), ('R', -1)]:
        thigh = hip+[sign*.1, 0, 0]
        points['thigh'+side] = thigh
        points['shin'+side] = thigh+[0, -.42, 0]
        points['ankle'+side] = thigh+[0, -.83, 0]+np.outer(np.sin(2*np.pi*t), [0, 0, sign*.27])
    cycles = list(pose.strides(points, 30))
    assert len(cycles) >= 4
    for _, _, _, row in cycles:
        np.testing.assert_allclose(row['speed'], 1.15)
        assert abs(row['cadence']-120) < 6
    slope = {k: a+np.outer(t, [0, .15, 0]) for k, a in points.items()}
    assert not list(pose.strides(slope, 30))
    fast = {k: a+np.outer(t, [0, 0, 2]) for k, a in points.items()}
    assert not list(pose.strides(fast, 30))
    in_air = {k: a.copy() for k, a in points.items()}
    for side in 'LR':
        in_air['ankle'+side][::10, 1] += .12
    assert not list(pose.strides(in_air, 30))


def test_support_and_hands():
    joints = {}
    for name, xyz in dict(hips=[0, .9, 0], head=[0, 1.6, 0]).items():
        joints[name] = np.tile(np.eye(4), (12, 1, 1))
        joints[name][:, :3, 3] = xyz
    for side, sign in [('L', 1), ('R', -1)]:
        for key, xyz in {'upper': [.2*sign, 1.4, 0], 'forearm': [.2*sign, 1.1, 0],
                         'hand': [.2*sign, .82, .08], 'thigh': [.1*sign, .9, 0],
                         'shin': [.1*sign, .48, 0], 'ankle': [.1*sign, .06, 0 if sign == 1 else -.18],
                         'toe': [.1*sign, .03, .2 if sign == 1 else .02]}.items():
            joints[key+side] = np.tile(np.eye(4), (12, 1, 1))
            joints[key+side][:, :3, 3] = xyz
        joints['hand'+side][:, :3, :3] = np.array([[0, sign, 0], [0, 0, -1], [-sign, 0, 0]])
    summary = pose.gait_summary(joints, 8)
    assert summary['standing']['support'] < .01
    assert pose.gait_summary(joints, 8, pushing=True) == {}
    q = pose.features(joints)
    angles = pose.joint_angles(q, np.array([0., 1., 0.]))
    np.testing.assert_allclose(angles['thumbL'], 0., atol=1e-6)
    np.testing.assert_allclose(angles['thumbR'], 0., atol=1e-6)
    assert (angles['kneeR'] > 20).all()
    joints['ankleL'][:, 2, 3] = -.18
    summary = pose.gait_summary(joints, 8)
    assert pose.gait_checks({'test': summary})[0][0]['block']
    issue = pose.gait_checks({'test': {'posture': {'rollR': -60}}})[0][0]
    assert not issue['block']


test_strides()
test_support_and_hands()

# The first three are measured failures. The remaining rows cover the two coupled
# guards, arm support, waving, a cast, a telephone hold and a drinking pose.
cases = np.array([[-112, 44, 128, 106], [-91, 28, 100, 91], [-72, 18, 66, 73],
                  [-41, 10, 51, 42], [-2, 51, 25, 51], [-40, 5, 10, 40],
                  [80, 55, 92, 84], [86, 14, 22, 86], [30, 17, 134, 34], [24, 14, 110, 27]])
blocked = np.zeros(len(cases), bool)
for values, limit, applies in pose.arm_guards(cases).values():
    blocked |= (values > limit) & applies
assert blocked.tolist() == [True]*5+[False]*5
straight = np.tile([61., 10., .1, 62.], (18, 1))
frames = 1+3*np.arange(18)
assert pose.stiff_arm(frames, straight, 24, 3).all()
assert not pose.stiff_arm(frames[:-1], straight[:-1], 24, 3).any()
straight[9, 2] = 4.
assert not pose.stiff_arm(frames, straight, 24, 3).any()
straight[9, 2] = 0.
frames[9:] += 3
assert not pose.stiff_arm(frames, straight, 24, 3).any()
print('PASS natural poses, linked joints, reach, gait and crowd limits')
