# SPDX-License-Identifier: MIT
"""Run in Python with NumPy, or in Blender to also bake a dressed Take."""
from functools import partial
from pathlib import Path
import sys

import numpy as np
from numpy.linalg import norm
from numpy.testing import assert_allclose

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.solver import Walk
from nengine.solver.acting import (
    ActingWalk, arm_in_arm, brush_lapel, palm_point, sleeve_reach, slip_recovery,
    speech_reaction,
)


walk = Walk(seed=4)
window = (.25, 1., 2., 3.3)


def point(p, name):
    return p.joints[name][:3, 3]


def check_chain(original, edited, side, bones):
    for start, end in zip(bones, bones[1:]):
        delta = point(edited, end+side)-point(edited, start+side)
        length = norm(point(original, end+side)-point(original, start+side))
        assert_allclose(delta, length*edited.joints[start+side][:3, 1], atol=2e-8)


def check_contact(hand, partner, side, other, offset):
    elbow = point(partner, 'elbow'+other)
    forearm = point(partner, 'wrist'+other)-elbow
    gap = palm_point(hand, side)-offset-elbow-.16*forearm
    assert_allclose(norm(gap), .105, atol=1e-8)
    assert abs(gap @ forearm) < 1e-8


def segment_gap(a, b, c, d):
    def distance(p, start, end):
        v = end-start
        return norm(p-start-v*np.clip((p-start) @ v / (v @ v), 0., 1.))

    u, v = np.linalg.lstsq(np.column_stack((b-a, c-d)), c-a, rcond=None)[0]
    if 0 < u < 1 and 0 < v < 1:
        return norm(a+u*(b-a)-c-v*(d-c))
    return min(distance(a, c, d), distance(b, c, d), distance(c, a, b), distance(d, a, b))


def check_thread(linked, offered, side, other, shift, settled):
    a = point(offered, 'upper'+other)+shift
    b = point(offered, 'elbow'+other)+shift
    c = palm_point(offered, other)+shift
    d = point(linked, 'upper'+side)
    e = point(linked, 'elbow'+side)
    f = palm_point(linked, side)
    if settled:
        u, v, t = np.linalg.solve(np.column_stack((b-a, c-a, e-f)), e-a)
        assert min(u, v, 1-u-v, t, 1-t) > .15
        assert e[1] < b[1] < f[1] and f[2] > b[2]
    for start, end in ((a, b), (b, c)):
        for base, tip in ((d, e), (e, f)):
            assert segment_gap(start, end, base, tip) > .07


for side, other, sign in [('L', 'R', 1), ('R', 'L', -1)]:
    offset = np.array([sign*.76, 0., .08])
    shift = np.array([sign*.66, 0., .02])
    settings = dict(side=side, window=window, offset=offset)
    path = []
    for frame in range(211):
        t = frame/walk.fps
        p = walk.pose(frame)
        partner = walk.pose(frame+3)
        base = p.joints['hand'+side].copy()
        linked, offered = arm_in_arm(p, t, partner, side=side, window=window, offset=shift)
        support = sleeve_reach(p, t, partner, **settings)
        brush = brush_lapel(p, t, side=side, window=window)
        for q in (linked, support, brush):
            check_chain(p, q, side, ('upper', 'forearm', 'wrist'))
            finger = 'hand'+side+'_index1'
            assert_allclose(np.linalg.inv(q.joints['hand'+side]) @ q.fingers[finger],
                            np.linalg.inv(base) @ p.fingers[finger], atol=1e-9)
        check_chain(partner, offered, other, ('upper', 'forearm', 'wrist'))
        assert_allclose(base, p.joints['hand'+side])
        check_thread(linked, offered, side, other, shift, 1 <= t <= 2)
        if 1 <= t <= 2:
            check_contact(support, partner, side, other, offset)
        if t <= window[0] or t >= window[3]:
            assert linked is support is brush is p
        for q in (support, linked):
            elbow = point(q, 'elbow'+side)-point(q, 'upper'+side)
            assert elbow[1] < -.14 and abs(elbow[0]) < .20
            if t > window[2]:
                back = min(palm_point(p, side)[2], point(p, 'upper'+side)[2])
                assert palm_point(q, side)[2] >= back-.05
        path.append([palm_point(q, side)-point(q, 'upper'+side) for q in (support, linked, brush)]
                    + [palm_point(offered, other)-point(offered, 'upper'+other),
                       point(linked, 'elbow'+side)-point(linked, 'upper'+side),
                       point(offered, 'elbow'+other)-point(offered, 'upper'+other)])
    assert norm(np.diff(path, axis=0), axis=2).max() < .08

beat = partial(speech_reaction, accent=1., yaw=.6, nod=.14, hand_delay=.26)
plan = ActingWalk(walk, beat)
deltas = []
for frame in range(151):
    original, edited = walk.pose(frame), plan.pose(frame)
    check_chain(original, edited, 'R', ('upper', 'forearm', 'wrist'))
    deltas.append([norm(edited.joints[n]-original.joints[n])
                   for n in ('head', 'thoracic', 'wristR')])
deltas = np.array(deltas)
assert deltas[22, 0] > 0 and np.all(deltas[22, 1:] < 1e-10)
assert deltas[119, 0] > 0 and deltas[119, 2] > deltas[119, 0]
assert np.all(deltas[-1] < 1e-10)
assert np.max(np.abs(np.diff(deltas, axis=0))) < .09
assert_allclose(plan.pose(40).joints['head'], beat(walk.pose(40), 40/60).joints['head'])

for frame in range(50, 146):
    t = frame/walk.fps
    p = walk.pose(frame)
    q = slip_recovery(p, t, side='L', onset=1.)
    # Solve contact against the recovering partner after the torso and legs move.
    offset = np.array([-.76, 0., .18])
    steady = sleeve_reach(p, t, q, side='R', window=(.1, .8, 2.5, 3.5), offset=offset)
    check_contact(steady, q, 'R', 'L', offset)
    for side in 'RL':
        check_chain(p, q, side, ('thigh', 'shin', 'ankle'))
        check_chain(p, q, side, ('upper', 'forearm', 'wrist'))
    assert_allclose(q.feet[0], p.feet[0])
    assert_allclose(q.joints['ankleR'], p.joints['ankleR'])
    if frame == 82:
        assert point(q, 'hips')[1] < point(p, 'hips')[1]-.05
        assert point(q, 'ankleL')[2] > point(p, 'ankleL')[2]+.10
        assert point(q, 'wristR')[2] > point(p, 'wristR')[2]+.15
        assert point(q, 'wristL')[2] < point(p, 'wristL')[2]
    if t <= 1. or t >= 2.35:
        assert q is p

with np.testing.assert_raises(ValueError):
    sleeve_reach(p, t, p, side='R', window=(0., .5, .2, 1.))
with np.testing.assert_raises(ValueError):
    slip_recovery(p, t, side='L', onset=1., duration=0.)
with np.testing.assert_raises(ValueError):
    speech_reaction(p, t, accent=1., yaw=np.nan)

if 'bpy' in sys.modules:
    from nengine.scene.acting import acting_take
    from nengine.scene.take import bake_take

    plan.end = 36
    take = acting_take(plan)
    collection = bake_take(take, first_second=.35, last_second=.6, fps=24)
    assert collection['ne_duration'] == 6
    assert any(o.animation_data and o.animation_data.action for o in collection.objects)
    print('PASS dressed acting Take baked to native Blender actions')
print('PASS acting contacts, release, moving beats, slip recovery and joint lengths')
