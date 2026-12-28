# SPDX-License-Identifier: GPL-3.0-or-later
"""DIMOS waypoint interchange and native walking tests."""
from pathlib import Path
import sys
import tempfile

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.solver.dimos import JointMotion, load_joint_motion, load_waypoint_walk, waypoint_walk
from nengine.solver.gnm import REQUIRED


def rejects(fn):
    try:
        fn()
    except (ValueError, TypeError):
        return
    raise AssertionError('invalid input was accepted')


def skeleton():
    p = np.zeros((55, 3))
    p[0] = (0, .9, 0); p[3] = (0, 1.02, 0); p[9] = (0, 1.30, 0)
    p[12] = (0, 1.48, 0); p[15] = (0, 1.62, 0)
    for sign, ids in ((1, (1, 4, 7, 10, 16, 18, 20, 25, 28, 31)),
                      (-1, (2, 5, 8, 11, 17, 19, 21, 40, 43, 46))):
        hip, knee, ankle, foot, shoulder, elbow, wrist, index, middle, pinky = ids
        p[hip] = (sign*.09, .9, 0); p[knee] = (sign*.10, .48, .03)
        p[ankle] = (sign*.10, .09, 0); p[foot] = (sign*.10, .03, .14)
        p[shoulder] = (sign*.20, 1.36, 0); p[elbow] = (sign*.30, 1.08, .04)
        p[wrist] = (sign*.35, .83, .12); p[middle] = (sign*.36, .76, .16)
        p[index] = (sign*.34, .76, .16); p[pinky] = (sign*.38, .76, .16)
    return p


def zup(p):
    return np.stack((p[..., 0], -p[..., 2], p[..., 1]), axis=-1)


def main():
    routes = [
        [[0, 0, 0], [0, -2, 0]],
        [[1, 2, 0], [2, 2, 0], [3, 1, 0]],
        [[-2, .5, 0], [-1, .8, 0], [0, .3, 0], [1, .1, 0]],
    ]
    with tempfile.TemporaryDirectory() as tmp:
        for i, route in enumerate(routes):
            points = np.array(route, dtype=float)
            filename = Path(tmp) / ('route.npy' if i != 1 else 'route.npz')
            if i == 1:
                np.savez(filename, wpath=points)
            else:
                np.save(filename, points)
            walk = load_waypoint_walk(filename, pace=.9 + i * .2)
            np.testing.assert_allclose(walk.path.sample(0)[:2], [points[0, 0], -points[0, 1]], atol=1e-9)
            np.testing.assert_allclose(walk.path.sample(walk.path.length)[:2], [points[-1, 0], -points[-1, 1]], atol=1e-9)
            start = walk.pose(0).joints['root'].copy()
            for frame in (walk.end, 0, walk.end / 2, 0):
                pose = walk.pose(frame)
                assert pose.all_joints() and all(np.isfinite(m).all() for m in pose.all_joints().values())
            np.testing.assert_allclose(walk.pose(0).joints['root'], start)
        base = skeleton()
        for mode in range(3):
            poses = []
            for k in range(4):
                q = base.copy()
                if mode == 0:
                    q[:, 2] += .04*k
                elif mode == 1:
                    angle = .2*k
                    turn = np.array([[np.cos(angle), 0, np.sin(angle)], [0, 1, 0], [-np.sin(angle), 0, np.cos(angle)]])
                    q = q @ turn.T
                else:
                    q[:, 2] += .03*k
                    q[[7, 10]] = base[[7, 10]]
                poses.append(zup(q))
            filename = Path(tmp) / f'motion{mode}.npz'
            np.savez(filename, joints=np.array(poses), fps=40.0)
            clip = load_joint_motion(filename)
            assert clip.fps == 40 and clip.end == 3
            for t in (0, .5, 1, 2.5, 3):
                joints = clip.pose(t).all_joints()
                assert all(name in joints for name in REQUIRED)
                for name in REQUIRED:
                    m = joints[name]
                    np.testing.assert_allclose(m[:3, :3].T @ m[:3, :3], np.eye(3), atol=1e-8)
                    np.testing.assert_allclose(np.linalg.det(m[:3, :3]), 1, atol=1e-8)
                if mode == 2:
                    np.testing.assert_allclose(joints['ankleL'][:3, 3], base[7])
                np.testing.assert_allclose(joints['upperR'][:3, 3], ((1-(t%1))*poses[int(t)][17] + (t%1)*poses[min(int(t)+1, 3)][17])[[0, 2, 1]] * [1, 1, -1])
            np.testing.assert_allclose(clip.pose(3).joints['hips'], clip.pose(99).joints['hips'])
        rejects(lambda: JointMotion(np.zeros((1, 55, 3)), 40))
        rejects(lambda: JointMotion(np.zeros((1, 54, 3)), 40))
        rejects(lambda: JointMotion(np.array(poses) * float('nan'), 40))
        rejects(lambda: JointMotion(np.array(poses), 0))
        rejects(lambda: waypoint_walk([[0, 0, 0], [1, 0, float('nan')]]))
        rejects(lambda: waypoint_walk([[0, 0, 0], [1, 0, 1]]))
        rejects(lambda: waypoint_walk([[0, 0], [1, 1]]))
        rejects(lambda: waypoint_walk([[0, 0, 0], [0, 0, 0]]))
        rejects(lambda: waypoint_walk(routes[0], pace=float('inf')))
        rejects(lambda: load_waypoint_walk(Path(tmp) / 'unsafe.pkl'))
        obj = Path(tmp) / 'object.npy'
        np.save(obj, np.array([{'x': 1}], dtype=object))
        rejects(lambda: load_waypoint_walk(obj))
        missing = Path(tmp) / 'missing.npz'
        np.savez(missing, other=np.ones((2, 3)))
        rejects(lambda: load_waypoint_walk(missing))
        rejects(lambda: load_joint_motion(missing))
    print('DIMOS waypoint tests passed')


if __name__ == '__main__':
    main()
