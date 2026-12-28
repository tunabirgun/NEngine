# SPDX-License-Identifier: MIT
"""Gesture boundaries, shoulder lead, seek order and mirrored targets."""
from pathlib import Path
import sys
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.solver.pointing import point_at
from nengine.solver.rig import two_bone

def sample(t, sign=1):
    return point_at(t, (sign*5., -2., 1.), accent=1., side=sign)

assert sample(0).attention == sample(2.5).attention == 0.
assert sample(.28).attention > 0 and sample(.28).weight == 0.
assert sample(.38).chest_yaw > 0 and sample(.38).index == 0
assert sample(1.1).weight == sample(1.1).index == 1.
assert sample(1.91).index == 0 and sample(1.91).weight > 0.
frames = np.arange(151)/60
poses = [sample(t) for t in frames]
assert poses[::-1] == [sample(t) for t in frames[::-1]]
path = []
for t, p in zip(frames, poses):
    q = sample(t, -1)
    np.testing.assert_allclose(np.asarray(p.wrist)*[-1, 1, 1], q.wrist)
    assert p.head_yaw == -q.head_yaw and p.weight == q.weight
    wrist = np.array((.09, -.16, -.59))*(1-p.weight) + np.array(p.wrist)*p.weight
    elbow, wrist = two_bone(np.zeros(3), wrist, .312, .337, np.array([.45, .4, -.88]))
    np.testing.assert_allclose([np.linalg.norm(elbow), np.linalg.norm(wrist-elbow)], [.312,.337])
    path.append(wrist)
assert np.max(np.linalg.norm(np.diff(path, axis=0), axis=1)) < .055
for kwargs in ({'side':0}, {'side':1, 'hold':-1}, {'side':-1, 'tempo':0}, {'side':1, 'reach':float('nan')}):
    with np.testing.assert_raises(ValueError):
        point_at(0., (1., 2., 3.), accent=1., **kwargs)
with np.testing.assert_raises(ValueError):
    point_at(0., (0., 0., 0.), accent=1., side=1)
print('PASS pointing timing, mirrored targets, arm lengths, continuity and seeking')
