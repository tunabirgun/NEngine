# SPDX-License-Identifier: GPL-3.0-or-later
"""Twelve walkers at world scale, standing support and dressed arm clearance."""
from pathlib import Path
import sys

import numpy as np

from nengine.solver import Walk, natural_pose as natural
from nengine.solver.acting import ActingWalk
from nengine.solver.arm_clearance import outside
from nengine.solver.path import WalkPath
from nengine.solver.posture import Stand, Still, Stroll


def batch(samples, scale):
    names = ['hips', 'head'] + [k+s for s in 'LR' for k in
                               ('upper', 'forearm', 'hand', 'thigh', 'shin', 'ankle', 'toe')]
    joints = {key: np.stack([j[key] for j in samples]) for key in names}
    for m in joints.values():
        m[:, :3, 3] *= scale
    return joints


def measure(samples, scale, walking):
    joints = batch(samples, scale)
    summary = natural.gait_summary(joints, 12)
    q = natural.features(joints)
    limits = natural.FREE['walk' if walking else 'stand']
    angles = np.concatenate([natural.arm_angles(side, q['arm'+side]) for side in 'LR'])
    assert (angles >= limits[0]).all() and (angles <= limits[1]).all(), (angles.min(0), angles.max(0))
    if walking:
        assert {'L', 'R', 'posture'} <= summary.keys(), summary
    else:
        assert summary['standing']['support'] <= 12., summary
    return angles, summary


def dressed(samples, person, piece, walking=True):
    previous = {}
    frames = [person.pose(j, previous=previous) for j in samples]
    before = natural.features(batch(samples, 1.))
    changes = outside(piece, person, samples, frames, [person.bones(f) for f in frames], 1/12, walks=walking)
    assert changes.remainder.shape == (len(samples), 2)
    assert np.isfinite(changes.remainder).all() and (changes.remainder >= 0).all()
    after = natural.features(batch(samples, 1.))
    for side in 'LR':
        original, adjusted = before['arm'+side], after['arm'+side]
        assert natural._angle(original, adjusted).max() < 2.6
        np.testing.assert_allclose(natural.arm_angles(side, original)[:, 2],
                                   natural.arm_angles(side, adjusted)[:, 2], atol=1e-5)
    previous = {}
    for j in samples:
        frame = person.pose(j, previous=previous)
        for key in ('hips', 'head'):
            j[key] = frame[person.names.index(key)]
        for side, prefix in [('L', 'left_'), ('R', 'right_')]:
            for name, part in zip(('upper', 'forearm', 'hand', 'thigh', 'shin', 'ankle', 'toe'),
                                  ('arm', 'elbow', 'hand', 'leg', 'knee', 'foot', 'toe_base')):
                j[name+side] = frame[person.names.index(prefix+part)]
            j['hand'+side][:3, :3] = j['hand'+side][:3, :3] @ person.palms[side]
    return changes


def run(body=None):
    outfits = []
    if body:
        from nengine.scene.dresser import dress
        ref = Walk().pose(0).all_joints()
        for sex in 'fm':
            spec = dict(sex=sex, build=0., seed=11,
                        wear=[('jeans', (.08, .12, .22)), ('sweater', (.35, .18, .14)),
                              ('trench', (.42, .35, .25))], shoes=('running', (.8, .78, .74)))
            person, _, piece = dress(spec, body, ref)
            outfits.append((person, piece))
    rows, crowd, moved = {}, [], 0
    for i in range(12):
        scale = (1.57, 1.72, 1.88)[i % 3]/1.72
        speed = (.88, 1.08, 1.26, 1.48)[i//3]/scale
        path = WalkPath.from_points(np.array([[0., 0.], [0., 9.]]))
        kind = (i+i//3) % 3
        if kind == 0:
            walk = Walk(distance=9, pace=speed, seed=i)
        elif kind == 1:
            walk = Walk(path=path, pace=speed, seed=i)
        else:
            walk = Stroll(path, speed, i)
        act = ActingWalk(walk)
        samples = [act.pose(t).all_joints() for t in np.arange(walk.start+40, walk.stop-30, 5)[:54]]
        if outfits:
            moved += int(dressed(samples, *outfits[i % 2]).sum())
        angles, rows[str(i)] = measure(samples, scale, True)
        crowd.extend(angles)
        still = Still(Stand(seed=i), 0, 0, 0)
        standing = [still.joints(t/12) for t in range(24)]
        if outfits:
            dressed(standing, *outfits[i % 2], walking=False)
        measure(standing, scale, False)
    assert not outfits or moved > 0
    median, bad = natural.crowd_check(crowd)
    assert not bad.any(), median
    issues, population = natural.gait_checks(rows)
    blockers = [item for item in issues if item['block']]
    assert not blockers, blockers
    print('PASS natural walk', median.round(2), population, 'changed samples', moved)


args = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
run(Path(args[0]) if args else None)
